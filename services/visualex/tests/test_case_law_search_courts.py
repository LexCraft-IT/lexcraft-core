"""The Corte costituzionale searched by words from its local index, and the masks (design
2026-12-12-case-law-search §B, §C). Synthetic records only: no bundle is downloaded."""
from __future__ import annotations

import asyncio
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
