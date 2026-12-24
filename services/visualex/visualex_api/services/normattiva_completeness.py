"""Does the served text hold everything the page prints as the article?

`article_text` comes from an extractor that reads the blocks it knows. Text in another block, or
text `html.parser` moves out of the body while it repairs broken markup, was lost with no sign
(December 2026): art. 533 c.p.p. came without its first comma (it is in
`article-pre-comma-text-akn`), art. 420 c.p.p. as its rubrica alone (Normattiva opens a link
before a `<div>` and closes it inside, and the repair ends the whole body there).

This module reads the page a second time, with a reader that knows no layout: it walks the raw
tags of `div.bodyTesto`, balancing the block tags among themselves (a misplaced `</a>` moves
nothing), and looks for each run of text, in order, in the served text. What is not there is
missing. It never writes `article_text` (root CLAUDE.md, rule 23) and makes no request.

Left out on purpose, because they are not the article: the act's preamble and enacting formula,
the closing formula and signatures, Normattiva's editorial notes (`note-akn`) and the update
notes, which have a field of their own (`normattiva_notes`).
"""
from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import List, Literal, Optional, Tuple

#: What an article's text can lack: some of its words, or its rubrica alone.
Missing = Literal["testo", "rubrica"]

_BODY = re.compile(r"""<div\b[^<>]*\bclass\s*=\s*["'][^"'<>]*\bbodyTesto\b""", re.I)
#: The page's own «articolo precedente / successivo» bar, which follows the body. Where the page has it,
#: the article ends there and not at the body's last `</div>`: broken markup closes the body too late
#: (c.p. artt. 519-555) or could close it too early.
_AFTER_BODY = re.compile(r"""<div\b[^<>]*\bclass\s*=\s*["'][^"'<>]*\bjustify-content-between\b""", re.I)
_NOT_THE_ARTICLE = re.compile(r"preamble|formula|conclusion|signature|note-akn|aggiornamento")
_PRE_COMMA = "article-pre-comma-text-akn"
_HEADING = "article-heading-akn"
#: The date and place that close an act, printed in no block of their own.
_CLOSING = re.compile(r"\s*(?:(?:Dato|Data)\s+a\s[^\d]{1,60}|Roma,\s*(?:addì\s*)?)\d{1,2}\s*[°º]?\s+[a-z]+\s+\d{4}", re.I)
#: A comma's printed number, which opens a line: «1. », «(( 1-bis. », «[1.», «1.((COMMA ABROGATO …))». Inside a
#: line it is a citation («articoli 270-bis.1 e 416-bis.» and the link «1» after it), and so is a number that closes a
#: bracket at its start («…, n. 64, art.», then «25)»: art. 100 d.P.R. 380/2001); «((1.))» is an amended number.
_COMMA_NUMBER = re.compile(r"^[ (\[]*\d{1,4}(?: ?-? ?(?:bis|ter|quater|[a-z]+ies))?\.(?!\)(?!\)))", re.I | re.M)
_BLOCKS = frozenset({"div", "span", "h1", "h2", "h3", "p", "pre", "table"})


#: The tags `untangle_links` weighs: the links, and the blocks a link must not cut across.
_LINK_OR_BLOCK = re.compile(r"<(/?)(a|div|span|h[1-6]|p)\b[^<>]*>", re.I)


def _letters(text: str) -> str:
    return "".join(ch for ch in text if ch.isalnum()).lower()


class _BodyText(HTMLParser):
    """The runs of text of `div.bodyTesto`, each with the classes of the blocks around it."""

    def __init__(self, to_the_end: bool = False) -> None:
        """`to_the_end`: what is fed ends where the article does, so an early `</div>` closes nothing."""
        super().__init__(convert_charrefs=True)
        self._to_the_end = to_the_end
        self.runs: List[Tuple[str, str]] = []
        self._open: List[Tuple[str, str]] = []
        self._closed = False

    def handle_starttag(self, tag, attrs):
        if self._closed:
            return
        if tag in _BLOCKS:
            self._open.append((tag, dict(attrs).get("class") or ""))
        elif tag == "br":
            self.runs.append((self._classes(), "\n"))

    def handle_endtag(self, tag):
        if self._closed or tag not in _BLOCKS:
            return
        for at in range(len(self._open) - 1, -1, -1):
            if self._open[at][0] == tag:
                del self._open[at:]
                break
            if self._open[at][0] == "div":
                break  # an inline block never closes the division it is in
        self._closed = not self._open and not self._to_the_end

    def handle_data(self, data):
        if not self._closed:
            self.runs.append((self._classes(), " ".join(f"|{data}|".split())[1:-1]))

    def _classes(self) -> str:
        return " ".join(name for _, name in self._open)


def _article_runs(page: str) -> List[Tuple[str, str]]:
    body = _BODY.search(page)
    if body is None:
        return []
    after = _AFTER_BODY.search(page, body.end())
    reader = _BodyText(to_the_end=after is not None)
    reader.feed(page[body.start():after.start() if after else len(page)])
    reader.close()
    runs = []
    closing = False
    for classes, text in reader.runs:
        if _NOT_THE_ARTICLE.search(classes):
            continue
        if classes.strip() in ("", "bodyTesto"):
            # The act's date and what is signed under it, when no block of their own holds them.
            closing = closing or _CLOSING.match(text) is not None
            if closing:
                continue
        runs.append((classes, text))
    return runs


def opens_a_comma(text: str) -> bool:
    """Whether a line of the block before the commi opens with a comma's printed number: a comma, not the rubrica."""
    return _COMMA_NUMBER.search(text) is not None


def missing_text(page: str, served: str) -> Optional[Missing]:
    """What `served`, the text extracted from `page`, lacks of the article the page prints:
    "testo" (a comma, or any of its words), "rubrica" (the rubrica only), or None when it is
    whole. A page with no body answers None: nothing can be said of it."""
    text = _letters(served)
    runs = _article_runs(page)
    before = "".join(run for classes, run in runs if _PRE_COMMA in classes)
    # With a rubrica of its own in the heading, what stands before the commi is the article's text.
    headed = any(_letters(run) for classes, run in runs if _HEADING in classes)
    rubrica_only = False
    at = 0
    for classes, run in runs:
        letters = _letters(run)
        if _PRE_COMMA in classes:
            # Looked for in its own place alone: the first comma often repeats the rubrica's words
            # («(Contributo unificato)», art. 9 d.P.R. 115/2002), and would be taken for it.
            if text.startswith(letters, at):
                at += len(letters)
            elif not letters.isdigit():  # a number alone is a note's mark («((275))», art. 242 c.p.p.), not words
                if headed or opens_a_comma(before):
                    return "testo"
                rubrica_only = True
            continue
        found = text.find(letters, at)
        if found < 0:
            return "testo"
        at = found + len(letters)
    return "rubrica" if rubrica_only else None


def untangle_links(page: str) -> str:
    """The page without the links that open outside a block and close inside it, or the reverse.

    `<a><h2>Art. 420</h2><div>(Costituzione</a> delle parti)</div>`: at that `</a>`, `html.parser`
    closes the `<div>` too, the `</div>` that follows then closes the body, and the commi are left
    out of it. Only the two tags of such a link go; the words, and every other tag, stay.
    """
    body = _BODY.search(page)
    if body is None:
        return page
    drop: List[Tuple[int, int]] = []
    links: List[Tuple[int, int, int]] = []  # start, end, how many blocks were open
    depth = 0
    for tag in _LINK_OR_BLOCK.finditer(page, body.start()):
        closing, name = tag.group(1), tag.group(2).lower()
        if name != "a":
            depth += -1 if closing else 1
        elif not closing:
            links.append((tag.start(), tag.end(), depth))
        elif links:
            start, end, before = links.pop()
            if depth != before:
                drop += [(start, end), (tag.start(), tag.end())]
    kept, at = [], 0
    for start, end in sorted(drop):
        kept.append(page[at:start])
        at = end
    return "".join(kept) + page[at:]
