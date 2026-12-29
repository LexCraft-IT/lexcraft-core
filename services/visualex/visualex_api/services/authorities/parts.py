"""The parts of a Garante page, as ranges beside its text (design 2026-12-28-marks-on-every-act §6).

A guideline often follows, in the same page, the measure that adopts it; a page may end with its
English translation. The parts say where each begins; they never cut nor change the text, so
correcting a rule here moves no mark. Read from the page's own forms, on sixteen real pages:

- the measure ends with its signatures: «Roma, <day>», «IL PRESIDENTE», «IL RELATORE», «IL
  SEGRETARIO GENERALE»;
- the annex begins right after them, a line of underscores aside, when what follows opens as one
  («Linee guida …», «Allegato 1», «All: n. 1»). Notes («NOTE», «(1) …») and a bare list of the
  files attached («ALLEGATI») are the measure's own;
- the translation is what follows the last line of underscores before the Garante's heading is
  written again, when the page then ends with «THE PRESIDENT».

A page with none of this has one part, and none is told.
"""
from __future__ import annotations

import re

from .html_text import projection

_GARANTE_HEADING = re.compile(r"(?:IL\s+)?GARANTE\s+PER\s+LA\s+PROTEZIONE\s+DEI\s+DATI\s+PERSONALI", re.IGNORECASE)
_PLACE_AND_DAY = re.compile(r"(?:In\s+)?Roma,\s[^\n]{4,30}\d{4}", re.IGNORECASE)
_SIGNATURE = re.compile(r"IL\s+(?:PRESIDENTE|RELATORE|SEGRETARIO\s+GENERALE)\b")
_ENGLISH_SIGNATURE = re.compile(r"THE\s+PRESIDENT\b")
_RULE = re.compile(r"[_\-–—\s]{3,}")
_ANNEX = re.compile(r"[\"“«']?\s*linee\s+guida\b|all(?:egato)?\s*+[.:]?\s*+(?:n\s*+[.°]?\s*+)?\d{1,2}$", re.IGNORECASE)
#: how many blocks after the signatures may open the annex, rules aside: its title may follow a line of its own
_ANNEX_WITHIN = 2
_HEADING_WITHIN = 4


def _after_signatures(parts: list[str]) -> int | None:
    """The index of the first block after the measure's signatures, or None when it has none."""
    for index, block in enumerate(parts):
        if not _PLACE_AND_DAY.fullmatch(block):
            continue
        end = index + 1
        while end < len(parts) and _SIGNATURE.match(parts[end]):
            end += 1
        if end > index + 1:
            return end
    return None


def _past_rules(parts: list[str], index: int) -> int:
    while index < len(parts) and _RULE.fullmatch(parts[index]):
        index += 1
    return index


def _annex(parts: list[str], signed: int) -> int | None:
    start = _past_rules(parts, signed)
    return start if any(_ANNEX.match(block) for block in parts[start:start + _ANNEX_WITHIN]) else None


def _translation(parts: list[str], signed: int) -> int | None:
    english = next((i for i in range(signed, len(parts)) if _ENGLISH_SIGNATURE.match(parts[i])), None)
    if english is None:
        return None
    heading = next((i for i in range(signed, english) if _GARANTE_HEADING.fullmatch(parts[i])), None)
    if heading is None:
        return None
    rule = next((i for i in range(heading - 1, max(signed, heading - _HEADING_WITHIN) - 1, -1) if _RULE.fullmatch(parts[i])), None)
    return heading if rule is None else rule + 1


def _units(text: str) -> int:
    """UTF-16 units, which the web's offsets count."""
    return len(text.encode("utf-16-le")) // 2


def text_parts(parts: list[str]) -> list[dict[str, int | str]]:
    """The parts of a text's blocks, each with where it begins and ends in the projection; empty when it is one."""
    signed = _after_signatures(parts)
    if signed is None:
        return []
    starts = [("atto", 0)]
    annex, translation = _annex(parts, signed), _translation(parts, signed)
    if annex is not None and (translation is None or annex < translation):
        starts.append(("allegato", annex))
    if translation is not None:
        starts.append(("traduzione", translation))
    if len(starts) == 1:
        return []
    ends = [index for _, index in starts[1:]] + [len(parts)]
    # each block is stripped at its edges, so a prefix's projection is its blocks' one after another
    at = [0]
    for block in parts:
        at.append(at[-1] + _units(projection(block)))
    return [{"parte": name, "da": at[start], "a": at[end]} for (name, start), end in zip(starts, ends)]
