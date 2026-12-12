"""A measure of an authority as a lawyer writes it, read into the reference `/fetch_measure` takes
(design 2026-12-12 §3).

Pinned to `conventions/sources/golden.json` (`measure_citations`); the web palette reads the same
words in the browser: change the two together. `/parse_decision` asks this reader before the
decisions' one, which keeps naming the Garante as a court it does not read.

The authority must be written by a name that is its alone: a bare «Garante» could be another
authority's, and is the privacy one only beside a «doc. web», which no other authority uses.

The words come from a user or a model: every pattern is flat (no nested quantifier), the text
scanned is capped, and `tests/test_measure_citation.py` fuzzes it with a time bound.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Any

from ..decisions.citation import _NUMBER_ONLY, _NUMBER_YEAR, expand_two_digit_year
from .model import CONSOB, FIRST_YEAR, GARANTE, MAX_DOCWEB, NUMERO_DELIBERA, NUMERO_PROTOCOLLO, NUMERO_REGISTRO

MAX_SCANNED = 600
#: how far from the start the authority's name may be written («provvedimento del Garante …»)
_NAME_WITHIN = 90
_F = re.IGNORECASE | re.ASCII

_GARANTE = re.compile(
    r"\bgarante\s+(?:(?:della|per\s+la)\s+)?privacy\b"
    r"|\bgarante\s+per\s+la\s+protezione\s+dei\s+dati\b"
    r"|\bgarante\s+(?:della\s+)?protezione\s+(?:dei\s+)?dati\b"
    r"|\bg\.?p\.?d\.?p\b\.?", _F)
_GARANTE_BARE = re.compile(r"\bgarante\b", _F)
_CONSOB = re.compile(r"\bconsob\b|\bcommissione\s+nazionale\s+per\s+le\s+societ.\s+e\s+la\s+borsa\b", _F)
# What a citation of a measure opens with: the authority, a kind of measure, or a web document.
_OPENING = re.compile(
    r"^\s*(?:garante\b|g\.?p\.?d\.?p\b|consob\b|commissione\s+nazionale\b|doc\.?\s*web\b"
    r"|provv(?:edimento)?\b|ordinanza\b|parere\b|linee\s+guida\b|deliberazione\b"
    r"|delib(?:era)?\b|comunic(?:azione)?\b|richiamo\b)", _F)
_DOCWEB = re.compile(r"\[?\s*\bdoc\.?\s*web\s*(?:n\.?\s*)?(\d{1,9})\b\s*\]?", _F)
_MONTHS = ("gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto",
           "settembre", "ottobre", "novembre", "dicembre")
_DATE = re.compile(
    r"\b(\d{1,2})[°º]?\s+(" + "|".join(_MONTHS) + r")\s+(\d{4})\b"
    r"|(?<![\d/.-])\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b(?![/.-]?\d)", _F)
_DELIBERA = re.compile(r"\bdelib(?:era)?\b\.?", _F)
_COMUNICAZIONE = re.compile(r"\bcomunic(?:azione)?\b\.?", _F)
_RICHIAMO = re.compile(r"\brichiamo\s+d(?:i\s+|['’]\s*)attenzione\b", _F)
# A communication's number as it is written after «n.»: letters, digits and slashes («13/25»,
# «0117520», «DEM/6064293»).
_PROTOCOL = re.compile(
    r"\bn(?:\.|°|um(?:ero)?\.?)\s*([A-Za-z0-9]{1,12}(?:/[A-Za-z0-9]{1,12}){0,4})(?![A-Za-z0-9/])", _F)


def _day(match: re.Match[str]) -> str | None:
    """The day a date names, ISO; None when the calendar has no such day."""
    if match.group(1):
        day, month, year = int(match.group(1)), _MONTHS.index(match.group(2).lower()) + 1, int(match.group(3))
    else:
        day, month, year = int(match.group(4)), int(match.group(5)), int(match.group(6))
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _dated(rest: str, autorita: str, today: date) -> tuple[str | None, bool]:
    """The first date written, when it is a day the authority existed on; the flag says a date
    was written and cannot be one."""
    match = _DATE.search(rest)
    if not match:
        return None, False
    day = _day(match)
    if day is None or not f"{FIRST_YEAR[autorita]}-01-01" <= day <= today.isoformat():
        return None, True
    return day, False


def _number_and_year(rest: str) -> tuple[str | None, str | None]:
    """A number of digits and the year written with it («n. 112/2023», «n. 112 del 2023»)."""
    pair = _NUMBER_YEAR.search(rest)
    if pair:
        return (pair.group(1) or pair.group(5),
                pair.group(2) or pair.group(3) or pair.group(4) or pair.group(6))
    only = _NUMBER_ONLY.search(rest)
    return (only.group(1) if only else None), None


def _garante(scanned: str, named: bool, today: date) -> dict[str, Any] | None:
    web = _DOCWEB.search(scanned)
    docweb = int(web.group(1)) if web and 1 <= int(web.group(1)) <= MAX_DOCWEB else None
    if web and docweb is None:
        return None
    if not named and docweb is None:
        return None  # a bare «Garante» with no web document: it could be another authority
    rest = _DOCWEB.sub(" ", scanned)
    numero_raw, year_raw = _number_and_year(rest)
    data, bad_date = _dated(rest, GARANTE, today)
    if bad_date:
        return None
    ref: dict[str, Any] = {"autorita": GARANTE}
    numero = str(int(numero_raw)) if numero_raw else None
    if numero is not None and NUMERO_REGISTRO.fullmatch(numero):
        if data is not None:
            ref.update(numero=numero, data=data)
        elif year_raw is not None:
            anno = expand_two_digit_year(year_raw)
            if not FIRST_YEAR[GARANTE] <= anno <= today.year:
                return None
            ref.update(numero=numero, anno=anno)
        elif docweb is None:
            return None  # a number with no year: the register restarts each year
    elif numero is not None:
        return None
    if docweb is not None:
        ref["docweb"] = docweb
    return ref if len(ref) > 1 else None


def _consob(scanned: str, today: date) -> dict[str, Any] | None:
    if _RICHIAMO.search(scanned):
        tipo = "richiamo_attenzione"
    elif _DELIBERA.search(scanned):
        tipo = "delibera"
    elif _COMUNICAZIONE.search(scanned):
        tipo = "comunicazione"
    else:
        return None
    data, bad_date = _dated(scanned, CONSOB, today)
    if bad_date:
        return None
    ref: dict[str, Any] = {"autorita": CONSOB, "tipo": tipo}
    if tipo == "delibera":
        numero_raw, year_raw = _number_and_year(scanned)
        numero = str(int(numero_raw)) if numero_raw else None
        if numero is None or not NUMERO_DELIBERA.fullmatch(numero):
            return None
        ref["numero"] = numero
        if data is None and year_raw is not None:
            anno = expand_two_digit_year(year_raw)
            if not FIRST_YEAR[CONSOB] <= anno <= today.year:
                return None
            ref["anno"] = anno
    else:
        written = _PROTOCOL.search(scanned)
        numero = written.group(1).upper() if written else None
        if numero is None or not NUMERO_PROTOCOLLO.fullmatch(numero) or not any(c.isdigit() for c in numero):
            return None
        ref["numero"] = numero
    if data is not None:
        ref["data"] = data
    return ref


def read_measure_citation(text: object, today: date | None = None) -> dict[str, Any] | None:
    """The reference the words name, or None when they name no measure VisuaLex can read."""
    if not isinstance(text, str):
        return None
    today = today or date.today()
    # Every Unicode space as a plain one, as the decisions' reader does (Word's no-break spaces).
    scanned = re.sub(r"\s", " ", text.strip()[:MAX_SCANNED])
    if not _OPENING.match(scanned):
        return None
    head = scanned[:_NAME_WITHIN]
    if _CONSOB.search(head):
        return _consob(scanned, today)
    if _GARANTE.search(head):
        return _garante(scanned, True, today)
    if _GARANTE_BARE.search(head) or re.match(r"^\s*doc\.?\s*web\b", scanned, _F):
        return _garante(scanned, False, today)
    return None
