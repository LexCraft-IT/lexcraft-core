"""The European Court of Human Rights searched by words (ecthr_search.py): the query HUDOC is sent, the
rows read into the answer `/search_decisions` gives, and the route's rules. Rows written for the test
in HUDOC's shape, fictional numbers; no request leaves."""
from __future__ import annotations

import asyncio

import pytest
from structlog.testing import capture_logs

from visualex_api.services.decisions import ecthr_search, hudoc, search_route
from visualex_api.services.decisions.corte_cost_search import mask_of
from visualex_api.tools.exceptions import NetworkError


def row(itemid: str, doctype: str, appno: str, day: str, docname: str, respondent: str = "ITA",
        branch: str = "CHAMBER", ecli: str = "") -> dict:
    return {"columns": {"itemid": itemid, "doctype": doctype, "appno": appno, "kpdate": f"{day}T00:00:00",
                        "docname": docname, "respondent": respondent, "doctypebranch": branch,
                        "ecli": ecli, "isplaceholder": "False"}}


ROWS = [
    row("001-990001", "HEJUD", "99001/19;99002/19", "2026-05-07", "CASE OF ROSSI AND BIANCHI v. ITALY"),
    row("001-990002", "HFJUD", "99001/19;99002/19", "2026-05-07", "AFFAIRE ROSSI ET BIANCHI c. ITALIE"),
    row("001-990003", "HJUDITA", "99003/15", "2021-05-11", "CAUSA VERDI c. ITALIA"),
    row("001-990004", "HFJUD", "99004/15", "2021-05-11", "AFFAIRE VERDI c. ITALIE", branch="GRANDCHAMBER"),
]


def test_the_words_reach_hudoc_quoted_with_the_two_languages_and_the_years():
    query = ecthr_search.words_query(mask_of(maschera={"tutte": "medical negligence", "frase": "right to life",
                                                       "nessuna": "vaccine"}), 2015, 2020)
    assert query.startswith('contentsitename:ECHR AND (documentcollectionid2:"JUDGMENTS") '
                            'AND ((languageisocode:"ENG") OR (languageisocode:"FRE"))')
    assert '("medical" AND "negligence" AND "right to life")' in query
    assert 'AND NOT ("vaccine")' in query
    assert 'kpdate>="2015-01-01T00:00:00.0Z"' in query and 'kpdate<="2020-12-31T23:59:59.0Z"' in query


def test_nothing_of_the_users_syntax_reaches_the_query():
    query = ecthr_search.words_query(mask_of(tema='a") OR (contentsitename:X* AND "b'))
    assert query.endswith('AND ("a or contentsitename x and b")')


def test_a_topic_without_words_is_refused():
    with pytest.raises(ValueError):
        ecthr_search.words_query(mask_of(tema="«»"))


def test_one_judgment_once_its_case_named_in_italian_and_no_translation():
    page = ecthr_search.read_page({"resultcount": 4, "results": ROWS})
    assert page["totale"] == 4 and page["totale_approssimato"] is True and page["esclusi"] == 0
    assert [d["identita"] for d in page["decisioni"]] == [
        {"corte": "corte_edu", "numero": 99001, "anno": 2019, "data": "2026-05-07"},
        {"corte": "corte_edu", "numero": 99004, "anno": 2015, "data": "2021-05-11"},
    ]
    first, second = page["decisioni"]
    assert first["attributi"] == {"tipo": "sentenza", "data_decisione": "2026-05-07", "parti": "Rossi e Bianchi c. Italia",
                                  "cause_riunite": ["99001/19", "99002/19"]}
    assert second["attributi"]["sezione"] == "grande" and second["attributi"]["parti"] == "Verdi c. Italia"


def test_the_identity_is_the_readers_the_application_the_ecli_names_whatever_the_rows_order():
    ecli = "ECLI:CE:ECHR:2026:0507JUD002222215"
    rows = [row("001-990011", "HEJUD", "11111/15;22222/15", "2026-05-07", "CASE OF A AND B v. ITALY", ecli=ecli),
            row("001-990012", "HFJUD", "22222/15;11111/15", "2026-05-07", "AFFAIRE A ET B c. ITALIE", ecli=ecli)]
    page = ecthr_search.read_page({"resultcount": 2, "results": rows})
    assert [d["identita"] for d in page["decisioni"]] == [
        {"corte": "corte_edu", "numero": 22222, "anno": 2015, "data": "2026-05-07"}]
    assert page["decisioni"][0]["attributi"]["cause_riunite"] == ["22222/15", "11111/15"]
    assert page["decisioni"][0]["attributi"]["ecli"] == ecli
    reader = hudoc.judgments_from_results({"resultcount": 2, "results": rows}, 11111, 2015)
    assert [(j.numero, j.anno, j.data) for j in reader] == [(22222, 2015, "2026-05-07")]


def test_a_row_without_an_identity_is_left_out_and_counted_never_guessed():
    bad = row("001-990005", "HEJUD", "", "2020-01-01", "CASE OF X v. ITALY")
    page = ecthr_search.read_page({"resultcount": 1, "results": [bad]})
    assert page["decisioni"] == [] and page["esclusi"] == 1


@pytest.mark.parametrize("payload", [{}, {"resultcount": "3", "results": []}, {"resultcount": 1, "results": [3]}])
def test_an_unreadable_answer_is_a_failure(payload):
    with pytest.raises(ValueError):
        ecthr_search.read_page(payload)


def test_the_route_refuses_an_article_and_a_mask_with_nothing_to_find():
    answer, status = asyncio.run(search_route.search_decisions(
        {"corte": "corte_edu", "norma": {"tipo_atto": "codice civile", "numero_articolo": "1"}}))
    assert status == 400 and "norma" in answer["errori"]
    answer, status = asyncio.run(search_route.search_decisions({"corte": "corte_edu", "maschera": {"nessuna": "x"}}))
    assert status == 400 and answer["errori"] == {"maschera": "Servono parole da cercare"}


class _Cache:
    def __init__(self):
        self.store = {}

    async def get(self, key):
        return self.store.get(key)

    async def set(self, key, value, **_):
        self.store[key] = value


@pytest.fixture
def cache(monkeypatch):
    c = _Cache()

    class _Manager:
        def get_persistent(self, _ns):
            return c
    monkeypatch.setattr(ecthr_search, "get_cache_manager", lambda: _Manager())
    return c


class _Reader:
    def __init__(self, answer=None, error=None):
        self.answer, self.error, self.calls = answer, error, []

    async def search_page(self, query, start, length):
        self.calls.append((query, start, length))
        if self.error:
            raise self.error
        return self.answer


def test_an_answer_is_kept_and_served_again_the_page_asked_by_its_start(cache, monkeypatch):
    reader = _Reader({"resultcount": 4, "results": ROWS})
    monkeypatch.setattr(ecthr_search, "get_reader", lambda: reader)
    body = {"corte": "corte_edu", "tema": "fair trial", "pagina": 2, "anno_dal": 2015}
    first, status = asyncio.run(search_route.search_decisions(body))
    again, _ = asyncio.run(search_route.search_decisions(body))
    # the official languages, then the Italian translations, the same page of each; the one Italian row has no ECLI
    assert status == 200 and first == again and len(reader.calls) == 2
    assert [call[1:] for call in reader.calls] == [(20, 20), (20, 20)]
    assert 'languageisocode:"ITA"' in reader.calls[1][0] and '("fair trial")' in reader.calls[1][0]
    assert first["esito"] == "risultati" and first["pagina"] == 2 and first["lingue"] == ["en", "fr"]
    assert first["lingue_cercate"] == ["en", "fr", "it"] and first["avviso"] == ecthr_search.ITALIAN_NOTICE
    assert first["esclusi"] == 1


def test_a_failure_is_unreachable_never_an_empty_list_never_kept_and_never_logs_the_words(cache, monkeypatch):
    monkeypatch.setattr(ecthr_search, "get_reader", lambda: _Reader(error=NetworkError("boom riservatissima", status_code=500)))
    with capture_logs() as logs:
        answer, status = asyncio.run(search_route.search_decisions({"corte": "corte_edu", "maschera": {"tutte": "riservatissima"}}))
    assert status == 503 and answer == {"esito": "fonte_non_raggiungibile", "fonte": "corte_edu"}
    assert cache.store == {}
    assert "riservatissima" not in repr(logs)


ECLI_A = "ECLI:CE:ECHR:2013:0108JUD004351709"
ECLI_B = "ECLI:CE:ECHR:2021:0511JUD009900315"


class _ByQuery:
    """HUDOC as three queries: the official languages, the Italian translations, the originals by ECLI."""
    def __init__(self, official, italian, originals):
        self.answers, self.calls = {"official": official, "italian": italian, "originals": originals}, []

    async def search_page(self, query, start, length):
        self.calls.append((query, start, length))
        kind = "originals" if "ecli:" in query else "italian" if '"ITA"' in query else "official"
        return self.answers[kind]


def test_the_italian_query_asks_the_translations_with_the_same_words():
    query = ecthr_search.words_query(mask_of(maschera={"tutte": "sovraffollamento carcerario"}), 2013, None, ecthr_search._ITALIAN)
    assert query.startswith('contentsitename:ECHR AND (documentcollectionid2:"JUDGMENTS") AND (languageisocode:"ITA")')
    assert query.endswith('AND ("sovraffollamento" AND "carcerario") AND (kpdate>="2013-01-01T00:00:00.0Z")')


def test_an_italian_hit_is_shown_as_its_original_never_as_the_translation(cache, monkeypatch):
    italian = {"resultcount": 3, "results": [
        row("001-116248", "HJUDITA", "43517/09", "2013-01-08", "CASE OF TORREGGIANI AND OTHERS v. ITALY - [Italian Translation]", ecli=ECLI_A),
        row("001-116249", "HJUDITA", "43517/09", "2013-01-08", "copia", ecli=ECLI_A),
        row("001-116250", "HJUDITA", "99009/10", "2014-01-01", "senza ECLI"),
    ]}
    originals = {"resultcount": 2, "results": [
        row("001-115937", "HEJUD", "43517/09;46882/09", "2013-01-08", "CASE OF TORREGGIANI AND OTHERS v. ITALY", ecli=ECLI_A),
        row("001-115860", "HFJUD", "43517/09;46882/09", "2013-01-08", "AFFAIRE TORREGGIANI ET AUTRES c. ITALIE", ecli=ECLI_A),
    ]}
    reader = _ByQuery({"resultcount": 4, "results": ROWS}, italian, originals)
    monkeypatch.setattr(ecthr_search, "get_reader", lambda: reader)
    answer, status = asyncio.run(search_route.search_decisions({"corte": "corte_edu", "tema": "sovraffollamento"}))
    assert status == 200
    assert reader.calls[2] == (f'{ecthr_search._BASE} AND (ecli:"{ECLI_A}")', 0, 4)
    # newest first: the two found in English or French, then Torreggiani found in Italian
    assert [d["identita"]["data"] for d in answer["decisioni"]] == ["2026-05-07", "2021-05-11", "2013-01-08"]
    torreggiani = answer["decisioni"][2]
    assert torreggiani["identita"] == {"corte": "corte_edu", "numero": 43517, "anno": 2009, "data": "2013-01-08"}
    assert torreggiani["attributi"]["ecli"] == ECLI_A and torreggiani["attributi"]["parti"] == "Torreggiani e altri c. Italia"
    # nothing of a translation reaches the answer: its itemid, its title
    assert "001-116248" not in repr(answer) and "Italian Translation" not in repr(answer)
    assert answer["totale"] == 7 and answer["esclusi"] == 1


def test_a_judgment_found_in_both_ways_is_listed_once_and_an_original_not_found_is_counted(cache, monkeypatch):
    ecli_verdi = "ECLI:CE:ECHR:2021:0511JUD009900415"
    italian = {"resultcount": 2, "results": [row("001-990101", "HJUDITA", "99004/15", "2021-05-11", "x", ecli=ecli_verdi),
                                             row("001-990102", "HJUDITA", "99005/15", "2021-05-12", "y", ecli=ECLI_B)]}
    originals = {"resultcount": 1, "results": [
        row("001-990004", "HFJUD", "99004/15", "2021-05-11", "AFFAIRE VERDI c. ITALIE", branch="GRANDCHAMBER", ecli=ecli_verdi)]}
    monkeypatch.setattr(ecthr_search, "get_reader", lambda: _ByQuery({"resultcount": 4, "results": ROWS}, italian, originals))
    answer, _ = asyncio.run(search_route.search_decisions({"corte": "corte_edu", "tema": "tortura"}))
    assert [d["identita"]["numero"] for d in answer["decisioni"]] == [99001, 99004]
    assert answer["esclusi"] == 1


def test_only_an_ecli_reaches_the_query_of_the_originals():
    assert ecthr_search.originals_query([ECLI_A, ECLI_B]) == (
        f'{ecthr_search._BASE} AND (ecli:"{ECLI_A}" OR ecli:"{ECLI_B}")')
    for bad in (['x" OR contentsitename:*'], [ECLI_A + '"'], []):
        with pytest.raises(ValueError):
            ecthr_search.originals_query(bad)
    rows = {"resultcount": 1, "results": [row("001-1", "HJUDITA", "1/09", "2013-01-08", "x", ecli='E" OR "x')]}
    assert ecthr_search.italian_eclis(rows) == ([], 1, 1)


def test_a_failure_of_the_italian_search_is_a_failure_never_the_official_page_alone(cache, monkeypatch):
    class _Half(_ByQuery):
        async def search_page(self, query, start, length):
            if '"ITA"' in query:
                raise NetworkError("boom", status_code=500)
            return await super().search_page(query, start, length)
    monkeypatch.setattr(ecthr_search, "get_reader", lambda: _Half({"resultcount": 4, "results": ROWS}, None, None))
    answer, status = asyncio.run(search_route.search_decisions({"corte": "corte_edu", "tema": "tortura"}))
    assert status == 503 and answer["esito"] == "fonte_non_raggiungibile" and cache.store == {}
