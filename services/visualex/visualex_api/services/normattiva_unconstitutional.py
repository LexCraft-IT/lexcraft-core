"""What the Corte costituzionale declared about an article, read from its update notes.

Normattiva keeps an article the Court struck down on its page as it was, «in vigore», and
records the judgment only in an «AGGIORNAMENTO (N)» note below the text (`normattiva_notes`).
Art. 559 c.p. (adultery) reads «Testo in vigore dall'11 dicembre 1969» although C. cost.
126/1968 and 147/1969 declared all four of its paragraphs unconstitutional: a reader who
does not open the notes takes a void rule for law in force (collaudo 13/12, F2).

This module reads those notes and says, next to the text, which judgments declared which
paragraphs unconstitutional, and whether that is the whole article. It reads the notes and
counts the article's paragraphs; it never changes `article_text` (root CLAUDE.md, rule 23).

The reading is built so that a mistake says less, never more: a false «void as a whole»
tells a lawyer that a rule in force is dead. Each «illegittimità costituzionale» in a note
counts when a «dichiarato» governs it with no negative outcome between them, and it is not
a «questione di illegittimità». What it struck is read from the words right after it, up to
the next provision named, the next declaration, the next «;» or negative outcome:

- the judgment is about this article (`diretta`) only when those words name «il presente
  articolo», or «l'art. N» with no act after it but this one (the same code; the same kind,
  number and year): any other act named, or none recognised, is `diretta: false`;
- it struck the whole of what it names only when nothing follows the name but a closed list
  of neutral words («in via consequenziale», «per contrasto con l'art. 3 Cost.»): any other
  word («nella parte in cui», «laddove», «nel testo originario», a letter) makes it a part.

The article is void as a whole when a direct, whole declaration names no paragraph, or when
the paragraphs struck whole are exactly the paragraphs counted in the text (two or more, the
lines numbered 1 to N when they are numbered). A note that cannot be read is left out.
"""
from __future__ import annotations

import re
from typing import Iterable, List, Optional, TypedDict

from ..tools.article_suffixes import ARTICLE_NUMBER_SOURCE, ARTICLE_SUFFIX_ALTERNATION, other_ordinal_spelling
from .akn_parser import comparable_article_key

_NOTE_MAX = 4000  # a note longer than this is read up to here: every pattern stays cheap
_STRUCK = re.compile(r"\billegittimit[àa]\s+costituzionale\b|\bcostituzionalmente\s+illegittim[oaie]\b", re.I)
_VERB = re.compile(r"\bdichiarat[oaei]\b|\bdichiarando\b", re.I)
_QUESTION_BEFORE = re.compile(r"\bquestion[ei]\s+(?:di\s+)?$", re.I)
_NEGATIVE = re.compile(r"\bnon\s+fondat[aei]\b|\binammissibil|\bmanifestamente\b|\binfondat", re.I)
# Where the words about what was struck end.
_OBJECT_END = re.compile(
    r";|\bdichiarat[oaei]\b|\bdichiarando\b|\bnon\s+fondat|\binammissibil"
    r"|\billegittimit[àa]\s+costituzionale\b|\bcostituzionalmente\s+illegittim", re.I)
_OBJECT_MAX = 300
_LOOK_BACK = 400

# «con sentenza 16 - 19 dicembre 1968, n. 126», «con sentenza n. 147 del 1969»,
# «sentenza 3 dicembre 1969, n. 147». The year is the last one written before the number,
# or the one after «del».
_JUDGMENT = re.compile(
    r"\b(sentenza|ordinanza)\b(?P<dates>[^;]{0,80}?)\bn\.\s*(?P<num>\d{1,4})(?:\s*(?:del|/)\s*(?P<year>\d{4}))?",
    re.I)
_YEAR = re.compile(r"\b(1[89]\d\d|20\d\d)\b")

_ORDINALS = {
    "primo": 1, "secondo": 2, "terzo": 3, "quarto": 4, "quinto": 5, "sesto": 6,
    "settimo": 7, "ottavo": 8, "nono": 9, "decimo": 10, "undicesimo": 11, "dodicesimo": 12,
}
_ORDINAL = "|".join(_ORDINALS)
# «1-bis» is not paragraph 1: a number with a suffix is not read («2 quinquies», «2 terdecies» too: the shared table).
_NUM = rf"(?:\d{{1,2}}(?![\d-]|\s*(?:{ARTICLE_SUFFIX_ALTERNATION})\b)|{_ORDINAL})"
# Bounded lists: linear on any note.
_LIST = rf"{_NUM}(?:\s*(?:,|e)\s*(?:(?:del|dei|il|i)\s+)?{_NUM}){{0,12}}"
# «del primo e del secondo comma», «dei commi 2 e 3», «comma terzo», «secondo comma».
_PARAGRAPHS = rf"(?:(?:(?:del|dei|il|i)\s+)?(?P<before>{_LIST})\s+comm[ai]|comm[ai]\s+(?P<after>{_LIST})\b)"
# The article is read with the shared pattern: past «decies» («669-terdecies» c.p.c. read as «669» named another
# article) and past the dot («648-ter.1» read as «648-ter»).
_PREP = r"(?:(?:del|dei|degli|della|dello|dell['’]|il|lo|la|i|gli|l['’])\s*)?"
_LEAD = rf"^\s*,?\s*(?:(?:in\s+via\s+consequenziale|tra\s+l['’]altro|altres[iì]|anche)\s*,?\s*)?{_PREP}"
_THIS_ARTICLE = re.compile(
    _LEAD + rf"(?:{_PARAGRAPHS}\s+{_PREP})?(?:del(?:lo)?\s+)?presente\s+articolo\b", re.I)
_NAMED_ARTICLE = re.compile(
    _LEAD + rf"(?:{_PARAGRAPHS}\s+{_PREP})?art(?:icolo|\.)\s*(?P<num>{ARTICLE_NUMBER_SOURCE})\b", re.I)
_TAIL_PARAGRAPHS = re.compile(rf"^\s*,?\s*{_PREP}{_PARAGRAPHS}", re.I)
_PARAGRAPH_WORD = re.compile(r"\bcomm[ai]\b", re.I)
_ONE = re.compile(rf"\d{{1,2}}|{_ORDINAL}", re.I)

# Any name of an act: when one follows «art. N» and it is not the act read, the article is another's.
_ACT_NAME = re.compile(
    r"\b(?:legge|leggi|l\.|decreto|decreti|d\.\s*l(?:gs)?\b\.?|dlgs|d\.\s*p\.\s*r|dpr|r\.\s*d\.|regio|codice|c\.\s*c\.|"
    r"c\.\s*p\.|c\.\s*p\.\s*[cp]\.|direttiva|regolamento|statuto|testo\s+unico|t\.\s*u\.|l\.\s*r\.|trattato|"
    r"convenzione|costituzione|cost\.)", re.I)
# The words that may follow what was struck and still leave it struck whole.
_NEUTRAL = re.compile(
    r",?\s*(?:in\s+via\s+consequenziale"
    # «e, ai sensi dell'art. 27 della legge 11 marzo 1953, n. 87, la [illegittimità …]»: the next declaration's lead
    r"|e\s*,?\s*ai\s+sensi\s+dell['’]\s*art(?:icolo|\.)\s*27\s+della\s+(?:legge|l\.)\s*(?:11\s+marzo\s+1953\s*,?\s*)?"
    r"n\.\s*87(?:\s+del\s+1953)?\s*,?\s*(?:la|l['’])?\s*$"
    r"|(?:per\s+contrasto\s+con|in\s+riferimento\s+a)\s*(?:gli|l['’]|agli|all['’])?\s*artt?\.\s*[\d\s,e-]{1,40}"
    r"(?:della\s+)?Cost(?:ituzione)?\.?)",
    re.I)
# Where the words about one provision end: «… del Codice penale e, ai sensi dell'art. 27 …».
_CLAUSE_END = re.compile(
    r",?\s+e\s*,?\s+(?:ai\s+sensi|in\s+via|la\s|l['’]|dell|del\s|dei\s|degli\s)|\bai\s+sensi\b|\bnonch[ée]\b", re.I)
_CLAUSE_MAX = 200

# How a note spells the act being read.
_KIND_WORDS = {
    "legge": r"(?:legge(?!\s+(?:regional|provincial))|l\.(?!\s*r\.))",
    "decreto legislativo": r"(?:decreto\s+legislativo|d\.\s*lgs\.?|dlgs)",
    "decreto legge": r"(?:decreto[\s-]+legge|d\.\s*l\.)",
    "decreto del presidente della repubblica": r"(?:decreto\s+del\s+presidente\s+della\s+repubblica|d\.\s*p\.\s*r\.?|dpr)",
    "regio decreto": r"(?:regio\s+decreto|r\.\s*d\.)",
}
_CODES = {
    "codice penale": r"(?:codice\s+penale(?!\s+militare)|c\.\s*p\.(?!\s*[cp]\.|\s*m\.))",
    "codice civile": r"(?:codice\s+civile|c\.\s*c\.)",
    "codice di procedura civile": r"(?:codice\s+di\s+procedura\s+civile|c\.\s*p\.\s*c\.)",
    "codice di procedura penale": r"(?:codice\s+di\s+procedura\s+penale|c\.\s*p\.\s*p\.)",
}
_ADJECTIVE = r"(?:(?:citat|predett|suddett|medesim|richiamat)[oa]\s+)?"

# Where the codes' format starts the notes inside `article_text`.
_NOTES_START = re.compile(r"\n\s*-{6,}\s*\n|\n\s*AGGIORNAMENTO\s*\(", re.I)
_HEADING_LINE = re.compile(r"^\s*art(?:icolo|\.)\s*\d", re.I)
_RUBRIC_LINE = re.compile(r"^\s*\(.*\)\s*$", re.S)
_NUMBERED_LINE = re.compile(r"^\s*(\d{1,3})\s*[.)]")
# A paragraph number inside a line («… Uno. 2. Due.»): the lines are not the paragraphs.
_NUMBER_INSIDE = re.compile(r"[.;:]\s+\d{1,3}(?:-\w+)?\s*[.)]\s+\S")


class Declaration(TypedDict):
    """One judgment that declared (part of) the article, or a text bearing on it, unconstitutional."""

    nota: str                    # the note's number, «42»
    tipo: str                    # «sentenza» or «ordinanza»
    numero: Optional[str]        # «126», None when the note does not say
    anno: Optional[str]          # «1968», None when the note does not say
    commi: Optional[List[int]]   # the paragraphs of this article it names, None when it names none
    parziale: bool               # words, not paragraphs; or another text than this article's
    diretta: bool                # the judgment names this article; False: another provision bearing on it


class Unconstitutionality(TypedDict):
    """`illegittimita_costituzionale` on the wire."""

    intero: bool                 # every paragraph of the article is void
    pronunce: List[Declaration]


class _Read(TypedDict):
    direct: bool
    paragraphs: List[int]
    partial: bool


def _numbers(match: Optional[re.Match[str]]) -> List[int]:
    if match is None:
        return []
    group = match.group("before") or match.group("after") or ""
    return [int(one) if one.isdigit() else _ORDINALS[one.lower()] for one in _ONE.findall(group)]


def _judgment(text: str) -> tuple[str, Optional[str], Optional[str]]:
    match = _JUDGMENT.search(text)
    if match is None:
        return "sentenza", None, None
    year = match.group("year")
    if year is None:
        years = _YEAR.findall(match.group("dates"))
        year = years[-1] if years else None
    return match.group(1).lower(), match.group("num"), year


def _object_of(text: str, struck: re.Match[str]) -> Optional[str]:
    """The words about what one declaration struck, or None when no positive «dichiarato» governs it."""
    before = text[max(0, struck.start() - _LOOK_BACK):struck.start()]
    if _QUESTION_BEFORE.search(before[-40:]):
        return None
    verbs = list(_VERB.finditer(before))
    if not verbs or _NEGATIVE.search(before[verbs[-1].end():]):
        return None
    rest = text[struck.end():struck.end() + _OBJECT_MAX]
    end = _OBJECT_END.search(rest)
    return rest[:end.start()] if end else rest


def _clause(after: str) -> str:
    """The words that still qualify what was just named: up to the next provision."""
    end = _CLAUSE_END.search(after[:_CLAUSE_MAX])
    return after[:end.start()] if end else after[:_CLAUSE_MAX]


def _bare(rest: str) -> bool:
    """Whether nothing but neutral words follows what was named."""
    return not _NEUTRAL.sub("", rest).strip(" ,.:\t\n")


def _strip_own_act(rest: str, code: Optional[str], act: Optional[tuple[str, str, str]]) -> Optional[str]:
    """`rest` without the name of the act being read that opens it; None when another act is named."""
    if not _ACT_NAME.search(rest):
        return rest
    if code is not None:
        spelled = _CODES.get(" ".join(code.lower().split()))
        own = re.match(rf"^\s*,?\s*(?:del|dello)?\s*{_ADJECTIVE}{spelled}", rest, re.I) if spelled else None
        if own is not None and not _ACT_NAME.search(rest[own.end():]):
            return rest[own.end():]
        return None
    if act is None:
        return None
    number, year, kind = act
    words = _KIND_WORDS.get(" ".join(kind.lower().replace(".", " ").split()))
    if words is None:
        return None
    own = re.match(
        rf"^\s*,?\s*(?:del|della|dello|dell['’])?\s*{_ADJECTIVE}{words}(?P<between>[^;()]{{0,40}}?)\bn\.\s*0*"
        rf"{re.escape(number.lstrip('0'))}\b(?:\s*(?:del|/)\s*(?P<year>\d{{4}}))?",
        rest, re.I)
    if own is None:
        return None
    if re.search(r"regional|provincial", own.group("between"), re.I):
        return None
    named_year = own.group("year") or next(iter(_YEAR.findall(own.group("between"))), None)
    if named_year != year:
        return None
    tail = rest[own.end():]
    # The act's title in brackets, «(Disposizioni in materia di …)», is still its name.
    title = re.match(r"^\s*\([^()]{0,400}\)", tail)
    tail = tail[title.end():] if title else tail
    return None if _ACT_NAME.search(tail) else tail


def _same_article(named: str, article: str) -> bool:
    """The article a note names is the one read: «391-novies» and «391-nonies» are one article, spelled two ways."""
    a, b = comparable_article_key(named), comparable_article_key(article)
    return a == b or other_ordinal_spelling(a) == b


def _read_object(words: str, article: Optional[str], code: Optional[str],
                 act: Optional[tuple[str, str, str]]) -> _Read:
    indirect: _Read = {"direct": False, "paragraphs": [], "partial": True}
    this = _THIS_ARTICLE.match(words)
    named = None if this else _NAMED_ARTICLE.match(words)
    if this is not None:
        start, paragraphs = this.end(), _numbers(this)
    elif named is not None and article and _same_article(named.group("num"), article):
        start, paragraphs = named.end(), _numbers(named)
    else:
        # «dell'ultimo comma del presente articolo», «del comma 1-bis del presente articolo»: this
        # article, in words not read, when no act is named: a part of it.
        clause = _clause(words)
        if (named is None and re.search(r"\bpresente\s+articolo\b", clause, re.I)
                and not _ACT_NAME.search(clause)):
            return {"direct": True, "paragraphs": [], "partial": True}
        return indirect
    rest = _clause(words[start:])
    # Paragraphs named after the article: «del presente articolo, primo comma», «dell'art. 5, comma 2».
    listed = _TAIL_PARAGRAPHS.match(rest)
    if listed is not None:
        if paragraphs:
            return {"direct": True, "paragraphs": paragraphs, "partial": True}
        paragraphs, rest = _numbers(listed), rest[listed.end():]
    own = _strip_own_act(_NEUTRAL.sub("", rest), code, act)
    if own is None:
        if this is not None:  # «del presente articolo» and another act: this article, in a part or a text
            return {"direct": True, "paragraphs": paragraphs, "partial": True}
        return indirect
    unread = not paragraphs and bool(_PARAGRAPH_WORD.search(words[:start] + rest))
    # Whole only when the whole object says nothing more: a restriction written after the next provision
    # named («… del presente articolo e dell'art. 7, nella parte in cui non prevedono …») binds this one too.
    after = words[start:]
    if listed is not None:
        after = after[listed.end():]
    after = _NEUTRAL.sub("", after)
    if _ACT_NAME.search(after):
        stripped = _strip_own_act(after, code, act)
        everything_bare = stripped is not None and _bare(stripped)
    else:
        everything_bare = _bare(after)
    return {"direct": True, "paragraphs": paragraphs, "partial": unread or not _bare(own) or not everything_bare}


def paragraph_count(article_text: str) -> int:
    """The paragraphs of an article as its text lays them out: one per non-empty line,
    without the heading «Art. N», the rubric «(…)» and the notes. 0 when unsure: numbered lines
    that are not 1 to N, or a paragraph number inside a line."""
    if not isinstance(article_text, str) or not article_text.strip():
        return 0
    notes = _NOTES_START.search(article_text)
    body = article_text[:notes.start()] if notes else article_text
    lines = [line for line in body.split("\n") if line.strip()]
    if lines and _HEADING_LINE.match(lines[0]):
        lines = lines[1:]
    if lines and _RUBRIC_LINE.match(lines[0]):
        lines = lines[1:]
    if any(_NUMBER_INSIDE.search(line) for line in lines):
        return 0
    numbers = [_NUMBERED_LINE.match(line) for line in lines]
    if any(numbers):
        if not all(numbers) or [int(m.group(1)) for m in numbers] != list(range(1, len(lines) + 1)):
            return 0
    return len(lines)


def read_unconstitutionality(
    notes: Optional[Iterable[dict]], article: Optional[str], article_text: str, *,
    code: Optional[str] = None, act: Optional[tuple[str, str, str]] = None,
) -> Optional[Unconstitutionality]:
    """What the update notes declare about this article, or None when they declare nothing.

    `code`: the code the article belongs to («codice penale»), so «dell'art. N del codice
    penale» names it. `act`: the (number, year, kind) of the act being read, so «dell'art. 3 del
    decreto legislativo … n. 23» of 2015 names it."""
    if not notes:
        return None
    declarations: List[Declaration] = []
    whole = False
    for note in notes:
        if not isinstance(note, dict) or not note.get("corte_costituzionale"):
            continue
        text = (note.get("testo") or "")[:_NOTE_MAX]
        reads = []
        for struck in _STRUCK.finditer(text):
            words = _object_of(text, struck)
            if words is not None:
                reads.append(_read_object(words, article, code, act))
        if not reads:
            continue
        direct = [r for r in reads if r["direct"]]
        kind, number, year = _judgment(text)
        paragraphs = sorted({n for r in direct for n in r["paragraphs"]})
        declarations.append({
            "nota": str(note.get("numero") or ""),
            "tipo": kind,
            "numero": number,
            "anno": year,
            "commi": paragraphs or None,
            "parziale": not direct or any(r["partial"] for r in direct),
            "diretta": bool(direct),
        })
        if any(not r["paragraphs"] and not r["partial"] for r in direct):
            whole = True
    if not declarations:
        return None
    if not whole:
        count = paragraph_count(article_text)
        covered = {n for d in declarations if d["diretta"] and not d["parziale"] for n in (d["commi"] or [])}
        whole = count >= 2 and covered == set(range(1, count + 1))
    return {"intero": whole, "pronunce": declarations}
