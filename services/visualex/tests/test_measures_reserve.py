"""A guideline's copy in reserve (G-891): the source is asked first, as ever, and the copy answers only when it
refuses or stays silent. The readers are faked: no request leaves."""
import asyncio
import gc
from types import SimpleNamespace

import pytest

from tests.test_authorities_gate import BOT_CHECK
from tests.test_measures_resolver import FakeCache, FakeGarante, card, documents_read, expiring, g, measure, resolver
from visualex_api.services.authorities import garante, http, resolver as resolver_module
from visualex_api.services.authorities.http import SiteGate
from visualex_api.services.authorities.resolver import SourceUnavailable
from visualex_api.tools import cache_manager
from visualex_api.tools.failure_log import failure
from visualex_api.tools.exceptions import NetworkError, SourceRefusedError, SourceSuspendedError

DAY = 24
REFUSAL = SourceRefusedError(status_code=403, retry_after=3600, now=0)
READ = "2026-12-12T00:00:00+00:00"
SILENCE = resolver_module.SILENCE  # before `quick` shortens it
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
    # one reading for the three; by number, the search is one and the page asked for by itself another
    assert len(site.calls) == (1 if by is BY_PAGE else 2)
    site.speak.set()
    await asyncio.gather(*one._lookups.values())
    before = len(site.calls)
    out = await one.resolve(g(**by), reserve=True)
    assert out.copia is None and out.provvedimento.letto_il > READ and len(site.calls) == before
    assert one._lookups == {}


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
    await asyncio.gather(*one._lookups.values())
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


@pytest.mark.parametrize("other_title", ["Linee guida di prova", "Provvedimento"])
async def test_a_number_with_two_pages_is_not_answered_from_the_reserve_and_a_page_named_is(other_title):
    site, one, clock = await opened(guideline(1), guideline(2, titolo=other_title), hour=0)
    await one.resolve(g(docweb=2))
    clock["hour"], site.error = 2 * DAY, REFUSAL
    assert (await one.resolve(g(**BY_NUMBER, docweb=1), reserve=True)).provvedimento.docweb == 1
    for other in (BY_NUMBER, {**BY_NUMBER, "docweb": 5}, {"numero": "231", "data": "2021-06-11"}, {"numero": "9", "anno": 2021}):
        with pytest.raises(SourceUnavailable):  # of two pages the source would ask which
            await one.resolve(g(**other), reserve=True)


def test_the_silence_is_eight_seconds():
    assert SILENCE == 8


class Refusing(Site):
    """Answers for some pages and refuses the others."""
    refused = ()

    async def document(self, docweb):
        if docweb in self.refused:
            self.calls.append(("document", docweb))
            raise REFUSAL
        return await super().document(docweb)


@pytest.mark.parametrize("fate", ["removed", "corrected"])
async def test_the_copy_shown_is_the_one_kept_at_that_moment(fate):
    """By number, two candidates: the first is found removed, or corrected, and then the second is refused."""
    site = Refusing([guideline()], [card(1), card(9)])
    clock, cache = expiring()
    one = resolver(site, cache=cache, clock=clock)
    await one.resolve(g(docweb=1))
    clock["hour"], site.refused = 2 * DAY, (9,)
    if fate == "removed":
        site.documents.clear()
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**BY_NUMBER), reserve=True)
    else:
        site.documents[1].testo = "testo corretto"
        out = await one.resolve(g(**BY_NUMBER), reserve=True)
        assert out.provvedimento.testo == "testo corretto" and out.provvedimento.letto_il > READ


async def test_a_copy_removed_by_hand_while_a_reader_waits_is_not_shown():
    site, one, _ = await opened()
    site.speak, site.error = asyncio.Event(), REFUSAL
    waiting = asyncio.create_task(one.resolve(g(docweb=1), reserve=True))
    await asyncio.sleep(0.005)
    assert await one.forget_document(1) is True
    await asyncio.sleep(0.05)
    assert not waiting.done()  # past the silence, it waits for the source as without a reserve
    site.speak.set()
    with pytest.raises(SourceUnavailable):
        await waiting


async def test_a_page_the_search_no_longer_lists_loses_its_copy():
    site, one, clock = await opened(cards=[])
    assert (await one.resolve(g(**BY_NUMBER), reserve=True)).motivo == "inesistente"
    clock["hour"], site.error = clock["hour"] + 2, REFUSAL
    for by in (BY_PAGE, BY_NUMBER):
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**by), reserve=True)


async def test_a_page_that_could_not_be_read_is_still_one_of_its_number_s():
    site, one, clock = await opened(guideline(1), guideline(2), hour=0)
    await one.resolve(g(docweb=2))
    clock["hour"] = 2 * DAY
    for site.error, by in ((garante.PageEmptied("x"), BY_PAGE), (REFUSAL, BY_NUMBER)):
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**by), reserve=True)


async def test_a_page_gone_that_was_no_guideline_does_not_block_its_number():
    site, one, clock = await opened(guideline(1), guideline(2, titolo="Provvedimento"), cards=[card(1)], hour=0)
    await one.resolve(g(docweb=2))
    del site.documents[2]
    clock["hour"] = 2 * DAY
    assert (await one.resolve(g(**BY_NUMBER), reserve=True)).copia is None  # the source: one page
    clock["hour"], site.error = 4 * DAY, REFUSAL
    assert (await one.resolve(g(**BY_NUMBER), reserve=True)).provvedimento.docweb == 1


async def test_who_reads_together_does_not_share_what_each_adds():
    site, one, _ = await opened()
    two = await asyncio.gather(one._read_once(1), one._read_once(1))
    assert two[0] == two[1] and two[0] is not two[1] and documents_read(site) == [1]


async def test_a_list_not_seen_whole_removes_no_copy():
    site, one, clock = await opened()
    site.total = 12
    assert (await one.resolve(g(**BY_NUMBER), reserve=True)).motivo == "non_verificabile"
    clock["hour"], site.error = clock["hour"] + 2, REFUSAL
    assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto"


@pytest.mark.parametrize("error", [garante.PageEmptied("x"), NetworkError("x", status_code=410), NetworkError("x", status_code=451)])
async def test_a_page_emptied_or_said_gone_does_not_come_back_at_the_next_refusal(error):
    site, one, _ = await opened()
    for site.error in (error, REFUSAL):
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(docweb=1), reserve=True)


@pytest.mark.parametrize("first, second", [(BY_PAGE, BY_NUMBER), (BY_NUMBER, BY_PAGE)])
async def test_each_reader_has_the_answer_to_their_own_question(first, second):
    """The search fails and the page answers: the page's reader has today's text, the number's the copy or it."""
    class SearchDown(Site):
        async def candidates(self, numero, dal, al):
            self.calls.append(("candidates",))
            await asyncio.sleep(0)
            raise garante.SourceChanged("x") if self.changed else REFUSAL
        changed = False
    for changed in (False, True):
        site = SearchDown([guideline()])
        site.changed = changed
        clock, cache = expiring()
        one = resolver(site, cache=cache, clock=clock)
        await one.resolve(g(docweb=1))
        clock["hour"] = 2 * DAY
        out = dict(zip(("first", "second"), await asyncio.gather(
            *(one.resolve(g(**by), reserve=True) for by in (first, second)), return_exceptions=True)))
        page, number = (out["first"], out["second"]) if first is BY_PAGE else (out["second"], out["first"])
        assert page.copia is None and page.provvedimento.letto_il > READ
        assert isinstance(number, SourceUnavailable) if changed else number.copia == "rifiuto"


async def test_a_document_wanted_by_two_questions_is_read_once_and_stops_when_nobody_waits():
    site, one, clock = await opened(cards=[card(1)])
    site.speak = asyncio.Event()
    asking = [asyncio.create_task(one.resolve(g(docweb=1), reserve=reserve)) for reserve in (False, False, True)]
    await asyncio.sleep(0.005)
    assert documents_read(site) == [1]
    asking[0].cancel()
    await asyncio.sleep(0)
    reading = one._reading._runs[1].task
    assert not reading.done()
    await asking[2]                       # the copy, after the silence: its lookup still waits
    asking[1].cancel()
    await one.close()
    await asyncio.sleep(0)
    assert reading.cancelled() and len(one._reading) == 0


@pytest.mark.parametrize("titolo, kind, kept", [("Provvedimento", "Linee guida", True), ("Linee guida - Parere", "Parere del Garante", False)])
async def test_the_portal_s_kind_is_not_forgotten_when_the_page_is_read_again(titolo, kind, kept):
    site, one, clock = await opened(guideline(titolo=titolo), cards=[card(1, kind)], hour=20)
    await one.resolve(g(**BY_NUMBER))
    clock["hour"] = 50
    await one.resolve(g(docweb=1))        # by its page, which does not say its kind
    clock["hour"], site.error = 100, REFUSAL
    if kept:
        assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto"
    else:
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(docweb=1), reserve=True)


async def test_a_pause_the_site_stated_with_another_status_is_a_refusal_too():
    site, one, _ = await opened()
    site.error = SourceRefusedError(status_code=503, retry_after=60, now=0)
    assert (await one.resolve(g(docweb=1), reserve=True)).copia == "rifiuto"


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
    assert one._lookups == {}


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


FRAME = '<div class="portlet-boundary" id="p_p_id_GDocwebDisplay_"><section><div class="portlet-body">{}</div></section></div>'
UNKNOWN_CHECKS = {
    "two scripts": BOT_CHECK.replace("</body>", "<script>var prova = 1;</script></body>"),
    "a title and words": "<html><head><title>Verifica</title></head><body><p>Attendi: stiamo verificando il tuo browser.</p></body></html>",
    "another packer": BOT_CHECK.replace("p,a,c,k,e,d", "a,b,c"),
    "very long": BOT_CHECK.replace("<script", "<!--" + "x" * 30_000 + "--><script"),
    "empty": "",
}


PORTAL_HOME = '<html><head><link id="liferayPortalCSS"></head><body><div id="main-content">Home</div></body></html>'


@pytest.mark.parametrize("by", [BY_PAGE, BY_NUMBER])
@pytest.mark.parametrize("page, shown, kept", [
    *((page, True, True) for page in UNKNOWN_CHECKS.values()), (PORTAL_HOME, False, True), (FRAME.format(""), False, False)],
    ids=[*UNKNOWN_CHECKS, "another page of the portal", "the portal's page without the text"])
async def test_what_a_page_not_known_does_to_the_copy(page, shown, kept, by):
    """A 200 each time. What is not the portal's page is no answer; the portal's own is never made up for."""
    assert not http.is_bot_check(page)

    class Client:
        text = page

        async def request(self, *args, **kwargs):
            if self.text is None:
                raise REFUSAL
            return SimpleNamespace(text=self.text)
    site, one, _ = await opened()
    client = Client()
    one.garante = garante.GaranteReader(SiteGate("garante_privacy", 0, client=client))
    if by is BY_NUMBER and page == FRAME.format(""):
        pytest.skip("a search never answers with a document's page")
    if shown:
        assert (await one.resolve(g(**by), reserve=True)).copia == "silenzio"  # nobody said it refuses
    else:
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**by), reserve=True)
    client.text = None
    if kept:
        assert (await one.resolve(g(**by), reserve=True)).copia == "rifiuto"
    else:
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**by), reserve=True)


@pytest.mark.parametrize("body, kept", [
    ("<html><head><title>Verifica</title></head><body>Un attimo: è un controllo</body></html>".encode("latin-1"), True),
    (b"%PDF-1.7 \xe8\xff", False)], ids=["a check in another encoding", "a file"])
async def test_a_page_that_cannot_be_decoded_deletes_a_copy_only_when_it_is_a_file(body, kept):
    class Gate:
        async def get(self, url, params=None):
            return body.decode("utf-8")
    site, one, _ = await opened()
    one.garante = garante.GaranteReader(Gate())
    out = await one.resolve(g(docweb=1), reserve=True)
    assert (out.copia == "silenzio") if kept else (out.motivo == "non_disponibile")
    assert (await one.found.get(resolver_module.reserve_key(1)) is not None) is kept


@pytest.mark.parametrize("body, copied", [
    ("<html><head><title>Verifica</title></head><body>Un attimo: è un controllo</body></html>".encode("latin-1"), True),
    ("<html><body class='liferay'>Risultati: è cambiato</body></html>".encode("latin-1"), False),
    (b"%PDF-1.7 \xe8\xff", False)], ids=["a check in another encoding", "the portal's own", "a file"])
async def test_a_search_that_cannot_be_decoded_is_made_up_for_only_when_the_portal_did_not_answer(body, copied):
    class Gate:
        async def get(self, url, params=None):
            return body.decode("utf-8")
    site, one, _ = await opened()
    one.garante = garante.GaranteReader(Gate())
    if copied:
        assert (await one.resolve(g(**BY_NUMBER), reserve=True)).copia == "silenzio"
    else:
        with pytest.raises(SourceUnavailable):
            await one.resolve(g(**BY_NUMBER), reserve=True)
    assert await one.found.get(resolver_module.reserve_key(1)) is not None


async def test_a_page_read_while_the_search_was_out_keeps_its_copy():
    site, one, clock = await opened(cards=[])
    site.speak = asyncio.Event()
    asking = asyncio.create_task(one.resolve(g(**BY_NUMBER)))
    await asyncio.sleep(0)
    await one._keep_in_reserve(guideline_read_at(one._read_at()))  # another reader opened the page meanwhile
    site.speak.set()
    assert (await asking).motivo == "inesistente"
    assert await one.found.get(resolver_module.reserve_key(1)) is not None


def guideline_read_at(when):
    read = guideline()
    read.letto_il = when
    return read


async def test_a_search_for_another_day_removes_no_copy():
    site, one, _ = await opened(cards=[])
    assert (await one.resolve(g(numero="231", data="2021-06-11"), reserve=True)).motivo == "inesistente"
    assert await one.found.get(resolver_module.reserve_key(1)) is not None


async def test_a_failure_nobody_waits_for_never_reaches_asyncio_s_log():
    """Its message holds the address asked. The readers leave, the reading fails."""
    said = []
    asyncio.get_running_loop().set_exception_handler(lambda _loop, context: said.append(context))
    site, one, _ = await opened()
    site.speak, site.error = asyncio.Event(), NetworkError("Exceeded retry budget for https://example.test/print/1")
    leaving = asyncio.create_task(one.resolve(g(docweb=1)))
    staying = asyncio.create_task(one.resolve(g(docweb=1), reserve=True))
    await asyncio.sleep(0.005)
    leaving.cancel()
    assert (await staying).copia == "silenzio"
    site.speak.set()
    await asyncio.gather(*one._lookups.values(), return_exceptions=True)
    del leaving, staying
    gc.collect()
    await asyncio.sleep(0)
    assert said == []


async def test_every_reader_s_failure_is_logged_with_its_place():
    site, one, _ = await opened()
    site.speak, site.error = asyncio.Event(), NetworkError("no answer")

    async def where():
        with pytest.raises(NetworkError) as raised:
            await one._read_once(1)
        return failure(raised.value)["where"]
    readers = [asyncio.create_task(where()) for _ in range(3)]
    await asyncio.sleep(0.005)
    site.speak.set()
    places = await asyncio.gather(*readers)
    assert all(place.endswith(" _wait") for place in places), places
    assert documents_read(site) == [1]


async def never_logged(run):
    """What asyncio would have logged of `run`, once nothing holds its tasks."""
    said = []
    asyncio.get_running_loop().set_exception_handler(lambda _loop, context: said.append(context))
    await run()
    gc.collect()
    await asyncio.sleep(0)
    return said


async def test_nor_does_one_that_fails_as_it_is_stopped():
    """Its only reader leaves, and closing the connection fails."""
    site, one, _ = await opened()

    async def document(docweb):
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            raise NetworkError("Exceeded retry budget for https://example.test/print/1") from None
    site.document = document

    async def run():
        leaving = asyncio.create_task(one._read_once(1))
        await asyncio.sleep(0.005)
        leaving.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leaving
        await asyncio.sleep(0.005)
    assert await never_logged(run) == []


async def test_nor_does_one_whose_reader_leaves_after_the_copy_was_removed():
    site, one, _ = await opened()
    site.speak, site.error = asyncio.Event(), NetworkError("Exceeded retry budget for https://example.test/print/1")

    async def run():
        leaving = asyncio.create_task(one.resolve(g(docweb=1), reserve=True))
        await asyncio.sleep(0.005)
        await one.forget_document(1)
        await asyncio.sleep(0.05)  # past the silence: no copy to show, the source is waited for
        leaving.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leaving
        assert one._lookups  # it goes on, for whoever opens the document next
        site.speak.set()
        await asyncio.wait(set(one._lookups.values()))
    assert await never_logged(run) == []
