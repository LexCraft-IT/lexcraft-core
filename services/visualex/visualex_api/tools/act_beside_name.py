"""A code's name and an act written with its number and year, side by side (24 December 2026).

A code's address does not use the number typed with its name: «art. 80 codice dei contratti pubblici (d.lgs. 50/2016)»
opened the text of 2023. Two kinds of name, told apart by a short list:

- `_VERSIONS`: a name that in time has meant different acts (public contracts, crisis and bankruptcy, privacy, road).
  The act written with its number is the one meant when it is one of them; another one is asked about.
- every other code, the Constitution and `_ONE_ACT`: the name means one act, and the act beside it as a rule has
  amended it («art. 1129 c.c. (l. 220/2012)»): the code stands.

An act written before the name («art. 5 l. 220/2012, c.c.») has the article of its own. Read by the search
(`norm_query`) and by the links in a text (`citation_linker`); the web's twin is `utils/actBesideName.ts`.
"""
import re
from dataclasses import dataclass
from typing import Optional

from .map import NORMATTIVA_URN_CODICI

_KINDS = (
    (r"d\.? ?lgs\.?|decreto legislativo", "decreto legislativo"),
    (r"d\.? ?p\.? ?r\.?|decreto del presidente della repubblica", "decreto del presidente della repubblica"),
    (r"d\.? ?l\.|dl|decreto[ -]legge", "decreto legge"),
    (r"r\.? ?d\.?|regio decreto", "regio decreto"),
    (r"l\. ?cost\.?|legge costituzionale", "legge costituzionale"),
    (r"l\.|legge", "legge"),
)
_YEAR = r"(?:1[89]|20)\d{2}"
_ACT_SOURCE = (
    r"(?<![\w.])(?:" + "|".join(f"({words})" for words, _ in _KINDS) + r") ?(?:correttivo )?"
    r"(?:(?:n\.? ?)?(\d{1,4}) ?/ ?(" + _YEAR + r"|\d{2})\b"
    r"|(?:n\.? ?)?(\d{1,4}) del (?:\d{1,2}°? [a-z]+ )?(" + _YEAR + r")\b"
    r"|(?:del )?\d{1,2}°?(?: [a-z]+ |[/.-]\d{1,2}[/.-])(" + _YEAR + r"),? ?n\.? ?(\d{1,4})\b)"
)
_ACT = re.compile(_ACT_SOURCE, re.IGNORECASE)
# «codice della crisi, come modificato dal d.lgs. 136/2024»: the decree amends the article, the article is the code's.
_AMENDED_BY = re.compile(
    r"(?:\bmod\.|modific|inserit|aggiunt|sostituit|novellat|abrogat|riformat|aggiornat)\w*"
    r"(?: da ultimo)?(?: dal(?:l['’]|la)?| dall['’]?| con| ad opera del(?:la)?)?(?: art\.? ?\d+\S*(?: del(?:la)?)?)? ?$", re.IGNORECASE)
# What ties the act to the name before it, in a text. A comma alone may open a list of two acts («c.c., l. 241/1990»).
_TIED = re.compile(r"(?: ?,)? ?(?:\( ?|(?:di cui|approvato|emanato|adottato) (?:al(?:la|l['’])?|con|dal(?:la)?) ?)$", re.IGNORECASE)
_NEAR = re.compile(r" ?,? ?$")
_CONTRACTS, _CRISIS = "codice dei contratti pubblici", "codice della crisi d'impresa e dell'insolvenza"
_PRIVACY, _ROAD = "codice in materia di protezione dei dati personali", "codice della strada"
_BANKRUPTCY = ("267", "1942")
# The acts each name has meant before the one of today: (number, year) → (type, day).
_VERSIONS = {
    _CONTRACTS: {("50", "2016"): ("decreto legislativo", "2016-04-18"), ("163", "2006"): ("decreto legislativo", "2006-04-12")},
    _CRISIS: {_BANKRUPTCY: ("regio decreto", "1942-03-16")},
    _PRIVACY: {("675", "1996"): ("legge", "1996-12-31")},
    _ROAD: {("393", "1959"): ("decreto del presidente della repubblica", "1959-06-15"), ("1740", "1933"): ("regio decreto", "1933-12-08")},
}
# Named acts of one meaning that are no code of the table: TUF, TUB, the workers' statute, the GDPR.
_ONE_ACT = {("58", "1998"), ("385", "1993"), ("300", "1970"), ("679", "2016")}
_OWN = {name.casefold(): (urn.split(";")[1].split(":")[0], urn.split(":")[1][:4]) for name, urn in NORMATTIVA_URN_CODICI.items() if ";" in urn}
_TAIL = 90


@dataclass(frozen=True)
class NamedAct:
    act_type: str
    act_number: str
    year: str
    start: int
    date: Optional[str] = None

    def params(self) -> dict:
        return {"act_type": self.act_type, "act_number": self.act_number, "date": self.date or self.year}


def _named(m: re.Match) -> NamedAct:
    kinds = len(_KINDS)
    kind = next(name for i, (_, name) in enumerate(_KINDS) if m.group(i + 1))
    slash, slash_year, plain, plain_year, dated_year, dated = m.groups()[kinds:]
    year = slash_year or plain_year or dated_year
    if len(year) == 2:
        year = str((2000 if int(year) <= 30 else 1900) + int(year))
    return NamedAct(kind, (slash or plain or dated).lstrip("0") or "0", year, m.start())


def _version(code: str, act: NamedAct) -> Optional[NamedAct]:
    kind, day = _VERSIONS.get(code, {}).get((act.act_number, act.year), (None, None))
    return NamedAct(kind, act.act_number, act.year, act.start, day) if kind else None


def split_name_and_act(words: str) -> Optional[tuple[str, str, NamedAct, bool]]:
    """(the words before the act, the words without it, the act, whether it is said to have amended) for the first act
    written in full."""
    m = _ACT.search(words)
    if not m:
        return None
    before = words[:m.start()]
    amended = _AMENDED_BY.search(before)
    if amended:
        head = re.sub(r"[ ,(]*(?:\bcome|\bcosì come|\bnel testo|\bpoi|\bquale)?[ ,(]*$", "", before[:amended.start()])
        return head, head, _named(m), True
    head = re.sub(r"[ ,(]*(?:\b(?:di cui|approvato|emanato|adottato) (?:al(?:la|l['’])?|con|dal(?:la)?))? *$", "", before)
    return head, (head + words[m.end():].replace(")", " ", 1)).strip(), _named(m), False


def choose(params: dict, act: NamedAct) -> Optional[str]:
    """What stands of a name read alone as `params` and the act written after it: "act", "name", "ask", or "same" when
    the name tells the kind of the act beside it; None when they agree, or the name is in neither list (a decree's nickname: the number says which)."""
    code = str(params.get("act_type") or "").casefold()
    read = (str(params.get("act_number") or ""), str(params.get("date") or "")[:4])
    named, own = (act.act_number, act.year), _OWN.get(code) or read
    if named == own:
        # «legge fallimentare (r.d. 267/1942)» was read as a «legge» of that number.
        return "same" if read == named and code not in _OWN else None
    if code in _VERSIONS:
        return "act" if named in _VERSIONS[code] else "ask"
    if read == _BANKRUPTCY and code == "regio decreto":
        return "act" if named == _OWN[_CRISIS] else "name"
    return "name" if code in _OWN or code == "costituzione" or read in _ONE_ACT else None


def written_first(words: str, code: str) -> Optional[NamedAct]:
    """The act written before the code's name («art. 5 d.lgs. 136/2024 (correttivo codice della crisi)»), where it is
    not the code's own decree."""
    code = code.casefold()
    m = _ACT.search(words)
    if code not in _OWN or not m or _AMENDED_BY.search(words[:m.start()]):
        return None
    act = _named(m)
    others = [_named(x) for x in _ACT.finditer(words)]
    if any((a.act_number, a.year) == _OWN[code] for a in others):
        return None
    return _version(code, act) or act


def version_of(code: str, act: NamedAct) -> NamedAct:
    """The act with its day, when it is one the name has meant."""
    return _version(code.casefold(), act) or act


def act_after_name(text: str, end: int, code: str) -> tuple[Optional[NamedAct], bool]:
    """In a text, the act that says which one the code's name ending at `end` is: (act, False) for a version of a name
    that has had more than one, (None, True) when another act is tied to such a name and no link can choose."""
    code = code.casefold()
    if code not in _VERSIONS:
        return None, False
    tail = re.sub(r"\s", " ", text[end:end + _TAIL])
    m = _ACT.search(tail)
    if not m or not (_TIED.fullmatch(tail[:m.start()]) or _NEAR.fullmatch(tail[:m.start()])):
        return None, False
    act = _named(m)
    if (act.act_number, act.year) == _OWN[code]:
        return None, False
    version = _version(code, act)
    return (version, False) if version else (None, bool(_TIED.fullmatch(tail[:m.start()])))


def former_code(code: str, number: Optional[str], year: Optional[str]) -> Optional[NamedAct]:
    """«codice dei contratti pubblici 50/2016»: the number typed right after the name is a version of it."""
    return _version(code.casefold(), NamedAct("", str(number or ""), str(year or "")[:4], 0))
