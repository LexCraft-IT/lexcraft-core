"""Names of acts that hold a number: «art. 33 legge 104, comma 3» read no act, «art. 80 codice appalti 2016» the code
of 2023 (24 December 2026)."""
import pytest

from visualex_api.tools.norm_query import read_norm_query

CLAUSES = [("", None), (", comma 3", "3"), (" comma 3", "3"), (" co. 3", "3"), (" n. 3", None), (", lett. b)", None)]


@pytest.mark.parametrize("name,number", [("legge 104", "104"), ("l. 104", "104"), ("legge 241", "241"), ("l. 241", "241"),
                                         ("legge 40", "40"), ("della legge 104", "104"), ("nis 2", "2555")])
def test_a_law_known_by_its_number_keeps_it_beside_a_clause(name, number):
    for clause, comma in CLAUSES:
        found = read_norm_query(f"art. 33 {name}{clause}")[0]
        assert (found["article"], found["act_number"], found.get("comma")) == ("33", number, comma), clause
    before = read_norm_query(f"art. 33, co. 3, {name}")[0]
    assert (before["article"], before["act_number"], before["comma"]) == ("33", number, "3")


def test_the_notice_of_a_law_named_by_its_number_stays():
    for query in ("art. 5 legge 40", "art. 5 legge 40, comma 2", "art. 33 l. 104, comma 3"):
        assert "scrivi anche l’anno" in read_norm_query(query)[0]["notice"]


@pytest.mark.parametrize("year,act,number", [("2006", "decreto legislativo", "163"), ("2016", "decreto legislativo", "50"),
                                             ("2023", "codice dei contratti pubblici", "36")])
def test_the_contracts_code_of_a_year(year, act, number):
    for name in ("codice appalti", "codice degli appalti", "codice dei contratti pubblici", "codice contratti pubblici", "codice dei contratti"):
        for query in (f"art. 80 {name} {year}", f"art. 80 {name} del {year}", f"art. 80 {name} {year}, comma 5", f"art. 80, comma 5, {name} {year}",
                      f"{name} {year} art. 80"):
            found = read_norm_query(query)[0]
            assert (found["act_type"], found.get("act_number") or number, found["article"]) == (act, number, "80"), query


@pytest.mark.parametrize("query,act,number,date", [
    ("art. 33 l. 104/1992, comma 3", "legge", "104", "1992"),
    ("art. 1 l. 104 del 2013", "legge", "104", "2013"), ("art. 1 l. 68", "legge", None, None), ("art. 1 l. 104, 13 luglio 2015, n. 107", "legge", "107", "2015-07-13")])
def test_an_act_written_in_full_is_left_as_it_is(query, act, number, date):
    found = read_norm_query(query)[0]
    assert (act or found["act_type"], found.get("act_number"), found.get("date")) == (found["act_type"], number, date)


@pytest.mark.parametrize("query,act,number,date", [
    ("art. 80 d.lgs. 50/2016 codice dei contratti pubblici", "decreto legislativo", "50", "2016-04-18"),
    ("art. 80 d.lgs. 18 aprile 2016, n. 50 (codice dei contratti pubblici)", "decreto legislativo", "50", "2016-04-18"),
    ("art. 80 codice dei contratti pubblici (d.lgs. 50/2016)", "decreto legislativo", "50", "2016-04-18"),
    ("art. 80 codice dei contratti pubblici 50/2016", "decreto legislativo", "50", "2016-04-18"),
    ("art. 80, comma 5, d.lgs. n. 50/2016, codice appalti", "decreto legislativo", "50", "2016-04-18"),
    ("art. 38 d.lgs. 163/2006 codice dei contratti pubblici", "decreto legislativo", "163", "2006-04-12"),
    ("art. 5 d.lgs. 209/2024 correttivo codice dei contratti pubblici", "decreto legislativo", "209", "2024"),
    ("art. 5 d.lgs. 136/2024 (correttivo codice della crisi)", "decreto legislativo", "136", "2024"),
    ("art. 2 d.l. 118/2021 codice della crisi", "decreto legge", "118", "2021"),
    ("art. 94 d.lgs. 36/2023 codice dei contratti pubblici", "codice dei contratti pubblici", "36", "2023"),
    ("art. 2 d.lgs. 14/2019 codice della crisi", "codice della crisi d'impresa e dell'insolvenza", "14", "2019")])
def test_the_act_written_beside_a_code_s_name_is_the_act(query, act, number, date):
    found = read_norm_query(query)[0]
    assert (found["act_type"], found["act_number"], found["date"][:len(date)]) == (act, number, date)


def test_a_code_amended_later_stays_the_code():
    found = read_norm_query("art. 25-bis codice della crisi, come modificato dal d.lgs. 136/2024")[0]
    assert found["act_type"] == "codice della crisi d'impresa e dell'insolvenza"
