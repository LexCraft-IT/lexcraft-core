"""POST /fetch_measure and POST /search_measures (design 2026-12-12 §5): what each answers, what
it refuses, what it keeps, and that the log never says what was read or searched. The readers are
faked: no request leaves."""
import hashlib
import logging
import re
from datetime import date, datetime

import pytest

from app import NormaController
from visualex_api.services.authorities import consob, garante, resolver as resolver_module, routes
from visualex_api.services.authorities.model import Identity, Measure
from visualex_api.tools.exceptions import NetworkError

TODAY = date(2026, 12, 12)
WORDS = "trattamento-riservato-del-cliente"


class Store(dict):
    async def get(self, key):
        return super().get(key)

    async def set(self, key, value, ttl=None):
        self[key] = value

    async def delete(self, key):
        self.pop(key, None)


class Manager:
    def __init__(self):
        self.stores = {}

    def get_persistent(self, ns):
        return self.stores.setdefault(ns, Store())


class Garante:
    def __init__(self, error=None):
        self.error, self.searches = error, []

    async def document(self, docweb):
        if self.error:
            raise self.error
        if docweb != 9870832:
            return None
        return Measure(autorita="garante_privacy", testo="Registro dei provvedimenti\nn. 112 del 30 marzo 2023",
                       intestazione="VEDI ANCHE", titolo="Provvedimento del 30 marzo 2023", data="2023-03-30",
                       docweb=9870832, identita=Identity("garante_privacy", "112", "2023-03-30"),
                       fonte={"nome": "Garante per la protezione dei dati personali", "url": "https://www.garanteprivacy.it/d/9870832"})

    async def candidates(self, numero, dal, al):
        if self.error:
            raise self.error
        return garante.SearchPage(1, [garante.Card(9870832, "Provvedimento del 30 marzo 2023", "2023-03-30",
                                                   "Prescrizioni del Garante")])

    async def search(self, text, kind, dal, al, pagina=1, every_kind=False):
        self.searches.append((text, kind, dal, al, pagina, every_kind))
        if self.error:
            raise self.error
        return garante.SearchPage(93, [garante.Card(9870832, "Provvedimento del 30 marzo 2023", "2023-03-30",
                                                    "Prescrizioni del Garante", ("Intelligenza artificiale",), "estratto")])


class Consob:
    def __init__(self):
        self.searches, self.pages = [], []

    async def search(self, keywords, kind, dal, al, pagina=1):
        self.searches.append((keywords, kind, dal, al, pagina))
        return consob.SearchPage(455, [] if pagina > 1 and keywords == "23623" else [
            consob.Result("Delibera n. 23623, approvazione", "delibera-n-23623",
                          "https://www.consob.it/web/area-pubblica/-/delibera-n-23623", "2025-07-02", "2025-07-05",
                          Identity("consob", "23623", "2025-07-02", "delibera")),
            consob.Result("Avviso Consob del 9 maggio 2025", "avviso-consob-del-9-maggio-2025-1",
                          "https://www.consob.it/web/area-pubblica/-/avviso-consob-del-9-maggio-2025-1",
                          "2025-05-09", "2025-05-09", None)])

    async def page(self, slug):
        self.pages.append(slug)
        return Measure(autorita="consob", testo="Delibera n. 23623\n\nLA COMMISSIONE", pagina=slug,
                       fonte={"nome": "Consob", "url": "https://www.consob.it/web/area-pubblica/-/" + slug})


@pytest.fixture
def sources(monkeypatch):
    manager = Manager()
    one = resolver_module.MeasureResolver(Garante(), Consob(), cache=manager, today=lambda: TODAY)
    monkeypatch.setattr(routes, "get_measure_resolver", lambda: one)
    monkeypatch.setattr(routes, "get_cache", lambda: manager.get_persistent("measures_search"))
    monkeypatch.setattr(routes, "today", lambda: TODAY)
    return one


@pytest.fixture
def client():
    return NormaController().app.test_client()


# --- /fetch_measure -----------------------------------------------------------------------

async def test_a_measure_is_answered_with_its_identity_its_text_and_its_source(client, sources):
    resp = await client.post("/fetch_measure", json={"autorita": "garante_privacy", "numero": "112", "anno": 2023})
    assert resp.status_code == 200
    answer = await resp.get_json()
    assert datetime.fromisoformat(answer.pop("letto_il")).tzinfo is not None  # when the source was read
    assert answer == {
        "esito": "trovata", "autorita": "garante_privacy",
        "identita": {"autorita": "garante_privacy", "numero": "112", "data": "2023-03-30"},
        "attributi": {"titolo": "Provvedimento del 30 marzo 2023", "data": "2023-03-30",
                      "tipologia": "Prescrizioni del Garante", "docweb": 9870832},
        "testo": {"testo": "Registro dei provvedimenti\nn. 112 del 30 marzo 2023"},
        "intestazione": "VEDI ANCHE",
        "fonte": {"nome": "Garante per la protezione dei dati personali", "url": "https://www.garanteprivacy.it/d/9870832"},
        "proiezione_sha256": hashlib.sha256("Registro dei provvedimentin. 112 del 30 marzo 2023".encode()).hexdigest(),
    }


async def test_a_document_that_is_not_there_is_a_404(client, sources):
    resp = await client.post("/fetch_measure", json={"autorita": "garante_privacy", "docweb": 42})
    assert resp.status_code == 404
    assert (await resp.get_json()) == {"esito": "non_trovata", "motivo": "non_disponibile"}


async def test_a_copy_in_reserve_is_given_only_to_a_page_that_says_it_shows_it_as_one(client, sources, monkeypatch):
    asked = {"autorita": "garante_privacy", "docweb": 9870832}
    kept = Measure(autorita="garante_privacy", testo="Linee guida di prova", titolo="Linee guida di prova", docweb=9870832,
                   letto_il=sources._read_at())
    await sources._keep_in_reserve(kept)
    sources.garante.error = NetworkError("refused", status_code=403)
    for headers in ({}, {"X-Reserve-Copy": "0"}):
        resp = await client.post("/fetch_measure", json=asked, headers=headers)
        assert resp.status_code == 503 and (await resp.get_json())["esito"] == "fonte_non_raggiungibile"
    resp = await client.post("/fetch_measure", json=asked, headers={"X-Reserve-Copy": "1"})
    answer = await resp.get_json()
    assert resp.status_code == 200 and answer["copia"] == "rifiuto" and answer["letto_il"] == kept.letto_il


async def test_a_consob_measure_is_read_at_the_page_its_list_gave(client, sources):
    resp = await client.post("/fetch_measure", json={"autorita": "consob", "tipo": "delibera", "numero": "23623"})
    body = await resp.get_json()
    assert resp.status_code == 200 and body["esito"] == "trovata"
    assert body["identita"] == {"autorita": "consob", "tipo": "delibera", "numero": "23623", "data": "2025-07-02"}
    assert body["attributi"]["pagina"] == "delibera-n-23623" and "intestazione" not in body
    assert sources.consob.pages == ["delibera-n-23623"]
    # the number as a word, in the list of its kind, with no day asked
    assert sources.consob.searches[0] == ("23623", "delibere", None, None, 1)


@pytest.mark.parametrize("body", [
    None, [], "x", {}, {"autorita": "agcom"}, {"autorita": "garante_privacy", "numero": "112"},
    {"autorita": "consob", "pagina": "https://evil.example/x"}, {"autorita": "consob", "pagina": "../../etc/passwd"},
    {"autorita": "garante_privacy", "docweb": "9870832"},
])
async def test_what_is_not_a_reference_is_a_400_naming_the_field(client, sources, body):
    resp = await client.post("/fetch_measure", json=body)
    answer = await resp.get_json()
    assert resp.status_code == 400 and answer["esito"] == "richiesta_non_valida" and answer["errori"]


async def test_a_source_that_refuses_is_a_503_never_not_found(client, sources):
    sources.garante.error = NetworkError("refused", status_code=403)
    resp = await client.post("/fetch_measure", json={"autorita": "garante_privacy", "numero": "112", "anno": 2023})
    assert resp.status_code == 503
    assert (await resp.get_json()) == {"esito": "fonte_non_raggiungibile", "fonte": "garante_privacy"}


async def test_a_bug_answers_a_fixed_body(client, sources):
    sources.garante.error = RuntimeError("the measure n. 112 of 2023")
    resp = await client.post("/fetch_measure", json={"autorita": "garante_privacy", "docweb": 9870832})
    assert resp.status_code == 500 and (await resp.get_json()) == {"esito": "errore_interno"}


async def test_only_post_is_taken(client, sources):
    assert (await client.get("/fetch_measure")).status_code == 405
    assert (await client.get("/search_measures?q=parole")).status_code == 405


# --- /search_measures ---------------------------------------------------------------------

async def test_the_garante_s_list_with_what_opens_each_document(client, sources):
    resp = await client.post("/search_measures", json={"autorita": "garante_privacy", "q": " cookie ",
                                                      "dal": "2021-01-01", "al": "2021-12-31"})
    body = await resp.get_json()
    assert resp.status_code == 200 and body["esito"] == "risultati"
    assert (body["autorita"], body["totale"], body["pagina"], body["per_pagina"]) == ("garante_privacy", 93, 1, 10)
    assert body["risultati"] == [{
        "docweb": 9870832, "titolo": "Provvedimento del 30 marzo 2023", "data": "2023-03-30",
        "tipologia": "Prescrizioni del Garante", "estratto": "estratto", "argomenti": ["Intelligenza artificiale"],
        "url": "https://www.garanteprivacy.it/web/guest/home/docweb/-/docweb-display/docweb/9870832"}]
    assert body["tipi"][0] == {"id": "10533", "nome": "Provvedimenti (tutti i tipi)"} and body["tipi"][-1]["id"] == "tutto"
    # with no kind asked, the family of the measures: not the portal's news
    assert sources.garante.searches == [("cookie", None, "2021-01-01", "2021-12-31", 1, False)]


async def test_a_kind_or_the_whole_portal_can_be_asked(client, sources):
    await client.post("/search_measures", json={"autorita": "garante_privacy", "tipo": "10527", "pagina": 2})
    await client.post("/search_measures", json={"autorita": "garante_privacy", "tipo": "tutto"})
    assert sources.garante.searches == [("", "10527", None, None, 2, False), ("", None, None, None, 1, True)]


async def test_the_bollettino_s_list_names_the_measures_it_can(client, sources):
    resp = await client.post("/search_measures", json={"autorita": "consob", "q": "offerta", "tipo": "delibere"})
    body = await resp.get_json()
    assert (body["totale"], body["per_pagina"]) == (455, 50)
    assert body["risultati"][0]["identita"] == {"autorita": "consob", "tipo": "delibera", "numero": "23623", "data": "2025-07-02"}
    assert "identita" not in body["risultati"][1] and body["risultati"][1]["pagina"] == "avviso-consob-del-9-maggio-2025-1"
    assert [kind["id"] for kind in body["tipi"]][:2] == ["tutti", "delibere"]
    assert sources.consob.searches == [("offerta", "delibere", None, None, 1)]
    # what the list named opens with its page alone
    await client.post("/fetch_measure", json={"autorita": "consob", "tipo": "delibera", "numero": "23623", "data": "2025-07-02"})
    assert len(sources.consob.searches) == 1 and sources.consob.pages == ["delibera-n-23623"]


async def test_a_cache_that_fails_costs_a_request_not_the_answer(client, sources, monkeypatch):
    async def broken(results):
        raise OSError("disk full")
    monkeypatch.setattr(sources, "remember_listed", broken)
    resp = await client.post("/search_measures", json={"autorita": "consob", "q": "offerta"})
    assert resp.status_code == 200 and (await resp.get_json())["esito"] == "risultati"


async def test_a_page_of_a_search_is_asked_once(client, sources):
    body = {"autorita": "consob", "q": "offerta"}
    first = await (await client.post("/search_measures", json=body)).get_json()
    second = await (await client.post("/search_measures", json=body)).get_json()
    assert first == second and len(sources.consob.searches) == 1
    await client.post("/search_measures", json={**body, "pagina": 2})
    assert len(sources.consob.searches) == 2


@pytest.mark.parametrize("body,field", [
    (None, "body"), ({}, "autorita"), ({"autorita": "agcm"}, "autorita"),
    ({"autorita": "garante_privacy", "q": 12}, "q"), ({"autorita": "garante_privacy", "q": "x" * 201}, "q"),
    ({"autorita": "garante_privacy", "q": "a\x00b"}, "q"),
    ({"autorita": "garante_privacy", "tipo": "10490"}, "tipo"),      # press releases are not offered
    ({"autorita": "garante_privacy", "tipo": "delibere"}, "tipo"),
    ({"autorita": "consob", "tipo": "10533"}, "tipo"), ({"autorita": "consob", "tipo": "tutto"}, "tipo"),
    ({"autorita": "consob", "dal": "01/01/2025"}, "dal"), ({"autorita": "consob", "al": "2025-02-30"}, "al"),
    ({"autorita": "consob", "dal": "1973-12-31"}, "dal"), ({"autorita": "garante_privacy", "al": "2026-12-13"}, "al"),
    ({"autorita": "consob", "dal": "2025-02-01", "al": "2025-01-01"}, "dal"),
    ({"autorita": "consob", "pagina": 0}, "pagina"), ({"autorita": "consob", "pagina": 11}, "pagina"),
    ({"autorita": "consob", "pagina": "2"}, "pagina"), ({"autorita": "consob", "pagina": True}, "pagina"),
    ({"autorita": "consob", "nome-del-cliente": "x"}, "body"),
])
async def test_what_a_search_may_not_carry_is_named(client, sources, body, field):
    resp = await client.post("/search_measures", json=body)
    answer = await resp.get_json()
    assert resp.status_code == 400 and answer["esito"] == "richiesta_non_valida" and field in answer["errori"]
    assert "cliente" not in str(answer)  # an unknown key's name is not repeated
    assert sources.garante.searches == [] and sources.consob.searches == []


async def test_a_search_the_source_refuses_is_a_503_and_is_not_kept(client, sources):
    sources.garante.error = NetworkError("refused", status_code=429)
    body = {"autorita": "garante_privacy", "q": "cookie"}
    resp = await client.post("/search_measures", json=body)
    assert resp.status_code == 503
    assert (await resp.get_json()) == {"esito": "fonte_non_raggiungibile", "fonte": "garante_privacy"}
    sources.garante.error = None
    assert (await client.post("/search_measures", json=body)).status_code == 200


# --- the log ------------------------------------------------------------------------------

async def test_the_log_never_says_what_was_read_or_searched(client, sources, caplog):
    """services/visualex/CLAUDE.md, «What the log holds»: the route, the outcome, the source."""
    caplog.set_level(logging.INFO)
    await client.post("/search_measures", json={"autorita": "garante_privacy", "q": WORDS})
    await client.post("/fetch_measure", json={"autorita": "garante_privacy", "numero": "112", "anno": 2023})
    await client.post("/fetch_measure", json={"autorita": "consob", "pagina": "delibera-n-23623"})
    sources.garante.error = NetworkError(f"https://www.garanteprivacy.it/ricerca?text={WORDS}&n=7777", status_code=403)
    await client.post("/search_measures", json={"autorita": "garante_privacy", "q": WORDS, "pagina": 3})
    await client.post("/fetch_measure", json={"autorita": "garante_privacy", "numero": "7777", "anno": 2024})
    sources.garante.error = RuntimeError(f"bug while reading {WORDS} n. 7777")
    await client.post("/fetch_measure", json={"autorita": "garante_privacy", "docweb": 7777})
    # The message and every field a call added; not the record's own clock, thread and process numbers, whose digits
    # can spell «7777» by chance (CI, 12 December 2026: `relativeCreated` 48877.855777…).
    own = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) - {"msg", "args"}
    written = " ".join(
        f"{record.getMessage()} {[v for k, v in record.__dict__.items() if k not in own]}" for record in caplog.records
    ).lower()
    assert "measure" in written  # the failures were logged
    for secret in (WORDS, "delibera-n-23623", "2023-03-30"):
        assert secret not in written
    # A number of its own, not digits inside the line's time or duration (CI, 22 December 2026: «09:13:33.677776Z»).
    number = re.compile(r"(?<![\d.])(?:7777|9870832)(?!\d)")
    assert number.search("n=7777") and number.search("docweb 9870832,") and not number.search("09:13:33.677776z duration=0.7777")
    assert not number.search(written)
