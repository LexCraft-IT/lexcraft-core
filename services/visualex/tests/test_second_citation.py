"""Two whole citations in the words of one search (25 December 2026): refused, never read as one. The same cases as the
web's `secondCitation.test.ts`."""
import itertools
import time

import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import read_norm_query
from visualex_api.tools.second_citation import decree_law, one_citation

TWO = [
    "art. 7 l. 241/1990 e art. 2043 c.c.", "art. 185 c.p. e 2059 c.c.", "art. 2043 c.c. nonché 185 c.p.", "2043 c.c. e 2059 c.c.",
    "artt. 73 d.P.R. 9 ottobre 1990, n. 309 e 81 cpv. c.p.", "art. 117 TUB e 1284, comma 4, c.c.", "art. 3 Cost. e art. 14 CEDU",
    "D.P.R. n. 309 del 1990, art. 73, comma 5, e art. 81 cpv. c.p.", "artt. 110 c.p., 216, comma 1, n. 1, e 223 l. fall.",
    "art. 1138 c.c. e art. 5 del regolamento di condominio", "art. 360 c.p.c. modificato dal d.lgs. 149/2022, art. 366 c.p.c.",
    "art. 9 codice deontologico forense e 1176 c.c.", "art. 5 d.lgs. 28/2010, come modificato dall'art. 7 d.lgs. 149/2022, e art. 2 c.c.",
    ]
AMENDED = [
    ("art. 18 l. 300/1970 come modificato dall'art. 1 della l. 92/2012, legge Fornero", "art. 18 l. 300/1970"),
    ("art. 14 d.lgs. 286/1998, come modificato dall'art. 2 d.l. 113/2018, l. 132/2018", "art. 14 d.lgs. 286/1998"),
    ("art. 18 l. 300/1970, modificato dall'art. 1 l. 92/2012 e poi dal d.lgs. 23/2015", "art. 18 l. 300/1970"),
    ("art. 337-ter c.c. aggiunto dall'art. 55 d.lgs. 154/2013", "art. 337-ter c.c."),
    ("art. 18 statuto dei lavoratori come modificato dall'art. 1 l. 92/2012", "art. 18 statuto dei lavoratori"),
    ("art. 18 St. lav. come modificato dalla l. 92/2012, art. 1, comma 42", "art. 18 St. lav."),
    ("art. 628-bis c.p.p. (inserito dall’art. 36, comma primo, del D.lgs. 10 ottobre 2022, n. 150)", "art. 628-bis c.p.p."),
    ("art. 4 l. 300/1970 come sostituito dall'art. 23 d.lgs. 151/2015 e dall'art. 5 d.lgs. 185/2016", "art. 4 l. 300/1970"),
    ("art. 360 c.p.c. come modificato dall'art. 54 d.l. 83/2012, conv. in l. 134/2012", "art. 360 c.p.c."),
    ("art. 83 d.l. 18/2020, convertito, con modificazioni, dall'art. 1 l. 27/2020", "art. 83 d.l. 18/2020")]
# Left as they are to the readers, right or wrong as they read them.
AS_TYPED = [
    "art. 7 l. 241/1990, 1 e 2 comma, legge sul procedimento",
    "art. 7 legge Gelli, 2017, l. 24/2017",
    "art. 41-bis ordinamento penitenziario, art. 41-bis l. 354/1975", "art. 1129 c.c. come modificato dalla l. 220/2012, art. 9, legge sul condominio",
    "art. 122 codice del consumo, d.lgs. 206/2005, art. 122",
    "art. 7 comma 1 lett. d. l. 241/1990",
    "art. 6 d.lgs. 231/2001 (a norma dell'art. 11 della l. 300/2000)",
    "art. 29 d.lgs. 2 luglio 2010, n. 104 (Attuazione dell'articolo 44 della legge 18 giugno 2009, n. 69)",
    "art. 18 d.lgs. 267/2000 a norma dell'art. 31 l. 265/1999",
    "art. 36 d.lgs. 165/2001 abrogato dall'art. 1 l. 92/2012",
    "art. 7 l. 300/1970, commi 2 e 3, statuto dei lavoratori",
    "art. 2043 c.c. - art. 2059 c.c.",
    "art. 67 l. fall. (ora art. 166 CCII)",
    "art. 2043 c.c.", "artt. 2043 e 2059 c.c.", "art. 360, comma 1, n. 5, c.p.c.", "art. 7 l. 7 agosto 1990, n. 241",
    "art. 5 d.lgs. 9 aprile 2008, n. 81, comma 2", "art. 6, par. 1, lett. a) e b), GDPR", "art. 1129 c.c. (l. 220/2012)",
    "art. 80 codice dei contratti pubblici (d.lgs. 50/2016)", "art. 360 c.p.c. introdotto dal d.l. 83/2012",
    "art. 3 d.lgs. 23/2015 (Corte cost. 194/2018)", "violazione dell'art. 63, comma 2, disp. att. c.c.", "art. 2043 c.c. e art. 2059",
    "art. 1218 co. 1 e 2043 c.c.", "art. 5 pippo e art. 7 c.c.", "statuto dei lavoratori"]
SINGLES = [("2043", "c.c."), ("575", "codice penale"), ("360", "cpc"), ("24", "Cost."), ("7", "l. 241/1990"), ("5", "d.lgs. 9 aprile 2008, n. 81"), ("73", "d.P.R. n. 309 del 1990"),
           ("18", "statuto dei lavoratori"), ("13", "GDPR"), ("21", "TUF"), ("6", "reg. (UE) 2024/1689"), ("25-bis", "codice della crisi"), ("5", "D. L. 6 dicembre 2011, n. 201"), ("7", "c.d.s.")]


@pytest.mark.parametrize("query", TWO)
def test_a_second_whole_citation_is_refused(query):
    assert one_citation(query) is None
    assert read_norm_query(query)[0] == {"refusal": "several_citations"}


def test_two_citations_in_every_order_and_however_joined():
    for (a, act), (b, other) in itertools.permutations(SINGLES, 2):
        for join in (" e ", ", ", "; ", " ed ", " o ", " nonché ", " e l'", ", e dell'"):
            bare = join.rstrip("dell'") if "'" in join else join
            for query in (f"art. {a} {act}{join}art. {b} {other}", f"art. {a}, comma 1, {act}{bare}{b} {other}", f"{act}, art. {a}{join}art. {b} {other}"):
                # After a comma alone, the same article may be the same act written twice: as typed.
                assert one_citation(query) is None or (a == b and join == ", "), query


@pytest.mark.parametrize("query,left", AMENDED)
def test_the_citation_of_the_act_that_amends_is_taken_out(query, left):
    assert one_citation(query) == left
    assert read_norm_query(query) == read_norm_query(left)


@pytest.mark.parametrize("query", AS_TYPED)
def test_other_words_are_left_as_typed(query):
    assert one_citation(query) == query


def test_dl_with_a_space_is_the_decree_law():
    for query in ("art. 83 D. L. n. 18/2020", "art. 83 d. l. 17 marzo 2020, n. 18", "art. 83 d. l. 18/2020"):
        found = read_norm_query(query)[0]
        assert (found["act_type"], found["act_number"], found["article"]) == ("decreto legge", "18", "83")
    assert read_norm_query("art. 5 l. 18/2020")[0]["act_type"] == "legge"
    for query in ("art. 7 comma 1 lett. d. l. 241/1990", "art. 21 comma 2 lettera d. l. 104/1992"):  # the letter d
        assert read_norm_query(query)[0]["act_type"] == "legge"
    assert [(c.act_type, c.act_number) for c in extract_citations("il D. L. 18/2020 e la lettera d. l. 104/1992") if c.act_number] == [("decreto legge", "18"), ("legge", "104")]
    assert decree_law("art. 5 D. L. n. 201/2011, conv. in L. n. 214/2011") == "art. 5 d.l. n. 201/2011"
    for query in ("art. 7 r.d. 267/1942 rectius D. L. 34/2020", "art. 7 c.c. D. L. 34/2020", "D. L. 34/2020 e r.d. 267/1942, art. 7"):
        assert decree_law(query) == query  # beside another act, as typed


async def test_the_route_answers_the_refusal():
    import app as app_module
    controller = app_module.NormaController()
    async with controller.app.test_request_context("/parse_query", method="POST", json={"query": TWO[0]}):
        answer = await (await controller.parse_query()).get_json()
    assert answer == {"parsed": None, "recognized": False, "identifies_act": False, "refusal": "several_citations"}


@pytest.mark.parametrize("unit", ["comma 1, 1, ", "1 e ", "1, ", "art. 1, comma 1, ", "primo comma ", "comma primo ", "lett. a, ", "codice a ", "come modificato ", "conv. con mod. ", "e ", "( ", " ", "31 marzo ", "ss "])
def test_the_time_does_not_grow_with_the_ways_to_split(unit):
    for head in ("art. 5 ", "art. 5 c.c. "):
        started = time.perf_counter()
        one_citation((head + unit * 300)[:499] + "¦")
        assert time.perf_counter() - started < 0.1
