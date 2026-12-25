"""Words that hold more than one citation: the search shows the readings and opens none (design of 25 December 2026).
What may open alone is a short closed list, tested here one by one. The web's half: `severalCitations.test.ts`."""
import itertools
import time

import pytest

from visualex_api.tools.act_beside_name import OWN
from visualex_api.tools.map import NORMATTIVA_URN_CODICI
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query

CONTRACTS, CRISIS = "codice dei contratti pubblici", "codice della crisi d'impresa e dell'insolvenza"
# (article, act as typed, what it is)
SINGLES = [("2043", "c.c.", "codice civile"), ("575", "codice penale", "codice penale"), ("360", "cpc", "codice di procedura civile"),
           ("24", "Cost.", "costituzione"), ("7", "l. 241/1990", "241"), ("5", "d.lgs. 9 aprile 2008, n. 81", "81"), ("5", "d.lgs. 31/03/1998 n. 80", "80"),
           ("2", "d.m. 55/2014", "55"), ("18", "statuto dei lavoratori", "300"), ("13", "GDPR", "679"), ("21", "TUF", "58"), ("194", "TUEL", "267"),
           ("6", "reg. (UE) 2024/1689", "1689"), ("25-bis", "codice della crisi", CRISIS), ("94", "codice appalti", CONTRACTS), ("9", "r.d. n. 12 del 1941", "12"),
           ("31", "dpr 380/01", "380"), ("4", "d.l. 18 ottobre 2012, n. 179", "179"), ("3", "legge 104", "104")]
JOINS = [" e ", ", ", "; ", " ", " e l'", " in relazione all'", " in combinato disposto con l'", " o ", " nonché ", " ex ", " (", " / ", " - ", ", già ", " vs "]


def said(parsed):
    return {parsed["act_type"].casefold(), parsed.get("act_number")}, parsed.get("article")


def test_two_citations_open_nothing_and_are_both_shown():
    for (a, act, is_a), (b, other, is_b) in itertools.permutations(SINGLES, 2):
        for join in JOINS:
            for query in (f"art. {a} {act}{join}art. {b} {other}", f"{act} art. {a}{join}{other} art. {b}"):
                assert read_norm_query(query)[0] is None, query
                shown = [said(c["parsed"]) for c in ambiguous_choices(query) or []]
                for article, what in ((a, is_a), (b, is_b)):
                    assert any(what.casefold() in acts and found == article for acts, found in shown), (query, shown)


def test_one_article_beside_two_acts_opens_nothing():
    for (a, act, is_a), (_, other, is_b) in itertools.permutations(SINGLES, 2):
        for join in (" (", ", ", " e ", " ", " ex ", ", ante ", ", riformulato dal ", " che ha sostituito il ", " / ", ", abrogato dal "):
            query = f"art. {a} {act}{join}{other}"
            assert read_norm_query(query)[0] is None, query
            shown = [said(c["parsed"]) for c in ambiguous_choices(query) or []]
            assert is_a.casefold() in shown[0][0] and any(is_b.casefold() in acts for acts, _ in shown), (query, shown)


@pytest.mark.parametrize("query,rows", [
    ("art. 7 l. 241/1990 e art. 2043 c.c.", ["art. 7, l. n. 241 del 1990", "art. 2043 c.c."]),
    ("art. 1129 c.c. (l. 220/2012)", ["art. 1129 c.c.", "art. 1129, l. n. 220 del 2012"]),
    ("art. 80 codice appalti (d.lgs. 56/2017)", ["art. 80, d.lgs. 31 marzo 2023, n. 36", "art. 80, d.lgs. 18 aprile 2016, n. 50", "art. 80, d.lgs. n. 56 del 2017"]),
    ("art. 83 codice dei contratti pubblici, come modificato dal d.lgs. 56/2017",
     ["art. 83, d.lgs. 31 marzo 2023, n. 36", "art. 83, d.lgs. 18 aprile 2016, n. 50", "art. 83, d.lgs. n. 56 del 2017"]),
    ("art. 94 codice dei contratti pubblici che ha sostituito il d.lgs. 50/2016", ["art. 94, d.lgs. 31 marzo 2023, n. 36", "art. 94, d.lgs. n. 50 del 2016"]),
    ("art. 2-ter codice privacy introdotto dal d.lgs. 101/2018", ["art. 2-ter, d.lgs. 30 giugno 2003, n. 196", "art. 2-ter, d.lgs. n. 101 del 2018"]),
    ("art. 5 d.lgs. 136/2024 (correttivo codice della crisi)", ["art. 5, d.lgs. n. 136 del 2024", "art. 5, d.lgs. 12 gennaio 2019, n. 14"]),
    ("art. 80 codice dei contratti pubblici 2016 (d.lgs. 56/2017)", ["art. 80, d.lgs. 18 aprile 2016, n. 50", "art. 80, d.lgs. n. 56 del 2017"]),
    ("art. 18 statuto dei lavoratori (l. 92/2012 e l. 108/1990)", ["art. 18, l. n. 300 del 1970", "art. 18, l. n. 92 del 2012", "art. 18, l. n. 108 del 1990"]),
    ("art. 120 TUB (d.l. 18/2016, conv. in l. 49/2016)", ["art. 120, d.lgs. n. 385 del 1993", "art. 120, d.l. n. 18 del 2016"]),
    ("art. 186 cds e d.p.r. 495/1992", ["art. 186, d.lgs. 30 aprile 1992, n. 285", "art. 186, d.p.r. n. 495 del 1992"]),
    # As courts write them.
    ("art. 295 c.p.c. (o 296 c.p.c.)", ["art. 295 c.p.c.", "art. 296 c.p.c."]), ("artt. 2087, 2118 e 2119 c.c., 2, 3, 4 Cost.", ["artt. 2087, 2118, 2119 c.c.", "artt. 2, 3, 4 Cost."]),
    ("artt. 1, comma 346, legge n. 311 del 2004, 3, commi 8, 9 e 10, d. lgs. n. 23 del 2011", ["art. 1, l. n. 311 del 2004", "art. 3, d.lgs. n. 23 del 2011"]),
    ("art. 337 cod. pen. e 186, comma 7, codice della strada", ["art. 337 c.p.", "art. 186, d.lgs. 30 aprile 1992, n. 285"]),
    ("artt. 589-bis cod. pen. e 186 del decreto legislativo 30 aprile 1992, n. 285 (Nuovo codice della strada)", ["art. 589-bis c.p.", "art. 186, d.lgs. 30 aprile 1992, n. 285"]),
    ("2043 c.c. e 2059 c.c.", ["art. 2043 c.c.", "art. 2059 c.c."]), ("art. 2043 c.c., art. 2059", ["art. 2043 c.c.", "art. 2059 c.c."]),
    ("art. 3 e art. 24 della Costituzione", ["art. 3 Cost.", "art. 24 Cost."]),
    ("art. 5 d.lgs. 231 e art. 25 c.p.", ["art. 5 d.lgs. 231", "art. 25 c.p."]), ("c.c. e c.p.", ["c.c.", "c.p."]),
    ("art. 5 l. 102/2023 c.p.i.", ["art. 5, l. n. 102 del 2023", "art. 5, d.lgs. 10 febbraio 2005, n. 30"]),
    # One of the two cannot be told: its row is missing, and the other still waits to be chosen.
    ("art. 5 pippo e art. 7 c.c.", ["art. 7 c.c."]), ("artt. 3 Cost. e 14 CEDU", ["art. 3 Cost."])])
def test_the_rows(query, rows):
    assert read_norm_query(query)[0] is None
    assert [c["name"] for c in ambiguous_choices(query) or []] == rows


def key(query):
    found = read_norm_query(query)[0]
    # The tables give some codes their decree's number: the name says it all.
    named = found and found["act_type"].casefold() in OWN
    return found and (found["act_type"].casefold(), None if named else found.get("act_number"), "" if named else str(found.get("date") or "")[:4], found["article"])


@pytest.mark.parametrize("name,act", [
    ("Statuto dei lavoratori", "l. 300/1970"), ("GDPR", "reg. UE 2016/679"), ("TUF", "d.lgs. 24 febbraio 1998, n. 58"), ("TUB", "d.lgs. n. 385 del 1993"),
    ("TUEL", "d.lgs. 267/2000"), ("TUSL", "d.lgs. 81/2008"), ("legge fallimentare", "r.d. 267/1942"), ("TUIR", "d.P.R. 917/1986"), ("TUA", "d.lgs. 152/2006"),
    ("legge 104", "l. 104/1992"), ("codice dell'ambiente", "d.lgs. 152/2006")])
def test_an_act_written_by_name_and_number_is_one(name, act):
    number = key(f"art. 5 {act}")
    for query in (f"art. 5 {name} ({act})", f"art. 5 {act} ({name})", f"art. 5 {name}, {act}", f"art. 5 {name} di cui al {act}", f"{name} ({act}), art. 5"):
        assert key(query)[1:] == number[1:] or name == "codice dell'ambiente" and key(query)[3] == "5", query


def test_every_code_beside_its_own_decree_is_the_code():
    for name, urn in NORMATTIVA_URN_CODICI.items():
        if ";" not in urn or name.startswith(("disposizioni", "norme di", "regolamento", "approvazione", "codici penali")):
            continue
        kind, rest = urn.split(":", 1)
        year, number = rest[:4], rest.split(";")[1].split(":")[0]
        for query in (f"art. 5 {name} ({kind.replace('.', ' ')} n. {number} del {year})", f"art. 5 {name}, {kind.replace('.', ' ')} {number}/{year}"):
            assert key(query) and (key(query)[0], key(query)[3]) == (name.casefold(), "5"), query


@pytest.mark.parametrize("query,expected", [
    # The version its number says.
    ("art. 80 codice dei contratti pubblici (d.lgs. 50/2016)", ("decreto legislativo", "50", "2016", "80")),
    ("art. 80 d.lgs. 50/2016 (codice dei contratti pubblici)", ("decreto legislativo", "50", "2016", "80")),
    ("art. 38 codice appalti, approvato con d.lgs. 163/2006", ("decreto legislativo", "163", "2006", "38")),
    ("art. 13 codice privacy (l. 675/1996)", ("legge", "675", "1996", "13")),
    ("art. 80 codice dei contratti pubblici (d.lgs. 50/2016), come modificato dal d.lgs. 56/2017", ("decreto legislativo", "50", "2016", "80")),
    # Amended by: the act written before.
    ("art. 360 c.p.c. introdotto dal d.l. 83/2012", ("codice di procedura civile", None, "", "360")),
    ("art. 360 c.p.c., come modificato dalla l. 134/2012 e dal d.lgs. 149/2022", ("codice di procedura civile", None, "", "360")),
    ("art. 360 c.p.c. introdotto dal d.l. 83/2012, conv. in l. 134/2012", ("codice di procedura civile", None, "", "360")),
    ("art. 18 statuto dei lavoratori come modificato dall'art. 1 l. 92/2012", ("legge", "300", "1970", "18")),
    ("art. 337-ter c.c. aggiunto dall'art. 55 d.lgs. 154/2013", ("codice civile", None, "", "337-ter")),
    ("art. 80 d.lgs. 18 aprile 2016, n. 50, come modificato dal d.lgs. 56/2017", ("decreto legislativo", "50", "2016", "80")),
    ("art.7 Legge n.241 del 1990, come modificata ed integrata dalla Legge n.15 del 2005", ("legge", "241", "1990", "7")),
    ("art. 56-bis legge 24 novembre 1981, n. 689, come modificato ad opera del d.lgs. 10 ottobre 2022, n. 150", ("legge", "689", "1981", "56-bis")),
    ("art. 18 Statuto dei Lavoratori (Legge 300/1970 come modificata dalla L. 92/2012)", ("legge", "300", "1970", "18")),
    ("art. 32 della legge 183 del 2010, come modificato con d.l. n. 225 del 2010", ("legge", "183", "2010", "32")),
    ("art. 360 c.p.c., sostituito con l. 134/2012", ("codice di procedura civile", None, "", "360")),
    ("art. 360 c.p.c. (così modificato con il d.lgs. 149/2022)", ("codice di procedura civile", None, "", "360")),
    ("art. 38 c.p.c. come modificato dal d. lgs. 164/24", ("codice di procedura civile", None, "", "38")),
    ("art. 201 del d.lgs. n. 285/1992, recante il nuovo “Codice della strada”", ("codice della strada", None, "", "201")),
    # A decree-law and its conversion.
    *((f"art. 83 d.l. 18/2020{how} l. 27/2020{end}", ("decreto legge", "18", "2020", "83")) for how, end in (
        (", conv. in", ""), (" conv. con mod. dalla", ""), (", convertito, con modificazioni, dalla", ""), (" (conv., con modif., in", ")"), (", convertito in legge dalla", ""),
        (", conv.", ""), (", convertito con modificazioni dall'art. 1, comma 1, della", ""), (", conv. con modificazioni nella", ""), (", convertito con", ""))),
    ("art. 83 d.l. 17 marzo 2020, n. 18, convertito, con modificazioni, dalla l. 24 aprile 2020, n. 27", ("decreto legge", "18", "2020", "83")),
    # One list is one citation; a subject is no act.
    ("artt. 2043 e 2059 c.c.", ("codice civile", None, "", "2043,2059")), ("artt. 2, comma 1, e 13 c.p.", ("codice penale", None, "", "2,13")),
    ("artt. 2043, 2° comma, e 2059 c.c.", ("codice civile", None, "", "2043,2059")), ("artt. 5, 6 n. 2, e 7 c.p.", ("codice penale", None, "", "5,6,7")),
    ("artt. 360 e 9 co. 1 cpv c.p.c.", ("codice di procedura civile", None, "", "360,9")), ("art. 166 c.p.c. del convenuto", ("codice di procedura civile", None, "", "166")), ("art. 195 c.p.c. ctu", ("codice di procedura civile", None, "", "195")),
    ("art. 1571 c.c. locazioni abitative", ("codice civile", None, "", "1571")), ("art. 61 n. 1 bis e 2 c.p.", ("codice penale", None, "", "61"))])
def test_what_opens_alone(query, expected):
    assert key(query) == expected


@pytest.mark.parametrize("query,number,day", [
    ("art. 5 d.lgs. 31/03/2023 n. 36 codice dei contratti pubblici", "36", "2023-03-31"), ("art. 5 codice del consumo d.lgs. 06/09/2005 n. 206", "206", "2005-09-06"),
    ("art. 5 codice della strada d.lgs. 30/04/1992 n. 285", "285", "1992-04-30"), ("tuf, d.lgs. 24 febbraio 1998, n. 58, art. 1", "58", "1998-02-24")])
def test_a_day_is_never_an_acts_number(query, number, day):
    found = read_norm_query(query)[0]
    assert (found["act_number"], found["date"]) == (number, day)


def test_modified_with_asks_beside_a_name_of_several_acts_and_when_it_is_the_act_that_amends():
    for query in ("art. 83 codice degli appalti, modificato con d.lgs. 56/2017", "art. 1 d.lgs. 149/2022, che ha sostituito con l. 134/2012",
                  "art. 211 d.lgs. 50/2016, interpolato dal d.lgs. 56/2017", "art. 6 l. 149/2001, recante «Modifiche alla l. 184/1983»"):
        assert read_norm_query(query)[0] is None, query


def test_the_contracts_code_is_the_one_in_force_in_both_spellings():
    for form in ("art. 94 {}", "{} art. 94", "art. 94, comma 2, {}", "art. 94 del {}", "{}, art. 94", "94 {}"):
        one, other = (read_norm_query(form.format(name))[0] for name in ("codice appalti", "codice degli appalti"))
        assert one == other and one["act_type"] == "codice dei contratti pubblici", form
    for name in ("codice appalti", "codice degli appalti"):
        assert key(f"art. 80 {name} (d.lgs. 50/2016)") == ("decreto legislativo", "50", "2016", "80")
        assert key(f"art. 38 vecchio {name}")[1] == "163"


@pytest.mark.parametrize("query", ["art. 5 jobs act n. 22/2015", "art. 80 codice dei contratti n. 50", "artt. 360, comma 1, n. 3 e 366, comma 1, n. 6 c.p.c."])
def test_a_number_left_over_is_not_passed_in_silence(query):
    assert read_norm_query(query)[0] is None


async def test_the_route_answers_the_rows_and_no_reading():
    import app as app_module
    controller = app_module.NormaController()
    async with controller.app.test_request_context("/parse_query", method="POST", json={"query": "art. 7 l. 241/1990 e art. 2043 c.c."}):
        answer = await (await controller.parse_query()).get_json()
    assert answer["recognized"] is False and answer["parsed"] is None
    assert [(c["parsed"]["article"], c["display"]) for c in answer["ambiguous"]] == [("7", "l. n. 241 del 1990"), ("2043", "c.c.")]


@pytest.mark.parametrize("unit", ["( ", " ", ", ", ",( ", "1 e ", "art. 1, comma 1, ", "come modificato ", "modificato dall'art. 1 ", "conv. con mod. ", "c. ", "c.p. ", "d.lgs. ",
                                  "31/03/", "codice dei ", "reg. ", "1-bis ", "art. 1 c.c. e ", "e dal ", "primo comma "])
def test_the_time_grows_with_the_words(unit):
    def cost(size):
        words = ("art. 5 c.c. " + unit * size)[:size]
        times = []
        for _ in range(3):
            started = time.perf_counter()
            read_norm_query(words), ambiguous_choices(words)
            times.append(time.perf_counter() - started)
        return min(times)

    assert cost(500) < 0.25
    assert cost(20_000) < 0.5
