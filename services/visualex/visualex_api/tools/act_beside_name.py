"""An act written with its type, number and year wins over the name of a code beside it (24 December 2026).

A code's address does not use the number typed with its name: «art. 80 d.lgs. 50/2016 codice dei contratti pubblici»
opened the text of 2023 under the number of 2016. Read by the search (`norm_query`) and by the links in a text
(`citation_linker`); the web's twin is `utils/actBesideName.ts` in lexcraft-web.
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
_FORMER = {"codice dei contratti pubblici": {("50", "2016"): "2016-04-18", ("163", "2006"): "2006-04-12"}}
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


def _with_former_date(code: str, act: NamedAct) -> tuple[NamedAct, bool]:
    day = _FORMER.get(code, {}).get((act.act_number, act.year))
    return (NamedAct(act.act_type, act.act_number, act.year, act.start, day), True) if day else (act, False)


def act_over_code(words: str, code: str) -> Optional[tuple[NamedAct, bool]]:
    """The act written in full in a search that also names `code`, and whether the two contradict each other (the
    name first, then an act that never was that code); None when the code stands."""
    code = code.casefold()
    if code not in _OWN:
        return None
    words = " ".join(words.split())
    acts = [_named(m) for m in _ACT.finditer(words) if not _AMENDED_BY.search(words[:m.start()])]
    if not acts or any((a.act_number, a.year) == _OWN[code] for a in acts):
        return None
    act, former = _with_former_date(code, acts[0])
    after = words[act.start:]
    name_after = re.search(r"cod(?:ice|\.)|c\.? ?c|c\.? ?p|\bt\.?u\b|norme|disp|preleggi", _ACT.sub("", after, count=1), re.IGNORECASE)
    return act, not former and not name_after


def act_after_name(text: str, end: int, code: str) -> tuple[Optional[NamedAct], bool]:
    """In a text, the act that says which one the code's name ending at `end` is: (act, False) for a former code of
    that name, (None, True) when another act is tied to the name and the two contradict each other."""
    code = code.casefold()
    if code not in _OWN:
        return None, False
    tail = re.sub(r"\s", " ", text[end:end + _TAIL])
    m = _ACT.search(tail)
    if not m or not (_TIED.fullmatch(tail[:m.start()]) or _NEAR.fullmatch(tail[:m.start()])):
        return None, False
    act = _named(m)
    if (act.act_number, act.year) == _OWN[code]:
        return None, False
    act, former = _with_former_date(code, act)
    return (act, False) if former else (None, bool(_TIED.fullmatch(tail[:m.start()])))


def former_code(code: str, number: Optional[str], year: Optional[str]) -> Optional[NamedAct]:
    """«codice dei contratti pubblici 50/2016»: the number typed right after the name is a former code's."""
    day = _FORMER.get(code.casefold(), {}).get((str(number or ""), str(year or "")[:4]))
    return NamedAct("decreto legislativo", str(number), day[:4], 0, day) if day else None
