"""The dates of an EU act, as EUR-Lex lists them under «Date»: when it entered into force, when it
applies, the deadlines to transpose a directive, the end of its validity (collaudo F20: the panel's
«Vigenza» said «la fonte non indica la vigenza» for every EU act).

The source is CELLAR's SPARQL endpoint, the one the Union's courts are read from (`decisions/curia.py`),
on an allowed host. A regulation's entry into force and its days of application are all values of
`cdm:resource_legal_date_entry-into-force`; the reified annotation's `annotation:type_of_date` tells
them apart: `EV` the entry into force, `MA` the application (measured on 13 December 2026 on the GDPR,
the AI Act and directive 2019/1937). A date with no type is taken as the entry into force only when it
is the act's one date of that property; otherwise it is not claimed.

Only sector-3 regulations and directives (`3YYYY[RL]NNNN`) are asked. Best effort: a failure gives
None and nothing is cached, so the article is served as before, without the dates.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any

import structlog

from ..tools.cache_manager import get_cache_manager
from ..tools.exceptions import DocumentNotFoundError, NetworkError
from ..tools.failure_log import failure
from .decisions.curia import SPARQL_URL
from .decisions.http import http_headers
from .http_client import http_client

log = structlog.get_logger()

EU_DATES_NS = "eurlex_dates"  # one answer per CELEX; the TTL is set in cache_manager
# Prefix of the cache key: bump it whenever the shape of the answer changes.
CACHE_VERSION = "v1"
#: The whole wait, beside an article being read: past it the article goes without its dates.
EU_DATES_TIMEOUT = 6.0
_REQUEST_TIMEOUT = 5

_CELEX = re.compile(r"3\d{4}[RL]\d{4}", re.ASCII)
_ISO_DAY = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
#: CELLAR's «no end date».
_NO_END = "9999-12-31"
_TYPE = re.compile(r"\{([A-Z]+)\|")


def is_dated(celex: Any) -> bool:
    """Whether `celex` is an act whose dates are asked: a regulation or a directive of sector 3."""
    return isinstance(celex, str) and _CELEX.fullmatch(celex) is not None


def sparql_query(celex: str) -> str:
    """One query for every date: `?k` names the property, `?t` the type of an entry into force."""
    if not is_dated(celex):
        raise ValueError(f"CELEX non interrogabile: {celex!r}")
    return f"""PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX owl: <http://www.w3.org/2002/07/owl#>
PREFIX ann: <http://publications.europa.eu/ontology/annotation#>
SELECT DISTINCT ?k ?d ?t WHERE {{
  ?w cdm:resource_legal_id_celex "{celex}"^^<http://www.w3.org/2001/XMLSchema#string> .
  {{ ?w cdm:resource_legal_date_entry-into-force ?d . BIND("eif" AS ?k)
     OPTIONAL {{ ?a owl:annotatedSource ?w ; owl:annotatedProperty cdm:resource_legal_date_entry-into-force ;
                owl:annotatedTarget ?d ; ann:type_of_date ?t . }} }}
  UNION {{ ?w cdm:directive_date_transposition ?d . BIND("tr" AS ?k) }}
  UNION {{ ?w cdm:resource_legal_date_end-of-validity ?d . BIND("eov" AS ?k) }}
}}"""


def dates_from_sparql(payload: Any) -> dict | None:
    """The act's dates, or None when the answer holds none that can be read:
    `{"entrata_in_vigore": day | None, "applicazione": [days], "recepimento": [days], "fine_validita": day | None}`,
    every day ISO, every list sorted. A row that is not that shape is skipped."""
    rows = payload.get("results", {}).get("bindings") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return None
    entry, application, untyped, transposition, end = set(), set(), set(), set(), set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        kind = (row.get("k") or {}).get("value")
        day = str((row.get("d") or {}).get("value") or "")[:10]
        if not _ISO_DAY.fullmatch(day):
            continue
        if kind == "eif":
            found = _TYPE.match(str((row.get("t") or {}).get("value") or ""))
            code = found.group(1) if found else None
            (entry if code == "EV" else application if code == "MA" else untyped if code is None else set()).add(day)
        elif kind == "tr":
            transposition.add(day)
        elif kind == "eov" and day != _NO_END:
            end.add(day)
    # A date with no type: the entry into force only when it is the property's one date.
    if not entry and not application and len(untyped) == 1:
        entry = untyped
    dates = {
        "entrata_in_vigore": min(entry) if entry else None,
        "applicazione": sorted(application),
        "recepimento": sorted(transposition),
        "fine_validita": min(end) if end else None,
    }
    if not dates["entrata_in_vigore"] and not any(dates[k] for k in ("applicazione", "recepimento", "fine_validita")):
        return None
    return dates


async def _query(sparql: str) -> Any:
    result = await http_client.request(
        "GET", SPARQL_URL, source="cellar", params={"query": sparql}, timeout=_REQUEST_TIMEOUT,
        max_retries=0, headers=http_headers({"Accept": "application/sparql-results+json"}))
    if any(k.lower().startswith("x-sql-") for k in result.headers):
        # Virtuoso's «anytime» answer: cut short by its own timeout, possibly empty
        raise ValueError("SPARQL: risposta parziale")
    return json.loads(result.text)


_SOURCE_ERRORS = (NetworkError, DocumentNotFoundError, asyncio.TimeoutError, ValueError, OSError)

#: After a failure the act is not asked again for this long: a stream of EU articles must not wait
#: the whole timeout at each one while CELLAR is down or answering partially.
FAILURE_PAUSE = 600.0
_failed_until: dict[str, float] = {}


async def eu_act_dates(celex: Any) -> dict | None:
    """The dates of the act `celex` (`dates_from_sparql`), from the cache when it has them; None for
    an act that is not asked, or when the source cannot be read. Never raises."""
    if not is_dated(celex):
        return None
    cache = get_cache_manager().get_persistent(EU_DATES_NS)
    key = f"{CACHE_VERSION}:{celex}"
    try:
        cached = await cache.get(key)
    except Exception as exc:  # noqa: BLE001 - a broken cache costs a request, not the answer
        log.warning("EU act dates cache not read", error_type=type(exc).__name__)
        cached = None
    if isinstance(cached, dict):
        return cached.get("date")
    now = asyncio.get_running_loop().time()
    if _failed_until.get(celex, 0.0) > now:
        return None
    try:
        payload = await asyncio.wait_for(_query(sparql_query(celex)), EU_DATES_TIMEOUT)
    except _SOURCE_ERRORS as exc:
        log.warning("EU act dates not read", **failure(exc))
        _failed_until[celex] = asyncio.get_running_loop().time() + FAILURE_PAUSE
        return None
    _failed_until.pop(celex, None)
    dates = dates_from_sparql(payload)
    try:
        # An answer the source gave is kept, an act with no dates too (`{"date": None}`).
        await cache.set(key, {"date": dates})
    except Exception as exc:  # noqa: BLE001
        log.warning("EU act dates not cached", error_type=type(exc).__name__)
    return dates
