"""A site that refuses us is left alone (`services/source_pause.py`): what pauses, for how long, for whom."""
import asyncio
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from quart import Quart

from visualex_api.services import http_client as hc
from visualex_api.services import source_pause as sp
from visualex_api.tools.exceptions import DocumentNotFoundError, NetworkError, SourceRefusedError


class Clock:
    def __init__(self):
        self.now = 1_766_574_000.0  # 24 December 2025, 12:00 in Rome

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(sp.source_pauses, "_clock", clock)
    for name in ("HTTP_MIN_INTERVAL", "HTTP_INITIAL_BACKOFF", "HTTP_JITTER"):
        monkeypatch.setattr(hc, name, 0.0)
    monkeypatch.setattr(hc, "is_allowed", lambda url: True)
    return clock


@pytest.fixture
async def site(clock):
    """A site whose pages answer `site.pages[path]`: a status, or (status, headers); 200 for the others."""
    class Site:
        pages, hits, slow = {}, [], set()

        async def ask(self, path="/", method="GET", client=None, **kwargs):
            return await (client or self.client).request(method, str(self.server.make_url(path)), **kwargs)

    site = Site()
    site.pages, site.hits, site.slow = {}, [], set()

    async def answer(request):
        site.hits.append(request.path_qs)
        if request.path in site.slow:
            await asyncio.sleep(0.3)
        page = site.pages.get(request.path, 200)
        status, headers = page if isinstance(page, tuple) else (page, {})
        return web.Response(status=status, headers=headers, text="testo")

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", answer)
    site.server, site.client = TestServer(app), hc.ThrottledHttpClient()
    await site.server.start_server()
    yield site
    await site.client.close()
    await site.server.close()


async def refused(call) -> SourceRefusedError:
    with pytest.raises(SourceRefusedError) as raised:
        await call
    return raised.value


@pytest.mark.parametrize("status", [403, 429])
async def test_a_refusal_is_never_sent_again_by_itself(site, status):
    site.pages["/"] = status
    exc = await refused(site.ask())  # the default budget: four retries
    assert site.hits == ["/"] and exc.status_code == status and exc.retry_after == {403: 600, 429: 60}[status]


async def test_a_429_pauses_the_whole_site_for_a_minute(site, clock):
    site.pages["/a"] = 429
    await refused(site.ask("/a"))
    assert (await refused(site.ask("/b"))).status_code == 429
    assert site.hits == ["/a"]
    clock.now += 61
    assert (await site.ask("/b")).status == 200


async def test_a_429_that_repeats_doubles_the_pause_up_to_ten_minutes(site, clock):
    site.pages["/a"] = 429
    waits = []
    for _ in range(6):
        waits.append((await refused(site.ask("/a"))).retry_after)
        clock.now += waits[-1] + 1
        await site.ask("/b")  # an answer in between does not say we asked little
    assert waits == [60, 120, 240, 480, 600, 600]
    clock.now += sp.REFUSAL_PAUSE
    assert (await refused(site.ask("/a"))).retry_after == 60  # quiet for ten minutes: from the start


async def test_refusals_of_requests_already_sent_count_once(clock, memory_store):
    pauses = sp.SourcePauses(clock, memory_store)
    waits = [(await pauses.refused("https://example.org/", str(i), 429))[0].retry_after for i in range(3)]
    assert waits == [60, 60, 60]
    clock.now += 61
    assert (await pauses.refused("https://example.org/", "r", 429))[0].retry_after == 120


async def test_one_forbidden_page_does_not_turn_the_site_off(site):
    site.pages["/vietata"] = 403
    await refused(site.ask("/vietata"))
    assert (await site.ask("/altra")).status == 200
    await refused(site.ask("/vietata"))  # still paused by itself: not sent
    assert site.hits == ["/vietata", "/altra"]


async def test_two_requests_and_the_home_page_refused_pause_the_site(site, clock):
    site.pages.update({"/a": 403, "/b": 403, "/": 403})
    await refused(site.ask("/a"))
    await refused(site.ask("/b"))
    await refused(site.ask("/c"))
    assert site.hits == ["/a", "/b", "/"]  # the home page once, and nothing after
    clock.now += 601
    assert (await site.ask("/c")).status == 200


async def test_nobody_turns_a_source_off_with_words_its_firewall_dislikes(site):
    """Two searches refused for their words, on a site that welcomes us: they alone pause."""
    site.pages["/cerca"] = 403
    for words in ("uno", "due", "tre", "quattro"):
        await refused(site.ask("/cerca", "POST", data={"q": words}))
    assert (await site.ask("/altra")).status == 200
    await refused(site.ask("/cerca", "POST", data={"q": "uno"}))
    assert site.hits.count("/cerca") == 4


async def test_the_home_page_is_asked_as_whoever_was_refused(site, monkeypatch):
    asked = []
    real = site.client._home_refuses_us

    async def seen(url, sent, **kwargs):
        asked.append(sent)
        return await real(url, sent, **kwargs)

    monkeypatch.setattr(site.client, "_home_refuses_us", seen)
    site.pages.update({"/a": 403, "/b": 403})
    for path in ("/a", "/b"):
        await refused(site.ask(path, headers={"User-Agent": "LexCraft"}))
    assert asked == [{"User-Agent": "LexCraft"}]


async def test_an_answer_in_between_says_the_refusals_were_the_pages_own(site):
    site.pages.update({"/a": 403, "/b": 403, "/manca": 404})
    await refused(site.ask("/a"))
    with pytest.raises(DocumentNotFoundError):
        await site.ask("/manca")  # «not found» is an answer too
    await refused(site.ask("/b"))
    assert (await site.ask("/c")).status == 200


async def test_a_site_in_trouble_says_nothing_of_the_refusals(site):
    site.pages.update({"/a": 403, "/rotta": 500, "/b": 403, "/": 403})
    await refused(site.ask("/a"))
    with pytest.raises(NetworkError):
        await site.ask("/rotta", max_retries=0)
    await refused(site.ask("/b"))
    await refused(site.ask("/c"))
    assert "/c" not in site.hits


async def test_the_pause_is_shared_by_the_clients_and_by_the_processes(site, clock, monkeypatch):
    site.pages["/"] = 429
    await refused(site.ask())
    other = hc.ThrottledHttpClient()
    try:
        await refused(site.ask("/b", client=other))
        # another process: nothing in memory, the same cache
        monkeypatch.setattr(sp, "source_pauses", None)
        monkeypatch.setattr(hc, "source_pauses", sp.SourcePauses(clock, hc.source_pauses._store_override))
        await refused(site.ask("/b", client=other))
    finally:
        await other.close()
    assert site.hits == ["/"]


async def test_a_process_already_running_learns_of_the_pause(clock, memory_store):
    store = memory_store
    one, two = sp.SourcePauses(clock, store), sp.SourcePauses(clock, store)
    url = "https://www.example.org/x"
    assert await two.remaining(url, "r") == (0.0, 0)
    await one.refused(url, "r", 429)
    clock.now += sp.SHARED_EVERY
    assert await two.remaining(url, "r") == (58.0, 429)


@pytest.mark.parametrize("broken", ["get", "set"])
async def test_without_the_shared_cache_each_process_keeps_its_own(clock, broken, memory_store, monkeypatch):
    async def fails(*args, **kwargs):
        raise OSError("no cache")

    monkeypatch.setattr(memory_store, broken, fails, raising=False)
    pauses = sp.SourcePauses(clock, memory_store)
    await pauses.refused("https://example.org/", "r", 429)
    assert (await pauses.remaining("https://example.org/altro", "s"))[0] == 60


async def test_two_processes_never_lose_each_other_s_pause(clock, memory_store):
    """B read the site's record before A's 429: what B writes next must not end A's pause."""
    one, two = sp.SourcePauses(clock, memory_store), sp.SourcePauses(clock, memory_store)
    url = "https://example.org/"
    await two.refused(url, "b", 403)
    clock.now += 0.5
    await one.refused(url, "a", 429)
    clock.now += 0.5
    await two.answered(url)
    await two.refused(url, "c", 403)
    for pauses in (one, two, sp.SourcePauses(clock, memory_store)):
        clock.now += sp.SHARED_EVERY
        assert (await pauses.remaining(url, "altro"))[1] == 429


@pytest.mark.parametrize("home", ["slow", 500])
async def test_a_home_page_slow_or_broken_is_not_a_refusal(site, monkeypatch, home):
    if home == "slow":
        monkeypatch.setattr(hc, "HOME_TIMEOUT", 0.05)
        site.slow.add("/")
    else:
        site.pages["/"] = home
    site.pages.update({"/a": 403, "/b": 403})
    await refused(site.ask("/a"))
    await refused(site.ask("/b"))
    assert (await site.ask("/c")).status == 200


@pytest.mark.parametrize("status", [403, 429])
@pytest.mark.parametrize("broken", ["cut", "latin-1"])
async def test_a_refusal_whose_page_cannot_be_read_is_still_one(clock, status, broken):
    hits = []

    async def answer(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        hits.append(1)
        body = "vietato: \u00e8 negato".encode("latin-1")
        length = len(body) + (50 if broken == "cut" else 0)
        writer.write(f"HTTP/1.1 {status} No\r\nContent-Type: text/html\r\nContent-Length: {length}\r\n\r\n".encode() + body)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(answer, "127.0.0.1", 0)
    client = hc.ThrottledHttpClient()
    url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
    try:
        for _ in range(2):
            assert (await refused(client.request("GET", url))).status_code == status
    finally:
        await client.close()
        server.close()
    assert len(hits) == 1


async def test_the_act_s_index_says_when_to_ask_again(monkeypatch):
    from visualex_api.tools import treextractor

    refusal = SourceRefusedError(status_code=403, retry_after=600, now=0)

    async def refuses(*args, **kwargs):
        raise refusal

    async def nothing(_key):
        return None

    monkeypatch.setattr(treextractor.http_client, "request", refuses)
    monkeypatch.setattr(treextractor._tree_cache, "get", nothing)
    import app
    client = app.app.test_client() if hasattr(app, "app") else app.NormaController().app.test_client()
    law = {"act_type": "legge", "date": "1990-08-07", "act_number": "241"}
    for path, asked in (("/fetch_tree", {"urn": "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"}),
                        ("/fetch_norma_data", {**law, "article": "1-3"}), ("/stream_article_text", {**law, "article": "1-3"})):
        answer = await client.post(path, json=asked)
        body = await answer.get_json()
        assert answer.status_code == 503 and (body["code"], body["retry_at"]) == ("source_refused", refusal.retry_at), path


@pytest.mark.parametrize("kept", ["testo", 3, [], {"until": 9e12},
                                  {"until": "x", "status": 1, "refused": {}, "answered": 0, "busy": [0, 0]},
                                  {"until": 0, "status": 1, "refused": {"r": 9e12}, "answered": 0, "busy": [0, 0]}])
async def test_an_unreadable_record_pauses_nothing(clock, memory_store, kept):
    store = memory_store
    store.kept["example.org:"] = kept
    assert await sp.SourcePauses(clock, store).remaining("https://example.org/", "r") == (0.0, 0)


async def test_what_is_kept_never_names_what_was_asked(site):
    site.pages["/"] = 403
    await refused(site.ask("/", params={"q": "parole-cercate"}))
    assert "parole-cercate" not in json.dumps(sp.source_pauses._store_override.kept)


@pytest.mark.parametrize("header,wait", [
    ("90", 90), ("7200", 3600), ("Wed, 24 Dec 2025 11:05:00 GMT", 300), ("presto", 60), ("nan", 60), ("-5", 60), ("0", 60), ("inf", 60)])
async def test_the_wait_the_site_states_counts_an_hour_at_most(site, header, wait):
    site.pages["/"] = (429, {"Retry-After": header})
    assert (await refused(site.ask())).retry_after == pytest.approx(wait)


def test_the_header_s_name_has_no_case():
    assert sp.stated_wait({"retry-after": "90"}) == sp.stated_wait({"Retry-After": "90"}) == 90


async def test_a_reader_can_ask_for_a_longer_pause(site):
    site.pages["/"] = 403
    assert (await refused(site.ask(refusal_pause=1800))).retry_after == 1800


async def test_a_busy_site_that_asks_for_minutes_is_not_waited_for(site):
    site.pages["/"] = (503, {"Retry-After": "300"})
    exc = await refused(site.ask())
    assert site.hits == ["/"] and exc.status_code == 503


def test_the_words_say_when_in_rome_and_never_early():
    exc = SourceRefusedError(status_code=403, retry_after=600, now=1_766_574_001.0)
    assert str(exc) == "La fonte in questo momento rifiuta le richieste: riprova dopo le 12:11."
    assert exc.retry_at == "2025-12-24T11:11:00Z"


def test_the_refusal_is_found_under_what_wrapped_it():
    refusal = SourceRefusedError(status_code=403, retry_after=600, now=0)
    try:
        try:
            raise refusal
        except NetworkError as exc:
            raise NetworkError(f"Failed: {exc}")
    except NetworkError as wrapped:
        assert sp.refusal_in(wrapped) is refusal
        assert sp.unreachable("cassazione", wrapped) == {
            "esito": "fonte_non_raggiungibile", "fonte": "cassazione", "riprova_alle": refusal.retry_at}
    assert sp.unreachable("cassazione", ValueError()) == {"esito": "fonte_non_raggiungibile", "fonte": "cassazione"}


async def test_an_article_s_answer_says_when_to_ask_again():
    from app import NormaController

    refusal = SourceRefusedError(status_code=403, retry_after=600, now=0)
    async with Quart(__name__).app_context():
        response, status = NormaController._error_response(refusal, "prova")
        body = await response.get_json()
    assert status == 503 and body == {"error": str(refusal), "code": "source_refused", "retry_at": refusal.retry_at}


async def test_a_suspended_source_is_never_asked(site, monkeypatch):
    from visualex_api.tools import config
    from visualex_api.tools.exceptions import SourceSuspendedError

    monkeypatch.setattr(config, "SOURCES_OFF", frozenset({"giustizia_amministrativa"}))
    with pytest.raises(SourceSuspendedError) as raised:
        await site.ask(source="giustizia_amministrativa")
    assert site.hits == []
    assert sp.unreachable("giustizia_amministrativa", raised.value) == {
        "esito": "fonte_non_raggiungibile", "fonte": "giustizia_amministrativa", "sospesa": True}
    assert (await site.ask(source="cassazione")).status == 200


def test_a_name_that_suspends_nothing_stops_the_start():
    from visualex_api.tools.config import suspended_sources

    assert suspended_sources(None) == suspended_sources(" , ") == frozenset()
    assert suspended_sources(" giustizia_amministrativa ") == {"giustizia_amministrativa"}
    for wrong in ("giustizia_ammin", "cassazione", "giustizia_amministrativa,normattiva"):
        with pytest.raises(ValueError):
            suspended_sources(wrong)


def test_every_request_to_the_portal_carries_the_name_the_switch_reads():
    from pathlib import Path

    for name in ("ga_search.py", "giustizia_amministrativa.py"):
        text = (Path(sp.__file__).parent / "decisions" / name).read_text()
        assert text.count("decisions_http_client.request(") == text.count('source="giustizia_amministrativa"') > 0
