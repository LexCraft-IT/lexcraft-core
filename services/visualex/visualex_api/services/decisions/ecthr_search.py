"""The European Court of Human Rights' judgments searched by words (`/search_decisions` with
`corte: "corte_edu"`; design 2026-12-12-case-law-search §B, step 4: «Corte EDU … as their rounds land»).

The search is HUDOC's own full-text search, through the reader's `HudocReader` (one request at a time,
the half-hour pause after a refusal). HUDOC indexes the judgments in the Court's two official languages,
and the words are matched there first. They are also matched in the Italian translations (G-807, the owner
on 14 December 2026: «Sì, cerchiamo anche in italiano», proposal (a) of G-820: «sì alle due»), which are
**searched, never shown**: of an Italian row only its ECLI is read, which the original shares, and one more
request finds the English and French rows of that ECLI, read as any other (`read_page`). A translation's
title, text and `itemid` never leave this module; the Court treats translations as copyright-protected
(`hudoc.py`), and only their index is used, to find the original. An Italian row with no ECLI, or whose
original is not found, is counted in `esclusi`. The Italian translations are few (974 documents in December
2026, about half of the judgments against Italy since 2015, fewer before): the answer says so (`avviso`).
HUDOC does not reduce words to their stem, in Italian either («espulsione» is not «espulsioni»).

The words come from a user and reach HUDOC as words only: each is a run of letters and digits
(`corte_cost_search.words_of`), quoted; a phrase keeps its words in order; nothing else of the user's
enters the query. One judgment is listed once, its English and French rows merged (one judgment per
first application and day, the first application chosen as the reader chooses it, `first_application`),
whether it was found in those languages, in Italian or both; the page's judgments newest first. Page N is
page N of each search, so a judgment may come up on two pages. `totale` is HUDOC's count of documents,
the three languages added: the answer says it is approximate. Nothing of a request is logged.
"""
from __future__ import annotations

import asyncio
import hashlib
import re
import json
from typing import Any

import structlog

from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from ..source_pause import unreachable
from .corte_cost_search import Mask
from .hudoc import (_DAY, _ITEMID, _KINDS, _TITLE, _applications, _capitalised, application_label, first_application,
                    italian_name)
from .model import EDU_COURT
from .resolver import _SOURCE_ERRORS, SEARCH_NS, get_resolver

log = structlog.get_logger()

ROWS = 20  # the web pages by 20
CACHE_VERSION = "hudoc-search:v2"
_BUDGET = 45  # three paced requests: the two searches and the originals of the Italian hits
_BASE = ('contentsitename:ECHR AND (documentcollectionid2:"JUDGMENTS") '
         'AND ((languageisocode:"ENG") OR (languageisocode:"FRE"))')
# The Italian translations of judgments (doctype HJUDITA): searched for their words, never read.
_ITALIAN = 'contentsitename:ECHR AND (documentcollectionid2:"JUDGMENTS") AND (languageisocode:"ITA")'
_ITALIAN_KIND = "HJUDITA"
# An ECLI of a judgment as HUDOC writes it: the only value of an Italian row that reaches another query.
_JUDGMENT_ECLI = re.compile(r"ECLI:CE:ECHR:\d{4}:\d{4}JUD\d{9}", re.ASCII)
ITALIAN_NOTICE = "La ricerca in italiano copre circa metà delle sentenze contro l'Italia dal 2015."


def get_reader():
    return get_resolver().edu


def words_query(mask: Mask, dal: int | None = None, al: int | None = None, base: str = _BASE) -> str:
    """HUDOC's query for the mask: every word quoted, the phrase one quoted string, the excluded words
    each `NOT "…"`; the years as a range of the judgment's day. Needs a positive term. `base` is the
    official languages', or `_ITALIAN` for the translations."""
    if not mask.positive:
        raise ValueError("no word to look for")
    parts = [f'"{w}"' for w in mask.tutte]
    if mask.frase:
        parts.append('"' + " ".join(mask.frase) + '"')
    query = f"{base} AND ({' AND '.join(parts)})"
    for w in mask.nessuna:
        query += f' AND NOT ("{w}")'
    if dal is not None:
        query += f' AND (kpdate>="{int(dal):04d}-01-01T00:00:00.0Z")'
    if al is not None:
        query += f' AND (kpdate<="{int(al):04d}-12-31T23:59:59.0Z")'
    return query


def read_page(payload: Any) -> dict:
    """The judgments of a page of rows, newest first, each once: the rows of the two official kinds
    only, merged per first application and day. A row the reader could not identify is left out and
    counted (`esclusi`), never guessed."""
    rows = payload.get("results") if isinstance(payload, dict) else None
    count = payload.get("resultcount") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or isinstance(count, bool) or not isinstance(count, int):
        raise ValueError("HUDOC: risposta non leggibile")
    seen: dict[tuple[int, int, str], dict] = {}
    left_out = 0
    for row in rows:
        columns = row.get("columns") if isinstance(row, dict) else None
        if not isinstance(columns, dict):
            raise ValueError("HUDOC: risposta non leggibile")
        if columns.get("doctype") not in _KINDS:
            continue  # never a translation, never another kind of document
        applications = _applications(columns.get("appno"))
        day = _DAY.match(str(columns.get("kpdate") or ""))
        if not applications or day is None or not _ITEMID.fullmatch(str(columns.get("itemid") or "")):
            left_out += 1
            continue
        ecli = columns.get("ecli") if isinstance(columns.get("ecli"), str) and columns.get("ecli") else None
        numero, anno = first = first_application(applications, ecli)
        key = (numero, anno, day.group(1))
        if key in seen:
            continue
        stati = tuple(s for s in str(columns.get("respondent") or "").split(";") if s)
        title = _TITLE.fullmatch(str(columns.get("docname") or "").strip())
        parti = italian_name(_capitalised(title.group(1)), stati) if title else None
        attributi: dict[str, Any] = {"tipo": "sentenza", "data_decisione": day.group(1)}
        if parti:
            attributi["parti"] = parti
        if ecli:
            attributi["ecli"] = ecli
        if columns.get("doctypebranch") == "GRANDCHAMBER":
            attributi["sezione"] = "grande"
        if len(applications) > 1:
            ordered = [first] + [a for a in applications if a != first]
            attributi["cause_riunite"] = [application_label(n, y) for n, y in ordered]
        seen[key] = {"identita": {"corte": EDU_COURT, "numero": numero, "anno": anno, "data": day.group(1)},
                     "attributi": attributi, "trovata": "testo", "frammento": None}
    return {"totale": count, "totale_approssimato": True, "decisioni": list(seen.values()), "esclusi": left_out}


def italian_eclis(payload: Any) -> tuple[list[str], int, int]:
    """The ECLIs of a page of Italian translations, in order and once each, HUDOC's count, and the rows
    left out (no ECLI a judgment's). Nothing else of a row is read."""
    rows = payload.get("results") if isinstance(payload, dict) else None
    count = payload.get("resultcount") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or isinstance(count, bool) or not isinstance(count, int):
        raise ValueError("HUDOC: risposta non leggibile")
    eclis: list[str] = []
    left_out = 0
    for row in rows:
        columns = row.get("columns") if isinstance(row, dict) else None
        if not isinstance(columns, dict):
            raise ValueError("HUDOC: risposta non leggibile")
        if columns.get("doctype") != _ITALIAN_KIND:
            continue
        ecli = columns.get("ecli")
        if not isinstance(ecli, str) or not _JUDGMENT_ECLI.fullmatch(ecli):
            left_out += 1
        elif ecli not in eclis:
            eclis.append(ecli)
    return eclis, count, left_out


def originals_query(eclis: list[str]) -> str:
    """The English and French rows of these judgments, by ECLI (each checked to be one)."""
    if not eclis or not all(_JUDGMENT_ECLI.fullmatch(e) for e in eclis):
        raise ValueError("ECLI non valido")
    return f"{_BASE} AND ({' OR '.join(f'ecli:\"{e}\"' for e in eclis)})"


def merge_pages(official: dict, italian: list[dict], italian_count: int, italian_left_out: int) -> dict:
    """The page's judgments once each, newest first: those found in the official languages and the
    originals of the Italian hits."""
    seen: dict[tuple, dict] = {}
    for decision in [*official["decisioni"], *italian]:
        i = decision["identita"]
        seen.setdefault((i["numero"], i["anno"], i["data"]), decision)
    decisions = sorted(seen.values(), key=lambda d: d["identita"]["data"], reverse=True)
    return {"totale": official["totale"] + italian_count, "totale_approssimato": True, "decisioni": decisions,
            "esclusi": official["esclusi"] + italian_left_out}


async def _search(mask: Mask, dal: int | None, al: int | None, pagina: int) -> dict:
    reader = get_reader()
    start = (pagina - 1) * ROWS
    official = read_page(await reader.search_page(words_query(mask, dal, al), start, ROWS))
    eclis, italian_count, left_out = italian_eclis(
        await reader.search_page(words_query(mask, dal, al, _ITALIAN), start, ROWS))
    italian: list[dict] = []
    if eclis:
        # two rows a judgment (English and French), and room for a joined application's
        found = read_page(await reader.search_page(originals_query(eclis), 0, min(4 * len(eclis), 100)))
        italian = found["decisioni"]
        named = {d["attributi"].get("ecli") for d in italian}
        left_out += sum(1 for e in eclis if e not in named)
    return merge_pages(official, italian, italian_count, left_out)


async def search_ecthr(mask: Mask, dal: int | None, al: int | None, pagina: int) -> tuple[dict, int]:
    """`/search_decisions` for `corte: corte_edu`. Kept a day; a failure is never an empty list and
    never kept."""
    query = words_query(mask, dal, al)
    key = hashlib.sha256(json.dumps([CACHE_VERSION, query, pagina]).encode()).hexdigest()
    cache = get_cache_manager().get_persistent(SEARCH_NS)
    try:
        cached = await cache.get(key)
    except Exception as exc:  # noqa: BLE001 - a broken cache costs a request, not the answer
        log.warning("Search cache not read", error_type=type(exc).__name__)
        cached = None
    if cached is not None:
        return cached, 200
    try:
        page = await asyncio.wait_for(_search(mask, dal, al, pagina), _BUDGET)
    except _SOURCE_ERRORS as exc:
        # the class and the place only: the error may carry the query, which holds the words
        log.warning("ECtHR search failed", **failure(exc))
        return unreachable("corte_edu", exc), 503
    answer = {"esito": "risultati", "pagina": pagina, "modo": "testo", "archivio": None,
              "archivio_dal": "1959-01-01", "lingue": ["en", "fr"], "lingue_cercate": ["en", "fr", "it"],
              "avviso": ITALIAN_NOTICE, **page}
    try:
        await cache.set(key, answer)
    except Exception as exc:  # noqa: BLE001 - the answer stands without its copy
        log.warning("Search cache not written", error_type=type(exc).__name__)
    return answer, 200
