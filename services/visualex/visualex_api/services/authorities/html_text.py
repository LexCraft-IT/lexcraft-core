"""The text of a document element, as the authorities' readers serve it (design 2026-12-12 §4).

Text contract (root rule 23): the element's text in reading order, as blocks. A block is a run of
text between two block-level boundaries (a paragraph, a list item, a table cell, a heading); inside
it a `<br>` is a line end. In each line a run of ASCII whitespace of the markup is one space, the
line is stripped at its edges (`str.strip`: the non-breaking spaces at an edge go too), and a line
or a block left empty is dropped. Nothing else changes: every other character is the source's, the
non-breaking spaces inside a line included. Scripts, styles, comments and images give no text.

A mark is anchored on the projection, which removes every `\\n`: where a line or a block ends moves
no anchor, the characters do. `tests/test_measures_text_frozen.py` holds the projections.
"""
from __future__ import annotations

import re

from bs4 import NavigableString, Tag
from bs4.element import PreformattedString

_WS = re.compile(r"[ \t\r\n\f\v]+")
_BLOCK = frozenset((
    "address", "article", "aside", "blockquote", "caption", "center", "dd", "details", "div", "dl", "dt",
    "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header",
    "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot",
    "th", "thead", "tr", "ul",
))
_SILENT = frozenset(("script", "style", "noscript", "template", "head", "title", "svg", "iframe", "object"))
_LINE, _BREAK = object(), object()


def _tokens(node: Tag, out: list) -> None:
    for child in node.children:
        if isinstance(child, PreformattedString):
            continue  # a comment, a CDATA section, a declaration
        if isinstance(child, NavigableString):
            out.append(str(child))
        elif isinstance(child, Tag):
            name = child.name.lower()
            if name in _SILENT:
                continue
            if name == "br":
                out.append(_LINE)
            elif name in _BLOCK:
                out.append(_BREAK)
                _tokens(child, out)
                out.append(_BREAK)
            else:
                _tokens(child, out)


def blocks(element: Tag) -> list[str]:
    """The blocks of text of `element`, in reading order (the contract above)."""
    tokens: list = []
    _tokens(element, tokens)
    result: list[str] = []
    lines: list[str] = []
    line: list[str] = []

    def end_line() -> None:
        text = _WS.sub(" ", "".join(line)).strip()
        line.clear()
        if text:
            lines.append(text)

    def end_block() -> None:
        end_line()
        if lines:
            result.append("\n".join(lines))
            lines.clear()

    for token in tokens:
        if token is _BREAK:
            end_block()
        elif token is _LINE:
            end_line()
        else:
            line.append(token)
    end_block()
    return result


def join(parts: list[str]) -> str:
    return "\n\n".join(parts)


def projection(testo: str) -> str:
    """What a mark is anchored on: the text stripped of ASCII whitespace at its edges, every `\\n`
    removed (the decisions' projection, and the web's)."""
    return testo.strip(" \t\n\r\f\v").replace("\n", "")
