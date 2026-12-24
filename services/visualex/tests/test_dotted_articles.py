"""An article numbered with a dot is read whole, wherever a number is read (24 December 2026).

«art. 648-ter.1 c.p.» (autoriciclaggio) opened art. 648-ter, «art. 601.1 c.p.» art. 601, «art. 25-octies.1 d.lgs.
231/2001» art. 25-octies: other articles, with no notice. The numbers below are real ones.
"""
import time
from unittest.mock import patch

import pytest

from visualex_api.services.citex.spans import _ARTICLE as CITEX_ARTICLE
from visualex_api.services.normattiva_unconstitutional import _NAMED_ARTICLE
from visualex_api.tools import text_op
from visualex_api.tools.article_hints import article_hints
from visualex_api.tools.article_suffixes import canonical_article_spelling, split_dotted_paragraph
from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query
from visualex_api.tools.text_op import parse_article_input

DOTTED = ("648-ter.1", "601.1", "473-bis.12", "270-bis.1", "25-octies.1", "154.5", "190.1-bis", "60-bis.4-bis",
          "2409-septiesdecies.1", "4-quinquies.3", "126-viciesbis")


def spellings(article):
    spaced = article.replace("-", " ")
    return {article, spaced, article.replace("-", ""), article.upper(), spaced.replace(" ", " - "), article.replace("-", "‑")}


@pytest.mark.parametrize("article", DOTTED)
def test_the_search_reads_it_in_every_spelling_and_place(article):
    for typed in spellings(article):
        assert canonical_article_spelling(typed) == article
        for query in (f"art. {typed} c.p.", f"art.{typed} cp", f"{typed} c.p.", f"cp {typed}", f"articolo {typed} codice penale",
                      f"art. {typed}, comma 2, c.p.", f"art. {typed} d.lgs. 231/2001", f"d.lgs. 231/2001, art. {typed}"):
            assert read_norm_query(query)[0]["article"] == article, query


@pytest.mark.parametrize("query, article", [
    ("art. 648-ter 1 c.p.", "648-ter.1"), ("648 ter1 cp", "648-ter.1"),              # the dot left out
    ("artt. 473-bis.12 e 473-bis.13 c.p.c.", "473-bis.12,473-bis.13"),
    ("artt. 473-bis.12-473-bis.15 c.p.c.", "473-bis.12-473-bis.15"),
    ("artt. 473 bis.12 – 473 bis.15 c.p.c.", "473-bis.12-473-bis.15"),
    ("art. 2.043 c.c.", "2043"), ("art. 1. c.c.", "1"), ("artt. 1-10 c.c.", "1-10"), ("art. 5 bisogna c.c.", "5"),
])
def test_lists_ranges_and_what_is_no_dotted_number(query, article):
    assert read_norm_query(query)[0]["article"] == article


@pytest.mark.parametrize("typed, article", [
    ("135 septies decies", "135-septies-decies"), ("135-sex-decies", "135-sex-decies"), ("126viciesbis", "126-viciesbis"),
    ("70 unvicies", "70-unvicies"), ("70-duovicies", "70-duovicies"), ("135 vicies semel", "135-vicies-semel")])
def test_the_ordinals_of_two_words_are_read_whole(typed, article):
    assert read_norm_query(f"art. {typed} codice penale")[0]["article"] == article
    assert [c.article for c in extract_citations(f"l'art. {typed} c.p. dispone")] == [article]


@pytest.mark.parametrize("typed", ["648-ter.100", "126-undequinvicies", "601.1.2", "5.12.2020", "615.ter"])
def test_a_number_read_only_in_part_opens_no_article(typed):
    """Better nothing than the article its first figures name."""
    for query in (f"art. {typed} c.p.", f"art. {typed} d.lgs. 231/2001"):
        assert "article" not in (read_norm_query(query)[0] or {}), query


def test_the_dot_of_a_date_or_of_a_paragraph_is_not_the_article_s():
    assert read_norm_query("art. 5 d.l. 5.12.2020")[0]["article"] == "5"
    params = read_norm_query("art. 6.1 GDPR")[0]
    assert (params["article"], params["comma"]) == ("6", "1")
    params = read_norm_query("art. 111.2 Cost.")[0]
    assert (params["article"], params["comma"]) == ("111", "2")
    assert read_norm_query("art. 6.1, comma 3, GDPR")[0]["comma"] == "3"      # the one written in words wins
    assert split_dotted_paragraph("601.1", "codice penale") == ("601.1", None)
    assert read_norm_query("art. 5, comma 3-bis.1, l. 241/1990")[0]["comma"] == "3-bis.1"


def test_an_ambiguous_name_keeps_the_article():
    assert {c["parsed"]["article"] for c in ambiguous_choices("art. 29-bis.1, comma 1, TUA")} == {"29-bis.1"}
    assert {c["parsed"]["article"] for c in ambiguous_choices("art. 29 bis.1 TUA")} == {"29-bis.1"}


@pytest.mark.parametrize("article", DOTTED)
def test_the_links_in_a_text_name_it(article):
    for typed in spellings(article) - {article.upper()}:
        text = f"Ai sensi dell'art. {typed} c.p. e dell'art. {typed} del codice penale. L'art. {typed}. Il giudice decide."
        found = extract_citations(text)
        assert [(c.article, c.act_type) for c in found] == [(article, "codice penale")] * 3, typed
        assert found[2].display_text.endswith(typed)                                # the sentence's full stop is left out


def test_a_text_s_other_dots_stay_out_of_the_number():
    text = "art. 5 del d.l. 5.12.2020; articoli 6.1 e 9 del regolamento (UE) 2016/679; l'art. 3. 1. Il comma; art. 7.12.2020"  # a date, no article
    articles = [c.article for c in extract_citations(text, "codice civile")]
    assert "6" in articles and "9" in articles and "3" in articles and "7" not in articles
    assert not any("." in (a or "") for a in articles)


@pytest.mark.asyncio
async def test_the_request_accepts_it_and_ranges_of_it():
    for article in DOTTED:
        for typed in spellings(article) - {article.replace("-", "‑"), article.replace("-", " - ")}:
            assert await parse_article_input(typed, "urn") == [article], typed
    assert await parse_article_input("171-octies-1", "urn") == ["171-octies.1"]   # one article, as before
    tree = [{"numero": n} for n in ("25", "25 bis", "25 bis.1", "25 ter", "25 octies", "25 octies.1", "26", "601", "601.1", "602")]

    async def index(_urn):
        return tree, len(tree)

    with patch.object(text_op, "get_tree", index):
        assert await parse_article_input("25-bis-25-ter", "urn") == ["25-bis", "25-bis.1", "25-ter"]
        assert await parse_article_input("25 bis.1 - 25 octies.1", "urn") == ["25-bis.1", "25-ter", "25-octies", "25-octies.1"]
        assert await parse_article_input("601.1-602", "urn") == ["601.1", "602"]
        assert await parse_article_input("25-26", "urn") == [
            "25", "25-bis", "25-bis.1", "25-ter", "25-octies", "25-octies.1", "26"]
        assert "error" in await parse_article_input("473-bis.12-473-bis.15", "urn")   # none in the index: said


@pytest.mark.asyncio
async def test_a_range_places_the_compound_ordinals():
    tree = [{"numero": n} for n in ("70", "70 bis", "70 duodevicies", "70 vicies", "70 unvicies", "70 duovicies", "71", "126",
                                    "126 bis", "126 vicies", "126 vicies semel", "126 viciesbis", "127", "135 sex decies", "135 septies decies", "136")]

    async def index(_urn):
        return tree, len(tree)

    with patch.object(text_op, "get_tree", index):
        assert await parse_article_input("70-bis-71", "urn") == [
            "70-bis", "70-duodevicies", "70-vicies", "70-unvicies", "70-duovicies", "71"]
        assert await parse_article_input("126-126-bis", "urn") == ["126", "126-bis"]
        assert await parse_article_input("126-viciesbis-127", "urn") == ["126-viciesbis", "127"]
        assert await parse_article_input("135-septies-decies-136", "urn") == ["135-septies-decies", "136"]


def test_a_clause_after_a_hyphen_is_no_part_of_the_number():
    assert read_norm_query("art. 3-comma 2 c.c.")[0]["article"] == "3"
    assert read_norm_query("art. 1-ultimo comma l. 241/1990")[0]["article"] == "1"


def test_the_paragraphs_of_a_list_are_dropped():
    assert read_norm_query("artt. 6.1 e 9 GDPR")[0]["article"] == "6,9"
    assert read_norm_query("articoli 5.1, 5.2 e 9 Costituzione")[0]["article"] == "5,9"


def test_a_paragraph_with_an_ordinal_is_not_another_article():
    params = read_norm_query("art. 8.3 bis direttiva 2011/16/UE")[0]
    assert (params["article"], params["comma"]) == ("8", "3-bis")
    assert read_norm_query("art. 6.1-bis TFUE")[0]["article"] == "6"
    assert extract_citations("l'art. 8.3 bis della direttiva 2011/16/UE")[0].article == "8"


def test_thousands_before_a_full_stop_and_numbers_cut_short_in_a_text():
    assert [c.article for c in extract_citations("ai sensi dell'art. 2.043. Il giudice", "codice civile")] == ["2043"]
    for typed in ("648-ter.100", "126-undequinvicies", "615.ter"):
        assert not extract_citations(f"l'art. {typed} c.p. dispone", "codice penale"), typed


@pytest.mark.parametrize("cut", ["5.1.2", "5.bis"])
def test_a_number_cut_short_leaves_its_act_to_the_articles_after_it(cut):
    text = f"Il d.lgs. 196/2003. Il regolamento (UE) 2016/679, art. {cut}, vieta. L'art. 9 dispone."
    found = [(c.article, c.act_type, c.act_number) for c in extract_citations(text, "codice civile")]
    assert found[1:] == [(None, "regolamento ue", "679"), ("9", "regolamento ue", "679")]


def test_a_range_in_a_text_is_linked_whole():
    found = extract_citations("ai sensi degli artt. 473-bis.12-473-bis.15 c.p.c.")
    assert [(c.article, c.act_type) for c in found] == [("473-bis.12-473-bis.15", "codice di procedura civile")]


@pytest.mark.parametrize("run", ["1" * 20_000, "1 " * 10_000, "1" + " " * 20_000 + "bis", "1.1" * 7_000, "1-" * 10_000, "a" * 20_000])
def test_a_long_run_takes_no_time(run):
    start = time.perf_counter()
    extract_citations(f"art. {run} c.c.")
    read_norm_query(f"art. {run} c.c.")
    canonical_article_spelling(run)
    assert time.perf_counter() - start < 3


def test_a_refusal_offers_the_article_before_the_dot():
    tree = [{"numero": n} for n in ("648", "648 bis", "648 ter", "649")]
    assert article_hints(tree, "648-ter.9", None)["nearest_article"] == "648-ter"
    assert article_hints(tree, "649.1", None)["nearest_article"] == "649"


@pytest.mark.parametrize("article", DOTTED)
def test_the_notes_and_citex_read_it(article):
    assert CITEX_ARTICLE.fullmatch(article) and CITEX_ARTICLE.fullmatch("135-septies-decies") and CITEX_ARTICLE.fullmatch("314/2")
    assert _NAMED_ARTICLE.match(f"dell'art. {article} del codice penale")["num"] == article
