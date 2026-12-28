"""One reference in, one outcome out, for the authorities' measures (design 2026-12-12 §4): what
is asked of each site, what is kept and for what, and that a source that fails is never «not
found». The readers are faked: no request leaves."""
import hashlib
import threading
from datetime import date, datetime, timedelta, timezone

import pytest

from visualex_api.services.authorities import consob, forget, garante
from visualex_api.services.authorities.model import Identity, Measure, parse_reference
from visualex_api.services.authorities.resolver import (
    MEASURE_NAMESPACES, CacheNotWritten, MeasureResolver, SourceUnavailable, pages_key, sweep_measure_caches)
from visualex_api.tools.exceptions import NetworkError

TODAY = date(2026, 12, 12)


class FakeStore(dict):
    async def get(self, key):
        return super().get(key)

    async def set(self, key, value, ttl=None):
        self[key] = value

    async def delete(self, key):
        self.pop(key, None)


class FakeCache:
    def __init__(self, stores=None):
        self.stores = stores or {}

    def get_persistent(self, ns):
        return self.stores.setdefault(ns, FakeStore())


class ExpiringStore(FakeStore):
    """A store whose entries expire, by a clock the test moves (hours)."""
    def __init__(self, clock, ttl):
        super().__init__()
        self.clock, self.ttl, self.until = clock, ttl, {}

    async def get(self, key):
        return await super().get(key) if self.clock["hour"] < self.until.get(key, 0) else None

    async def set(self, key, value, ttl=None):
        self.until[key] = self.clock["hour"] + (self.ttl if ttl is None else ttl / 3600)
        await super().set(key, value)


def expiring():
    """The clock, and a cache with the lifetimes of the real one: found 24 hours, absent one."""
    clock = {"hour": 0}
    return clock, FakeCache({"measures_found": ExpiringStore(clock, 24), "measures_absent": ExpiringStore(clock, 1)})


def measure(docweb, numero=None, data=None, titolo="Provvedimento"):
    return Measure(autorita="garante_privacy", testo=f"testo del documento {docweb}", docweb=docweb, titolo=titolo,
                   data=data, identita=Identity("garante_privacy", numero, data) if numero else None,
                   fonte={"nome": "Garante", "url": f"https://www.garanteprivacy.it/doc/{docweb}"})


def card(docweb, tipologia="Linee guida", data=None):
    return garante.Card(docweb=docweb, titolo="Provvedimento", data=data, tipologia=tipologia)


class FakeGarante:
    def __init__(self, documents=(), cards=(), down=False, total=None):
        self.documents = {m.docweb: m for m in documents}
        self.cards, self.down, self.calls = list(cards), down, []
        self.total = total  # what the search says it found, when more than the page shown

    async def document(self, docweb):
        self.calls.append(("document", docweb))
        if self.down:
            raise NetworkError("refused", status_code=403)
        found = self.documents.get(docweb)
        return Measure.from_dict(found.to_dict()) if found else None

    async def candidates(self, numero, dal, al):
        self.calls.append(("candidates", numero, dal, al))
        if self.down:
            raise NetworkError("refused", status_code=403)
        return garante.SearchPage(self.total if self.total is not None else len(self.cards), list(self.cards))


def listed(tipo, numero, data, slug, titolo=None):
    return consob.Result(titolo or f"{tipo} n. {numero}", slug, f"https://www.consob.it/web/area-pubblica/-/{slug}",
                         data, data, Identity("consob", numero, data, tipo))


class FakeConsob:
    def __init__(self, results=(), pages=None, down=False, total=None):
        self.results, self.pages, self.down, self.calls = list(results), pages or {}, down, []
        self.total = total  # what the list says it holds, when more than the page shown

    async def search(self, keywords, kind, dal, al, pagina=1):
        self.calls.append(("search", keywords, kind, dal, al) if pagina == 1 else ("search", keywords, kind, dal, al, pagina))
        if self.down:
            raise garante.SourceChanged("pagina non riconoscibile")
        results = self.results[(pagina - 1) * 50:pagina * 50]
        return consob.SearchPage(self.total if self.total is not None else len(self.results), list(results))

    async def page(self, slug):
        self.calls.append(("page", slug))
        text = self.pages.get(slug)
        return Measure(autorita="consob", testo=text, pagina=slug, titolo="dal documento",
                       fonte={"nome": "Consob", "url": f"https://www.consob.it/web/area-pubblica/-/{slug}"}) if text else None


def resolver(garante_reader=None, consob_reader=None, cache=None, clock=None):
    start = datetime(2026, 12, 12, tzinfo=timezone.utc)
    return MeasureResolver(garante_reader or FakeGarante(), consob_reader or FakeConsob(),
                           cache=cache or FakeCache(), today=lambda: TODAY,
                           now=lambda: start + timedelta(hours=clock["hour"] if clock else 0))


def g(**body):
    return parse_reference({"autorita": "garante_privacy", **body}, TODAY)


def c(**body):
    return parse_reference({"autorita": "consob", **body}, TODAY)


# --- the Garante --------------------------------------------------------------------------

async def test_a_register_number_is_searched_within_its_year_and_confirmed_on_its_page():
    source = FakeGarante([measure(9870832, "112", "2023-03-30")], [card(9870832, "Prescrizioni del Garante")])
    out = await resolver(source).resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "trovata" and out.provvedimento.identita.key() == "garante_privacy:2023-03-30:112"
    # the year, not the day: the register has one n. 112 a year, whatever day the portal files it under
    assert source.calls == [("candidates", "112", "2023-01-01", "2023-12-31"), ("document", 9870832)]
    # the kind is the search's: the document's own page does not say it
    assert out.to_dict()["attributi"]["tipologia"] == "Prescrizioni del Garante"
    assert out.to_dict()["testo"] == {"testo": "testo del documento 9870832"}


async def test_a_year_alone_finds_the_measure_and_a_wrong_day_does_not():
    source = FakeGarante([measure(9870832, "112", "2023-03-30")], [card(9870832)])
    out = await resolver(source).resolve(g(numero="112", anno=2023))
    assert out.esito == "trovata"
    assert source.calls[0] == ("candidates", "112", "2023-01-01", "2023-12-31")
    assert (await resolver(source).resolve(g(numero="112", data="2023-03-31"))).esito == "non_trovata"


async def test_the_documents_of_the_day_asked_for_are_opened_first():
    quoting = [measure(n, None, "2023-05-01") for n in (1, 2, 3, 4)]  # they quote the line, later in the year
    source = FakeGarante([*quoting, measure(9870832, "112", "2023-03-30")],
                         [*(card(n, data="2023-05-01") for n in (1, 2, 3, 4)), card(9870832, data="2023-03-30")])
    out = await resolver(source).resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "trovata" and source.calls[1] == ("document", 9870832)


async def test_a_page_that_cites_the_number_without_being_it_is_not_the_measure():
    source = FakeGarante([measure(1, "200", "2023-03-30"), measure(2, None, "2023-03-30")], [card(1), card(2)])
    out = await resolver(source).resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "non_trovata" and out.motivo == "inesistente"
    assert out.to_dict() == {"esito": "non_trovata", "motivo": "inesistente"}


async def test_the_same_number_of_another_year_is_another_measure():
    source = FakeGarante([measure(9759745, "112", "2022-04-01")], [card(9759745)])
    assert (await resolver(source).resolve(g(numero="112", anno=2023))).esito == "non_trovata"


async def test_two_pages_with_that_line_ask_the_reader():
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], [card(1), card(2)])
    out = await resolver(source).resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "ambigua"
    assert [k["attributi"]["docweb"] for k in out.to_dict()["candidati"]] == [1, 2]


async def test_the_web_document_a_citation_names_is_read_first_and_alone():
    source = FakeGarante([measure(9677876, "231", "2021-06-10")])
    out = await resolver(source).resolve(g(numero="231", data="2021-06-10", docweb=9677876))
    assert out.esito == "trovata" and source.calls == [("document", 9677876)]


@pytest.mark.parametrize("first, second", [(1, 2), (2, 1)])
async def test_of_two_pages_with_one_register_line_the_one_named_is_served(first, second):
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], [card(1), card(2)])
    one = resolver(source, cache=FakeCache())
    for docweb in (first, second, first):
        out = await one.resolve(g(numero="112", data="2023-03-30", docweb=docweb))
        assert out.esito == "trovata" and out.provvedimento.testo == f"testo del documento {docweb}"
    # each page is read once: the second time it is served from its copy
    assert source.calls == [("document", first), ("document", second)]


async def test_a_page_named_by_one_request_does_not_answer_for_the_number_alone():
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], [card(1), card(2)])
    one = resolver(source, cache=FakeCache())
    await one.resolve(g(numero="112", data="2023-03-30", docweb=1))
    assert (await one.resolve(g(numero="112", data="2023-03-30"))).esito == "ambigua"


@pytest.mark.parametrize("opened_by", [{"numero": "112", "data": "2023-03-30", "docweb": 1},
                                       {"numero": "112", "anno": 2023, "docweb": 1}, {"docweb": 1}])
@pytest.mark.parametrize("asked", [{"data": "2023-03-30"}, {"anno": 2023}])
async def test_a_page_opened_answers_for_its_number_even_if_the_search_does_not_list_it(opened_by, asked):
    source = FakeGarante([measure(1, "112", "2023-03-30")], [])
    one = resolver(source, cache=FakeCache())
    await one.resolve(g(**opened_by))
    for _ in range(2):
        out = await one.resolve(g(numero="112", **asked))
        assert out.esito == "trovata" and out.provvedimento.docweb == 1
    # the portal is asked once, the page is not read again
    assert source.calls == [("document", 1), ("candidates", "112", "2023-01-01", "2023-12-31")]
    # a number no page opened bears is still missing, and another day is not this measure
    assert (await one.resolve(g(numero="113", anno=2023))).motivo == "inesistente"
    assert (await one.resolve(g(numero="112", data="2023-03-31"))).motivo == "inesistente"


@pytest.mark.parametrize("cards", [[], [card(1)], [card(2)], [card(1), card(2)]])
@pytest.mark.parametrize("asked_before", [False, True])
async def test_two_pages_opened_with_one_register_line_ask_the_reader(cards, asked_before):
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], cards)
    one = resolver(source, cache=FakeCache())
    if asked_before:  # the number alone, when the search's answer is all there is: found, missing or two
        await one.resolve(g(numero="112", data="2023-03-30"))
    for docweb in (1, 2):
        assert (await one.resolve(g(docweb=docweb))).provvedimento.docweb == docweb
    out = await one.resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "ambigua" and {k["attributi"]["docweb"] for k in out.candidati} == {1, 2}
    # and each is still the one served when named
    for docweb in (1, 2):
        assert (await one.resolve(g(numero="112", data="2023-03-30", docweb=docweb))).provvedimento.docweb == docweb


@pytest.mark.parametrize("cards", [[], [card(2)]])
async def test_a_page_read_again_answers_for_its_number_as_long_as_its_copy(cards):
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], cards)
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    for clock["hour"], docweb in ((0, 1), (10, 2), (30, 1)):
        await one.resolve(g(docweb=docweb))
    clock["hour"] = 35  # the first memory of the number is over, the copy read at 30 is not
    out = await one.resolve(g(numero="112", data="2023-03-30"))
    assert out.esito == "ambigua" and {k["attributi"]["docweb"] for k in out.candidati} == {1, 2}


def documents_read(source):
    return [call[1] for call in source.calls if call[0] == "document"]


@pytest.mark.parametrize("titolo, days", [
    ("Linee guida cookie di prova - 10 giugno 2021", 30), ("LINEE  GUIDA di prova", 30),
    ("Parere sulle linee guida di prova", 1), ("Provvedimento del 10 giugno 2021", 1), (None, 1)])
async def test_a_guideline_s_copy_lasts_thirty_days_and_any_other_a_day(titolo, days):
    source = FakeGarante([measure(1, "231", "2021-06-10", titolo)], [])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    for clock["hour"] in (0, days * 24 - 1):
        assert (await one.resolve(g(docweb=1))).esito == "trovata"
    assert documents_read(source) == [1]
    clock["hour"] = days * 24  # reading the copy did not renew it
    await one.resolve(g(docweb=1))
    assert documents_read(source) == [1, 1]


@pytest.mark.parametrize("titolo", ["Linee guida di prova", "Provvedimento di prova"])
async def test_a_copy_removed_by_hand_is_read_again_and_no_other(titolo):
    source = FakeGarante([measure(1, "231", "2021-06-10", titolo), measure(2, "232", "2021-06-10", titolo)], [])
    one = resolver(source, cache=FakeCache())
    for docweb in (1, 2):
        await one.resolve(g(docweb=docweb))
    assert await one.forget_document(1) is True and await one.forget_document(1) is False
    source.documents[1].testo = "testo senza il nome"
    assert (await one.resolve(g(docweb=1))).provvedimento.testo == "testo senza il nome"
    await one.resolve(g(docweb=2))
    assert documents_read(source) == [1, 2, 1]


async def test_the_answer_says_when_the_source_was_read_and_a_copy_keeps_it():
    source = FakeGarante([measure(1, "231", "2021-06-10", "Linee guida di prova")], [])
    clock = {"at": 9}
    one = resolver(source, cache=FakeCache())
    one.now = lambda: datetime(2026, 12, 28, clock["at"], 5, tzinfo=timezone.utc)
    for _ in range(2):
        out = (await one.resolve(g(docweb=1))).to_dict()
        assert out["letto_il"] == "2026-12-28T09:05:00+00:00"
        clock["at"] = 10
    await one.forget_document(1)
    assert (await one.resolve(g(docweb=1))).to_dict()["letto_il"] == "2026-12-28T10:05:00+00:00"


@pytest.mark.parametrize("argv", [[], ["abc"], ["0"], ["1", "2"], ["100000000"], ["\u0661"]])
def test_the_removal_command_refuses_what_is_not_a_web_document(argv):
    assert forget.main(argv) == 2


async def test_a_document_the_search_calls_a_guideline_is_kept_as_one():
    listed = garante.Card(1, "Provvedimento", "2021-06-10", "Linee guida")
    source = FakeGarante([measure(1, "231", "2021-06-10")], [listed])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    await one.resolve(g(docweb=1))                               # its own page does not say its kind
    clock["hour"] = 2
    await one.resolve(g(numero="231", data="2021-06-10"))        # the search does
    clock["hour"] = 20 * 24
    out = await one.resolve(g(docweb=1))
    assert out.provvedimento.tipologia == "Linee guida" and documents_read(source) == [1]


async def test_a_kind_learnt_later_counts_from_the_reading_and_is_kept():
    for titolo in ("Provvedimento", "Linee guida di prova"):
        listed = garante.Card(1, titolo, "2021-06-10", "Linee guida")
        source = FakeGarante([measure(1, "231", "2021-06-10", titolo)], [listed])
        clock, cache = expiring()
        one = resolver(source, cache=cache, clock=clock)
        await one.resolve(g(docweb=1))
        clock["hour"] = 23
        await one.resolve(g(numero="231", data="2021-06-10"))
        clock["hour"] = 30 * 24 - 1
        assert (await one.resolve(g(docweb=1))).provvedimento.tipologia == "Linee guida"
        clock["hour"] = 30 * 24
        await one.resolve(g(docweb=1))
        assert documents_read(source) == [1, 1]


async def test_a_document_the_portal_files_elsewhere_is_no_guideline_whatever_its_title():
    listed = garante.Card(1, "Linee guida", "2021-06-10", "Parere del Garante")
    source = FakeGarante([measure(1, "231", "2021-06-10", "Linee guida di prova - Parere")], [listed])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    await one.resolve(g(docweb=1))                               # a guideline by its title
    clock["hour"] = 48
    await one.resolve(g(numero="231", data="2021-06-10"))        # the search says it is not: its day is over
    assert documents_read(source) == [1, 1]
    clock["hour"] = 48 + 24
    await one.resolve(g(docweb=1))
    assert documents_read(source) == [1, 1, 1]


@pytest.mark.parametrize("broken", ["silent", "keeps"])
async def test_a_copy_that_could_not_be_removed_is_never_said_removed(broken):
    class Broken(FakeStore):
        async def set(self, key, value, ttl=None):
            if broken == "keeps":
                await super().set(key, value)

        async def delete(self, key):
            pass
    one = resolver(FakeGarante([measure(1)], []), cache=FakeCache({"measures_found": Broken()}))
    await one.resolve(g(docweb=1))
    with pytest.raises(CacheNotWritten):
        await one.forget_document(1)


async def test_a_guideline_answers_for_its_number_as_long_as_its_copy():
    source = FakeGarante([measure(1, "231", "2021-06-10", "Linee guida di prova"), measure(2, "231", "2021-06-10")], [card(2)])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    await one.resolve(g(docweb=1))
    clock["hour"] = 20 * 24
    out = await one.resolve(g(numero="231", data="2021-06-10"))
    assert out.esito == "ambigua" and {k["attributi"]["docweb"] for k in out.candidati} == {1, 2}


async def test_a_number_remembered_before_its_end_was_kept_is_written_again():
    """An entry of the version before: no `fino`, so nothing says how long it still lasts."""
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], [])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    clock["hour"] = 10
    await one.found.set(pages_key("112", 2023), {"docweb": [1, 2]})  # it ends at 34
    clock["hour"] = 30
    await one.resolve(g(docweb=1))                                   # its copy ends at 54
    clock["hour"] = 35
    assert (await one.resolve(g(numero="112", data="2023-03-30"))).esito == "ambigua"


async def test_a_page_served_from_its_copy_is_remembered_for_its_number():
    source = FakeGarante([measure(1, "112", "2023-03-30")], [])
    one = resolver(source, cache=FakeCache())
    await one.resolve(g(docweb=1))
    del one.found[pages_key("112", 2023)]  # a copy made before the numbers were remembered
    await one.resolve(g(docweb=1))
    assert (await one.resolve(g(numero="112", anno=2023))).provvedimento.docweb == 1
    assert source.calls.count(("document", 1)) == 1


async def test_an_absence_asked_again_and_again_still_ends_after_its_hour():
    source = FakeGarante([measure(1, "112", "2023-03-30")], [])
    clock, cache = expiring()
    one = resolver(source, cache=cache, clock=clock)
    await one.resolve(g(docweb=1))
    searches = []
    for clock["hour"] in (0, 0.6, 1.2):  # the right number, another day
        assert (await one.resolve(g(numero="112", data="2023-03-31"))).motivo == "inesistente"
        searches.append(sum(call[0] == "candidates" for call in source.calls))
    assert searches == [1, 1, 2]


async def test_the_answer_holds_the_fingerprint_of_the_projection_and_the_copy_does_not():
    one = resolver(FakeGarante([measure(1)], []), cache=FakeCache())
    one.garante.documents[1].testo = " Registro\nn. 1\n\nperch\u00e9\u00a0s\u00ec "
    for _ in range(2):  # read, then from its copy
        out = (await one.resolve(g(docweb=1))).to_dict()
        assert out["proiezione_sha256"] == hashlib.sha256("Registron. 1perch\u00e9\u00a0s\u00ec".encode()).hexdigest()
    assert "proiezione_sha256" not in one.found["v1:doc:garante_privacy:1"]


async def test_a_page_opened_that_the_portal_withdrew_does_not_answer():
    source = FakeGarante([measure(1, "112", "2023-03-30")], [])
    cache = FakeCache()
    one = resolver(source, cache=cache)
    await one.resolve(g(docweb=1))
    source.documents.clear()
    del one.found["v1:doc:garante_privacy:1"]  # its copy expired
    assert (await one.resolve(g(numero="112", anno=2023))).motivo == "inesistente"


async def test_a_page_named_after_the_number_was_found_is_the_one_served():
    # the search lists one page only; the other is known by the citation that names it
    source = FakeGarante([measure(1, "112", "2023-03-30"), measure(2, "112", "2023-03-30")], [card(1)])
    one = resolver(source, cache=FakeCache())
    assert (await one.resolve(g(numero="112", data="2023-03-30"))).provvedimento.docweb == 1
    assert (await one.resolve(g(numero="112", data="2023-03-30", docweb=2))).provvedimento.docweb == 2
    # a page named that is not the measure falls back on the two known by now, without a second search
    source.calls.clear()
    assert (await one.resolve(g(numero="112", data="2023-03-30", docweb=5))).esito == "ambigua"
    assert source.calls == [("document", 5)]


async def test_a_wrong_page_named_falls_back_on_the_one_found_without_a_second_search():
    source = FakeGarante([measure(1, "112", "2023-03-30")], [card(1)])
    one = resolver(source, cache=FakeCache())
    await one.resolve(g(numero="112", data="2023-03-30"))
    source.calls.clear()
    assert (await one.resolve(g(numero="112", data="2023-03-30", docweb=5))).provvedimento.docweb == 1
    assert source.calls == [("document", 5)]


async def test_a_wrong_web_document_does_not_hide_the_measure():
    source = FakeGarante([measure(5, "9", "2021-06-10"), measure(9677876, "231", "2021-06-10")], [card(9677876)])
    out = await resolver(source).resolve(g(numero="231", data="2021-06-10", docweb=5))
    assert out.esito == "trovata" and out.provvedimento.docweb == 9677876
    assert source.calls == [("document", 5), ("candidates", "231", "2021-01-01", "2021-12-31"), ("document", 9677876)]


async def test_a_document_is_read_by_its_number_even_with_no_identity():
    source = FakeGarante([measure(1712680, titolo="Provvedimento in materia di prova")])
    out = await resolver(source).resolve(g(docweb=1712680))
    assert out.esito == "trovata" and out.to_dict()["identita"] is None
    missing = await resolver(source).resolve(g(docweb=42))
    assert missing.esito == "non_trovata" and missing.motivo == "non_disponibile"


async def test_a_measure_found_costs_no_request_the_second_time():
    source, cache = FakeGarante([measure(9870832, "112", "2023-03-30")], [card(9870832)]), FakeCache()
    await resolver(source, cache=cache).resolve(g(numero="112", data="2023-03-30"))
    source.calls.clear()
    again = await resolver(source, cache=cache).resolve(g(numero="112", data="2023-03-30"))
    by_docweb = await resolver(source, cache=cache).resolve(g(docweb=9870832))
    assert again.esito == by_docweb.esito == "trovata" and source.calls == []
    assert by_docweb.provvedimento.tipologia == "Linee guida"


async def test_an_absence_is_remembered_and_a_failure_never():
    source, cache = FakeGarante(), FakeCache()
    assert (await resolver(source, cache=cache).resolve(g(numero="112", anno=2023))).esito == "non_trovata"
    source.calls.clear()
    assert (await resolver(source, cache=cache).resolve(g(numero="112", anno=2023))).esito == "non_trovata"
    assert source.calls == []

    down, cache = FakeGarante(down=True), FakeCache()
    with pytest.raises(SourceUnavailable) as failed:
        await resolver(down, cache=cache).resolve(g(numero="112", anno=2023))
    assert failed.value.fonte == "garante_privacy"
    assert not cache.get_persistent("measures_absent") and not cache.get_persistent("measures_found")


async def test_only_a_few_candidates_are_opened_and_then_the_source_did_not_say():
    cards = [card(n) for n in range(1, 20)]
    source, cache = FakeGarante([measure(n, "7", "2020-01-01") for n in range(1, 20)], cards), FakeCache()
    out = await resolver(source, cache=cache).resolve(g(numero="112", anno=2023))
    assert len([call for call in source.calls if call[0] == "document"]) == 4
    # more documents hold that line than were opened: not «it does not exist», and nothing remembered
    assert out.esito == "non_trovata" and out.motivo == "non_verificabile"
    assert not cache.get_persistent("measures_absent")
    # the same when the search found more than its first page shows
    source = FakeGarante([measure(1, "7", "2020-01-01")], [card(1)], total=12)
    assert (await resolver(source).resolve(g(numero="112", anno=2023))).motivo == "non_verificabile"


async def test_an_absence_remembered_never_hides_the_web_document_a_citation_names():
    source, cache = FakeGarante([measure(9870832, "112", "2023-03-30")]), FakeCache()
    one = resolver(source, cache=cache)
    # the search finds nothing (the portal files the page under another year, say): remembered
    assert (await one.resolve(g(numero="112", anno=2023))).motivo == "inesistente"
    source.calls.clear()
    out = await one.resolve(g(numero="112", anno=2023, docweb=9870832))
    assert out.esito == "trovata" and source.calls == [("document", 9870832)]
    # found once, it is known: the absence no longer answers for that number
    source.calls.clear()
    assert (await one.resolve(g(numero="112", anno=2023))).esito == "trovata" and source.calls == []
    # a web document that is not the measure does not start the search again within the hour
    source, cache = FakeGarante([measure(5, "9", "2023-01-10")]), FakeCache()
    other = resolver(source, cache=cache)
    assert (await other.resolve(g(numero="112", anno=2023))).motivo == "inesistente"
    source.calls.clear()
    assert (await other.resolve(g(numero="112", anno=2023, docweb=5))).motivo == "inesistente"
    assert source.calls == [("document", 5)]


# --- CONSOB -------------------------------------------------------------------------------

DELIBERA = listed("delibera", "23623", "2025-07-02", "delibera-n-23623", "Delibera n. 23623, approvazione")
COMUNICAZIONE = listed("comunicazione", "13/25", "2025-07-04", "comunicazione-n-13-25-del-4-luglio-2025")


async def test_a_delibera_is_found_in_the_list_and_read_at_the_page_the_list_gave():
    source = FakeConsob([DELIBERA], {"delibera-n-23623": "Delibera n. 23623\n\nLA COMMISSIONE"})
    out = await resolver(consob_reader=source).resolve(c(tipo="delibera", numero="23623"))
    assert out.esito == "trovata"
    assert source.calls == [("search", "23623", "delibere", None, None), ("page", "delibera-n-23623")]
    answer = out.to_dict()
    assert answer["identita"] == {"autorita": "consob", "tipo": "delibera", "numero": "23623", "data": "2025-07-02"}
    # what the list says of the document: the page alone does not
    assert answer["attributi"] == {"titolo": "Delibera n. 23623, approvazione", "data": "2025-07-02",
                                   "pagina": "delibera-n-23623", "data_pubblicazione": "2025-07-02"}
    assert answer["testo"] == {"testo": "Delibera n. 23623\n\nLA COMMISSIONE"}


async def test_the_number_is_searched_among_what_was_published_from_the_act_s_day_on():
    """The Bollettino bounds the day of publication: a communication of 4 July published on the 7th
    is not listed under the 4th."""
    source = FakeConsob([DELIBERA, COMUNICAZIONE], {COMUNICAZIONE.pagina: "Comunicazione n. 13/25"})
    out = await resolver(consob_reader=source).resolve(c(tipo="comunicazione", numero="13/25", data="2025-07-04"))
    assert out.esito == "trovata" and out.provvedimento.identita == COMUNICAZIONE.identita
    assert source.calls[0] == ("search", "13/25", "comunicazioni", "2025-07-04", "2026-07-05")
    source.calls.clear()
    # a year: from its first day; no end when a year later is not over yet
    await resolver(consob_reader=source).resolve(c(tipo="delibera", numero="23623", anno=2025))
    assert source.calls[0] == ("search", "23623", "delibere", "2025-01-01", None)
    source.calls.clear()
    await resolver(consob_reader=source).resolve(c(tipo="delibera", numero="11971", anno=1999))
    assert source.calls[0] == ("search", "11971", "delibere", "1999-01-01", "2000-12-31")


async def test_a_long_list_is_read_a_few_pages_and_never_says_it_does_not_exist():
    filler = [listed("comunicazione", f"{n}/24", "2024-01-10", f"c-{n}-24") for n in range(1, 151)]
    target = listed("comunicazione", "1/25", "2025-02-28", "comunicazione-n-1-25")
    # on the second page: found, and the list is read no further than it needs
    source = FakeConsob([*filler[:60], target], {target.pagina: "Comunicazione n. 1/25"})
    cache = FakeCache()
    out = await resolver(consob_reader=source, cache=cache).resolve(c(tipo="comunicazione", numero="1/25"))
    assert out.esito == "trovata"
    assert [call for call in source.calls if call[0] == "search"] == [
        ("search", "1/25", "comunicazioni", None, None), ("search", "1/25", "comunicazioni", None, None, 2)]
    # three pages read, more to go, none is the measure: the source cannot say, and nothing is remembered
    source, cache = FakeConsob(filler, total=455), FakeCache()
    out = await resolver(consob_reader=source, cache=cache).resolve(c(tipo="comunicazione", numero="1/25"))
    assert out.esito == "non_trovata" and out.motivo == "non_verificabile"
    assert len(source.calls) == 3 and not cache.get_persistent("measures_absent")
    # the whole list read and none is the measure: it is not there
    source = FakeConsob(filler[:120])
    out = await resolver(consob_reader=source).resolve(c(tipo="comunicazione", numero="1/25", anno=2025))
    assert out.motivo == "inesistente" and len(source.calls) == 3


async def test_another_kind_or_another_day_with_that_number_is_not_the_measure():
    richiamo = listed("richiamo_attenzione", "13/25", "2025-07-04", "richiamo-13-25")
    source = FakeConsob([richiamo, COMUNICAZIONE], {})
    out = await resolver(consob_reader=source).resolve(c(tipo="comunicazione", numero="13/25", data="2025-07-05"))
    assert out.esito == "non_trovata" and out.motivo == "inesistente"
    assert [call[0] for call in source.calls] == ["search"]


async def test_two_measures_of_that_kind_and_number_ask_the_reader():
    other = listed("comunicazione", "0117520", "2024-12-11", "c-0117520-2024")
    this = listed("comunicazione", "0117520", "2025-12-11", "c-0117520-2025")
    out = await resolver(consob_reader=FakeConsob([other, this])).resolve(c(tipo="comunicazione", numero="0117520"))
    assert out.esito == "ambigua"
    assert [k["identita"]["data"] for k in out.to_dict()["candidati"]] == ["2024-12-11", "2025-12-11"]
    assert all("url" not in k["attributi"] for k in out.to_dict()["candidati"])


async def test_a_document_listed_on_two_pages_is_one_measure():
    filler = [listed("delibera", str(20000 + n), "2024-01-10", f"d-{n}") for n in range(49)]
    source = FakeConsob([*filler, DELIBERA, DELIBERA], {"delibera-n-23623": "Delibera n. 23623"})
    out = await resolver(consob_reader=source).resolve(c(tipo="delibera", numero="23623"))
    assert out.esito == "trovata" and len([call for call in source.calls if call[0] == "search"]) == 2


async def test_a_listed_measure_whose_page_holds_no_text_is_not_available():
    out = await resolver(consob_reader=FakeConsob([DELIBERA], {})).resolve(c(tipo="delibera", numero="23623"))
    assert out.esito == "non_trovata" and out.motivo == "non_disponibile"


async def test_a_document_with_no_number_is_read_by_its_page_and_has_no_identity():
    source = FakeConsob(pages={"avviso-consob-del-9-maggio-2025-1": "Avviso Consob del 9 maggio 2025"})
    out = await resolver(consob_reader=source).resolve(c(pagina="avviso-consob-del-9-maggio-2025-1"))
    assert out.esito == "trovata" and out.to_dict()["identita"] is None
    assert source.calls == [("page", "avviso-consob-del-9-maggio-2025-1")]
    assert (await resolver(consob_reader=source).resolve(c(pagina="non-esiste"))).motivo == "non_disponibile"


async def test_what_a_search_listed_opens_with_the_page_alone():
    source, cache = FakeConsob([DELIBERA], {"delibera-n-23623": "Delibera n. 23623"}), FakeCache()
    one = resolver(consob_reader=source, cache=cache)
    await one.remember_listed([DELIBERA, listed("delibera", "1", "2025-01-01", None)])
    out = await one.resolve(c(tipo="delibera", numero="23623", data="2025-07-02"))
    assert out.esito == "trovata" and source.calls == [("page", "delibera-n-23623")]
    source.calls.clear()
    assert (await one.resolve(c(tipo="delibera", numero="23623", data="2025-07-02"))).esito == "trovata"
    assert source.calls == []


async def test_what_a_search_listed_twice_is_not_remembered_as_one():
    twin = listed("delibera", "23623", "2025-07-02", "delibera-n-23623-rettifica")
    source, cache = FakeConsob([DELIBERA, twin], {"delibera-n-23623": "Delibera n. 23623"}), FakeCache()
    one = resolver(consob_reader=source, cache=cache)
    await one.remember_listed([DELIBERA, twin])
    out = await one.resolve(c(tipo="delibera", numero="23623", data="2025-07-02"))
    assert out.esito == "ambigua" and [call[0] for call in source.calls] == ["search"]


async def test_a_full_page_of_a_list_that_states_no_total_is_not_the_whole_list():
    filler = [listed("comunicazione", f"{n}/24", "2024-01-10", f"c-{n}-24") for n in range(1, 151)]

    class Untold(FakeConsob):
        async def search(self, keywords, kind, dal, al, pagina=1):
            page = await super().search(keywords, kind, dal, al, pagina)
            return consob.SearchPage(None, page.risultati)

    out = await resolver(consob_reader=Untold(filler)).resolve(c(tipo="comunicazione", numero="1/25"))
    assert out.motivo == "non_verificabile"
    # a page that is not full ends the list
    out = await resolver(consob_reader=Untold(filler[:20])).resolve(c(tipo="comunicazione", numero="1/25", anno=2025))
    assert out.motivo == "inesistente"


async def test_an_absence_is_claimed_only_where_the_source_is_known_to_be_whole():
    # the Bollettino's depth was not measured (the issuers' regulation of 1999 is not in it): an act
    # of an earlier year, or of no year the request names, that the list does not show is unverified
    for ref in (c(tipo="delibera", numero="11971", anno=1999), c(tipo="delibera", numero="11971")):
        out = await resolver(consob_reader=FakeConsob([])).resolve(ref)
        assert out.to_dict() == {"esito": "non_trovata", "motivo": "non_verificabile"}
    assert (await resolver(consob_reader=FakeConsob([])).resolve(
        c(tipo="delibera", numero="23623", anno=2025))).motivo == "inesistente"
    # the Garante's register starts at the end of 2011: before it a missing number says nothing
    cache = FakeCache()
    old = await resolver(FakeGarante([], []), cache=cache).resolve(g(numero="112", anno=2009))
    assert old.to_dict() == {"esito": "non_trovata", "motivo": "non_verificabile"}
    assert not cache.get_persistent("measures_absent")
    assert (await resolver(FakeGarante([], [])).resolve(g(numero="112", anno=2023))).motivo == "inesistente"


async def test_a_page_read_alone_gains_its_identity_when_the_list_names_it():
    source, cache = FakeConsob([DELIBERA], {"delibera-n-23623": "Delibera n. 23623"}), FakeCache()
    one = resolver(consob_reader=source, cache=cache)
    assert (await one.resolve(c(pagina="delibera-n-23623"))).provvedimento.identita is None
    out = await one.resolve(c(tipo="delibera", numero="23623"))
    assert out.provvedimento.identita == DELIBERA.identita
    assert (await one.resolve(c(pagina="delibera-n-23623"))).provvedimento.identita == DELIBERA.identita
    assert [call[0] for call in source.calls] == ["page", "search"]


async def test_a_page_the_reader_does_not_know_is_a_source_that_failed():
    with pytest.raises(SourceUnavailable) as failed:
        await resolver(consob_reader=FakeConsob(down=True)).resolve(c(tipo="delibera", numero="23623"))
    assert failed.value.fonte == "consob"


# --- the copies ---------------------------------------------------------------------------

class SweptStore(FakeStore):
    def __init__(self, expired):
        super().__init__()
        self.expired, self.threads = expired, []

    def sweep_expired(self):
        self.threads.append(threading.get_ident())
        return self.expired


async def test_the_expired_copies_are_deleted_off_the_event_loop():
    cache = FakeCache({"measures_found": SweptStore(3), "measures_absent": SweptStore(2),
                       "measures_search": FakeStore(), "decisions_found": SweptStore(9)})
    assert await sweep_measure_caches(cache) == 5
    assert threading.get_ident() not in cache.stores["measures_found"].threads
    assert cache.stores["decisions_found"].threads == []
    assert set(MEASURE_NAMESPACES) == {"measures_found", "measures_absent", "measures_search"}


def test_a_copy_lasts_a_day_and_an_absence_an_hour():
    """G-531: read on request, kept briefly, never an archive."""
    from visualex_api.tools.cache_manager import CacheManager

    manager = CacheManager()
    assert manager.get_persistent("measures_found").ttl == 24 * 3600
    assert manager.get_persistent("measures_absent").ttl == 3600
    assert manager.get_persistent("measures_search").ttl == 3600
