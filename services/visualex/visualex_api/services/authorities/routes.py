"""POST /fetch_measure and POST /search_measures (design 2026-12-12 §5).

`/fetch_measure`: one measure by its reference, or one document by what opens it → `esito`
trovata and ambigua 200, non_trovata 404, fonte_non_raggiungibile 503, richiesta_non_valida 400.

`/search_measures`: a page of an authority's own list, newest first → `esito` risultati 200,
richiesta_non_valida 400, fonte_non_raggiungibile 503. The words searched travel in the body and
are never logged; a page is kept an hour under a hash of the request. `dal` and `al` are what each
site's own search bounds: the document's date for the Garante, the day of publication for CONSOB.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from datetime import date
from typing import Any

import structlog

from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from ..normattiva_validity import _today_in_rome
from ..source_pause import unreachable
from . import consob as consob_site
from . import garante as garante_site
from .model import AUTORITA, FIRST_YEAR, GARANTE, InvalidReference, iso_date, parse_reference
from .resolver import (_SOURCE_ERRORS, CACHE_VERSION, CONSOB_TIMEOUT, GARANTE_TIMEOUT, SEARCH_NS,
                       SourceUnavailable, get_measure_resolver)

log = structlog.get_logger()
MAX_PAGE = 10
#: Sent by a page that shows, with its date, that a text is a copy and why (`copia`, `letto_il`). A caller that
#: does not send it (an app installed before, an AI's tool, the dossiers) is never given one: it would show it
#: as today's text. A header, not a field: a service that does not know it ignores it.
RESERVE_HEADER = "X-Reserve-Copy"
MAX_WORDS = 200
EVERY_KIND = "tutto"  # the Garante's whole portal, press and news included
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_FIELDS = {"autorita", "q", "tipo", "dal", "al", "pagina"}


def today() -> date:
    return _today_in_rome()


def get_cache():
    return get_cache_manager().get_persistent(SEARCH_NS)


async def fetch_measure(body: Any, reserve: bool = False) -> tuple[dict, int]:
    """`reserve`: the caller shows a copy kept in reserve as one (`RESERVE_HEADER`)."""
    try:
        reference = parse_reference(body, today())
    except InvalidReference as exc:
        return {"esito": "richiesta_non_valida", "errori": exc.errors}, 400
    try:
        outcome = await get_measure_resolver().resolve(reference, reserve)
    except SourceUnavailable as exc:
        return unreachable(exc.fonte, exc), 503
    return outcome.to_dict(), 404 if outcome.esito == "non_trovata" else 200


def _search_errors(body: Any) -> dict[str, str]:
    if not isinstance(body, dict):
        return {"body": "atteso un oggetto JSON"}
    autorita = body.get("autorita")
    if autorita not in AUTORITA:
        return {"autorita": "attesa un'autorità tra " + ", ".join(AUTORITA)}
    # an unknown key is refused without repeating its name, which is the caller's own words
    errors: dict[str, str] = {"body": "campi non previsti"} if set(body) - _FIELDS else {}
    q = body.get("q")
    if q is not None and (not isinstance(q, str) or len(q) > MAX_WORDS or _CONTROL.search(q)):
        errors["q"] = f"attese parole di al massimo {MAX_WORDS} caratteri"
    tipo = body.get("tipo")
    if tipo is not None:
        allowed = (garante_site.OFFERED | {EVERY_KIND}) if autorita == GARANTE else set(consob_site.TIPOLOGIE)
        if not isinstance(tipo, str) or tipo not in allowed:
            errors["tipo"] = "tipo non riconosciuto"
    first, now = FIRST_YEAR[autorita], today()
    for name in ("dal", "al"):
        if body.get(name) is not None and iso_date(body[name], first, now) is None:
            errors[name] = f"attesa una data AAAA-MM-GG dal {first} a oggi"
    if not errors and None not in (body.get("dal"), body.get("al")) and body["dal"] > body["al"]:
        errors["dal"] = "la data iniziale non può seguire quella finale"
    pagina = 1 if body.get("pagina") is None else body["pagina"]
    if not isinstance(pagina, int) or isinstance(pagina, bool) or not 1 <= pagina <= MAX_PAGE:
        errors["pagina"] = f"La pagina va da 1 a {MAX_PAGE}"
    return errors


async def search_measures(body: Any) -> tuple[dict, int]:
    errors = _search_errors(body)
    if errors:
        return {"esito": "richiesta_non_valida", "errori": errors}, 400
    autorita = body["autorita"]
    q = (body.get("q") or "").strip()
    tipo, dal, al = body.get("tipo"), body.get("dal"), body.get("al")
    pagina = 1 if body.get("pagina") is None else body["pagina"]
    key = hashlib.sha256(json.dumps([CACHE_VERSION, autorita, q, tipo, dal, al, pagina]).encode()).hexdigest()
    cache = get_cache()
    try:
        cached = await cache.get(key)
    except Exception as exc:  # noqa: BLE001 - a broken cache costs a request, not the answer
        log.warning("Measure search cache not read", error_type=type(exc).__name__)
        cached = None
    if cached is not None:
        return cached, 200
    resolver = get_measure_resolver()
    listed: list = []
    try:
        if autorita == GARANTE:
            page = await asyncio.wait_for(
                resolver.garante.search(q, None if tipo == EVERY_KIND else tipo, dal, al, pagina,
                                        every_kind=tipo == EVERY_KIND), GARANTE_TIMEOUT)
            results = [{**card.to_dict(), "url": garante_site.PAGE_URL.format(docweb=card.docweb)}
                       for card in page.risultati]
            per_page, kinds = garante_site.RESULTS_PER_PAGE, garante_site.kinds()
            kinds = [*kinds, {"id": EVERY_KIND, "nome": "Tutto il sito (notizie e comunicati compresi)"}]
        else:
            page = await asyncio.wait_for(
                resolver.consob.search(q, tipo or "tutti", dal, al, pagina), CONSOB_TIMEOUT)
            listed = page.risultati
            results = [result.to_dict() for result in page.risultati]
            per_page, kinds = consob_site.RESULTS_PER_PAGE, consob_site.kinds()
    except _SOURCE_ERRORS as exc:
        # The class and the place only: a source's error carries the query it was sent.
        log.warning("Measure search failed", fonte=autorita, **failure(exc))
        return unreachable(autorita, exc), 503
    # `totale` is absent when the list did not state it
    answer = {"esito": "risultati", "autorita": autorita, "pagina": pagina,
              "per_pagina": per_page, "risultati": results, "tipi": kinds}
    if page.totale is not None:
        answer["totale"] = page.totale
    try:
        # what the Bollettino listed opens with its page alone; a cache that fails costs a request
        await resolver.remember_listed(listed)
        await cache.set(key, answer)
    except Exception as exc:  # noqa: BLE001
        log.warning("Measure search page not cached", error_type=type(exc).__name__)
    return answer, 200
