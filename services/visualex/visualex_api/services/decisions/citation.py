"""A court decision as a lawyer writes it, read into the reference `/fetch_decision` takes
(design 2026-10-12 §2.1).

The web palette reads the same words in the browser (`apps/web/app/src/utils/decisionCitationParser.ts`)
and both are pinned to `conventions/sources/golden.json` (`decision_citations`): change the two
together. Unlike the palette, this reader also names a court it recognises and VisuaLex has no
reader for, so that an answer can say which court it read instead of "not recognised".

The words come from a user or a model: every pattern is flat (no nested quantifier), the text
scanned is capped, and `tests/test_decision_citation.py` fuzzes it with a time bound.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any

from .edu_states import CITED_NAMES
from .model import EDU_COURT, FIRST_YEAR, MAX_NUMERO, MAX_NUMERO_AMMINISTRATIVO, MAX_NUMERO_CAUSA
from .tar_seats import REGIONS, SEATS, fold, seats_of

MAX_SCANNED = 600
_F = re.IGNORECASE | re.ASCII

_COURT = re.compile(
    r"^\s*(?:(corte\s+cost(?:ituzionale)?\.?|c\.\s*cost\.?)|(cass(?:azione)?\.?)|(s\.?\s*u\.?)(?=\s*,?\s*(?:n\.?\s*)?\d))(?=[\s,]|$)",
    _F)
_ARCHIVE = re.compile(r"\b(civ(?:ile)?|pen(?:ale)?)\b", _F)
# A sub-section ("VI-1") is read but its suffix dropped: normalize_section does not know it.
_SECTION = re.compile(
    r"\bsez(?:ione|ioni)?\.?\s*(un(?:ite)?\.?|lav(?:oro)?\.?|fer(?:iale)?\.?|[IVX]{1,4}(?:-[1-9L])?|[1-7](?:-[1-9L])?|[LUF])(?=[\s,.]|$)|\b(SU|S\.U\.)(?=[\s,]|$)",
    _F)
# A pair "n. 10787/2024" or "n. 10787 del 2024". A two-digit year after "del" that opens a date
# ("del 21 aprile", "del 15/12/1999") is a day, not a year; the date's own year is read below.
# The bare "10787/2024" must not be a piece of a date either.
_NUMBER_YEAR = re.compile(
    r"\bn(?:\.|um(?:ero)?\.?)?\s*(\d{1,6})\s*(?:/(\d{4}|\d{2})(?![/.-]\d)|del\s+(?:(\d{4})|(\d{2})(?![\s/.-]*\d|\s+[a-zà-ù])))\b"
    r"|(?<![\d/.-])\b(\d{1,6})\s*/\s*(\d{4}|\d{2})(?![/.-]?\d)\b",
    _F)
_NUMBER_ONLY = re.compile(r"\bn(?:\.|um(?:ero)?\.?)?\s*(\d{1,6})\b", _F)
# A number and a four-digit year a space apart («n. 42 2026», «10787 2024»), read only where a court is written and no
# pair is (the owners' walkthrough of 12 December 2026). The palette's NUMBER_SPACE_YEAR.
# A section and its number, blanked (same length) before a spaced pair is looked for: «sez. 3 2024» is no decision 3.
_SECTION_WORDS = re.compile(r"\bsez(?:ione|ioni)?\.?\s*[^\s,]+", _F)
_CITATION_FILLER = re.compile(
    r"(?:sent(?:enza|enze)?|ord(?:inanza)?|decr(?:eto)?|n|num(?:ero)?|del|civ(?:ile)?|pen(?:ale)?|sez(?:ione)?|un(?:ite)?|[ivx]{1,4}|\d{1,6})",
    _F)


def _blank_sections(rest: str) -> str:
    return _SECTION_WORDS.sub(lambda m: " " * len(m.group(0)), rest)


def _citation_pieces_only(words: str) -> bool:
    """Only the pieces of a citation (a kind, «n.», «del», numbers): a norm before a court is the norm's."""
    return all(_CITATION_FILLER.fullmatch(w) for w in re.split(r"[\s.,;:/]+", words) if w)


_NUMBER_SPACE_YEAR = re.compile(r"(?:\bn(?:\.|um(?:ero)?\.?)?\s*)?(?<![\d/.-])\b(\d{1,6})\s+(\d{4})\b(?![/.-]?\d)", _F)
# The Cassazione numbers a decision when it is deposited: "dep." with a full date or a bare year.
_DEPOSIT_YEAR = re.compile(
    r"\bdep(?:\.|osit(?:ata|ato|o))?\s*(?:il\s+)?(?:\d{1,2}[°º]?\s+[a-zà-ù]{3,9}\s+(\d{4})|\d{1,2}[/.-]\d{1,2}[/.-](\d{4})|(\d{4}))\b",
    _F)
_DATE_YEAR = re.compile(
    r"\b\d{1,2}[°º]?\s+(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\s+(\d{4})\b"
    r"|\b\d{1,2}[/.-]\d{1,2}[/.-](\d{4})\b",
    _F)

# Courts recognised by name for which VisuaLex has no reader yet: the answer names them. The Italian
# tax courts are «Corte di giustizia tributaria» since l. 130/2022: they are checked before the Court
# of Justice of the Union, whose name they share.
_DASH = "[-\u2010\u2011\u2012\u2013\u2014]"
_UNSUPPORTED: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (re.compile(r"^\s*(?:" + pattern + r")(?=[\s,.;:(]|$)", _F), name) for pattern, name in (
        (r"garante\s+(?:della\s+)?privacy|garante\s+per\s+la\s+protezione\s+dei\s+dati(?:\s+personali)?",
         "Garante per la protezione dei dati personali"),
        (r"(?:corte|c\.)\s*(?:di\s+)?giust(?:izia)?\.?\s*trib\w*\.?",
         "Corte di giustizia tributaria"),
    ))
# The courts of the Union (design 2026-10-12 §3.4, Q13 decided): a court's name, a case number, or
# both; the case's letter names the court (C: the Court of Justice, T: the General Court), whatever
# name precedes it. A case before 1989 has no letter and is read only after the court's name and «causa».
_TAX_COURT = re.compile(r"^\s*(?:corte|c\.)\s*(?:di\s+)?giust(?:izia)?\.?\s*trib", _F)
_EU_COURT = re.compile(
    r"^\s*(?:cgue|c\.\s*g\.\s*u\.\s*e\.?|cgce|corte\s+giust(?:izia)?\.?|c\.\s*giust\.?|corte\s+di\s+giustizia"
    r"|trib(?:unale)?\.?\s+(?:ue|dell['’]\s*unione\s+europea|i\s+grado|di\s+primo\s+grado))(?=[\s,.;:(]|$)", _F)
_EU_CASE = re.compile(r"(?<![\w/])([CT])\s*" + _DASH + r"?\s*(\d{1,4})\s*/\s*(\d{4}|\d{2})(?![\d/])", _F)
_EU_CASE_FIRST = re.compile(r"^\s*(?:causa\s+|cause\s+riunite\s+)?[CT]\s*" + _DASH + r"?\s*\d", _F)
_OLD_CASE = re.compile(r"\bcausa\s+(\d{1,4})\s*[-/]\s*(\d{2})(?![\d/])", _F)


def _eu_reference(scanned: str, today: date) -> dict[str, Any] | None | bool:
    """The reference to the Court of Justice or the General Court the words name; None when they
    name one of those courts but not a case they can read; False when they name neither."""
    court = _EU_COURT.match(scanned)
    case = _EU_CASE.search(scanned)
    if court is None and not _EU_CASE_FIRST.match(scanned):
        return False
    if case:
        corte = "corte_giustizia_ue" if case.group(1).upper() == "C" else "tribunale_ue"
        numero, anno = int(case.group(2)), expand_two_digit_year(case.group(3))
    else:
        old = _OLD_CASE.search(scanned) if court else None
        if old is None or court.group(0).strip().lower().startswith("trib"):
            return None
        corte, numero, anno = "corte_giustizia_ue", int(old.group(1)), expand_two_digit_year(old.group(2))
    if not 1 <= numero <= MAX_NUMERO_CAUSA or not FIRST_YEAR[corte] <= anno <= today.year:
        return None
    return {"corte": corte, "numero": numero, "anno": anno}


# The administrative courts (design 2026-10-12-administrative-courts §4): the Consiglio di Stato, the
# C.G.A.R.S., a TAR named by its region and perhaps its seat, the T.R.G.A. by its seat.
_ADMIN_COURT = re.compile(
    r"^\s*(?:(cons(?:iglio)?\.?\s*(?:di\s+)?st(?:ato)?\.?|c\.\s*d\.\s*s\.?|cds)"
    r"|(c\.\s*g\.\s*a\.\s*r\.\s*s\.?|c\.\s*g\.\s*a\.?|cgars|consiglio\s+di\s+giustizia\s+amministrativa(?:\s+per\s+la\s+regione\s+siciliana)?)"
    r"|(t\.\s*r\.\s*g\.\s*a\.?|trga|tribunale\s+regionale\s+di\s+giustizia\s+amministrativa)"
    r"|(t\.\s*a\.\s*r\.?|tar|tribunale\s+amministrativo(?:\s+regionale)?))(?=[\s,.;:(]|$)", _F)
_ADMIN_SECTION = re.compile(
    r"\bsez(?:ione)?\.?\s*(?:(i{1,3}|iv|v|vi{0,3}|ix|x|[1-9]|10)(?:\s*[-–—]?\s*(bis|ter|quater))?(?=[\s,.;]|$))"
    r"|\b(ad(?:unanza)?\.?\s*plen(?:aria)?\.?)", _F)
_ADMIN_KIND = re.compile(r"\b(sent(?:enza)?|ord(?:inanza)?|decr(?:eto)?|par(?:ere)?)\b\.?", _F)
_KIND_FAMILY = (("sent", "sentenza"), ("ord", "ordinanza"), ("decr", "decreto"), ("par", "parere"))
_ARABIC_ROMAN = {"1": "I", "2": "II", "3": "III", "4": "IV", "5": "V", "6": "VI", "7": "VII", "8": "VIII",
                 "9": "IX", "10": "X"}
_WORDS = re.compile(r"[a-z]+")


def _named_in(head: str, names: dict[str, object]) -> object | None:
    """The first name of `names` (folded) that `head` holds as whole words."""
    words = " " + " ".join(_WORDS.findall(fold(head))) + " "
    for folded, value in names.items():
        if f" {folded} " in words:
            return value
    return None


_SEATS_BY_FOLD = {fold(s.sede): s for s in SEATS}


def _admin_reference(scanned: str, today: date) -> dict[str, Any] | str | None | bool:
    """The reference to an administrative court; the unsupported court's name for a parere; None
    when the words name such a court but nothing it can read; False when they name none."""
    court = _ADMIN_COURT.match(scanned)
    if not court:
        return False
    rest = scanned[court.end():]
    corte = "consiglio_di_stato" if court.group(1) else "cgars" if court.group(2) else "tar"
    ref: dict[str, Any] = {"corte": corte}
    if corte == "tar":
        head = rest[:80]
        seat = _named_in(head, _SEATS_BY_FOLD)
        region = _named_in(head, REGIONS)
        trga = bool(court.group(3))
        if seat is not None and (region is None or seat.regione == region):
            ref["sede"] = seat.slug
        elif trga or region is None:
            return None  # a TAR with no region the reader knows, a T.R.G.A. with no seat
        elif len(seats_of(region)) == 1:
            ref["sede"] = seats_of(region)[0].slug  # a region with one seat names it
        else:
            ref["regione"] = region
    kind = _ADMIN_KIND.search(rest)
    word = kind.group(1).lower() if kind else ""
    family = next((name for prefix, name in _KIND_FAMILY if word.startswith(prefix)), None)
    if family == "parere":
        return "Consiglio di Stato (pareri)" if corte == "consiglio_di_stato" else None
    spaced = _NUMBER_SPACE_YEAR.search(_blank_sections(rest)) if not _NUMBER_YEAR.search(rest) else None
    pair = None if spaced else _NUMBER_YEAR.search(rest)
    dated = _DATE_YEAR.search(rest)
    only = _NUMBER_ONLY.search(rest) if pair is None and spaced is None else None
    numero_raw = spaced.group(1) if spaced else (pair.group(1) or pair.group(5)) if pair else (only.group(1) if only else None)
    year_raw = spaced.group(2) if spaced else (pair.group(2) or pair.group(3) or pair.group(4) or pair.group(6)) if pair else None
    year_raw = year_raw or (dated.group(1) or dated.group(2) if dated else None)
    if numero_raw is None or year_raw is None:
        return None
    numero, anno = int(numero_raw), expand_two_digit_year(year_raw)
    if not 1 <= numero <= MAX_NUMERO_AMMINISTRATIVO or not FIRST_YEAR[corte] <= anno <= today.year:
        return None
    ref.update(numero=numero, anno=anno)
    section = _ADMIN_SECTION.search(rest)
    if section and section.group(3):
        ref["sezione"] = "plenaria"
    elif section and section.group(1):
        head = section.group(1).upper()
        ref["sezione"] = _ARABIC_ROMAN.get(head, head) + (f"-{section.group(2).lower()}" if section.group(2) else "")
    if family:
        ref["tipo"] = family
    return ref


# The European Court of Human Rights (design 2026-12-12-ecthr-reader §3.2): the court's name, or,
# with no court, words that open with a case against a State («Torreggiani e altri c. Italia, …»),
# and always «ric. n. 43517/09». The application number is what the reader looks for: a bare
# «n. 30562/04» after the Court's name stays unread, as the golden file has it. With no court the
# respondent must be a State of the Council of Europe and the name must open the words: «Trib.
# Milano, Rossi c. Bianchi, ric. n. 1234/2019» is another court's case and opens no judgment of
# this one. «CEDU, art. 8» is the Convention, not the Court.
_EDU_COURT = re.compile(
    r"^\s*(?:corte\s+edu|c\.\s*edu|corte\s+europea\s+dei\s+diritti\s+dell['’]\s*uomo"
    r"|corte\s+eur\.?\s*dir\.?\s*uomo|corte\s+di\s+strasburgo|cedu(?!\s*,?\s*art))(?=[\s,.;:(]|$)", _F)
_EDU_APPLICATION = re.compile(
    r"\bric(?:c|orso|orsi)?\.?\s*(?:n(?:n|um(?:ero|eri)?)?\.?|n[°ºo]\.?)?\s*(\d{1,6})\s*/\s*(\d{4}|\d{2})(?![\d/])", _F)
# «Torreggiani e altri c. Italia»: an applicant (no comma, no figure, not another court's name), «c.», a State.
_EDU_CASE_NAME = re.compile(
    r"^\s*(?!(?:trib|app|corte|c\.\s*app|g\.?\s*d\.?\s*p|giudice|tar|t\.\s*a\.\s*r|cons|cass|garante|comm|ctp|ctr)(?![a-z]))"
    r"[^,;:\d]{1,80}?\s+c\.\s+(?:" + "|".join(re.escape(name).replace(r"\ ", r"\s+") for name in CITED_NAMES)
    + r")(?=[\s,.;:(]|$)", _F)
_MONTHS = ("gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre",
           "ottobre", "novembre", "dicembre")
_FULL_DATE = re.compile(
    r"\b(\d{1,2})[°º]?\s+(" + "|".join(_MONTHS) + r")\s+(\d{4})\b"
    r"|(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?![\d/.-])", _F)


def _full_date(scanned: str) -> date | None | bool:
    """The first day the words write in full; None when they write one that is not a day; False
    when they write none."""
    match = _FULL_DATE.search(scanned)
    if not match:
        return False
    if match.group(2):
        day, month, year = int(match.group(1)), _MONTHS.index(match.group(2).lower()) + 1, int(match.group(3))
    else:
        day, month, year = int(match.group(4)), int(match.group(5)), int(match.group(6))
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _edu_reference(scanned: str, today: date) -> dict[str, Any] | None | bool:
    """The reference to the European Court of Human Rights the words name: the application's
    number and year, and the day of the judgment when they write it. None when they name the Court
    but no application they can read (or a day that cannot be the judgment's); False when they
    name neither the Court nor a case with its application."""
    application = _EDU_APPLICATION.search(scanned)
    named = _EDU_COURT.match(scanned) is not None
    if not named and not (application and _EDU_CASE_NAME.match(scanned)):
        return False
    if application is None:
        return None
    numero, raw = int(application.group(1)), application.group(2)
    # the first applications are of 1955: «76» is 1976, «09» is 2009
    anno = int(raw) if len(raw) == 4 else (1900 + int(raw) if int(raw) >= 55 else 2000 + int(raw))
    if not 1 <= numero <= MAX_NUMERO or not FIRST_YEAR[EDU_COURT] <= anno <= today.year:
        return None
    ref: dict[str, Any] = {"corte": EDU_COURT, "numero": numero, "anno": anno}
    day = _full_date(scanned)
    if day is None or (day is not False and (day > today or day.year < anno)):
        return None
    if day is not False:
        ref["data"] = day.isoformat()
    return ref


def expand_two_digit_year(raw: str) -> int:
    """The one pivot the web's expandTwoDigitYear uses: "30" → 2030, "31" → 1931."""
    if len(raw) == 2:
        value = int(raw)
        return 2000 + value if value <= 30 else 1900 + value
    return int(raw)


@dataclass(frozen=True)
class Reading:
    """What words name: a reference, a court without a reader, or nothing VisuaLex can read."""
    riferimento: dict[str, Any] | None = None
    corte_non_supportata: str | None = None

    def to_dict(self) -> dict[str, Any]:
        if self.riferimento is not None:
            return {"riferimento": self.riferimento}
        if self.corte_non_supportata is not None:
            return {"corte_non_supportata": self.corte_non_supportata}
        return {"non_riconosciuta": True}


def _section_code(raw: str) -> str:
    s = raw.replace(".", "").lower().split("-")[0]
    if s.startswith("un"):
        return "U"
    if s.startswith("lav"):
        return "L"
    if s.startswith("fer"):
        return "F"
    return s.upper()


# Any court's head, wherever it stands, for words written in another order («sent n. 42 2026 corte costituzionale»,
# «10787/2024 Cass. civ.»): the palette's COURT_ANYWHERE.
_COURT_ANYWHERE = re.compile(
    r"(?<![A-Za-z0-9])(?:corte\s+cost(?:ituzionale)?\.?|c\.\s*cost\.?|cass(?:azione)?\.?|"
    + _ADMIN_COURT.pattern.removeprefix(r"^\s*(?:").removesuffix(r")(?=[\s,.;:(]|$)") + "|"
    + _EU_COURT.pattern.removeprefix(r"^\s*(?:").removesuffix(r")(?=[\s,.;:(]|$)")
    + r")(?=[\s,.;:(]|$)", _F)


def _deposit_date(rest: str, at: int | None) -> re.Match[str] | None:
    """The Corte costituzionale numbers a decision by the year it is deposited, and Normattiva's notes write the
    days as a range, decided to deposited: «con sentenza 4 dicembre 2013 - 13 gennaio 2014, n. 1» is the 1/2014.
    The date read is the last one written before the number (`at`), else the first one there is (T202; the web's
    `depositDate`, golden `decision_citations`)."""
    last = None
    for match in _DATE_YEAR.finditer(rest):
        if at is not None and match.start() >= at:
            break
        last = match
    return last or _DATE_YEAR.search(rest)


def read_decision_citation(text: object, today: date | None = None) -> Reading:
    """The words read as a decision. The court leads; when it does not, a court written after a number is put first and
    the words read again (the owners' walkthrough of 12 December 2026: «Dobbiamo assolutamente migliorare la logica di
    parsing delle sentenze»). A court alone, or a number with no court, is no reference."""
    if not isinstance(text, str):
        return Reading()
    today = today or date.today()
    # Every Unicode space as a plain one: Word and PDFs put a no-break space after «n.» and «sez.»,
    # which the palette's \s reads (JavaScript) and re.ASCII's would not.
    scanned = re.sub(r"\s", " ", text.strip()[:MAX_SCANNED])
    direct = _read(scanned, today)
    if direct.riferimento or direct.corte_non_supportata:
        return direct
    for head in _COURT_ANYWHERE.finditer(scanned):
        before = scanned[: head.start()]
        if head.start() == 0 or not re.search(r"\d", before) or not _citation_pieces_only(before):
            continue
        rotated = _read(f"{scanned[head.start():]} {before}", today)
        if rotated.riferimento:
            return rotated
    return direct


def _read(scanned: str, today: date) -> Reading:
    court = _COURT.search(scanned)
    if not court:
        if not _TAX_COURT.match(scanned):
            eu = _eu_reference(scanned, today)
            if eu is not False:
                return Reading(riferimento=eu) if eu else Reading()
            admin = _admin_reference(scanned, today)
            if isinstance(admin, str):
                return Reading(corte_non_supportata=admin)
            if admin is not False:
                return Reading(riferimento=admin) if admin else Reading()
            edu = _edu_reference(scanned, today)
            if edu is not False:
                return Reading(riferimento=edu) if edu else Reading()
        for pattern, name in _UNSUPPORTED:
            if pattern.search(scanned):
                return Reading(corte_non_supportata=name)
        return Reading()
    corte = "corte_costituzionale" if court.group(1) else "cassazione"
    rest = scanned[court.end():]

    spaced = _NUMBER_SPACE_YEAR.search(_blank_sections(rest)) if not _NUMBER_YEAR.search(rest) else None
    pair = None if spaced else _NUMBER_YEAR.search(rest)
    if spaced:
        numero_raw = spaced.group(1)
    elif pair:
        numero_raw = pair.group(1) or pair.group(5)
    only = None
    if not spaced and not pair:
        only = _NUMBER_ONLY.search(rest)
        numero_raw = only.group(1) if only else None
    pair_year = spaced.group(2) if spaced else (pair.group(2) or pair.group(3) or pair.group(4) or pair.group(6)) if pair else None
    dep = _DEPOSIT_YEAR.search(rest) if corte == "cassazione" else None
    number = spaced or pair or only
    dated = _deposit_date(rest, number.start() if number else None) if corte == "corte_costituzionale" else _DATE_YEAR.search(rest)
    if dep:
        raw_year = dep.group(1) or dep.group(2) or dep.group(3)
    else:
        raw_year = pair_year or (dated.group(1) or dated.group(2) if dated else None)
    if numero_raw is None or raw_year is None:
        return Reading()
    numero, anno = int(numero_raw), expand_two_digit_year(raw_year)
    if not 1 <= numero <= MAX_NUMERO or not FIRST_YEAR[corte] <= anno <= today.year:
        return Reading()

    ref: dict[str, Any] = {"corte": corte, "numero": numero, "anno": anno}
    if corte == "cassazione":
        archive = _ARCHIVE.search(rest)
        if archive:
            ref["archivio"] = "civile" if archive.group(1).lower().startswith("civ") else "penale"
        if court.group(3):
            ref["sezione"] = "U"
        section = _SECTION.search(rest)
        if section:
            ref["sezione"] = "U" if section.group(2) else _section_code(section.group(1))
    return Reading(riferimento=ref)
