"""The administrative courts searched by words (ga_search.py, G-737): the portal's page read into the
answer `/search_decisions` gives, and the route's rules. Pages written for the test in the portal's
shape, fictional numbers; no request leaves."""
from __future__ import annotations

import asyncio

import pytest
from structlog.testing import capture_logs

from visualex_api.services.decisions import ga_search
from visualex_api.services.decisions import giustizia_amministrativa as ga
from visualex_api.services.decisions import search_route
from visualex_api.services.decisions.corte_cost_search import mask_of

DOC = "https://mdp.giustizia-amministrativa.it/visualizza/?nodeRef=&schema=x&nrg=1&nomeFile={n}_15.html&subDir=Provvedimenti"


def card(kind: str, sede: str, numero: str, ecli: str, snippet: str = "", sezione: str = "SEZIONE 2") -> str:
    return f"""<div class="service-card col">
<div class="service-card__meta mb-1"><span class="me-1">NGR:</span><span>209900001</span></div>
<div class="service-card__header"><span class="mdp-provvedimento-card__reference">
<b>{kind}</b> sede di <b>{sede}</b>, sezione <b>{sezione}</b>, numero provv.: <b>{numero}</b></span></div>
<div class="service-card__body">
<a class="visited-provvedimenti clickable" href="{DOC.format(n=numero)}">{numero} html</a>
<div class="service-card__description mdp-provvedimento-card__snippet">
	{snippet}
</div>
<div class="service-card__meta">{ecli}</div></div></div>"""


def page(total: int, cards: list[str]) -> str:
    return f"""<!DOCTYPE html><html><body>
<div class="results__heading"><p class="summary"><strong class="summary__count">{total}</strong>
<span class="summary__label"> risultati trovati</span></p></div>
<div class="service-card-list">{''.join(cards)}</div></body></html>"""


CDS = card("SENTENZA", "CONSIGLIO DI STATO", "209900042", "ECLI:IT:CDS:2099:42SENT",
           "...il danno da <em>perdita</em> di <em>chance</em>\n\t è risarcibile...", sezione="SEZIONE 6")
TAR = card("SENTENZA", "ROMA", "209900007", "ECLI:IT:TARLAZ:2099:7SENT", "...la <em>chance</em>...", sezione="SEZIONE 2T")
PARERE = card("PARERE", "CONSIGLIO DI STATO", "209900003", "ECLI:IT:CDS:2099:3PARE")


def test_the_mask_goes_to_the_portals_word_fields_as_words_only():
    mask = mask_of(maschera={"tutte": 'danno OR "x"*', "frase": "perdita di chance", "nessuna": "penale:"})
    fields = ga_search.word_fields("_p_", mask, 3)
    assert fields == {"_p_searchAllWords": "danno or x", "_p_searchPhrase": "perdita di chance",
                      "_p_searchNotWords": "penale", "_p_pageSize": "20", "_p_delta": "20",
                      "_p_changePage": "true", "_p_cur": "3"}


def test_a_topic_is_the_phrase():
    fields = ga_search.word_fields("_p_", mask_of(tema="danno ingiusto"), 1)
    assert fields["_p_searchPhrase"] == "danno ingiusto" and "_p_searchAllWords" not in fields


def test_each_row_is_its_court_seat_and_measure_with_the_portals_fragment():
    answer = ga_search.read_word_page(page(3, [CDS, TAR, PARERE]), 1)
    assert answer["totale"] == 3 and answer["esclusi"] == 1
    cds, tar = answer["decisioni"]
    assert cds["identita"] == {"corte": "consiglio_di_stato", "numero": 42, "anno": 2099, "provvedimento": "sent"}
    assert cds["attributi"] == {"sezione": "VI", "tipo": "sentenza", "ecli": "ECLI:IT:CDS:2099:42SENT"}
    assert cds["frammento"]["testo"] == "...il danno da perdita di chance è risarcibile..."
    assert [cds["frammento"]["testo"][a:b] for a, b in cds["frammento"]["evidenziati"]] == ["perdita", "chance"]
    assert tar["identita"] == {"corte": "tar", "numero": 7, "anno": 2099, "sede": "roma", "provvedimento": "sent"}


def test_a_row_drawn_with_its_link_on_the_print_button_is_read():
    # the search by words: «#» on the title, the document on the print button
    from bs4 import BeautifulSoup
    printed = DOC.format(n="209900007")
    row = TAR.replace(f'class="visited-provvedimenti clickable" href="{printed}"',
                      f'class="visited-provvedimenti clickable" href="#"><a class="mdp-provvedimento-card__print-btn" href="{printed}"')
    assert 'href="#"' in row and "print-btn" in row
    reference = BeautifulSoup(page(1, [row]), "lxml").select_one(".mdp-provvedimento-card__reference")
    assert ga.read_row(reference, link_required=False).url == printed
    hit, = ga_search.read_word_page(page(1, [row]), 1)["decisioni"]
    assert hit["identita"]["numero"] == 7


def test_a_page_past_the_end_is_nothing_more_never_a_failure():
    assert ga_search.read_word_page(page(25, [CDS]), 3)["decisioni"] == []


@pytest.mark.parametrize("written", ["11576", "11.576"])
def test_a_count_in_the_thousands_is_read(written):
    rows = [CDS] * 20
    assert ga_search.read_word_page(page(0, rows).replace(">0</strong>", f">{written}</strong>"), 1)["totale"] == 11576


def test_the_fragment_is_read_from_the_tree():
    nested = card("SENTENZA", "ROMA", "209900008", "ECLI:IT:TARLAZ:2099:8SENT",
                  "il testo &lt;em&gt;e&lt;/em&gt; <span><em>chance</em></span><!-- nota --> fine")
    hit, = ga_search.read_word_page(page(1, [nested]), 1)["decisioni"]
    frag = hit["frammento"]
    assert frag["testo"] == "il testo <em>e</em> chance fine"
    assert [frag["testo"][a:b] for a, b in frag["evidenziati"]] == ["chance"]


def test_the_lookup_by_number_still_requires_the_title_link():
    row = TAR.replace(f'href="{DOC.format(n="209900007")}"', 'href="#"')
    with pytest.raises(ga.SourceChanged):
        ga.read_results(page(1, [row]))


def test_the_last_page_holds_what_is_left():
    assert len(ga_search.read_word_page(page(22, [CDS, TAR]), 2)["decisioni"]) == 2


@pytest.mark.parametrize("total, cards, pagina", [(3, [CDS], 1), (25, [CDS, TAR], 1), (0, [CDS], 1)])
def test_rows_other_than_the_count_implies_are_a_changed_source(total, cards, pagina):
    with pytest.raises(ga.SourceChanged):
        ga_search.read_word_page(page(total, cards), pagina)


def test_a_seat_the_table_does_not_hold_is_a_changed_source_never_guessed():
    row = card("SENTENZA", "ATLANTIDE", "209900001", "ECLI:IT:TARXXX:2099:1SENT")
    with pytest.raises(ga.SourceChanged):
        ga_search.read_word_page(page(1, [row]), 1)


@pytest.mark.parametrize("body, field", [
    ({"corte": "giustizia_amministrativa", "norma": {"tipo_atto": "codice civile", "numero_articolo": "1"}}, "norma"),
    ({"corte": "giustizia_amministrativa", "tema": "appalto", "anno_dal": 2020}, "anno_dal"),
])
def test_the_route_refuses_an_article_and_a_range_of_years(body, field):
    answer, status = asyncio.run(search_route.search_decisions(body))
    assert status == 400 and field in answer["errori"]


def test_the_route_refuses_a_mask_with_nothing_to_find():
    answer, status = asyncio.run(search_route.search_decisions(
        {"corte": "giustizia_amministrativa", "maschera": {"nessuna": "penale"}}))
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
    monkeypatch.setattr(ga_search, "get_cache_manager", lambda: _Manager())
    return c


def test_an_answer_is_kept_and_served_again(cache, monkeypatch):
    calls = []

    async def fetch(mask, pagina):
        calls.append(pagina)
        return ga_search.read_word_page(page(1, [CDS]), 1)
    monkeypatch.setattr(ga_search, "_fetch", fetch)
    body = {"corte": "giustizia_amministrativa", "tema": "perdita di chance"}
    first, status = asyncio.run(search_route.search_decisions(body))
    again, _ = asyncio.run(search_route.search_decisions(body))
    assert status == 200 and first == again and calls == [1]
    assert first["esito"] == "risultati" and first["totale"] == 1 and first["modo"] == "testo"


def test_a_failure_is_unreachable_never_an_empty_list_never_kept_and_never_logs_the_words(cache, monkeypatch):
    async def fetch(mask, pagina):
        raise ga.SourceChanged("giustizia-amministrativa: pagina dei risultati non riconosciuta")
    monkeypatch.setattr(ga_search, "_fetch", fetch)
    with capture_logs() as logs:
        answer, status = asyncio.run(search_route.search_decisions(
            {"corte": "giustizia_amministrativa", "maschera": {"tutte": "riservatissima"}}))
    assert status == 503 and answer == {"esito": "fonte_non_raggiungibile", "fonte": "giustizia_amministrativa"}
    assert cache.store == {}
    assert "riservatissima" not in repr(logs)
