"""The authorities' gate (design 2026-12-12 §4): one request at a time to a site, paced, sent
once, and closed for a while after the site refuses.

A real aiohttp server on 127.0.0.1 answers; the egress check is patched open for that address.
Nothing leaves the machine.
"""
import asyncio
import time

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from visualex_api.services import http_client as hc
from visualex_api.services.authorities.http import _BOT_CHECK_MAX, SiteGate, is_bot_check
from visualex_api.services.decisions.http import USER_AGENT
from visualex_api.tools.exceptions import DocumentNotFoundError, NetworkError, SourceRefusedError


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setattr(hc, "is_allowed", lambda url: True)
    monkeypatch.setattr(hc, "HTTP_MIN_INTERVAL", 0.0)
    monkeypatch.setattr(hc, "HTTP_INITIAL_BACKOFF", 0.0)
    monkeypatch.setattr(hc, "HTTP_JITTER", 0.0)


@pytest.fixture
async def client():
    instance = hc.ThrottledHttpClient()
    yield instance
    await instance.close()


class Site:
    """A server that answers the scripted statuses in order, then the last one for ever."""

    def __init__(self, statuses=(200,), delay=0.0, page="pagina"):
        self.statuses, self.delay, self.page = list(statuses), delay, page
        self.hits, self.together, self.most_together = 0, 0, 0
        self.requests: list[web.Request] = []

    async def handler(self, request):
        status = self.statuses[min(self.hits, len(self.statuses) - 1)]
        self.hits += 1
        self.requests.append(request)
        self.together += 1
        self.most_together = max(self.most_together, self.together)
        await asyncio.sleep(self.delay)
        self.together -= 1
        return web.Response(status=status, text=self.page if status == 200 else "no", content_type="text/html")

    async def __aenter__(self):
        app = web.Application()
        app.router.add_get("/", self.handler)
        self.server = TestServer(app)
        await self.server.start_server()
        return self

    async def __aexit__(self, *exc):
        await self.server.close()

    @property
    def url(self):
        return str(self.server.make_url("/"))


class Clock:
    """A clock the gate's waits move: no test sleeps for real."""

    def __init__(self):
        self.now, self.slept = 1000.0, []

    def __call__(self):
        return self.now

    async def sleep(self, seconds):
        self.slept.append(round(seconds, 3))
        self.now += seconds


def gate_on(client, clock, interval=3.0):
    return SiteGate("prova", interval, timeout=5, client=client, clock=clock, sleep=clock.sleep)


async def test_a_request_carries_the_product_s_own_user_agent_and_its_query(client):
    clock = Clock()
    async with Site() as site:
        body = await gate_on(client, clock).get(site.url, {"q": "parole cercate"})
    assert body == "pagina"
    assert site.requests[0].headers["User-Agent"] == USER_AGENT
    assert site.requests[0].query["q"] == "parole cercate"
    assert clock.slept == []  # the first request waits for nothing


async def test_the_next_request_waits_the_interval_after_the_one_before(client):
    clock = Clock()
    async with Site() as site:
        gate = gate_on(client, clock, interval=3.0)
        await gate.get(site.url)
        clock.now += 1.0                 # a second goes by on its own
        await gate.get(site.url)
        clock.now += 10.0                # long after: no wait
        await gate.get(site.url)
    assert clock.slept == [2.0]
    assert site.hits == 3


async def test_requests_to_a_site_never_overlap(client):
    clock = Clock()
    async with Site(delay=0.02) as site:
        gate = gate_on(client, clock, interval=0.0)
        # different queries, so the client does not answer them as one request
        await asyncio.gather(*(gate.get(site.url, {"n": str(i)}) for i in range(5)))
    assert site.hits == 5 and site.most_together == 1


@pytest.mark.parametrize("status", [403, 429])
async def test_a_refusal_is_sent_once_and_not_insisted_on(client, status):
    async with Site([status, 200]) as site:
        gate = gate_on(client, Clock())
        for _ in range(2):  # the second leaves nobody: the pause is the client's (source_pause)
            with pytest.raises(SourceRefusedError) as refused:
                await gate.get(site.url)
            assert refused.value.status_code == status
    assert site.hits == 1


async def test_another_failure_is_sent_once_and_pauses_nothing(client):
    clock = Clock()
    async with Site([500, 200]) as site:
        gate = gate_on(client, clock)
        with pytest.raises(NetworkError):
            await gate.get(site.url)
        assert site.hits == 1
        assert await gate.get(site.url) == "pagina"


async def test_a_missing_page_is_the_client_s_not_found(client):
    clock = Clock()
    async with Site([404]) as site:
        gate = gate_on(client, clock)
        with pytest.raises(DocumentNotFoundError):
            await gate.get(site.url)
        assert site.hits == 1


async def test_a_429_stops_those_already_waiting(client):
    async with Site([429], delay=0.02) as site:
        gate = gate_on(client, Clock(), interval=0.0)
        results = await asyncio.gather(*(gate.get(site.url, {"n": str(i)}) for i in range(3)),
                                       return_exceptions=True)
    assert site.hits == 1
    assert all(isinstance(r, SourceRefusedError) for r in results)


# --- the firewall's page that checks for a robot ----------------------------------------------

#: invented, of the shape seen on 28 December 2026: a 200 whose document is one packed script and nothing else
SCRIPT = "eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(c,k[c]);return p}('0 1=2;',3,3,'var|prova|1'.split('|'),0,{}))"
BOT_CHECK = f'<html>\n<head></head>\n<body>\n<script type="text/javascript">\n{SCRIPT}</script>\n</body>\n</html>\n\n'


async def test_a_robot_check_is_a_refusal_that_pauses_the_whole_site_and_asks_nothing_more(client):
    async with Site(page=BOT_CHECK, delay=0.02) as site:
        gate = gate_on(client, Clock(), interval=0.0)
        results = await asyncio.gather(*(gate.get(site.url, {"n": str(i)}) for i in range(3)), return_exceptions=True)
        with pytest.raises(SourceRefusedError) as refused:
            await gate.get(site.url, {"n": "another"})
    assert all(isinstance(result, SourceRefusedError) for result in results)
    assert site.hits == 1  # not even the home page, which a 403 in a row would ask for
    assert 590 <= refused.value.retry_after <= 600


@pytest.mark.parametrize("page", [
    # a page with its own words, whatever scripts it holds
    BOT_CHECK.replace("</body>", "<p>IL GARANTE</p></body>"),
    BOT_CHECK.replace("<body>", '<body><div id="interna-webcontent"></div>'),
    BOT_CHECK.replace("<head></head>", "<head><title>Provvedimento</title></head>"),
    BOT_CHECK.replace("</script>", "</script><script>var a;</script>"),
    f"<html><head></head><body><p>Un testo che cita {SCRIPT}</p></body></html>",
    # a script that is not packed, an empty page, a page of maintenance, a long one
    BOT_CHECK.replace(SCRIPT, "location.reload()"),
    "<html><head></head><body></body></html>", "", "<html><body><h1>Manutenzione</h1></body></html>",
    BOT_CHECK.replace("prova", "p" * 70_000),
])
async def test_any_other_page_is_handed_to_the_reader(client, page):
    assert not is_bot_check(page)
    async with Site(page=page) as site:
        gate = gate_on(client, Clock(), interval=0.0)
        assert await gate.get(site.url) == page and await gate.get(site.url) == page
    assert site.hits == 2


def test_the_recognition_is_quick_on_a_hostile_page():
    packed = BOT_CHECK[:BOT_CHECK.index("(p,a,c,k,e,d)") + 13]
    pages = ("<html>" + " " * 15_000 + "x", packed + "<script" * 2_000, packed + "<" * 15_000, "<html><head></head><body>" * 700)
    start = time.perf_counter()
    for page in pages:
        assert len(page) <= _BOT_CHECK_MAX  # or the length alone would answer
        assert not is_bot_check(page)
    assert time.perf_counter() - start < 0.5
