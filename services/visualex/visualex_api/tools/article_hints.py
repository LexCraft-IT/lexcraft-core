"""What a refusal of a missing article can say beside «non esiste» (collaudo 13/12, C1).

«art. 20433 c.c.» is a slip of one key for art. 2043; «art. 2043 c.p.c.» asks a code that ends at
art. 840. The refusal carries the act's last article and, when one article of the act is a single
slip away from the number asked, that article: the web words «Il codice civile finisce
all'art. 2969» or «Forse l'art. 2043 c.c.?» from them (`last_article`, `nearest_article`).

Both come from the act's article tree the existence check has just read: no new request. The
nearest is offered only when it is one edit away (a digit dropped, added, changed, or two
swapped): an article merely close in value is no guess at what the lawyer meant, and a wrong
suggestion is worse than none. Of several, a key pressed twice comes first, then two keys
swapped, then the article closest in value. Past the part's last article only the first two
count: «art. 2043 c.p.c.» gets no «243».

An article with a Latin ordinal that is not there (T203) is first offered its own number: «art.
2059-bis c.c.» gets art. 2059, not the swapped 2509-bis. With no article of that number alone, the
same number with the closest ordinal is offered (the lower of two as close), and only then a slip.
"""
from __future__ import annotations

import re
from typing import Iterable, Optional

from ..services.akn_parser import comparable_article_key
from .article_suffixes import ARTICLE_ORDINAL_VALUES

_LEADING_NUMBER = re.compile(r"\d+")


def _slip(asked: str, key: str) -> Optional[int]:
    """How likely `key` is what was meant by `asked`, as a rank (lower is likelier), or None
    when they are not one edit apart (Damerau, restricted to a single edit).

    0: a key pressed twice («20433» for 2043); 1: two neighbours swapped («2034» for 2043);
    2: any other key dropped, added or changed.
    """
    if asked == key:
        return None
    la, lk = len(asked), len(key)
    if abs(la - lk) > 1:
        return None
    if la == lk:
        diff = [i for i in range(la) if asked[i] != key[i]]
        if len(diff) == 1:
            return 2
        if (len(diff) == 2 and diff[1] == diff[0] + 1
                and asked[diff[0]] == key[diff[1]] and asked[diff[1]] == key[diff[0]]):
            return 1
        return None
    if la > lk:
        dropped = [i for i in range(la) if asked[:i] + asked[i + 1:] == key]
        if not dropped:
            return None
        doubled = any((i > 0 and asked[i - 1] == asked[i]) or (i + 1 < la and asked[i + 1] == asked[i])
                      for i in dropped)
        return 0 if doubled else 2
    return 2 if any(key[:i] + key[i + 1:] == asked for i in range(lk)) else None


def _spelled(numero) -> str:
    """The tree's «734 bis» as a request writes it, «734-bis»."""
    return '-'.join(str(numero).split())


def _same_number(wanted: str, rows: list) -> Optional[str]:
    """For «2059-bis», the article 2059 when the part has it, else the article of number 2059 whose
    ordinal is the closest to bis (the lower first); for a dotted one, first the article before the
    dot. None for an article with neither, or when no article of the part has its number."""
    # «648-ter.9», «2.1»: the article the dot was put on, when the act has it.
    before_the_dot = re.fullmatch(r'(.+)\.\d+', wanted)
    if before_the_dot:
        for entry in rows:
            if comparable_article_key(str(entry['numero'])) == before_the_dot.group(1):
                return _spelled(entry['numero'])
    number, dash, rest = wanted.partition('-')
    asked = ARTICLE_ORDINAL_VALUES.get(rest.split('.')[0]) if dash else None
    if asked is None:
        return None
    best = None
    for entry in rows:
        key = comparable_article_key(str(entry['numero']))
        head, has_suffix, suffix = key.partition('-')
        if head != number or key == wanted:
            continue
        if not has_suffix:
            return _spelled(entry['numero'])
        value = ARTICLE_ORDINAL_VALUES.get(suffix.split('.')[0])
        if value is not None and (best is None or (abs(value - asked), value) < best[0]):
            best = ((abs(value - asked), value), _spelled(entry['numero']))
    return best[1] if best else None


def _value(key: str) -> Optional[int]:
    found = _LEADING_NUMBER.match(key)
    return int(found.group()) if found else None


def article_hints(entries: Iterable[dict], article: str, scope: Optional[str]) -> dict:
    """`{last_article, nearest_article}` for a refused `article`, each left out when unknown.

    `entries` is the act's tree (dicts with `numero` and `allegato`; bare strings are labels);
    `scope` is the part the existence check looked in: `''` the dispositivo, an annex's number,
    or None for the whole act, read then as the dispositivo when the act has one. The numbers
    are spelled as a request spells them, the ordinal joined by a hyphen («840-sexiesdecies»),
    where the tree writes a space.
    """
    rows = [e for e in entries if isinstance(e, dict) and str(e.get('numero') or '').strip()]
    if scope is None:
        main = [e for e in rows if not str(e.get('allegato') or '')]
        rows = main or rows
    else:
        rows = [e for e in rows if str(e.get('allegato') or '') == str(scope)]
    if not rows:
        return {}
    hints: dict = {'last_article': _spelled(rows[-1]['numero'])}

    wanted = comparable_article_key(article)
    wanted_value = _value(wanted)
    same_number = _same_number(wanted, rows)
    if same_number is not None:
        hints['nearest_article'] = same_number
        return hints
    # A one-character number is one edit from every other one-character number: no guess there.
    if len(wanted) < 2:
        return hints
    # Past the part's end, a key missing is no slip («art. 2043 c.p.c.» is not art. 243 of a code
    # that ends at 840): only a key pressed twice (20433 c.c.) or two swapped is offered there.
    last_value = _value(comparable_article_key(str(rows[-1]['numero'])))
    past_the_end = wanted_value is not None and last_value is not None and wanted_value > last_value
    best = None
    for entry in rows:
        key = comparable_article_key(str(entry['numero']))
        rank = _slip(wanted, key)
        if rank is None or (past_the_end and rank > 1):
            continue
        # «9999» is one digit all along: no key of it was pressed twice by mistake.
        if past_the_end and len(wanted) > 2 and len(set(wanted)) == 1:
            continue
        value = _value(key)
        distance = abs(value - wanted_value) if value is not None and wanted_value is not None else 10 ** 9
        if best is None or (rank, distance) < best[0]:
            best = ((rank, distance), _spelled(entry['numero']))
    if best is not None:
        hints['nearest_article'] = best[1]
    return hints
