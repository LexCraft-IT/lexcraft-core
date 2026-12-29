"""The parse of an article's page without the act's index that stands before the article (G-894).

A page of a code is up to 2.6 MB, nearly all of it the index of the act; the article's own box,
`div.bodyTesto`, is some tens of KB near the end. Parsing the page took about 0.2 s of processor,
parsing it from the box on takes a few ms. `article_soup` gives the tree of the page from the box
to the end, only when that tree's box is the one the whole page would give, to the character (root
CLAUDE.md, rule 23). On any doubt it answers None, and the caller parses the whole page as before.

What comes before the box can change what is read from it in five ways, and each one is excluded,
not assumed:

1. The box's opening is not a tag there: it sits in a comment, a script, an attribute. `_HEAD` must
   match everything before it, piece by piece, in a strict grammar whose pieces every supported
   `html.parser` reads alike; markup outside the grammar is a doubt.
2. An earlier box is the first one: two openings on the page, or a class before it that `_BODY` could
   misread, are a doubt. So is an opening that is not the box BeautifulSoup finds («bodytesto»).
3. The box is inside an element that changes its strings (`pre` keeps blanks, `template` hides
   text). `_HEAD` has none of them.
4. A closing tag in the box closes an element opened before it, and the box with it. `_BoxSoup`
   sees a closing tag that nothing in the box opened, and that is a doubt (art. 524 c.p.).
5. The extractor looks above the box: `_estrai_testo_allegato` leaves out a block that is inside an
   `ins-akn`, wherever that is. The word before the box is a doubt. An extractor that comes to ask
   for anything else above the box needs its own line here.

What follows the box is kept: where broken markup closes the box late, the page after it matters.
"""
from __future__ import annotations

import re
from typing import Optional

import structlog
from bs4 import BeautifulSoup

from ..tools.selectors import NormattivaSelectors
from .normattiva_completeness import _BODY

log = structlog.get_logger()

#: Fewer characters than this before the box (a fragment, a part's page) are not worth a second way.
MIN_HEAD = 10_000

_WS = r"[\t\n\r\f ]"
_NAME = r"[a-z][a-z0-9:-]*+"
_IS = rf"{_WS}*+={_WS}*+"
# A class with a character reference, or with the other quote in it, could be an earlier box `_BODY` does not
# see: outside the grammar.
_ATTRIBUTES = rf"""(?:{_WS}++(?:
      class{_IS}(?:"[^"'<>&]*+"|'[^"'<>&]*+')
    | (?!class[^a-z0-9_:.@-])[a-z_:@][a-z0-9_:.@-]*+(?:{_IS}(?:"[^"<>]*+"|'[^'<>]*+'))?+
    ))*+{_WS}*+"""
# A broken numeric reference («&#», «&#12a») makes `html.parser` stop and start again, and at the second one
# take the rest of the page as text: one before the box changes how the box is read.
_TEXT = r"(?:[^<&]++|&(?!\#)|&\#(?:[0-9]++|x[0-9a-f]++)(?![0-9a-f]))"
# Python refuses to read a number of thousands of digits, and the whole page is then an error.
_LONG_REFERENCE = re.compile(r"&#[0-9]{9}")
# Every repetition is possessive: the match is linear on any page, and stops at the first doubt.
_HEAD = re.compile(
    rf"""(?:
      {_TEXT}
    | </{_NAME}{_WS}*+>
    | <(?!(?:script|style|title|textarea|pre|xmp|iframe|noembed|noframes|noscript|plaintext|template|rt|rp)\b)
      {_NAME}{_ATTRIBUTES}/?+>
    | <!--(?!-?>)(?:[^-]++|-(?!-[^\w<>-]*+>))*+-->
    | <(?P<raw>script|style){_ATTRIBUTES}>(?:[^<]++|<(?!/|!--))*+</(?P=raw)>
    | <title{_ATTRIBUTES}>{_TEXT}*+</title>
    | <\?[^>]*+>
    | <!doctype[^<>]*+>
    )*+""",
    # ASCII: with IGNORECASE alone, [a-z] also takes «ſ» and «K», which html.parser does not.
    re.I | re.X | re.A,
)


class _BoxSoup(BeautifulSoup):
    """The tree of a cut page, which notes a closing tag that only the part cut away could explain."""

    #: On the class: BeautifulSoup answers an attribute it lacks with a search of the tree.
    stray = False

    def handle_endtag(self, name, nsprefix=None):
        # The page is cut at the box, so the box is the first tag of the tree, and open while it is at
        # the bottom of the stack (never a walk of the stack: broken markup nests by the thousand).
        if (not self.stray and not self.open_tag_counter.get(name)
                and len(self.tagStack) > 1 and self.tagStack[1] is self.contents[0]):
            self.stray = True
        super().handle_endtag(name, nsprefix)


def article_soup(page: str) -> Optional[BeautifulSoup]:
    """The tree of `page` from the article's box on, or None when the whole page must be parsed. A large
    page that is not cut says why in one word: many of them mean that the portal changed its template."""
    if len(page) < MIN_HEAD:
        return None
    box = _BODY.search(page)
    if box is None:
        return _whole("no_box")
    start = box.start()
    if start < MIN_HEAD:
        return None
    if _BODY.search(page, box.end()):
        return _whole("two_boxes")
    if (_HEAD.match(page, 0, start).end() != start or _LONG_REFERENCE.search(page, 0, start)
            or page.find("ins-akn", 0, start) >= 0):
        return _whole("head")
    soup = _BoxSoup(page[start:], "html.parser")
    if soup.stray:
        return _whole("closing_tag")
    if soup.find("div", class_=NormattivaSelectors.BODY_TESTO) is not soup.contents[0]:
        return _whole("not_the_box")
    return soup


def _whole(reason: str) -> None:
    log.warning("Large page not cut, parsed whole", reason=reason)
