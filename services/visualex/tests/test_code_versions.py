"""A code's name beside the number or the year of an act it meant before: that act, or a question, never the code in force
in silence. The same cases as the web's `codeVersions.test.ts`."""
import pytest

from visualex_api.tools.code_versions import former_code
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query

FORMER = [
    ("art. 80 vecchio codice appalti del 2016", "50", "2016"),
    ("art. 80 vecchio codice appalti n. 50 del 2016", "50", "2016"),
    ("art. 80 vecchio codice degli appalti n. 50 del 2016", "50", "2016"),
    ("art. 80 vecchio codice dei contratti pubblici (d.lgs. 50/2016)", "50", "2016"),
    ("art. 80 codice dei contratti pubblici, d.lgs. 18 aprile 2016, n. 50", "50", "2016"),
    ("art. 80 d.lgs. 50/2016 (codice dei contratti pubblici)", "50", "2016"),
    ("d.lgs. 163/2006, art. 38, codice dei contratti pubblici", "163", "2006"),
    ("art. 38 vecchio codice dei contratti pubblici del 2006", "163", "2006"),
    ("art. 80 codice dei contratti pubblici (d.lgs. 50/2016, come modificato dal d.lgs. 56/2017)", "50", "2016"),
    ("art. 13 codice della privacy (l. 675/1996)", "675", "1996"),
    ("art. 102 vecchio codice della strada del 1959", "393", "1959"),
    ("art. 80 nuovo codice dei contratti pubblici (d.lgs. 50/2016)", "50", "2016"),
    ("art. 80 d.lgs. n. 50/2016 (c.d. codice dei contratti pubblici)", "50", "2016"),
    ("art. 80 d.lgs. 50/2016, recante il codice dei contratti pubblici", "50", "2016"),
    ("art. 80 «codice dei contratti pubblici» (d.lgs. 50/2016)", "50", "2016"),
    ("codice dei contratti pubblici, art. 80, comma 5, d.lgs. 50/2016", "50", "2016"),
    ("art. 38 codice dei contratti pubblici relativi a lavori, servizi e forniture (d.lgs. 163/2006)", "163", "2006"),
    ("art. 80 codice dei contratti pubblici, come modificato dal d.lgs. 56/2017", "50", "2016"),
    ("art. 80 d.lgs. 50/2016, ora art. 94 codice dei contratti pubblici", "50", "2016"),
    ("d.lgs. 50/2016, art. 36, 2º comma, codice dei contratti pubblici", "50", "2016"),
    ("art. 80 codice dei contratti pubblici previgente (d.lgs. 50/2016)", "50", "2016"),
]
IN_FORCE = [
    "art. 80 codice dei contratti pubblici (d.lgs. 36/2023)",
    "art. 80 codice dei contratti pubblici del 2023",
    "art. 80 vecchio codice dei contratti pubblici (d.lgs. 36/2023)",
    "art. 80 codice dei contratti pubblici, come modificato dal d.lgs. 209/2024",
    "art. 226 codice dei contratti pubblici, d.lgs. 50/2016 abrogato",
    "art. 80 nuovo codice dei contratti pubblici (ex d.lgs. 50/2016)",
]
ASKED = [
    "art. 80 codice dei contratti pubblici del 2019",
    "art. 80 vecchio codice dei contratti pubblici del 2023",
    "art. 80 vecchio codice dei contratti pubblici n. 99 del 2010",
    "art. 80 vecchio codice dei contratti pubblici, come modificato dalla l. 55/2019",
]


@pytest.mark.parametrize("query,number,year", FORMER)
def test_the_act_beside_the_name_is_the_one_read(query, number, year):
    read = read_norm_query(query)[0]
    assert (read["act_number"], read["date"]) == (number, year)
    assert read["act_type"] in ("decreto legislativo", "legge", "decreto del presidente della repubblica") and read["article"] in query


@pytest.mark.parametrize("query", IN_FORCE)
def test_the_code_in_force_stays(query):
    assert former_code(query) == query
    assert read_norm_query(query)[0]["act_type"] == "codice dei contratti pubblici"


@pytest.mark.parametrize("query", ASKED)
def test_a_number_or_a_year_of_neither_is_asked(query):
    assert read_norm_query(query)[0] is None
    assert [(c["parsed"]["act_number"], c["parsed"]["article"]) for c in ambiguous_choices(query)] == [("163", "80"), ("50", "80")]


@pytest.mark.parametrize("query", ["art. 7 l. 241/1990 C.d.S. 393/1959", "art. 50 codice appalti", "codice appalti 163", "art. 5 codice civile del 1942", "",
                                   # another act that only speaks of the code
                                   "art. 1 d.l. 32/2019 (modifiche codice appalti 2016)",
                                   "art. 1 l. 11/2016 (delega codice appalti 2016)",
                                   "art. 14 d.P.R. 207/2010, regolamento codice appalti 2006",
                                   "art. 3 l. 136/2010 (tracciabilità, codice appalti 163/2006)",
                                   "art. 120 c.p.a. (codice appalti 2016)"])
def test_other_words_are_left_as_typed(query):
    assert former_code(query) == query
