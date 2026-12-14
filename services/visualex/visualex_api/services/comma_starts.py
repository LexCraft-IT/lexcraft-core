"""Where each comma of a Normattiva article begins in its `article_text` (rifinitura R2, G-809).

The reader draws a comma's number in the margin. A law prints its numbers («1.», «1-bis.»); a code
does not, and its served text cannot tell a comma from an item of a list: Normattiva's HTML page
separates both by an empty line (art. 163 c.p.c.: «L'atto di citazione deve contenere:», then
«1° …» to «7) …», then the comma that follows the list). A number drawn from those blank lines
would be wrong after every list, and a wrong comma number ends up in a citation.

The act's Akoma Ntoso export keeps the difference. In a code's export an article is one block of
lines where an empty line separates two commi and a single line break separates the items of a
list; in a law's export each comma is a `<paragraph>`. `akn_parser` renders both as commi
separated by an empty line. This module

- reads from that rendering the opening of each comma (`comma_openings`), when the act's index is
  built (`akn_fetch`), and keeps only those openings, never the texts;
- finds each opening, in order, at the start of a line of the served `article_text`
  (`locate_commas`), and answers where it is. Any opening not found, or a line of the served text
  that prints a comma's number and was not found, and the article has no starts at all: the
  reader then draws only the numbers the act prints. A mistake says nothing, never a wrong number.

Nothing here changes `article_text` (root CLAUDE.md, rule 23): it is read, and offsets into it
are given, in UTF-16 units as the browser counts them and in the projection with every `\\n`
removed, with the characters found there.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Iterable, Optional

#: How many letters and digits of a comma's opening are kept and compared.
OPENING_CHARS = 48
#: An opening shorter than this is too common to be found safely («Abrogato»: 8).
_MIN_OPENING = 6
#: How many characters of the served text each start carries, for the reader to check.
_SHOWN = 24

_HEADER = re.compile(r"^###")
_BODY_HEADING = re.compile(r"^art\.?\s*\d", re.I)
_UPDATES = re.compile(r"^-{3,}|AGGIORNAMENTO")
#: A rubrica on a line of its own: «(Risolubilità …).», or rewritten by an amendment, whose markers
#: the export drops and leaves «(Amministrazione della società). .» (art. 2380-bis c.c.).
_RUBRICA = re.compile(r"^\([^\n]*\)[\s.]*$")
#: The same in the served text, the markers kept: «(( (Amministrazione della società).)).»
_SERVED_RUBRICA = re.compile(r"^\s*(?:\(\(\s+|\(\((?=\())?\((?!\()[^\n]*\)\.?\s*(?:\)\))?[\s.]*$")
#: A line that opens like the item of a list: «1°», «2-bis)», «a)», «- ».
_LIST_ITEM = re.compile(r"^[\s(]*(?:\d+\s*°|\d+(?:\s*-?\s*[a-z]+)?\)|[a-z]{1,2}(?:-?[a-z]+)?\)|[-–•]\s)", re.I)
#: The marks a served line may end with after its sentence: «(171) (173)», «((178))», «))».
_TRAILING_MARKS = re.compile(r"(?:\s*\(\(?\d+\)\)?|\s*\)\))+\s*$")
#: The note numbers an amendment leaves at a line's end, once the export drops their markers: «; 178».
_AKN_TRAILING_MARKS = re.compile(r"(?:\s+\(?\d{1,4}\)?)+\s*$")
#: A line that prints a comma's number: «2.», «2-bis.», «((2-bis.».
_PRINTED = re.compile(r"^[\s(]*(\d+(?:\s*-\s*[a-z]+)?)\.(?:\s|$)", re.I)


def _fold_char(ch: str) -> str:
    """A character as the comparison sees it: lower case, without its accent, letters and digits
    only ('' for anything else). The export writes «attivita'» where the page writes «attività»."""
    base = unicodedata.normalize("NFD", ch)
    out = "".join(c for c in base if not unicodedata.combining(c)).lower()
    return "".join(c for c in out if c.isalnum())


def fold(text: str) -> str:
    return "".join(_fold_char(ch) for ch in text)


def comma_openings(article_markdown: Optional[str]) -> Optional[list]:
    """The folded openings of an article's commi, from `akn_parser`'s rendering, or None.

    The rendering opens with a `###` heading; a code's body repeats «Art. N.» and the rubrica
    before its first comma, on lines of their own, with or without an empty line between them
    (the codice civile writes one, the c.p.c. does not), and a rubrica rewritten by an amendment
    may share the first comma's block (art. 2 c.c.): one heading and one rubrica are dropped,
    no more. The update notes («-----», «AGGIORNAMENTO (N)») close it.

    None when the export itself does not tell the items of a list from commi: a block that opens
    like an item («1°», «2-bis)», «a)»; art. 640 c.p.), or one that follows a block closed by «:»
    or «;», an introduction or an item, whatever its sign («a.», «1.»). A comma never follows them.
    """
    if not article_markdown:
        return None
    openings = []
    heading_dropped = rubrica_dropped = False
    previous_tail = ""
    for block in re.split(r"\n\s*\n", article_markdown):
        lines = [line.strip() for line in block.strip().split("\n") if line.strip()]
        if not lines or _HEADER.match(lines[0]):
            continue
        if not openings:
            if lines and not heading_dropped and not rubrica_dropped and _BODY_HEADING.match(lines[0]):
                lines.pop(0)
                heading_dropped = True
            if lines and not rubrica_dropped and _RUBRICA.match(lines[0]):
                lines.pop(0)
                rubrica_dropped = True
            if not lines:
                continue
        if _UPDATES.search(lines[0]):
            break
        if _LIST_ITEM.match(lines[0]) or previous_tail.endswith((":", ";")):
            return None
        openings.append(fold("\n".join(lines))[:OPENING_CHARS])
        previous_tail = _AKN_TRAILING_MARKS.sub("", lines[-1]).rstrip()
    return openings or None


def _utf16_offsets(text: str, starts: list) -> list:
    """`(utf16, projection)` for each of the ascending `starts` (code points), in one pass:
    UTF-16 units of `text` before it, and the same with every `\n` removed."""
    out = []
    astral = newlines = 0
    previous = 0
    for start in starts:
        for ch in text[previous:start]:
            if ch == "\n":
                newlines += 1
            elif ord(ch) > 0xFFFF:
                astral += 1
        previous = start
        out.append((start + astral, start + astral - newlines))
    return out


def locate_commas(article_text: Optional[str], openings: Optional[Iterable[str]]) -> Optional[list]:
    """`[{numero, inizio, inizio_proiezione, testo}]`, one per comma in order, or None.

    `inizio` counts UTF-16 units of `article_text`, `inizio_proiezione` the same in the
    projection with every `\\n` removed (rule 23), `testo` is the served text from there (up to
    24 characters, never past its line). `numero` is the number the line prints, or, when no comma
    of the article prints one, its position (1, 2, …); None for an unprinted comma among printed ones.
    """
    if not article_text or not openings:
        return None
    openings = list(openings)
    if any(len(o) < _MIN_OPENING for o in openings):
        return None

    # The folded text and, for each of its characters, where it is in the served text.
    folded_chars, where = [], []
    for i, ch in enumerate(article_text):
        f = _fold_char(ch)
        for c in f:
            folded_chars.append(c)
            where.append(i)
    folded = "".join(folded_chars)

    def at_line_start(i: int) -> bool:
        line_start = article_text.rfind("\n", 0, i) + 1
        return all(c.isspace() or c == "(" for c in article_text[line_start:i])

    # The served text's own heading («Art. 163.», the rubrica) is skipped: the first opening is
    # looked for after the first empty line.
    first_break = article_text.find("\n\n")
    cursor = 0
    if first_break > 0:
        cursor = next((k for k, pos in enumerate(where) if pos > first_break), len(where))
    starts = []
    for opening in openings:
        k = folded.find(opening, cursor)
        while k >= 0 and not at_line_start(where[k]):
            k = folded.find(opening, k + 1)
        if k < 0:
            return None
        line_start = article_text.rfind("\n", 0, where[k]) + 1
        start = line_start + (len(article_text[line_start:where[k]]) - len(article_text[line_start:where[k]].lstrip()))
        starts.append(start)
        cursor = k + len(opening)

    # Between the served heading's block and the first start only a rubrica may stand: a first comma
    # the export left out («((COMMA ABROGATO …))») would make the second the first.
    if first_break > 0:
        for line in article_text[first_break:starts[0]].split("\n"):
            if line.strip() and not _SERVED_RUBRICA.match(line):
                return None

    # Every line that prints a comma's number must be one of the starts: a comma the export
    # left out (an inserted «((2-bis. …))» outside its paragraphs) would shift every number after it.
    found = set(starts)
    offset = 0
    for line in article_text.split("\n"):
        if offset > (first_break if first_break > 0 else -1) and _PRINTED.match(line):
            lead = offset + (len(line) - len(line.lstrip()))
            if lead not in found:
                return None
        offset += len(line) + 1

    # A block of the served text that reads as a comma of its own (a capital after a sentence
    # closed by a full stop) and is not a start: the export has fewer commi than the text (the
    # Costituzione's export does not part them). Items of a list and the update notes aside.
    found_lines = set(starts)
    previous = None
    offset = 0
    for block in article_text.split("\n\n"):
        stripped = block.strip()
        lead = offset + (len(block) - len(block.lstrip()))
        offset += len(block) + 2
        if not stripped or lead < starts[0]:
            continue
        if _UPDATES.search(stripped.split("\n", 1)[0]):
            break
        body = stripped.lstrip("( ")
        if lead not in found_lines and previous is not None and body[:1].isupper() \
                and not _LIST_ITEM.match(stripped) and previous.endswith("."):
            return None
        tail = _TRAILING_MARKS.sub("", stripped)
        while tail.endswith("))"):
            tail = tail[:-2].rstrip()
        if tail:
            previous = tail

    # A start on a rubrica is a misalignment, never a comma. A start on a line wholly in brackets
    # after «((» is taken for one: a comma written so («(( (…) ))») loses its starts, never more.
    for start in starts:
        line_end = article_text.find("\n", start)
        if _SERVED_RUBRICA.match(article_text[start:line_end if line_end >= 0 else len(article_text)]):
            return None

    printed = []
    for start in starts:
        line_end = article_text.find("\n", start)
        line = article_text[start:line_end if line_end >= 0 else len(article_text)]
        m = _PRINTED.match(line)
        printed.append(re.sub(r"\s+", "", m.group(1)) if m else None)
    any_printed = any(printed)

    out = []
    offsets = _utf16_offsets(article_text, starts)
    for n, (start, num, (utf16, projected)) in enumerate(zip(starts, printed, offsets), 1):
        line_end = article_text.find("\n", start)
        shown = article_text[start:min(start + _SHOWN, line_end if line_end >= 0 else len(article_text))]
        out.append({
            "numero": num if any_printed else str(n),
            "inizio": utf16,
            "inizio_proiezione": projected,
            "testo": shown,
        })
    return out
