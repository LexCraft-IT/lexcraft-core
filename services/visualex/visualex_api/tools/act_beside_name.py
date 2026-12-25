"""An act written with its number, and the names that in time have meant different acts (24 December 2026).

A code's address does not use the number typed with its name: «art. 80 codice dei contratti pubblici (d.lgs. 50/2016)»
opened the text of 2023. `_VERSIONS` holds the few names that have meant several acts (public contracts, crisis and
bankruptcy, privacy, road): beside such a name, the version written with its number is the act.

Read by the search (`query_readings`) and by the links in a text (`citation_linker`, `act_after_name`); the web's twin
for the links is `utils/actBesideName.ts`.
"""
import re
from dataclasses import dataclass
from typing import Optional

from .map import NORMATTIVA_URN_CODICI

_KINDS = (
    (r"d\.? ?lgs\.? ?lgt\.?|decreto legislativo luogotenenziale", "decreto legislativo luogotenenziale"),
    (r"d\.? ?lgs\.?|d\.? ?leg\.?(?:vo)?|decreto legislativo", "decreto legislativo"),
    (r"d\.? ?p\.? ?c\.? ?m\.?|decreto del presidente del consiglio dei ministri", "decreto del presidente del consiglio dei ministri"),
    (r"d\.? ?p\.? ?r\.?|decreto del presidente della repubblica", "decreto del presidente della repubblica"),
    (r"r\.? ?d\.? ?l\.?|regio decreto[ -]legge", "regio decreto legge"),
    (r"r\.? ?d\.?|regio decreto", "regio decreto"),
    (r"d\.? ?l\.?|decreto[ -]legge", "decreto legge"),
    (r"d\.? ?m\.?|decreto ministeriale", "decreto ministeriale"),
    (r"l\. ?cost(?:\.|ituzionale)?|legge cost(?:\.|ituzionale)", "legge costituzionale"),
    (r"l\.?|legge", "legge"),
)
_YEAR = r"(?:1[89]|20)\d{2}"
_MONTH = r"(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)"
_DAY = r"\d{1,2} ?[°º]?(?: ?" + _MONTH + r" ?|[/.-]\d{1,2}[/.-])"
_N = r"(?:n(?:um)?\.? ?|numero )"
# The day written in full comes first: «d.lgs. 31/03/2023 n. 36» is no act 31 of the year 3.
ACT_SOURCE = (
    r"(?<![\w.])(?:" + "|".join(f"({words})" for words, _ in _KINDS) + r")(?![a-zà-ù]) ?(?:correttivo(?:-ter)? )?(?:del(?:l['’]| ) ?)?"
    r"(?:(?:" + _DAY + r"(" + _YEAR + r"|\d{2})(?!\d)|(" + _YEAR + r")),? ?" + _N + r"(\d{1,5})\b"
    r"|" + _N + r"?(\d{1,5}) ?/ ?(" + _YEAR + r"|\d{2})\b(?! ?/ ?\d)"
    r"|" + _N + r"?(\d{1,5}),? ?(?:del(?:l['’]| ) ?)?(?:" + _DAY + r")?(" + _YEAR + r")\b)"
)
_ACT = re.compile(ACT_SOURCE, re.IGNORECASE)
# What ties the act to the name before it, in a text. A comma alone may open a list of two acts («c.c., l. 241/1990»).
TIED_SOURCE = r"(?: ?,)? ?(?:[(\[] ?)?(?:(?:di cui |approvat[oa] |emanat[oa] |adottat[oa] |nel testo di cui )(?:al(?: |la |l['’] ?)?|con(?: il| la| l['’])? ?|dal(?: |la |l['’] ?)?) ?)?"
_TIED = re.compile(TIED_SOURCE + r"$", re.IGNORECASE)
_NEAR = re.compile(r" ?,? ?$")
_AMENDED = re.compile(
    r"(?<![ ,(])[ ,(]*+(?:come |così come |nel testo )?(?:mod(?:if)?\.|modificat[oa]|sostituit[oa]|introdott[oa]|aggiunt[oa]|inserit[oa]|novellat[oa])"
    r"(?: ed? integrat[oa])?(?: da ultimo)?(?: ad opera)? d(?:a|e)(?:l|lla|ll['’])? ?$"
    r"|(?<![ ,(])[ ,(]*+(?:come |così come )?(?:modificat|sostituit)[oa] con(?: il| la| l['’])? ?$", re.IGNORECASE)
_AN_ARTICLE = re.compile(r"(?<![ ,(])[ ,(]*+art", re.IGNORECASE)
CONTRACTS, CRISIS = "codice dei contratti pubblici", "codice della crisi d'impresa e dell'insolvenza"
_PRIVACY, _ROAD = "codice in materia di protezione dei dati personali", "codice della strada"
# The acts each name has meant before the one of today, the last first: (number, year) → (type, day).
VERSIONS = {
    CONTRACTS: {("50", "2016"): ("decreto legislativo", "2016-04-18"), ("163", "2006"): ("decreto legislativo", "2006-04-12")},
    CRISIS: {("267", "1942"): ("regio decreto", "1942-03-16")},
    _PRIVACY: {("675", "1996"): ("legge", "1996-12-31")},
    _ROAD: {("393", "1959"): ("decreto del presidente della repubblica", "1959-06-15"), ("1740", "1933"): ("regio decreto", "1933-12-08")},
}
# The decree of each code: (number, year).
OWN = {name.casefold(): (urn.split(";")[1].split(":")[0], urn.split(":")[1][:4]) for name, urn in NORMATTIVA_URN_CODICI.items() if ";" in urn}
_TAIL = 110


@dataclass(frozen=True)
class NamedAct:
    act_type: str
    act_number: str
    year: str
    start: int
    end: int
    date: Optional[str] = None

    def params(self) -> dict:
        return {"act_type": self.act_type, "act_number": self.act_number, "date": self.date or self.year}


def named_act(m: re.Match) -> NamedAct:
    kinds = len(_KINDS)
    kind = next(name for i, (_, name) in enumerate(_KINDS) if m.group(i + 1))
    dated_year, year_first, dated, slash, slash_year, plain, plain_year = m.groups()[kinds:kinds + 7]
    year = dated_year or year_first or slash_year or plain_year
    if len(year) == 2:
        year = str((2000 if int(year) <= 30 else 1900) + int(year))
    return NamedAct(kind, (dated or slash or plain).lstrip("0") or "0", year, m.start(), m.end())


def _version(code: str, act: NamedAct) -> Optional[NamedAct]:
    kind, day = VERSIONS.get(code, {}).get((act.act_number, act.year), (None, None))
    return NamedAct(kind, act.act_number, act.year, act.start, act.end, day) if kind else None


def version_in(code: str, year: str) -> Optional[NamedAct]:
    """The former act a name still meant in `year`; None when it already meant the one of today, or had no other."""
    code = code.casefold()
    if code not in VERSIONS or not year or year >= OWN[code][1]:
        return None
    for number, its_year in VERSIONS[code]:
        if its_year <= year:
            return _version(code, NamedAct("", number, its_year, 0, 0))
    return None


def act_after_name(text: str, end: int, code: str) -> tuple[Optional[NamedAct], bool]:
    """In a text, the act that says which one the code's name ending at `end` is: (act, False) for a version of a name
    that has had more than one, (None, True) when the act beside it leaves a doubt and no link can choose."""
    code = code.casefold()
    if code not in VERSIONS:
        return None, False
    tail = re.sub(r"\s", " ", text[end:end + _TAIL])
    m = _ACT.search(tail)
    if not m:
        return None, False
    between, act = tail[:m.start()], named_act(m)
    tied, near = bool(_TIED.fullmatch(between)), bool(_NEAR.fullmatch(between))
    if not (tied or near or _AMENDED.fullmatch(between)) or (act.act_number, act.year) == OWN[code]:
        return None, False
    version = _version(code, act)
    # «(d.lgs. 50/2016, art. 80)»: the act has an article of its own.
    if version and (tied or near) and not _AN_ARTICLE.match(tail[m.end():]):
        return version, False
    # An act of the years of the code of today speaks of it; one written after a comma alone may be another citation.
    return None, bool(version) or (not (near and "," in between) and version_in(code, act.year) is not None)


def former_code(code: str, number: Optional[str], year: Optional[str]) -> Optional[NamedAct]:
    """«codice dei contratti pubblici 50/2016»: the number typed right after the name is a version of it."""
    return _version(code.casefold(), NamedAct("", str(number or ""), str(year or "")[:4], 0, 0))
