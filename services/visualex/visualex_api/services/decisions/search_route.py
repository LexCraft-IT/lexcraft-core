"""POST /search_decisions: the decisions whose text mentions an article or a topic (design
2026-10-05 §5). The Cassazione from Italgiure, the last five years, a page cached for a day; the
Corte costituzionale (`corte: "corte_costituzionale"`, by words only) from a local index of its open
data, 1956 to today (`corte_cost_search.py`; design 2026-12-12-case-law-search §B); the Consiglio di
Stato, the C.G.A.R.S. and the TAR (`corte: "giustizia_amministrativa"`, by words, no range of years)
from the portal's own search (`ga_search.py`, G-737); the European Court of Human Rights
(`corte: "corte_edu"`, by words in English or French) from HUDOC's own search (`ecthr_search.py`). Words come as a
topic (one phrase) or as a mask (`maschera`: «tutte», «frase», «nessuna»; §C). The deposit years can
be bounded (`anno_dal`, `anno_al`) and the answer counts the matches per year."""
from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

import structlog

from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from ..source_pause import unreachable
from ..normattiva_validity import _today_in_rome
from .resolver import _SOURCE_ERRORS, ITALGIURE_TIMEOUT, SEARCH_NS, get_resolver
from .corte_cost_search import mask_of, search_corte_cost, words_fit
from .ecthr_search import search_ecthr
from .ga_search import search_admin
from .search import (UnsupportedAct, article_clause, build_query, index_clause, mask_clause, mask_field_fits,
                     topic_clause)

log = structlog.get_logger()
MAX_PAGE = 10
ROWS = 20  # fixed: the client pages by 20
ARCHIVES = ("civile", "penale")
NORMA_FIELDS = ("tipo_atto", "numero_articolo", "numero_atto", "data")
# Prefix of the cache key: bump it whenever the shape of the answer changes, so pages cached
# before are not served again.
CACHE_VERSION = "v3"
FIRST_YEAR = 1900


def get_searcher():
    return get_resolver().italgiure


def get_cache():
    return get_cache_manager().get_persistent(SEARCH_NS)


async def archive_start(archivio: str) -> str | None:
    start = await get_resolver().archive_start_of(archivio)
    return start[1] if start else None


async def archive_since(archivio: str | None) -> str | None:
    """The first deposit the answer covers: the archive's start, or the earlier of the two when
    both are searched. None if a start is unknown. Never raises: an unknown start must not turn
    a page that was found into an error."""
    results = await asyncio.gather(*(archive_start(a) for a in ([archivio] if archivio else ARCHIVES)),
                                   return_exceptions=True)
    if any(not isinstance(r, str) or not r for r in results):
        return None
    return min(results)


def current_year() -> int:
    return _today_in_rome().year


def _year_errors(body: dict) -> dict[str, str]:
    """`anno_dal` and `anno_al`: integers from FIRST_YEAR to this year (Rome), the first not after
    the second. One alone is an open range; an explicit null is the field left out."""
    errors: dict[str, str] = {}
    last = current_year()
    for field in ("anno_dal", "anno_al"):
        value = body.get(field)
        if value is not None and (not isinstance(value, int) or isinstance(value, bool)
                                  or not FIRST_YEAR <= value <= last):
            errors[field] = f"L'anno va dal {FIRST_YEAR} al {last}"
    if not errors and None not in (body.get("anno_dal"), body.get("anno_al")) \
            and body["anno_dal"] > body["anno_al"]:
        errors["anno_dal"] = "L'anno iniziale non può seguire quello finale"
    return errors


def _errors(body: Any) -> dict[str, str]:
    if not isinstance(body, dict):
        return {"norma": "Serve un articolo o un tema"}
    errors: dict[str, str] = {}
    norma, tema, maschera = body.get("norma"), body.get("tema"), body.get("maschera")
    if norma is None and tema is None and maschera is None:
        errors["norma"] = "Serve un articolo o un tema"
    if tema is not None and maschera is not None:
        errors["maschera"] = "Un tema o una maschera, non entrambi"
    if maschera is not None and (not isinstance(maschera, dict) or set(maschera) - {"tutte", "frase", "nessuna"}
                                 or any(not isinstance(v, (str, type(None))) or (isinstance(v, str) and len(v) > 200)
                                        for v in maschera.values())):
        errors["maschera"] = "La maschera non è leggibile"
    elif isinstance(maschera, dict) and not all(mask_field_fits(v) and words_fit(v) for v in maschera.values()):
        # the sources keep 80 characters and 12 words of a field and would cut the rest unseen
        errors["maschera"] = "Al massimo 12 parole e 80 caratteri per campo"
    if body.get("corte") not in (None, "cassazione", "corte_costituzionale", "giustizia_amministrativa", "corte_edu"):
        errors["corte"] = "Corte non riconosciuta"
    if body.get("corte") == "corte_costituzionale" and norma is not None:
        errors["norma"] = "Per la Corte costituzionale si cerca per parole"
    if body.get("corte") == "corte_edu" and norma is not None:
        errors["norma"] = "Per la Corte EDU si cerca per parole"
    if body.get("corte") == "giustizia_amministrativa" and norma is not None:
        errors["norma"] = "Per la giustizia amministrativa si cerca per parole"
    if body.get("corte") == "giustizia_amministrativa" and (body.get("anno_dal") is not None or body.get("anno_al") is not None):
        # the portal's search by words has no range of years: never a range silently ignored
        errors["anno_dal"] = "Per la giustizia amministrativa non si cerca per anni"
    if norma is not None and (not isinstance(norma, dict) or any(
            not isinstance(norma.get(f), (str, int, type(None))) or isinstance(norma.get(f), bool)
            for f in NORMA_FIELDS)):
        errors["norma"] = "L'articolo non è leggibile"
    if tema is not None and not isinstance(tema, str):
        errors["tema"] = "Il tema non è leggibile"
    # an explicit null is the same as the field left out
    pagina = 1 if body.get("pagina") is None else body["pagina"]
    if not isinstance(pagina, int) or isinstance(pagina, bool) or not 1 <= pagina <= MAX_PAGE:
        errors["pagina"] = f"La pagina va da 1 a {MAX_PAGE}"
    if body.get("archivio") not in (None, *ARCHIVES):
        errors["archivio"] = "Archivio non riconosciuto"
    if body.get("modo") not in (None, "indice", "testo"):
        errors["modo"] = "Modo non riconosciuto"
    return {**errors, **_year_errors(body)}


async def search_decisions(body: Any) -> tuple[dict, int]:
    errors = _errors(body)
    if errors:
        return {"esito": "richiesta_non_valida", "errori": errors}, 400
    if body.get("corte") == "corte_costituzionale":
        mask = mask_of(body.get("tema"), body.get("maschera"))
        if not mask.positive:
            return {"esito": "richiesta_non_valida", "errori": {"maschera": "Servono parole da cercare"}}, 400
        pagina = 1 if body.get("pagina") is None else body["pagina"]
        return await search_corte_cost(mask, body.get("anno_dal"), body.get("anno_al"), pagina)
    if body.get("corte") == "giustizia_amministrativa":
        mask = mask_of(body.get("tema"), body.get("maschera"))
        if not mask.positive:
            return {"esito": "richiesta_non_valida", "errori": {"maschera": "Servono parole da cercare"}}, 400
        pagina = 1 if body.get("pagina") is None else body["pagina"]
        return await search_admin(mask, pagina)
    if body.get("corte") == "corte_edu":
        mask = mask_of(body.get("tema"), body.get("maschera"))
        if not mask.positive:
            return {"esito": "richiesta_non_valida", "errori": {"maschera": "Servono parole da cercare"}}, 400
        pagina = 1 if body.get("pagina") is None else body["pagina"]
        return await search_ecthr(mask, body.get("anno_dal"), body.get("anno_al"), pagina)
    article, archivio_default, coords, hl_query = None, None, None, None
    modo = "testo"
    if body.get("norma") is not None:
        text_clause = None
        try:
            text_clause, archivio_default = article_clause(body["norma"])
        except UnsupportedAct:
            pass
        if (body.get("modo") or "indice") == "indice":
            try:
                article, archivio_default, coords = index_clause(body["norma"])
                modo, hl_query = "indice", text_clause
            except UnsupportedAct:
                pass  # the text way, said in the answer's `modo`
        if article is None:
            if text_clause is None:
                return {"esito": "non_supportata"}, 200
            article = text_clause
    topic = None
    if body.get("tema") is not None:
        try:
            topic = topic_clause(body["tema"])
        except ValueError:
            return {"esito": "richiesta_non_valida",
                    "errori": {"tema": "Il tema non contiene parole"}}, 400
    if body.get("maschera") is not None:
        try:
            topic = mask_clause(body["maschera"])
        except ValueError:
            return {"esito": "richiesta_non_valida",
                    "errori": {"maschera": "Servono parole da cercare"}}, 400
    archivio = body.get("archivio") or archivio_default
    pagina = 1 if body.get("pagina") is None else body["pagina"]
    q = build_query(article, topic, archivio)
    dal, al = body.get("anno_dal"), body.get("anno_al")
    anni = (dal, al) if dal is not None or al is not None else None
    key = hashlib.sha256(json.dumps([CACHE_VERSION, q, pagina, modo, hl_query,
                                     coords and [coords.gen, coords.art], anni]).encode()).hexdigest()
    cache = get_cache()
    try:
        cached = await cache.get(key)
    except Exception as exc:  # noqa: BLE001 - a broken cache costs a request, not the answer
        log.warning("Search cache not read", error_type=type(exc).__name__)
        cached = None
    if cached is not None:
        return cached, 200
    # the start(s) are read while the search runs; they never raise
    since = asyncio.ensure_future(archive_since(archivio))
    try:
        page = await asyncio.wait_for(
            get_searcher().search(q, pagina, ROWS, coords=coords, hl_query=hl_query, anni=anni),
            ITALGIURE_TIMEOUT)
    except _SOURCE_ERRORS as exc:
        since.cancel()
        # The class and the place only: a source's error carries the query it was sent.
        log.warning("Decision search failed", **failure(exc))
        return unreachable("cassazione", exc), 503
    except BaseException:
        since.cancel()
        raise
    archivio_dal = await since
    answer = {
        "esito": "risultati", "totale": page.totale, "pagina": pagina, "modo": modo,
        "archivio": archivio, "archivio_dal": archivio_dal,
        "decisioni": [{"identita": h.identita.to_dict(), "attributi": h.attributi,
                       "trovata": h.trovata, "frammento": h.frammento} for h in page.decisioni],
    }
    if page.anni is not None:
        answer["anni"] = page.anni
    if archivio_dal is not None:  # an answer without its start is not kept for a day
        try:
            await cache.set(key, answer)
        except Exception as exc:  # noqa: BLE001
            log.warning("Search page not cached", error_type=type(exc).__name__)
    return answer, 200
