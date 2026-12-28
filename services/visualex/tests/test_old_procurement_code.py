"""«Vecchio codice appalti» asks between the codes of 2006 and of 2016; «codice degli appalti» is the
code in force, as «codice appalti» is (G-880)."""
import time

import pytest

from app import NormaController
from tests.conftest import act_index_page
from visualex_api.tools.act_resolver import OLD_PROCUREMENT_NAMES
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query

_DLGS = "decreto legislativo"
_CODE = "codice dei contratti pubblici"


@pytest.mark.parametrize("name", OLD_PROCUREMENT_NAMES)
@pytest.mark.parametrize("words", ["{}", "art. 80 {}", "art. 80 del {}", "{} art. 80", "80 {}", "art. 80, comma 5, {}",
                                   "art. 80 {}, comma 5", "artt. 80 e 81 {}", "art. 80 {} (abrogato)"])
def test_the_old_code_is_read_as_neither_and_offers_both(name, words):
    query = words.format(name)
    assert read_norm_query(query) == (None, None)
    choices = ambiguous_choices(query)
    assert [c["display"] for c in choices] == ["d.lgs. 12 aprile 2006, n. 163", "d.lgs. 18 aprile 2016, n. 50"]
    article = "80,81" if "artt." in words else "80" if "80" in words else None
    for choice, number in zip(choices, ("163", "50")):
        assert (choice["parsed"]["act_type"], choice["parsed"]["act_number"]) == (_DLGS, number)
        assert choice["parsed"].get("article") == article
        assert choice["parsed"].get("comma") == ("5" if "comma" in words else None)


@pytest.mark.parametrize("query,number,year", [
    ("art. 80 vecchio codice appalti 50/2016", "50", "2016"), ("art. 38 vecchio codice appalti 163/2006", "163", "2006"),
    ("art. 80 vecchio codice degli appalti d.lgs. 50/2016", "50", "2016"),
    ("art. 80 vecchio codice appalti n. 50", "50", "2016"), ("art. 80 vecchio codice degli appalti 2016", "50", "2016"),
    ("art. 80 vecchio codice dei contratti pubblici 2006", "163", "2006"),
    ("art. 80 codice degli appalti 163/2006", "163", "2006"), ("art. 80 codice degli appalti 50/2016", "50", "2016"),
    ("art. 80 codice degli appalti n. 50", "50", "2016"), ("art. 80 codice degli appalti 2006", "163", "2006"),
    ("art. 80 codice appalti 2006", "163", "2006"),
])
def test_a_number_or_a_year_says_which_code(query, number, year):
    read = read_norm_query(query)[0]
    assert (read["act_type"], read["act_number"], read["date"][:4]) == (_DLGS, number, year)


@pytest.mark.parametrize("query", ["codice degli appalti", "art. 80 codice degli appalti", "art. 80, comma 5, codice degli appalti",
                                   "art. 80 codice appalti", "art. 80 nuovo codice appalti", "art. 80 codice dei contratti pubblici"])
def test_without_vecchio_the_code_in_force(query):
    read = read_norm_query(query)[0]
    assert read["act_type"] == _CODE and read.get("act_number") in (None, "36")
    assert ambiguous_choices(query) is None


def test_a_number_that_is_none_of_its_acts_reads_nothing():
    assert read_norm_query("art. 80 codice degli appalti n. 99") == (None, None)


@pytest.mark.parametrize("query", ["art. 80 vecchio codice degli appalti e art. 3 l. 241/1990",
                                   "art. 5 l. 241/1990 e art. 80 vecchio codice appalti"])
def test_beside_another_citation_it_is_two(query):
    assert read_norm_query(query)[0] == {"refusal": "several_citations"}
    assert ambiguous_choices(query) is None


@pytest.mark.parametrize("query,code", [("art. 80 vecchio codice penale", "codice penale"),
                                        ("vecchio codice della strada", "codice della strada")])
def test_the_other_old_codes_are_read_as_before(query, code):
    assert read_norm_query(query)[0]["act_type"] == code and ambiguous_choices(query) is None


async def test_parse_query_offers_the_two_codes_and_opens_the_one_in_force(normattiva_pages):
    # d.lgs. 36/2023 has 229 articles; its saved index is cut, without art. 80
    normattiva_pages["decreto.legislativo:2023-03-31;36"] = act_index_page(
        ([{"numero": str(n), "allegato": None} for n in range(1, 230)], 229, {}))
    client = NormaController().app.test_client()
    asked = await (await client.post("/parse_query", json={"query": "art. 80 vecchio codice appalti"})).get_json()
    assert asked["recognized"] is False and [c["parsed"]["act_number"] for c in asked["ambiguous"]] == ["163", "50"]
    urns = [(await (await client.post("/parse_query", json={"query": q})).get_json())["urn"]
            for q in ("art. 80 codice degli appalti", "art. 80 codice appalti")]
    assert urns[0] and urns[0] == urns[1]


@pytest.mark.parametrize("words", ["vecchio codice " * 60, "art. 80 " + "vecchio codice appalti " * 40,
                                   "vecchio codice" + " " * 800 + "appalti", "art. 80 vecchio codice dei contratti " * 25])
def test_long_words_are_read_at_once(words):
    began = time.perf_counter()
    read_norm_query(words)
    ambiguous_choices(words)
    assert time.perf_counter() - began < 1
