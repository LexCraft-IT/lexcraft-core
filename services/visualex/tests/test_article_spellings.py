"""An article with a Latin ordinal, however it is typed, is one article (T203).

The owner, 17 December 2026: «ho visto che per le ricerche bis, ter etc... serve per forza il
trattino. Non va bene». The cases are the convention's (`conventions/sources/article-spellings.json`),
which the web's search asserts too; the reading is `read_norm_query`, what /parse_query and
/parse_query_batch read.
"""
import json
from pathlib import Path

import pytest

from visualex_api.tools.article_suffixes import ARTICLE_ORDINAL_SUFFIXES, canonical_article_spelling
from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import read_norm_query


def _convention() -> dict:
    for directory in Path(__file__).resolve().parents:
        candidate = directory / "conventions" / "sources" / "article-spellings.json"
        if candidate.exists():
            return json.loads(candidate.read_text(encoding="utf-8"))
    raise FileNotFoundError("conventions/sources/article-spellings.json not found above " + __file__)


CASES = _convention()["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_the_search_reads_the_conventions_spellings(case):
    params, _ = read_norm_query(case["typed"])
    assert params is not None, case["typed"]
    assert params.get("act_type") == case["act_type"]["value"]
    assert params.get("article") == case["article"]["value"]


@pytest.mark.parametrize("suffix", ARTICLE_ORDINAL_SUFFIXES[:-1])  # «semel» is the second word of a compound
@pytest.mark.parametrize("spelling", ["{n} {s}", "{n}{s}", "{n}-{s}", "{n} - {s}", "{n}‑{s}", "{n} {S}"])
def test_every_suffix_of_the_table_in_every_spelling(suffix, spelling):
    typed = spelling.format(n="25", s=suffix, S=suffix.upper())
    assert canonical_article_spelling(typed) == f"25-{suffix}"
    for query in (f"art. {typed} c.p.", f"{typed} c.p.", f"c.p. {typed}"):
        params, _ = read_norm_query(query)
        assert params and params.get("article") == f"25-{suffix}", query


@pytest.mark.parametrize("typed", ["2043", "1-10", "2,3", "5 bisogna", "25 vicies semel"])
def test_what_is_not_one_article_with_its_ordinal_is_left_as_typed(typed):
    assert canonical_article_spelling(f"  {typed} ") == typed


@pytest.mark.parametrize("query", [
    "l. 241/1990",       # a numbered act: its number is the act's, never an article
    "legge 241 1990",
    "d.lgs. 231/2001 25",
    "2043",              # no act at all
])
def test_a_bare_number_is_an_article_only_beside_an_act_with_no_number(query):
    params, _ = read_norm_query(query)
    assert not (params or {}).get("article"), query


def test_a_code_with_a_typed_year_is_not_read_as_an_article():
    # «c.c. 1942 2043»: two numbers, which one is the article is not guessed
    params, _ = read_norm_query("c.c. 1942 2043")
    assert (params or {}).get("article") in (None, "2043") or params.get("article") != "1942"


@pytest.mark.parametrize("text, article", [
    ("Si veda l'art. 615 ter c.p. in materia.", "615-ter"),
    ("Si veda l'art. 615ter c.p. in materia.", "615-ter"),
    ("Si veda l'art. 615 - ter c.p. in materia.", "615-ter"),
    ("Si veda l'art. 615 TER c.p. in materia.", "615-ter"),
    ("Si veda l'art. 669 terdecies c.p.c. in materia.", "669-terdecies"),
    ("Si veda l'art. 2, bis c.c. in materia.", "2"),
])
def test_the_linker_reads_the_same_spellings_in_a_text(text, article):
    assert [c.article for c in extract_citations(text)][:1] == [article]
