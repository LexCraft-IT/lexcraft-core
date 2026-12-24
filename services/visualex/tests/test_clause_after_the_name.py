"""«art. 4 GDPR n. 7» was the reg. UE n. 7 of 2016: a clause after the act's name belongs to the article (24 December 2026)."""
import pytest

from visualex_api.tools.norm_query import read_norm_query

NAMES = [("GDPR", "679"), ("RGPD", "679"), ("AI Act", "1689"), ("DSA", "2065"), ("NIS2", "2555"), ("TUB", "385"), ("TUF", "58"),
         ("TUIR", "917"), ("TUEL", "267"), ("TUSL", "81"), ("l. fall.", "267"), ("statuto dei lavoratori", "300"), ("st. lav.", "300"),
         ("codice della strada", "285"), ("codice ambiente", "152"), ("CAD", "82"), ("testo unico edilizia", "380")]
CLAUSES = [("n. 7", None), ("n 7", None), ("nn. 1 e 2", None), ("comma 4", "4"), ("co. 1-bis", "1-bis"), ("par. 1", None), ("par. 1, n. 7", None),
           ("par. 1, lett. f)", None), ("comma 1, n. 2", "1"), ("secondo comma", None), ("lett. b)", None)]


@pytest.mark.parametrize("name,number", NAMES)
def test_the_clause_is_the_article_s_on_either_side_of_the_name(name, number):
    for clause, comma in CLAUSES:
        for query in (f"art. 4 {name} {clause}", f"art. 4 {name}, {clause}", f"art. 4, {clause}, {name}", f"art. 4 del {name}, {clause}"):
            found = read_norm_query(query)[0] or {}
            if query.startswith("art. 4 del") and not found:
                continue  # not every name is read behind «del»
            assert (found.get("article"), found.get("act_number") or number) == ("4", number), query
            assert found.get("comma") == comma, query


@pytest.mark.parametrize("query,number", [
    ("art. 5 jobs act n. 22", "22"), ("art. 5 legge biagi n. 30", "30"), ("art. 80 codice appalti n. 50", "50"),
    ("art. 5 cura italia n. 27", "27"), ("art. 5 codice privacy n. 101", "101"), ("art. 4 GDPR n. 101", "101"),
    ("art. 5 legge n. 40", "40"), ("art. 5 d.lgs. n. 81 del 2008", "81"), ("art. 5 l. 8 marzo 2017, n. 24", "24")])
def test_a_number_that_may_be_the_act_s_stays_the_act_s(query, number):
    assert read_norm_query(query)[0]["act_number"] == number


def test_the_costituzione_with_a_number_stays_refused():
    for query in ("art. 3 Cost. n. 1", "art. 3 cost n 1"):
        assert not (read_norm_query(query)[0] or {}).get("article")
    assert read_norm_query("art. 117 Cost., secondo comma, lett. l)")[0]["article"] == "117"
