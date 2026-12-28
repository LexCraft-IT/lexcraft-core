"""A guideline's copy in reserve (G-891): the source is asked first, as ever, and the copy answers only when it
refuses or stays silent. The readers are faked: no request leaves."""
import asyncio
from types import SimpleNamespace

import pytest

from tests.test_authorities_gate import BOT_CHECK
from tests.test_measures_resolver import FakeCache, FakeGarante, card, documents_read, expiring, g, measure, resolver
from visualex_api.services.authorities import garante, http, resolver as resolver_module
from visualex_api.services.authorities.http import SiteGate
from visualex_api.services.authorities.resolver import SourceUnavailable
from visualex_api.tools import cache_manager
from visualex_api.tools.exceptions import NetworkError, SourceRefusedError, SourceSuspendedError

DAY = 24
REFUSAL = SourceRefusedError(status_code=403, retry_after=3600, now=0)
READ = "2026-12-12T00:00:00+00:00"
BY_PAGE, BY_NUMBER = {"docweb": 1}, {"numero": "231", "data": "2021-06-10"}


class Site(FakeGarante):
    """A site that can answer with an error, or stay silent until `speak` is set."""
    error = None
    speak = None

    async def _wait(self):
        if self.speak is not None:
            await self.speak.wait()
        if self.error is not None:
            raise self.error

    async def document(self, docweb):
        found = await super().document(docweb)
        await self._wait()
        return found

    async def candidates(self, numero, dal, al):
        found = await super().candidates(numero, dal, al)
        await self._wait()
        return found


def guideline(docweb=1, numero="231", titolo="Linee guida di prova"):
    return measure(docweb, numero, "2021-06-10", titolo)


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(resolver_module, "SILENCE", 0.02)


async def opened(*documents, cards=(), hour=2 * DAY, by=BY_PAGE):
    """A guideline read at hour 0, and the clock moved on."""
    site = Site(documents or [guideline()], cards)
    clock, cache = expiring()
    one = resolver(site, cache=cache, clock=clock)
    await one.resolve(g(**by), reserve=True)
    site.calls.clear()
    clock["hour"] = hour
    return site, one, clock


@pytest.mark.parametrize("by", [BY_PAGE, BY_NUMBER])
async def test_after_its_day_the_source_is_read_again_and_its_text_served(by):
    site, one, clock = await opened(cards=[card(1)], hour=DAY - 1, by=by)
    assert (await one.resolve(g(**by), reserve=True)).copia is None and site.calls == []
    clock["hour"] = DAY
    site.documents[1].testo = "testo corretto"
    out = await one.resolve(g(**by), reserve=True)
    assert out.provvedimento.testo == "testo corretto" and "copia" not in out.to_dict()
    assert documents_read(site) == [1]
    # and the reserve is the text just read
    clock["hour"], site.error = 3 * DAY, REFUSAL
    out = await one.resolve(g(**by), reserve=True)
    assert out.provvedimento.testo == "testo corretto" and out.copia == "rifiuto"


@pytest.mark.parametrize("by", [BY_PAGE, BY_NUMBER, {**BY_NUMBER, "docweb": 1}, {"numero": "231", "anno": 2021}])
@pytest.mark.parametrize("error, why", [
    (REFUSAL, "rifiuto"), (NetworkError("x", status_code=429), "rifiuto"),
    (NetworkError("x", status_code=503), "silenzio"), (NetworkError("x"), "silenzio"),
    (asyncio.TimeoutError(), "silenzio"), (OSError("x"), "silenzio")])
async def test_a_source_that_refuses_or_fails_is_answered_for_by_the_reserve(by, error, why):
    site, one, _ = await opened()
    site.error = error
    out = (await one.resolve(g(**by), reserve=True)).to_dict()
    assert out["esito"] == "trovata" and out["copia"] == why and out["letto_il"] == READ
    assert out["testo"] == {"testo": "testo del documento 1"} and len(site.calls) == 1


async def test_the_reserve_lasts_thirty_days_from_the_reading():
    site, one, clock = await opened(hour=30 * DAY - 1)
    site.error = REFUSAL
    assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto"
    clock["hour"] = 30 * DAY  # having been served did not renew it
    with pytest.raises(SourceUnavailable):
        await one.resolve(g(docweb=1), reserve=True)


@pytest.mark.parametrize("error", [garante.SourceChanged("x"), SourceSuspendedError("garante_privacy")])
async def test_a_page_not_known_and_a_suspended_reading_show_no_copy(error):
    site, one, _ = await opened()
    site.error = error
    with pytest.raises(SourceUnavailable):
        await one.resolve(g(docweb=1), reserve=True)


async def test_a_caller_that_does_not_show_copies_as_copies_is_given_none():
    site, one, _ = await opened()
    site.error = REFUSAL
    with pytest.raises(SourceUnavailable):
        await one.resolve(g(docweb=1))


async def test_a_page_taken_away_takes_its_copy_with_it():
    site, one, clock = await opened()
    kept = site.documents.pop(1)
    assert (await one.resolve(g(docweb=1), reserve=True)).motivo == "non_disponibile"
    clock["hour"] += 2
    site.error, site.documents[1] = REFUSAL, kept
    with pytest.raises(SourceUnavailable):
        await one.resolve(g(docweb=1), reserve=True)


@pytest.mark.parametrize("by", [BY_PAGE, BY_NUMBER])
async def test_a_silent_source_is_not_waited_for_and_its_reading_serves_the_next_opening(by):
    site, one, _ = await opened(cards=[card(1)])
    site.speak = asyncio.Event()
    first, second = await asyncio.gather(*(one.resolve(g(**by), reserve=True) for _ in range(2)))
    third = await one.resolve(g(docweb=1), reserve=True)      # asked in other words, while it is read
    assert [out.copia for out in (first, second, third)] == ["silenzio"] * 3
    assert len(site.calls) == 1                               # one reading for the three
    site.speak.set()
    await asyncio.gather(*one._readings.values())
    before = len(site.calls)
    out = await one.resolve(g(**by), reserve=True)
    assert out.copia is None and out.provvedimento.letto_il > READ and len(site.calls) == before
    assert one._readings == {}


async def test_who_waits_with_another_gets_the_answer_when_it_comes_in_time(monkeypatch):
    monkeypatch.setattr(resolver_module, "SILENCE", 5)
    site, one, _ = await opened()
    site.speak = asyncio.Event()
    waiting = [asyncio.create_task(one.resolve(g(docweb=1), reserve=True)) for _ in range(3)]
    await asyncio.sleep(0.01)
    site.speak.set()
    assert [out.copia for out in await asyncio.gather(*waiting)] == [None] * 3 and documents_read(site) == [1]


async def test_a_page_found_missing_after_the_silence_removes_the_copy():
    site, one, _ = await opened()
    site.documents.clear()
    site.speak = asyncio.Event()
    assert (await one.resolve(g(docweb=1), reserve=True)).copia == "silenzio"
    site.speak.set()
    await asyncio.gather(*one._readings.values())
    assert (await one.resolve(g(docweb=1), reserve=True)).motivo == "non_disponibile"
    assert not [key for key in one.found if ":reserve:garante" in key]


@pytest.mark.parametrize("by", [BY_PAGE, BY_NUMBER, {**BY_NUMBER, "docweb": 1}])
@pytest.mark.parametrize("error", [None, REFUSAL, garante.SourceChanged("x")])
async def test_the_site_is_asked_the_same_with_a_reserve_and_without(by, error, monkeypatch):
    """Thirty days of openings, by a caller that takes copies and by one that does not, step by step."""
    asked = []
    for reserve, lifetime in ((True, 30), (False, 30), (True, 1)):
        monkeypatch.setattr(cache_manager, "GUIDELINES_TTL", lifetime * DAY * 3600)
        site = Site([guideline(), guideline(2, "232")], [card(1), card(2)])
        clock, cache = expiring()
        one = resolver(site, cache=cache, clock=clock)
        calls = []
        for step, clock["hour"] in enumerate((0, 1, 23, 24, 25, 60, 61, 200, 719, 721)):
            site.error = error if step in (3, 4, 6, 8) else None
            site.calls.clear()
            try:
                await one.resolve(g(**by), reserve=reserve)
            except SourceUnavailable:
                pass
            calls.append(list(site.calls))
        asked.append(calls)
    assert asked[0] == asked[1] == asked[2]


async def test_only_a_guideline_is_kept_in_reserve_and_the_portal_s_kind_decides():
    for titolo, kind, kept in (("Provvedimento", None, False), ("Parere sulle linee guida", None, False),
                               ("Provvedimento", "Linee guida", True), ("LINEE  GUIDA", None, True),
                               ("Linee guida - Parere", "Parere del Garante", False)):
        site, one, clock = await opened(guideline(titolo=titolo), cards=[card(1, kind)] if kind else [], hour=20)
        if kind:
            await one.resolve(g(**BY_NUMBER))  # the search says the kind, twenty hours after the reading
        clock["hour"], site.error = 30 * DAY - 1, REFUSAL
        if kept:
            assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto"
            clock["hour"] = 30 * DAY           # counted from the reading, not from when the kind was learnt
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(docweb=1), reserve=True)


async def test_a_kind_learnt_later_does_not_put_off_the_next_reading():
    site, one, clock = await opened(cards=[card(1)], hour=20)
    await one.resolve(g(**BY_NUMBER))
    site.calls.clear()
    clock["hour"] = DAY
    await one.resolve(g(docweb=1))
    assert documents_read(site) == [1]


async def test_the_app_keeps_nothing_in_reserve(monkeypatch):
    monkeypatch.setattr(cache_manager, "GUIDELINES_TTL", DAY * 3600)
    site, one, _ = await opened()
    assert not [key for key in one.found if ":reserve:" in key]


async def test_two_copies_with_one_register_line_ask_the_reader_and_a_page_named_answers_alone():
    site, one, clock = await opened(guideline(1), guideline(2), hour=0)
    await one.resolve(g(docweb=2))
    clock["hour"], site.error = 2 * DAY, REFUSAL
    out = await one.resolve(g(**BY_NUMBER), reserve=True)
    assert out.esito == "ambigua" and [k["attributi"]["docweb"] for k in out.candidati] == [1, 2]
    assert (await one.resolve(g(**BY_NUMBER, docweb=2), reserve=True)).provvedimento.docweb == 2
    for other in ({**BY_NUMBER, "docweb": 5}, {"numero": "231", "data": "2021-06-11"}, {"numero": "9", "anno": 2021}):
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**other), reserve=True)


async def test_the_copy_in_reserve_is_removed_by_hand_with_the_other():
    site, one, _ = await opened()                             # its day's copy is over, the reserve is not
    assert await one.forget_document(1) is True and await one.forget_document(1) is False
    site.error = REFUSAL
    with pytest.raises(SourceUnavailable):
        await one.resolve(g(docweb=1), reserve=True)


async def test_closing_stops_the_reading_left_behind():
    site, one, _ = await opened()
    site.speak = asyncio.Event()
    await one.resolve(g(docweb=1), reserve=True)
    await one.close()
    await asyncio.sleep(0)
    assert one._readings == {}


@pytest.mark.parametrize("status, gone", [(404, True), (410, True), (451, True), (403, False), (500, False)])
async def test_a_page_the_site_says_is_gone_is_told_from_a_failure(status, gone):
    class Gate:
        async def get(self, url, params=None):
            if status == 404:
                raise garante.DocumentNotFoundError("x")
            raise NetworkError("x", status_code=status)
    reader = garante.GaranteReader(Gate())
    if gone:
        assert await reader.document(1) is None
    else:
        with pytest.raises(NetworkError):
            await reader.document(1)


async def test_the_check_for_a_robot_is_a_refusal_and_the_copy_answers(monkeypatch):
    paused = []

    class Pauses:
        async def pause(self, url, status, seconds):
            paused.append(status)

    class Client:
        async def request(self, *args, **kwargs):
            return SimpleNamespace(text=BOT_CHECK)
    monkeypatch.setattr(http, "source_pauses", Pauses())
    site, one, _ = await opened()
    one.garante = garante.GaranteReader(SiteGate("garante_privacy", 0, client=Client()))
    assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto" and paused == [403]
