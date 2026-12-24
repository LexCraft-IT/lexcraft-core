"""Which article a Normattiva page is: a page of another article is never served and never kept.

Normattiva answers HTTP 200 with another article, art. 1 as a rule, for an address it does not
resolve. It does so for an article the act does not hold, and also for articles the act does hold
(measured on 24 December 2026, d.lgs. 58/1998 and 385/1993): «~art154.5» opens art. 154, or the
article the session read last, and the whole pages asked afterwards in that session come back as
art. 1. The text was then answered, and kept, as the article asked for.

Every article page says what it is in a comment of its template: «descrizione: 187 bis»,
«descrizione: CODICE CIVILE-art. 2409 bis», «descrizione: 1 (commi 101-200)». That is what is
compared here, never the article's words, which may open by citing another article.

The same comment says which text of the act it is, «flagTipoArticolo»: 0 the act's own, 1 or 2 the
annex, as the address does (`;262:2~art1`), on every page whose address could be rebuilt (some
13,500). So art. 1 of the decree that approves a code is told from art. 1 of the code.
"""
from __future__ import annotations

import re
from typing import Optional

from ..tools.article_suffixes import other_ordinal_spelling
from .akn_parser import comparable_article_key

_DECLARED = re.compile(r"<p>\s*descrizione:\s*([^<]{0,400})</p>", re.I)
# The number alone, or after the annex's title and «art.»; «Allegato 2» names no article.
_ANNEX_ASKED = re.compile(r":[1-9]\d*~art")
_ACT_S_OWN_TEXT = re.compile(r"<p>\s*flagTipoArticolo:\s*0\s*</p>", re.I)
_NUMBER = re.compile(r"^(?:.*\bart(?:icolo)?\b\.?\s*)?(\d.*)$", re.I | re.S)
_PART = re.compile(r"\(\s*comm[ai].*$", re.I | re.S)


def declared_article(page) -> Optional[str]:
    """The number of the article the page says it is («187 bis»), or None when it says none."""
    if not isinstance(page, str):
        return None
    declared = _DECLARED.search(page)
    number = _NUMBER.match(" ".join(declared.group(1).split())) if declared else None
    return (_PART.sub("", number.group(1)).strip() or None) if number else None


def _same(a: str, b: str) -> bool:
    a, b = comparable_article_key(a), comparable_article_key(b)
    if a == b or other_ordinal_spelling(a) == b:
        return True
    # «135 vicies semel», «135-viciessemel»: the separators are spelling, the dot is not.
    return re.sub(r"[-\s]", "", a) == re.sub(r"[-\s]", "", b)


def another_article(page, asked, address=None) -> Optional[str]:
    """The number of the article the page is, when it is not the one asked for; None when it is,
    or when either names no number (an act with no articles, a page without the comment). With
    the `address` asked, an annex's article answered with the act's own of that number is another
    too. Never the other way round: an address that names no annex may be answered with one."""
    if not isinstance(asked, str) or not re.search(r"\d", asked):
        return None
    found = declared_article(page)
    if found is None or not _same(found, asked):
        return found
    if isinstance(address, str) and _ANNEX_ASKED.search(address) and _ACT_S_OWN_TEXT.search(page):
        return f"{found} del provvedimento, non dell'allegato"
    return None
