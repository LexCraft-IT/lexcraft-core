"""Ordinal suffixes of Italian article numbering — the one copy.

Numbering does not stop at "decies". The catalogue of reati presupposto of
d.lgs. 231/2001 runs 25-bis ... 25-sexiesdecies and beyond, and
``tests/test_article_existence.py`` records the spellings captured live from
Normattiva's article tree: "281 undecies" (c.p.c.), "669 terdecies" (c.p.c.),
"452 quaterdecies" (c.p.), "518 duodevicies" (c.p.), "2409 octiesdecies" and
"2409 noviesdecies" (c.c.), "25 undecies", "25 quinquiesdecies",
"25 septiesdecies", "25 undevicies" (d.lgs. 231/2001).

Nine regexes across the Python API and the frontend each carried their own copy
of the alternation, and all nine stopped at "decies": "art. 25-terdecies" was
read as art. 25-ter — an article that exists, so the truncation produced a
plausible link to the wrong text rather than an error. Mirrored by
``apps/web/app/src/utils/articleSuffixes.ts`` and
``apps/server/src/utils/articleSuffixes.ts``; change all three together (the
server's ``tests/unit/articleSuffixes.test.ts`` fails when its mirror drifts; the
web's is held to ``conventions/contract/pins.json``, which
``scripts/contract/build.mjs`` writes from this tuple).

Two spellings circulate for 9, 15, 16, 18 and 19 ("novies" / "nonies",
"quinquiesdecies" / "quindecies", "sexiesdecies" / "sexdecies", "octiesdecies"
/ "duodevicies", "noviesdecies" / "undevicies"); both are listed because
Normattiva returns both — "nonies" in art. 21-nonies l. 241/1990 and art.
25-nonies d.lgs. 231/2001 (tests/fixtures/akn), which a table that knew only
"novies" read as art. 21 and art. 25. The table covers 2 to 50 («quinquagies»): 21 to 50 in the one-word
forms that estrai_numero_da_estensione reads («vicessemel», «duodequinquagies»), 21 to 29 also in Normattiva's
(«unvicies», «viciesbis»). A suffix past that needs
a new entry here and nowhere else (and in the mirrors the tests hold to it).

This module imports nothing of the project on purpose (the standard library's ``re`` only): every
layer (services, tools, the controller) reads it, so it must stay a leaf.
"""

import re

ARTICLE_ORDINAL_SUFFIXES = (
    # 2-10
    "bis", "ter", "quater", "quinquies", "sexies", "septies", "octies",
    "novies", "decies",
    # 11-20
    "undecies", "duodecies", "terdecies", "quaterdecies", "quinquiesdecies",
    "sexiesdecies", "septiesdecies", "octiesdecies", "noviesdecies", "vicies",
    # variant spellings of 9, 15, 16, 18, 19, 20 (nonies: art. 21-nonies l. 241/1990,
    # art. 25-nonies d.lgs. 231/2001, as Normattiva prints them)
    "nonies", "quindecies", "sexdecies", "duodevicies", "undevicies", "vices",
    # second word of the compound forms ("vicies semel", 21)
    "semel",
    # 21-29 as Normattiva also writes them: art. 70-unvicies d.P.R. 633/1972, art. 126-viciesbis TUB
    "unvicies", "duovicies", "viciessemel", "viciesbis", "viciester", "viciesquater",
    "viciesquinquies", "viciessexies", "viciessepties", "viciesocties", "viciesnovies",
    # 21-50, written in one word as estrai_numero_da_estensione (text_op) reads them (T203)
    "vicessemel", "vicesbis", "vicester", "vicesquater", "vicesquinquies", "vicessexies",
    "vicessepties", "duodetricies", "undetricies", "tricies",
    "triciessemel", "triciesbis", "triciester", "triciesquater", "triciesquinquies",
    "triciessexies", "triciessepties", "duodequadragies", "undequadragies", "quadragies",
    "quadragiessemel", "quadragiesbis", "quadragiester", "quadragiesquater",
    "quadragiesquinquies", "quadragiessexies", "quadragiessepties", "duodequinquagies",
    "undequinquagies", "quinquagies",
)

# The number each ordinal stands for: 2 for bis, 50 for quinquagies; every spelling of one number
# has it. «semel» alone is no ordinal. The one table of values: estrai_numero_da_estensione reads it,
# and the refusal of a missing article orders the same number's suffixes by it (article_hints).
ARTICLE_ORDINAL_VALUES = {
    suffix: value
    for value, spellings in enumerate((
        (), (), ("bis",), ("ter",), ("quater",), ("quinquies",), ("sexies",), ("septies",),
        ("octies",), ("novies", "nonies"), ("decies",), ("undecies",), ("duodecies",),
        ("terdecies",), ("quaterdecies",), ("quinquiesdecies", "quindecies"),
        ("sexiesdecies", "sexdecies"), ("septiesdecies",), ("octiesdecies", "duodevicies"),
        ("noviesdecies", "undevicies"), ("vicies", "vices"),
        ("vicessemel", "viciessemel", "unvicies"), ("vicesbis", "viciesbis", "duovicies"),
        ("vicester", "viciester"), ("vicesquater", "viciesquater"),
        ("vicesquinquies", "viciesquinquies"), ("vicessexies", "viciessexies"),
        ("vicessepties", "viciessepties"), ("duodetricies", "viciesocties"),
        ("undetricies", "viciesnovies"), ("tricies",),
        ("triciessemel",), ("triciesbis",), ("triciester",), ("triciesquater",),
        ("triciesquinquies",), ("triciessexies",), ("triciessepties",), ("duodequadragies",),
        ("undequadragies",), ("quadragies",), ("quadragiessemel",), ("quadragiesbis",),
        ("quadragiester",), ("quadragiesquater",), ("quadragiesquinquies",),
        ("quadragiessexies",), ("quadragiessepties",), ("duodequinquagies",),
        ("undequinquagies",), ("quinquagies",),
    ))
    for suffix in spellings
}

# The alternation, LONGEST FIRST. In a regex alternation the first branch that
# matches wins, so "ter" listed before "terdecies" claims the head of the longer
# word and leaves "decies" stranded. Sorting here means an entry added above can
# be written in any position without reintroducing that bug.
#
# Every pattern that embeds this must close the group with ``\b``, or a suffix
# still matches the head of an ordinary word ("art. 5 bisogna" -> art. 5-bis).
ARTICLE_SUFFIX_ALTERNATION = "|".join(
    sorted(ARTICLE_ORDINAL_SUFFIXES, key=len, reverse=True)
)

# The two spellings of one ordinal. An act uses one of them, and a request may use the
# other: «391-nonies» c.p.p., asked through the MCP, was «non presente» because Normattiva writes «391
# novies» there, while it writes «21 nonies» in l. 241/1990. Only for comparing what was
# asked with what the act holds (`other_ordinal_spelling`): `normalize_article_key` keeps
# the spelling it was given, because its keys are what /fetch_rubriche and the
# fingerprints answer, under the act's own spelling.
ORDINAL_SPELLINGS = (
    ("novies", "nonies"),
    ("quinquiesdecies", "quindecies"),
    ("sexiesdecies", "sexdecies"),
    ("octiesdecies", "duodevicies"),
    ("noviesdecies", "undevicies"),
    ("vicies", "vices"),
    ("viciessemel", "vicessemel"),
    ("viciesbis", "vicesbis"),
    ("viciester", "vicester"),
    ("viciesquater", "vicesquater"),
    ("viciesquinquies", "vicesquinquies"),
    ("viciessexies", "vicessexies"),
    ("viciessepties", "vicessepties"),
)
_OTHER_SPELLING = {a: b for a, b in ORDINAL_SPELLINGS} | {b: a for a, b in ORDINAL_SPELLINGS}


def other_ordinal_spelling(key: str):
    """The same article with the other spelling of its ordinal, or None.

    `key` is a canonical key (`normalize_article_key`): «391-nonies» -> «391-novies»,
    «25-quindecies.1» -> «25-quinquiesdecies.1»; «2-bis» and «2043» have no other spelling.
    """
    number, dash, rest = key.partition("-")
    if not dash:
        return None
    suffix, dot, tail = rest.partition(".")
    other = _OTHER_SPELLING.get(suffix)
    if other is None:
        return None
    return f"{number}-{other}{dot}{tail}"


# The dotted number of an article inserted between two others: art. 601.1 and 648-ter.1 c.p., 473-bis.12
# c.p.c., 154.1, 190.1-bis and 60-bis.4-bis TUF. Until 24 December 2026 every reader but the text's stopped
# at the dot, so «art. 648-ter.1 c.p.» opened art. 648-ter, another crime. Two digits at most, stuck to the
# number: three are thousands («art. 2.043»), and a second dot or a slash is a date's («5.12.2020»).
_DOTTED = r"(?:\.\d{1,2}(?![\d/]|\.\d))"
_DASH = r"[-\u2010\u2011\u2013\u2014]"
# The ordinals Normattiva writes in two words («135 septies decies» cod. consumo, «135 sex decies», «135 vicies
# semel»): read up to their first word they named another article too.
_COMPOUND = (r"(?:bis|sex|septies|octies|novies)[\s-]decies"
             r"|(?:vicies|tricies|quadragies)[\s-]?(?:semel|bis|ter|quater|quinquies|sexies|septies|octies|novies|nonies)")
# Each ordinal is in one of the two lists only, so that it is read in one way.
_ONE_WORD = "|".join(word for word in ARTICLE_SUFFIX_ALTERNATION.split("|") if not re.fullmatch(_COMPOUND, word))
ARTICLE_ORDINAL_SOURCE = r"(?:" + _COMPOUND + r"|" + _ONE_WORD + r")"
_ORDINAL = ARTICLE_ORDINAL_SOURCE + r"\b"

# One article's number as a citation writes it, THE one pattern: every reader of articles embeds it, with
# re.IGNORECASE and no group of its own. The runs of spaces and of digits are possessive (no backtracking on a long
# one): a number is read whole or not at all, never by its first figures.
ARTICLE_NUMBER_SOURCE = (
    # art. 314/2-314/28 c.c., the only articles numbered with a slash
    r"(?:314/(?:[2-9]|1\d|2[0-8])(?![\d/])|[1-9]\.\d{3}(?!\d|\.\d)|\d++" + _DOTTED + r"?)"
    r"(?:\s*+(?:" + _DASH + r"\s*+)?" + _ORDINAL + r"(?:" + _DOTTED + r"(?:\s*+(?:" + _DASH + r"\s*+)?" + _ORDINAL + r")?)?)?"
)
_ONE_NUMBER = re.compile(ARTICLE_NUMBER_SOURCE, re.IGNORECASE)
# One digit, not the whole number: searched from every digit of a long run, `\d+` took quadratic time.
_NUMBER_AND_SUFFIX = re.compile(r"(\d)\s*+(?:" + _DASH + r"\s*+)?(" + ARTICLE_ORDINAL_SOURCE + r")\b", re.IGNORECASE)
_RANGE = re.compile(r"(" + ARTICLE_NUMBER_SOURCE + r")\s*+" + _DASH + r"\s*+(" + ARTICLE_NUMBER_SOURCE + r")", re.IGNORECASE)
# What goes on being the number after the pattern has read all it knows: «648-ter.100», «126-undequinvicies», «615.ter».
# The article read so far is not the one written, so nothing is opened. No space here: in a text the next word is another.
NUMBER_GOES_ON = re.compile(r"[.\u2011-]?[a-z]{0,24}(?:[a-z]ies|semel|quinques)\b|\.\d|\.(?:bis|ter|quater)\b", re.IGNORECASE)
_THOUSANDS = re.compile(r"(\d)\.(\d{3})(?!\d)")
# «648-ter 1 c.p.», «648 ter1 cp»: the dot left out, before a code's name only («art. 2 bis 5 …» is no number).
_DOT_LEFT_OUT = re.compile(
    r"(\d\s?-?\s?(?:" + ARTICLE_SUFFIX_ALTERNATION + r"))\s?(\d{1,2})(?=\s(?:c\.?\s?[cpnd]|cod)(?:[\s.a-z]|$))", re.IGNORECASE)


def with_its_dot(text: str) -> str:
    """The words of a search with the dot a code's article lost put back («648-ter 1 c.p.» → «648-ter.1 c.p.»)."""
    return _DOT_LEFT_OUT.sub(r"\1.\2", text)


def canonical_article_spelling(raw: str) -> str:
    """An article number as a request writes it: the ordinal joined by a hyphen, in lower case.

    «615 ter», «615ter», «615 - TER», «615‑ter» → «615-ter»; «25 quindecies.1» → «25-quindecies.1»;
    «2.043» → «2043»; «473 bis.12 - 473 bis.15» → «473-bis.12-473-bis.15».
    The ordinal keeps its spelling («21-nonies» stays nonies: `other_ordinal_spelling` compares the
    two). Anything else (a list) comes back trimmed and otherwise as given.
    """
    text = raw.strip()
    if _ONE_NUMBER.fullmatch(text):
        text = _THOUSANDS.sub(r"\1\2", re.sub(_DASH, "-", text))
        return re.sub(r"\s+", "-", _NUMBER_AND_SUFFIX.sub(r"\1-\2", text).lower())
    both = _RANGE.fullmatch(text)
    return "-".join(map(canonical_article_spelling, both.groups())) if both else text


_TENS_AND_UNIT = re.compile(r"(vicies|tricies|quadragies)(\w+)")


def ordinal_value(words: str):
    """The number an ordinal stands for, a compound one too: 2 for «bis», 17 for «septies-decies», 21 for «unvicies»
    and «vicies semel», 0 for none; None for a word that is no ordinal."""
    joined = re.sub(r"[\s-]", "", words or "").lower()
    if not joined:
        return 0
    known = {**ARTICLE_ORDINAL_VALUES, "semel": 1, "sex": 6}
    if joined in known:
        return known[joined]
    found = _TENS_AND_UNIT.fullmatch(joined)
    if found and found.group(2) in known:
        return known[found.group(1)] + known[found.group(2)]
    unit = joined.removesuffix("decies")
    return known[unit] + 10 if unit != joined and unit in known else None


# The acts that number no article with a dot: there «art. 6.1 GDPR» and «art. 111.2 Cost.» name the paragraph.
_DOT_IS_A_PARAGRAPH = {"tue", "tfue", "cdfue", "costituzione", "regolamento ue", "direttiva ue", "regolamento", "direttiva"}
_NUMBER_AND_PARAGRAPH = re.compile(r"(?<!\d)(\d+)\.(\d{1,2}(?:-[a-z]+)*)")


def split_dotted_paragraph(article, act_type):
    """(article, paragraph): («6», «1») for «6.1» of an act whose dot is the paragraph's,
    or («8», «3-bis») for «8.3-bis», never art. 8-bis, («6,9», None) for the list
    «6.1,9» (a list has no one paragraph), else (article, None)."""
    if not article or "." not in article or str(act_type or "").casefold() not in _DOT_IS_A_PARAGRAPH:
        return article, None
    found = _NUMBER_AND_PARAGRAPH.fullmatch(article)
    if found:
        return found.group(1), found.group(2)
    return ",".join(dict.fromkeys(_NUMBER_AND_PARAGRAPH.sub(r"\1", article).split(","))), None
