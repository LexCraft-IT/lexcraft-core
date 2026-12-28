"""Two whole citations in the words of one search (25 December 2026): refused, never read as one. The same cases as the
web's `secondCitation.test.ts`."""
import itertools
import time

import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import read_norm_query
from visualex_api.tools.second_citation import decree_law, two_citations

TWO = [
    "art. 7 l. 241/1990 e art. 2043 c.c.", "art. 185 c.p. e 2059 c.c.", "art. 2043 c.c. nonché 185 c.p.", "2043 c.c. e 2059 c.c.",
    "artt. 73 d.P.R. 9 ottobre 1990, n. 309 e 81 cpv. c.p.", "art. 117 TUB e 1284, comma 4, c.c.", "legge 7 agosto 1990, n. 241, art. 7 e art. 2043 c.c.", "statuto dei lavoratori, art. 18 e art. 2119 c.c.",
    "art. 3 Cost. e art. 14 CEDU",
    "D.P.R. n. 309 del 1990, art. 73, comma 5, e art. 81 cpv. c.p.", "art. 7 l. 241/1990, e l'art. 2043 c.c.",
    "legge fallimentare, art. 67 e art. 2901 c.c.", "ordinamento penitenziario, art. 4-bis e art. 416-bis c.p.", "art. 9 codice deontologico forense e 1176 c.c.",
    # joined by a comma or a semicolon
    "art. 7 l. 241/1990 e s.m.i., art. 2043 c.c.", "art. 18 st. lav. (l. 300/1970), art. 2119 c.c.", "art. 33 cod. cons., art. 1341 c.c.", "art. 2-bis l. 241/1990, 30 e 133 c.p.a.", 
    "art. 7 l. 241/1990, art. 2043 c.c.", "art. 7 l. 241/1990; art. 2043 c.c.", "art. 2043 c.c., art. 7 l. 241/1990", "art. 2043 c.c., 185 c.p.", "art. 2043 c.c., 7 l. 241/1990", "art. 2043 c.c., 18 statuto dei lavoratori", "2043 c.c., 185 c.p.", "art. 2043 c.c., art. 33 codice del consumo", "art. 2043 c.c., art. 2059 c.c., art. 185 c.p.", "art. 7 l. 241/1990; art. 7 c.d.s.", "c.c., art. 2043, c.p., art. 185", "art. 83 d.l. 18/2020, conv. in l. 27/2020, art. 2043 c.c.", "artt. 115 e 116 c.p.c., art. 2697 c.c.", "art. 18 st. lav., l'art. 2119 c.c."]
# No second citation, or one no rule knows: the readers read them, right or wrong, as they always have.
OTHER = [
    "GDPR, art. 13 e art. 14 reg. UE 2016/679", "efficacia del CCNL, art. 2070 e art. 2077 c.c.", "responsabilità di tutti, art. 2055 e art. 2043 c.c.",
    "statuto del contribuente art. 6-bis e art. 7 l. 212/2000", "TUB art. 117 e art. 119 d.lgs. 385/1993", "legge Pinto art. 2 e art. 4 l. 89/2001",
    "art. 1351 contratto preliminare e art. 2932 c.c.", "art. 1321 contratto e 1325 c.c.", "art. 1138 regolamento di condominio e art. 1129 c.c.", "art. 2328 statuto e art. 2380 c.c.",
    "art. 19 contratto a termine e art. 21 d.lgs. 81/2015", "codice disciplinare, art. 7 e art. 18 l. 300/1970", "codice di comportamento, art. 54 e art. 55 d.lgs. 165/2001", "art. 1138 c.c. e art. 5 del regolamento di condominio",
    "art. 7 l. 241/1990 o art. 2043 c.c.",
    # a comma beside the same act, the same article, or the law of the first
    "art. 115 c.p.c., art. 116 c.p.c. e art. 132 c.p.c.", "art. 7 l. 241/1990, art. 8 l. 241/1990 e art. 10 l. 241/1990", "art. 117 TUB, d.lgs. 385/1993, art. 118", "art. 186 c.d.s., art. 187 codice della strada", "art. 18 d.lgs. 81/2008, d.lgs. 106/2009, art. 13", "art. 2 l. 89/2001, 1 bis, 1 ter legge Pinto", "art. 2 l. 90/1990, art. 3 l. 90/1990", 
    "art. 7 l. 241/1990, art. 7 c.d.s.", "art. 2043 c.c., art. 2059 c.c.", "art. 2043 codice civile; art. 2059 c.c.", "art. 2043 c.c., 2059 c.c.", "art. 7 l. 241/1990, 8 l. 241/1990", "art. 7 legge 7 agosto 1990, n. 241, art. 8 l. 241/1990", "TUB art. 117, art. 119 d.lgs. 385/1993", "art. 10 d.l. 76/2020, l. 120/2020, art. 1", "art. 33 codice del consumo, d.lgs. 206/2005, art. 34", "art. 1284 c.c., 4 c. c.c.", "art. 83 d.l. 18/2020 conv. in l. 27/2020 e 103 d.l. 18/2020",
    "violazione di legge, art. 3 e art. 7 l. 241/1990", "contratto a termine art. 19 e art. 21 d.lgs. 81/2015", "regolamento di competenza, art. 42 e art. 47 c.p.c.",
    "art. 31 d.P.R. 380/2001, 2 e 3 co., T.U. edilizia", "art. 18 l. 300/1970 come modificato dalla legge Fornero, art. 1 l. 92/2012",
    "art. 73 d.P.R. 309/1990, come modificato dagli artt. 4-bis d.l. 272/2005 e 2 d.l. 146/2013",
    "art. 18 l. 300/1970 come modificato dall'art. 1 della l. 92/2012, legge Fornero", "art. 7 l. 241/1990, 1 e 2 comma, legge sul procedimento",
    "art. 7 legge Gelli, 2017, l. 24/2017", "art. 41-bis ordinamento penitenziario, art. 41-bis l. 354/1975",
    "art. 1129 c.c. come modificato dalla l. 220/2012, art. 9, legge sul condominio", "art. 122 codice del consumo, d.lgs. 206/2005, art. 122",
    "art. 7 comma 1 lett. d. l. 241/1990", "art. 6 d.lgs. 231/2001 (a norma dell'art. 11 della l. 300/2000)",
    "art. 29 d.lgs. 2 luglio 2010, n. 104 (Attuazione dell'articolo 44 della legge 18 giugno 2009, n. 69)",
    "art. 18 d.lgs. 267/2000 a norma dell'art. 31 l. 265/1999", "art. 36 d.lgs. 165/2001 abrogato dall'art. 1 l. 92/2012",
    "art. 7 l. 300/1970, commi 2 e 3, statuto dei lavoratori", "art. 2043 c.c. - art. 2059 c.c.", "art. 67 l. fall. (ora art. 166 CCII)",
    "art. 2043 c.c.", "artt. 2043 e 2059 c.c.", "art. 360, comma 1, n. 5, c.p.c.", "art. 7 l. 7 agosto 1990, n. 241",
    "art. 5 d.lgs. 9 aprile 2008, n. 81, comma 2", "art. 6, par. 1, lett. a) e b), GDPR", "art. 1129 c.c. (l. 220/2012)",
    "art. 80 codice dei contratti pubblici (d.lgs. 50/2016)", "art. 360 c.p.c. introdotto dal d.l. 83/2012",
    "art. 3 d.lgs. 23/2015 (Corte cost. 194/2018)", "violazione dell'art. 63, comma 2, disp. att. c.c.", "art. 2043 c.c. e art. 2059",
    "art. 1218 co. 1 e 2043 c.c.", "art. 5 pippo e art. 7 c.c.", "statuto dei lavoratori"]
# «D. L.» beside another act, or after the letter d of a list.
DL_AS_TYPED = [
    "art. 7 comma 1 lett. d. l. 241/1990", "art. 21 comma 2 lettere c. e d. l. 104/1992", "art. 7 comma 1 lett. a) e d. l. 241/1990", "art. 2, punto d. l. 241/1990",
    "art. 2 let. d. l. 241/1990", "art. 7 co 1, a) e d. l. 241/1990", "art. 7, c. 1, a) e d. l. 241/1990",
    "art. 7 r.d. 267/1942 rectius D. L. 34/2020", "art. 7 c.c. D. L. 34/2020", "D. L. 34/2020 e r.d. 267/1942, art. 7"]
SINGLES = [("2043", "c.c."), ("575", "codice penale"), ("360", "cpc"), ("24", "Cost."), ("7", "l. 241/1990"), ("5", "d.lgs. 9 aprile 2008, n. 81"), ("73", "d.P.R. n. 309 del 1990"),
           ("18", "statuto dei lavoratori"), ("13", "GDPR"), ("21", "TUF"), ("6", "reg. (UE) 2024/1689"), ("25-bis", "codice della crisi"), ("5", "D. L. 6 dicembre 2011, n. 201"), ("7", "c.d.s.")]

NUMBERED_NAMES = {"statuto dei lavoratori", "GDPR", "TUF", "codice della crisi", "c.d.s."}


@pytest.mark.parametrize("query", TWO)
def test_a_second_whole_citation_is_refused(query):
    assert two_citations(query)
    assert read_norm_query(query)[0] == {"refusal": "several_citations"}


def test_two_citations_in_every_order_and_however_joined():
    for (a, act), (b, other) in itertools.permutations(SINGLES, 2):
        for join in (" e ", " ed ", " nonché ", " e l'", ", e dell'", ", ", "; "):
            if join == ", " and a == b:
                continue  # may be one act written twice
            bare = join.rstrip("dell'") if "'" in join else join
            first = [f"{act}, art. {a}{join}art. {b} {other}"]
            if act in NUMBERED_NAMES and any(c.isdigit() for c in other):
                assert not two_citations(first.pop())  # may be one act, by its name and by its number
            for query in (f"art. {a} {act}{join}art. {b} {other}", f"art. {a}, comma 1, {act}{bare}{b} {other}", *first):
                assert two_citations(query), query


@pytest.mark.parametrize("query", OTHER)
def test_other_words_are_no_second_citation(query):
    assert not two_citations(query)


def test_dl_with_a_space_is_the_decree_law():
    for query in ("art. 83 D. L. n. 18/2020", "art. 83 d. l. 17 marzo 2020, n. 18", "art. 83 d. l. 18/2020"):
        found = read_norm_query(query)[0]
        assert (found["act_type"], found["act_number"], found["article"]) == ("decreto legge", "18", "83")
    assert read_norm_query("art. 5 l. 18/2020")[0]["act_type"] == "legge"
    for query in ("art. 7 comma 1 lett. d. l. 241/1990", "art. 21 comma 2 lettera d. l. 104/1992"):  # the letter d
        assert read_norm_query(query)[0]["act_type"] == "legge"
    assert [(c.act_type, c.act_number) for c in extract_citations("il D. L. 18/2020 e la lettera d. l. 104/1992") if c.act_number] == [("decreto legge", "18"), ("legge", "104")]
    for text in ("punto d. l. 104/1992", "lettere a, b, d. l. 104/1992"):
        assert [c.act_type for c in extract_citations(text) if c.act_number] == ["legge"]
    assert decree_law("art. 5 D. L. n. 201/2011, conv. in L. n. 214/2011") == "art. 5 d.l. n. 201/2011"
    for query in DL_AS_TYPED:
        assert decree_law(query) == query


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
        two_citations((head + unit * 300)[:499] + "¦")
        assert time.perf_counter() - started < 0.1
