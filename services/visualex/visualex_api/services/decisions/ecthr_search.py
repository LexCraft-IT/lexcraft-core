"""The European Court of Human Rights' judgments searched by words (`/search_decisions` with
`corte: "corte_edu"`; design 2026-12-12-case-law-search §B, step 4: «Corte EDU … as their rounds land»).

The search is HUDOC's own full-text search, through the reader's `HudocReader` (one request at a time,
the half-hour pause after a refusal). HUDOC indexes the judgments in the Court's two official languages:
as the reader, the query asks only for English and French judgments, never a translation (`hudoc.py`).
So the words are matched in English or French: an Italian topic finds what its words find there.

The words come from a user and reach HUDOC as words only: each is a run of letters and digits
(`corte_cost_search.words_of`), quoted; a phrase keeps its words in order; nothing else of the user's
enters the query. One judgment is listed once, its English and French rows merged (one judgment per
first application and day, the first application chosen as the reader chooses it, `first_application`).
A judgment whose two rows fall on two pages is listed on both. `totale` is HUDOC's count of documents,
both languages: the answer says it is approximate. Nothing of a request is logged.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

import structlog

from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from .corte_cost_search import Mask
from .hudoc import (_DAY, _ITEMID, _KINDS, _TITLE, _applications, _capitalised, application_label, first_application,
                    italian_name)
from .model import EDU_COURT
from .resolver import _SOURCE_ERRORS, SEARCH_NS, get_resolver

log = structlog.get_logger()

ROWS = 20  # the web pages by 20
CACHE_VERSION = "hudoc-search:v1"
_BUDGET = 30
_BASE = ('contentsitename:ECHR AND (documentcollectionid2:"JUDGMENTS") '
         'AND ((languageisocode:"ENG") OR (languageisocode:"FRE"))')


def get_reader():
    return get_resolver().edu


def words_query(mask: Mask, dal: int | None = None, al: int | None = None) -> str:
    """HUDOC's query for the mask: every word quoted, the phrase one quoted string, the excluded words
    each `NOT "…"`; the years as a range of the judgment's day. Needs a positive term."""
    if not mask.positive:
        raise ValueError("no word to look for")
    parts = [f'"{w}"' for w in mask.tutte]
    if mask.frase:
        parts.append('"' + " ".join(mask.frase) + '"')
    query = f"{_BASE} AND ({' AND '.join(parts)})"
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
        payload = await asyncio.wait_for(get_reader().search_page(query, (pagina - 1) * ROWS, ROWS), _BUDGET)
        page = read_page(payload)
    except _SOURCE_ERRORS as exc:
        # the class and the place only: the error may carry the query, which holds the words
        log.warning("ECtHR search failed", **failure(exc))
        return {"esito": "fonte_non_raggiungibile", "fonte": "corte_edu"}, 503
    answer = {"esito": "risultati", "pagina": pagina, "modo": "testo", "archivio": None,
              "archivio_dal": "1959-01-01", "lingue": ["en", "fr"], **page}
    try:
        await cache.set(key, answer)
    except Exception as exc:  # noqa: BLE001 - the answer stands without its copy
        log.warning("Search cache not written", error_type=type(exc).__name__)
    return answer, 200
