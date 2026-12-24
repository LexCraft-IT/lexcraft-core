"""A code's name and an act with its number side by side (24 December 2026): a name that has meant several acts gives way
to the version written with it, one that means a single act stands. The web's twin: `actBesideName.test.ts`."""
import time

import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.map import NORMATTIVA_URN_CODICI
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query

SEVERAL = {"codice dei contratti pubblici", "codice della crisi d'impresa e dell'insolvenza",
           "codice in materia di protezione dei dati personali", "codice della strada"}
#: Read as the numbered act before their name is found, as before this rule: long titles nobody types.
TITLES = {"codici penali militari di pace e di guerra", "regolamento di esecuzione e di attuazione del nuovo codice della strada.",
          "disposizioni di coordinamento, transitorie e di attuazione dei Codici penali militari di pace e di guerra"}
FORMS = ["art. 5 {n} ({a})", "art. 5 {n} {a}", "art. 5 {n}, {a}", "art. 5 {n} di cui al {a}", "art. 5 {n}, come modificato dal {a}"]


def key(params):
    return params["act_type"], params.get("act_number"), str(params.get("date") or "")[:4], params["article"]


def test_a_code_of_one_meaning_stands_beside_another_act():
    for name in NORMATTIVA_URN_CODICI:
        if name in SEVERAL or name in TITLES:
            continue
        alone = read_norm_query(f"art. 5 {name}")[0]
        for form in FORMS:
            for act in ("d.lgs. 101/2018", "l. 11 dicembre 2012, n. 220"):
                query = form.format(n=name, a=act)
                found = read_norm_query(query)[0]
                assert found and key(found) == key(alone), query
                assert "n. 101 del 2018" in found["notice"] or "n. 220 del 2012" in found["notice"], query


@pytest.mark.parametrize("query,expected", [
    ("art. 1129 c.c. (l. 220/2012)", ("codice civile", None, "", "1129")),
    ("art. 117 TUB (d.lgs. 72/2016)", ("decreto legislativo", "385", "1993", "117")),
    ("art. 21 TUF, d.lgs. 129/2017", ("decreto legislativo", "58", "1998", "21")),
    ("art. 117 Cost. (l. cost. 3/2001)", ("costituzione", None, "", "117")),
    ("art. 18 statuto dei lavoratori (l. 92/2012)", ("legge", "300", "1970", "18")),
    # A name with several meanings: the version its number says.
    ("art. 80 codice dei contratti pubblici (d.lgs. 50/2016)", ("decreto legislativo", "50", "2016", "80")),
    ("art. 80 codice dei contratti pubblici 50/2016", ("decreto legislativo", "50", "2016", "80")),
    ("art. 38 codice appalti, d.lgs. 163/2006", ("decreto legislativo", "163", "2006", "38")),
    ("art. 67 codice della crisi (r.d. 267/1942)", ("regio decreto", "267", "1942", "67")),
    ("art. 67 legge fallimentare (r.d. 267/1942)", ("regio decreto", "267", "1942", "67")),
    ("art. 67 legge fallimentare (d.lgs. 14/2019)", ("decreto legislativo", "14", "2019", "67")),
    ("art. 13 codice privacy (l. 675/1996)", ("legge", "675", "1996", "13")),
    ("art. 5 codice della strada d.P.R. 15 giugno 1959, n. 393", ("decreto del presidente della repubblica", "393", "1959", "5")),
    # The act written first has the article.
    ("art. 80 d.lgs. 50/2016 codice dei contratti pubblici", ("decreto legislativo", "50", "2016", "80")),
    ("art. 5 d.lgs. 136/2024 (correttivo codice della crisi)", ("decreto legislativo", "136", "2024", "5")),
    ("art. 5 l. 220/2012 c.c.", ("legge", "220", "2012", "5")),
    # A decree's nickname names a different act each time: its number says which.
    ("art. 2 decreto sicurezza (d.l. 48/2025)", ("decreto legge", "48", "2025", "2")),
    ("art. 1 legge di bilancio (l. 199/2025)", ("legge", "199", "2025", "1")),
    # As courts write them.
    ("art. 36, comma 4, del Codice dei contratti pubblici di cui al d.lgs. n. 36 del 2023", ("codice dei contratti pubblici", None, "", "36")),
    ("art. 38, comma 2-bis del Codice dei contratti pubblici di cui al decreto legislativo 12 aprile 2006, n. 163", ("decreto legislativo", "163", "2006", "38")),
    ("art. 366, comma 1, n. 6 c.p.c., come novellato dal d.lgs. n. 149 del 2022", ("codice di procedura civile", None, "", "366")),
    ("art. 120, comma 2, c.p.a. (modificato dal d.lgs. n. 36/2023)", ("codice del processo amministrativo", None, "", "120")),
    ("art. 43 comma 3 della legge fallimentare, inserito dal D.Lgs. 9 gennaio 2006, n. 5", ("regio decreto", "267", "1942", "43"))])
def test_what_the_search_reads(query, expected):
    act, number, year, article = key(read_norm_query(query)[0])
    assert (act, article) == (expected[0], expected[3])
    assert expected[1] is None or (number, year) == expected[1:3]


@pytest.mark.parametrize("query,acts", [("art. 80 codice appalti (d.lgs. 56/2017)", {None, "56"}), ("art. 25-bis codice della crisi (d.lgs. 136/2024)", {None, "136"}),
                                        ("art. 2-septies codice privacy (d.lgs. 101/2018)", {None, "101"})])
def test_a_name_of_several_acts_beside_another_one_is_asked(query, acts):
    assert read_norm_query(query)[0] is None
    choices = ambiguous_choices(query)
    assert len(choices) == 2 and all(c["parsed"]["article"] and c["display"] for c in choices)
    assert choices[1]["parsed"]["act_number"] in acts


@pytest.mark.parametrize("kept,asked", [({"2043", "1129"}, False), ({"2043"}, True), (None, False)])
async def test_the_search_asks_when_the_article_is_not_in_the_act_that_stands(monkeypatch, kept, asked):
    import app as app_module

    async def cached(url):
        return kept is not None and "1942-03-16;262" in url

    async def tree(url, **_):
        assert "1942-03-16;262" in url
        return [{"numero": n, "allegato": "2"} for n in kept], len(kept), {}

    monkeypatch.setattr(app_module, "tree_is_cached", cached)
    monkeypatch.setattr(app_module, "get_tree", tree)
    controller = app_module.NormaController()

    async def nothing(*_, **__):
        return []

    monkeypatch.setattr(controller, "create_norma_visitata_from_data", nothing)
    async with controller.app.test_request_context("/parse_query", method="POST", json={"query": "art. 1129 c.c. (l. 220/2012)"}):
        answer = await (await controller.parse_query()).get_json()
    if asked:
        assert [c["parsed"].get("act_number") for c in answer["ambiguous"]] == [None, "220"] and not answer["recognized"]
    else:
        assert answer["parsed"]["act_type"] == "codice civile" and "220" in answer["notice"]


@pytest.mark.parametrize("text,expected", [
    ("l’art. 80 del codice dei contratti pubblici (d.lgs. 18 aprile 2016, n. 50)", [("decreto legislativo", "50", "80")]),
    ("art. 80 codice dei contratti pubblici di cui al d.lgs. 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 80, comma 5, del codice dei contratti pubblici, d.lgs. n. 50 del 2016", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici 50/2016", [("decreto legislativo", "50", "80")]),
    ("dell’art. 36, comma 4, del Codice dei contratti pubblici di cui al d.lgs. n. 36 del 2023", [("codice dei contratti pubblici", None, "36")]),
    ("art. 80 del codice dei contratti pubblici (d.lgs. 56/2017)", []),
    ("art. 2043 c.c. (r.d. 16 marzo 1942, n. 262)", [("codice civile", None, "2043")]),
    ("art. 1129 c.c. (l. 220/2012)", [("codice civile", None, "1129")]),
    ("dell'art. 366, comma 1, n. 6 c.p.c., come novellato dal d.lgs. n. 149 del 2022", [("codice di procedura civile", None, "366")]),
    ("art. 2043 c.c., l. 241/1990", [("codice civile", None, "2043")])])
def test_the_links_in_a_text(text, expected):
    assert [(c.act_type, c.act_number, c.article) for c in extract_citations(text) if c.article] == expected


def test_the_day_written_in_full_is_kept():
    for query, day in (("art. 5 d.lgs. 13 settembre 2024, n. 136, codice della crisi", "2024-09-13"), ("tuf, d.lgs. 24 febbraio 1998, n. 58, art. 1", "1998-02-24")):
        assert read_norm_query(query)[0]["date"] == day


def test_a_long_text_costs_no_backtracking():
    started = time.perf_counter()
    extract_citations("art. 5 codice della strada " + " " * 20000 + "(d.lgs. " + "1 " * 20000 + "art. 5 codice privacy (come modificato " * 4000)
    read_norm_query("art. 5 c.c. (" + "come modificato " * 12)
    assert time.perf_counter() - started < 5
