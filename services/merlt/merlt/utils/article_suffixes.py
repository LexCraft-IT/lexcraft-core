"""Ordinal suffixes of Italian article numbering — MERL-T's copy of the API's one table.

MERL-T does not import the VisuaLex API, so this is a copy of
services/visualex/visualex_api/tools/article_suffixes.py; tests/unit/test_sources_golden.py
fails when the two differ. Every MERL-T regex over article numbers reads it
(``utils/urn_labels.py``, ``pipeline/mechanical_ingestion/parser.py``): two private copies
stopped short, one at "decies".

This module imports nothing on purpose: it must stay a leaf.
"""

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

# The alternation, LONGEST FIRST: the first branch that matches wins, so "ter" listed
# before "terdecies" would claim the head of the longer word. A pattern that embeds it
# must close the group (a boundary or a fixed continuation).
ARTICLE_SUFFIX_ALTERNATION = "|".join(sorted(ARTICLE_ORDINAL_SUFFIXES, key=len, reverse=True))

# One article's number, the dotted ones included: «648-ter.1» and «601.1» c.p., «473-bis.12» c.p.c., «60-bis.4-bis»
# TUF. A reader that stops at the dot names another article (art. 648-ter is another crime). The rule is the API's
# (`services/visualex/visualex_api/tools/article_suffixes.py`): two digits at most, never part of a date. The
# ordinals of two words («135 sex decies») are read whole too. The
# underscore is the graph's and the exports' own separator. No group of its own; use it with re.IGNORECASE.
_DOTTED = r"(?:\.\d{1,2}(?![\d/]|\.\d))"
_COMPOUND = (r"(?:bis|sex|septies|octies|novies)[\s-]decies"
             r"|(?:vicies|tricies|quadragies)[\s-]?(?:semel|bis|ter|quater|quinquies|sexies|septies|octies|novies|nonies)")
ARTICLE_ORDINAL_SOURCE = r"(?:" + _COMPOUND + r"|" + ARTICLE_SUFFIX_ALTERNATION + r")(?![^\W\d_])"
_ORDINAL = ARTICLE_ORDINAL_SOURCE
ARTICLE_NUMBER_SOURCE = (
    r"\d+" + _DOTTED + r"?(?:[\s_]*(?:-\s*)?" + _ORDINAL + r"(?:" + _DOTTED + r"(?:[\s_-]?" + _ORDINAL + r")?)?)?"
)
