"""The Corte costituzionale searched by words from its local index, and the masks (design
2026-12-12-case-law-search §B, §C). Synthetic records only: no bundle is downloaded."""
from __future__ import annotations

import asyncio
import contextlib
import os
import time
from datetime import date
from pathlib import Path

import pytest

from visualex_api.services.decisions import corte_cost_search as ccs
from visualex_api.services.decisions import search_route
from visualex_api.services.decisions.search import build_query, mask_clause


def rec(numero, anno, testo, tipo="S", dep="2020-03-01"):
    return {"numero_pronuncia": str(numero), "anno_pronuncia": str(anno), "tipologia_pronuncia": tipo,
            "data_deposito": dep, "relatore_pronuncia": "Rossi", "epigrafe": "", "testo": testo, "dispositivo": ""}


class FakeReader:
    def __init__(self, tmp: Path, by_year: dict[int, list[dict]]):
        self.cache_dir, self.by_year = tmp, by_year
        self.today = lambda: date(2021, 6, 1)

    async def _records(self, year):
        return self.by_year.get(year, []), False


@pytest.fixture
def index(tmp_path):
    reader = FakeReader(tmp_path, {
        2019: [rec(10, 2019, "La legittimità costituzionale del danno non patrimoniale e della perdita di chance.")],
        2020: [rec(42, 2020, "Questione sulla liquidazione giudiziale e sul danno ingiusto."),
               rec(43, 2020, "Il danno patrimoniale nella responsabilità precontrattuale.", tipo="O", dep="2020-05-02")],
    })
    return ccs.CorteCostIndex(reader, tmp_path / "index.sqlite3", today=reader.today)


def run(coro):
    return asyncio.run(coro)


def test_a_phrase_finds_its_decision_with_the_reader_s_identity_and_a_highlight(index):
    page = run(index.search(ccs.mask_of(tema="liquidazione giudiziale"), None, None, 1))
    assert page["totale"] == 1
    hit = page["decisioni"][0]
    assert hit["identita"] == {"corte": "corte_costituzionale", "numero": 42, "anno": 2020}
    assert hit["attributi"]["tipo"] == "sentenza"
    frag = hit["frammento"]
    s, e = frag["evidenziati"][0]
    assert frag["testo"][s:e].lower() == "liquidazione giudiziale"


def test_a_mask_every_word_none_of_these_and_the_years(index):
    every = run(index.search(ccs.mask_of(maschera={"tutte": "danno"}), None, None, 1))
    assert every["totale"] == 3
    assert [a["anno"] for a in every["anni"]] == [2020, 2019]
    without = run(index.search(ccs.mask_of(maschera={"tutte": "danno", "nessuna": "patrimoniale"}), None, None, 1))
    assert [d["identita"]["numero"] for d in without["decisioni"]] == [42]
    ranged = run(index.search(ccs.mask_of(maschera={"tutte": "danno"}), 2020, 2020, 1))
    assert ranged["totale"] == 2
    # the years' counts are the whole match's, whatever the range
    assert len(ranged["anni"]) == 2


def test_accents_are_folded_and_user_syntax_is_only_words(index):
    page = run(index.search(ccs.mask_of(maschera={"tutte": "legittimita"}), None, None, 1))
    assert page["totale"] == 1
    # FTS5 operators and quotes typed by the user are words, never syntax
    expr = ccs.match_expression(ccs.mask_of(maschera={"tutte": 'danno" OR NEAR(x', "nessuna": "*"}))
    assert expr == '"danno" AND "or" AND "near" AND "x"'
    run(index.search(ccs.mask_of(maschera={"tutte": 'danno" OR NEAR(x'}), None, None, 1))


def test_a_mask_with_nothing_to_look_for_is_refused():
    with pytest.raises(ValueError):
        ccs.match_expression(ccs.mask_of(maschera={"nessuna": "danno"}))
    with pytest.raises(ValueError):
        mask_clause({"nessuna": "danno"})


def test_the_cassazione_mask_is_quoted_words_in_ocr():
    q = build_query(None, mask_clause({"tutte": "danno ingiusto", "frase": "perdita di chance", "nessuna": 'x" OR kind:*'}), "civile")
    assert q == 'kind:"snciv" AND (ocr:"danno" AND ocr:"ingiusto" AND ocr:"perdita di chance" -ocr:"x" -ocr:"OR" -ocr:"kind")'


def test_the_route_validates_the_court_and_the_mask():
    bad = run(search_route.search_decisions({"maschera": {"tutte": "a"}, "tema": "b"}))
    assert bad[1] == 400 and "maschera" in bad[0]["errori"]
    assert run(search_route.search_decisions({"tema": "x", "corte": "tar"}))[0]["errori"]["corte"]
    assert run(search_route.search_decisions({"maschera": {"altro": "x"}}))[0]["errori"]["maschera"]
    norm = run(search_route.search_decisions({"norma": {"tipo_atto": "codice civile", "numero_articolo": "2043"},
                                              "corte": "corte_costituzionale"}))
    assert norm[1] == 400


def test_the_route_answers_from_the_index(monkeypatch, index):
    monkeypatch.setattr(ccs, "_index", index)
    answer, status = run(search_route.search_decisions({"tema": "danno ingiusto", "corte": "corte_costituzionale"}))
    assert status == 200 and answer["esito"] == "risultati" and answer["totale"] == 1
    assert answer["archivio_dal"] == "1956-01-01"


def test_an_index_not_ready_in_time_says_so(monkeypatch, tmp_path):
    class Slow(FakeReader):
        async def _records(self, year):
            await asyncio.sleep(1)
            return [], False
    slow = ccs.CorteCostIndex(Slow(tmp_path, {}), tmp_path / "i.sqlite3", today=lambda: date(1957, 1, 1))
    monkeypatch.setattr(ccs, "_index", slow)
    monkeypatch.setattr(ccs, "BUILD_WAIT", 0.05)
    answer, status = run(ccs.search_corte_cost(ccs.mask_of(tema="danno"), None, None, 1))
    assert status == 503 and answer["in_preparazione"] is True


@pytest.mark.parametrize("leaves", ["at the time limit", "by hanging up"])
def test_a_build_that_fails_after_its_reader_left_is_not_logged_by_asyncio(monkeypatch, tmp_path, leaves):
    """The source's error holds the address asked: our own log gives its class and place only."""
    timed, said = leaves == "at the time limit", []
    monkeypatch.setattr(ccs, "BUILD_WAIT", 0.05 if timed else 5)

    async def scenario():
        asyncio.get_running_loop().set_exception_handler(lambda _loop, context: said.append(context))
        gate = asyncio.Event()

        class Failing(FakeReader):
            async def _records(self, year):
                await gate.wait()
                raise OSError("Cannot connect to https://example.test/bundle")
        idx = ccs.CorteCostIndex(Failing(tmp_path, {}), tmp_path / "i.sqlite3", today=lambda: date(1957, 1, 1))
        leaving = asyncio.create_task(idx.ready())
        await asyncio.sleep(0.1)
        if not timed:
            leaving.cancel()
        with pytest.raises(ccs.IndexNotReady if timed else asyncio.CancelledError):
            await leaving
        gate.set()
        await asyncio.wait({idx._building})
        await asyncio.sleep(0)
        assert idx._paused()  # noted as before
    run(scenario())
    assert said == []


def test_a_mask_field_the_sources_would_cut_is_refused_for_both_courts():
    too_long = "parola " * 11 + "ancora"            # 12 words but 83 characters: the Cassazione cuts mid-word
    too_many = " ".join("ab" for _ in range(13))      # 13 words, 38 characters: the Corte keeps 12
    for court in (None, "cassazione", "corte_costituzionale"):
        for field in ("tutte", "frase", "nessuna"):
            for text in (too_long, too_many):
                body = {"maschera": {"tutte": "danno", field: text}}
                if court:
                    body["corte"] = court
                answer, status = run(search_route.search_decisions(body))
                assert status == 400 and answer["esito"] == "richiesta_non_valida", (court, field, text)
                assert answer["errori"]["maschera"] == "Al massimo 12 parole e 80 caratteri per campo"
    one_long_word = {"maschera": {"tutte": "x" * 41}, "corte": "corte_costituzionale"}
    assert run(search_route.search_decisions(one_long_word))[1] == 400


def test_the_limits_are_met_at_the_edge(monkeypatch, index):
    monkeypatch.setattr(ccs, "_index", index)
    twelve = " ".join(["danno"] * 12)
    assert search_route._errors({"maschera": {"tutte": twelve}, "corte": "corte_costituzionale"}) == {}
    eighty = " ".join(["abcdefghi"] * 7 + ["abcdefghij"])
    assert len(eighty) == 80 and search_route._errors({"maschera": {"frase": eighty}}) == {}
    assert search_route._errors({"maschera": {"frase": eighty + "x"}})
    # the topic is not held to these limits: it is cut as it always was
    assert search_route._errors({"tema": "parola " * 20}) == {}


class Boom(FakeReader):
    def __init__(self, tmp, by_year=None):
        super().__init__(tmp, by_year or {})
        self.calls = 0

    async def _records(self, year):
        self.calls += 1
        raise OSError("/secret/path/with/a/search/word")


def test_a_failed_build_is_not_retried_for_an_hour_and_logs_no_message(monkeypatch, tmp_path):
    from structlog.testing import capture_logs
    reader = Boom(tmp_path)
    idx = ccs.CorteCostIndex(reader, tmp_path / "i.sqlite3", today=lambda: date(1957, 1, 1))
    monkeypatch.setattr(ccs, "_index", idx)
    with capture_logs() as logs:
        first = run(ccs.search_corte_cost(ccs.mask_of(tema="parolasegreta"), None, None, 1))
        second = run(ccs.search_corte_cost(ccs.mask_of(tema="parolasegreta"), None, None, 1))
    assert first == second == ({"esito": "fonte_non_raggiungibile", "fonte": "corte_costituzionale"}, 503)
    assert reader.calls == 1                               # the second search did not start a build
    assert not (tmp_path / "i.sqlite3").exists() and not (tmp_path / "i.building").exists()
    failed = [entry for entry in logs if entry["event"] == "Corte costituzionale index build failed"]
    assert len(failed) == 1 and failed[0]["log_level"] == "warning"
    assert "secret" not in repr(logs) and "parolasegreta" not in repr(logs)
    idx._failed_at -= ccs.RETRY_AFTER + 1                  # an hour later
    run(ccs.search_corte_cost(ccs.mask_of(tema="parolasegreta"), None, None, 1))
    assert reader.calls == 2


def test_after_a_failed_refresh_the_old_index_keeps_serving(tmp_path):
    reader = FakeReader(tmp_path, {2020: [rec(42, 2020, "Questione sulla liquidazione giudiziale.")]})
    idx = ccs.CorteCostIndex(reader, tmp_path / "i.sqlite3", today=lambda: date(2020, 6, 1))
    mask = ccs.mask_of(tema="liquidazione")

    async def scenario():
        assert (await idx.search(mask, None, None, 1))["totale"] == 1
        old = time.time() - 2 * 24 * 3600
        os.utime(idx.path, (old, old))                     # a day old: due for a refresh

        async def broken(year):
            raise OSError("down")
        reader._records = broken                           # the reader now raises
        assert (await idx.search(mask, None, None, 1))["totale"] == 1   # the old index serves
        with contextlib.suppress(OSError):                 # the refresh fails behind the search: wait for it,
            await idx._building                            # not for a fixed time (a slow runner missed 50 ms)
        for _ in range(100):                               # a task already done when awaited resumes us before
            if idx._failed_at is not None:                 # its done-callback has run: give the loop its turns
                break
            await asyncio.sleep(0)
        assert idx._failed_at is not None
        assert (await idx.search(mask, None, None, 1))["totale"] == 1   # and keeps serving, no new build
    run(scenario())


def test_the_build_writes_year_by_year_and_leaves_no_building_file(tmp_path):
    seen: list[int] = []
    reader = FakeReader(tmp_path, {1956: [rec(1, 1956, "uno")], 1957: [rec(2, 1957, "due")]})
    original = ccs._insert_year

    def spy(db, records):
        seen.append(len(records))
        return original(db, records)
    ccs._insert_year, kept = spy, ccs._insert_year
    try:
        idx = ccs.CorteCostIndex(reader, tmp_path / "i.sqlite3", today=lambda: date(1957, 1, 1))
        run(idx.search(ccs.mask_of(tema="due"), None, None, 1))
    finally:
        ccs._insert_year = kept
    assert seen == [1, 1]                                  # one call per year, never the whole court
    assert not (tmp_path / "i.building").exists()


def test_a_page_is_in_date_order_and_the_snippet_follows_its_decision(tmp_path):
    many = [rec(n, 2020, f"Il danno numero{n} qui.", dep=f"2020-01-{n:02d}") for n in range(1, 26)]
    reader = FakeReader(tmp_path, {2020: many})
    idx = ccs.CorteCostIndex(reader, tmp_path / "i.sqlite3", today=lambda: date(2020, 6, 1))
    first = run(idx.search(ccs.mask_of(maschera={"tutte": "danno"}), None, None, 1))
    second = run(idx.search(ccs.mask_of(maschera={"tutte": "danno"}), None, None, 2))
    assert [d["identita"]["numero"] for d in first["decisioni"]] == list(range(25, 5, -1))
    assert [d["identita"]["numero"] for d in second["decisioni"]] == list(range(5, 0, -1))
    for d in first["decisioni"]:
        assert f"numero{d['identita']['numero']}" in d["frammento"]["testo"]
