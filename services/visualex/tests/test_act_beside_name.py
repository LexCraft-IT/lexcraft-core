"""An act written with type, number and year wins over a code's name beside it; where the two contradict each other the
code never opens in silence (24 December 2026). The web's twin: `actBesideName.test.ts`."""
import time

import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.map import NORMATTIVA_URN_CODICI
from visualex_api.tools.norm_query import read_norm_query

CODES = [name for name in NORMATTIVA_URN_CODICI if name != "costituzione"]
# Read as the numbered act before their name is found: the right act, without the line that says so.
UNNOTED = {"codici penali militari di pace e di guerra", "regolamento di esecuzione e di attuazione del nuovo codice della strada.",
           "disposizioni di coordinamento, transitorie e di attuazione dei Codici penali militari di pace e di guerra"}
ACTS = [("d.lgs. 101/2018", "decreto legislativo", "101", "2018"), ("l. 11 dicembre 2012, n. 220", "legge", "220", "2012"),
        ("d.l. n. 76 del 2020", "decreto legge", "76", "2020")]


@pytest.mark.parametrize("form,noted", [("art. 5 {a} {n}", False), ("art. 5 {n} ({a})", True), ("art. 5 {n} {a}", True), ("art. 5 {n}, {a}", True),
                                        ("art. 5 {n} di cui al {a}", True)])
def test_the_search_opens_the_act_with_a_number(form, noted):
    for name in CODES:
        for written, act, number, year in ACTS:
            query = form.format(a=written, n=name)
            found = read_norm_query(query)[0]
            assert (found["act_type"], found["act_number"], found["date"][:4], found["article"]) == (act, number, year, "5"), query
            assert not noted or name in UNNOTED or number in found.get("notice", ""), query


@pytest.mark.parametrize("query,code", [
    ("art. 94 codice dei contratti pubblici (d.lgs. 36/2023)", "codice dei contratti pubblici"),
    ("art. 1129 c.c. modificato dalla l. 220/2012", "codice civile"), ("art. 1129 c.c. come modificato dall'art. 9 della l. 220/2012", "codice civile"),
    ("art. 25-bis codice della crisi, come modificato dal d.lgs. 136/2024", "codice della crisi d'impresa e dell'insolvenza")])
def test_the_code_stands_with_its_own_decree_or_an_amending_one(query, code):
    assert read_norm_query(query)[0]["act_type"] == code


@pytest.mark.parametrize("text,expected", [
    ("l’art. 80 del codice dei contratti pubblici (d.lgs. 18 aprile 2016, n. 50)", [("decreto legislativo", "50", "80")]),
    ("art. 80 codice dei contratti pubblici di cui al d.lgs. 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 80, comma 5, del codice dei contratti pubblici, d.lgs. n. 50 del 2016", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 38 del codice dei contratti pubblici (d.lgs. 163/2006)", [("decreto legislativo", "163", "38")]),
    ("art. 94 del codice dei contratti pubblici (d.lgs. 36/2023)", [("codice dei contratti pubblici", None, "94")]),
    ("art. 2043 c.c. (r.d. 16 marzo 1942, n. 262)", [("codice civile", None, "2043")]),
    ("art. 1129 c.c. (l. 220/2012)", []),
    ("art. 1129 c.c. (come modificato dalla l. 220/2012)", [("codice civile", None, "1129")]),
    ("art. 2043 c.c., l. 241/1990", [("codice civile", None, "2043")])])
def test_the_links_in_a_text(text, expected):
    assert [(c.act_type, c.act_number, c.article) for c in extract_citations(text) if c.article] == expected


def test_the_day_written_in_full_is_kept():
    assert read_norm_query("art. 5 d.lgs. 13 settembre 2024, n. 136, codice della crisi")[0]["date"] == "2024-09-13"


def test_a_long_text_costs_no_backtracking():
    started = time.perf_counter()
    extract_citations("art. 5 c.c. " + " " * 20000 + "(d.lgs. " + "1 " * 20000 + "art. 5 c.c. (come modificato " * 4000)
    assert time.perf_counter() - started < 5
