import functools
import ipaddress
import os
import socket
import sys
import tempfile
from pathlib import Path

import pytest


def pytest_configure(config):
    """Before the service is imported: its caches on disk start empty and are thrown away. With those a run
    before had left, a test that asked a source was answered from them here and by the network in CI. A run of
    the live tests keeps the real ones: what is there is not asked of a source again."""
    if not _runs_live(config.getoption("markexpr")):
        config._visualex_data = tempfile.TemporaryDirectory(prefix="visualex-tests-", ignore_cleanup_errors=True)
        os.environ["VISUALEX_DATA_DIR"] = config._visualex_data.name


def _runs_live(markexpr: str) -> bool:
    return "live" in markexpr and "not live" not in markexpr


import aiohttp

pytest_plugins = ("pytest_asyncio",)

from visualex_api.tools.exceptions import NetworkError  # noqa: E402  (it does not read the data folder)

#: What ThrottledHttpClient.request raises once its own retries are spent. A 404
#: (DocumentNotFoundError) is not here: it means a moved endpoint, and fails a live test.
TRANSPORT_ERRORS = (NetworkError,)


def skip_if_unreachable(source: str, exc: Exception) -> None:
    """A live source that cannot be reached is a skip, never a failure."""
    pytest.skip(f"{source} unreachable: {exc}")


#: what was asked of the network. The service answers without a source that is down, so a refusal alone would
#: go unseen: the test fails when it ends.
_asked: list[str] = []
#: a `live` test is running, its fixtures included
_live = False
#: where each of these events of the interpreter holds the host, or the address, it is about
_NETWORK_EVENTS = {"socket.getaddrinfo": 0, "socket.gethostbyname": 0, "socket.gethostbyaddr": 0,
                   "socket.getnameinfo": 0, "socket.connect": 1, "socket.sendto": 1, "socket.sendmsg": 1}
_THIS_COMPUTER = {"", "localhost", socket.gethostname().lower()}


def _is_outside(host) -> bool:
    if host is None:
        return False
    name = (host.decode() if isinstance(host, (bytes, bytearray)) else str(host)).lower()
    if name in _THIS_COMPUTER:
        return False
    try:
        address = ipaddress.ip_address(name)
    except ValueError:
        return True
    address = getattr(address, "ipv4_mapped", None) or address
    return not (address.is_loopback or address.is_unspecified)


def _refuse_the_network(event, args):
    """Under every library, and for as long as the interpreter runs: a module's fixture, a thread that outlives
    its test and a test that undoes its patches are held too."""
    if event not in _NETWORK_EVENTS or _live:
        return
    where = args[_NETWORK_EVENTS[event]]
    if event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
        _refuse_outside(where)
    elif isinstance(where, tuple):   # not a socket file, nor a datagram on a socket already connected
        _refuse_outside(where[0])


def _refuse_outside(host):
    if _is_outside(host):
        _asked.append(host.decode() if isinstance(host, (bytes, bytearray)) else str(host))
        raise socket.gaierror(f"the test suite has no network: {host}")


sys.addaudithook(_refuse_the_network)


def _checked_first(name):
    """A socket given a name looks it up before the interpreter says anything: its address is checked here."""
    original = getattr(socket.socket, name)

    @functools.wraps(original)
    def call(self, *args):
        address = args[-1] if args else None
        if isinstance(address, tuple) and address and not _live:
            _refuse_outside(address[0])
        return original(self, *args)
    setattr(socket.socket, name, call)


for _name in ("connect", "connect_ex", "sendto", "sendmsg"):
    if hasattr(socket.socket, _name):   # Windows has no `sendmsg`
        _checked_first(_name)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_protocol(item):
    global _live
    _live = item.get_closest_marker("live") is not None
    yield
    _live = False


def _take_asked() -> list[str]:
    asked = sorted(set(_asked))
    _asked.clear()
    return asked


def pytest_sessionfinish(session):
    """What was asked after the last test's own check: by a module's fixture as it closed, or by a thread."""
    if asked := _take_asked():
        print(f"\nthe suite asked the network for {asked} outside a test: serve a saved page")
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


@pytest.fixture(autouse=True)
def _no_network():
    """No test leaves this computer, but those marked `live`. One that needs a source's page serves a saved
    one (`normattiva_pages`)."""
    yield
    asked = _take_asked()
    assert not asked, f"this test, or what ran just before it, asked the network for {asked}: serve a saved page"


@pytest.fixture(autouse=True)
def _shared_clients_start_anew(monkeypatch):
    """The shared clients keep a session, locks and requests under way, which belong to the event loop of the
    test that made them. In the next test's loop a request through them failed with «Event loop is closed»
    before it reached the network, and `_no_network` never saw it."""
    from visualex_api.services.authorities.http import authorities_http_client
    from visualex_api.services.decisions.http import decisions_http_client
    from visualex_api.services.http_client import ThrottledHttpClient, http_client

    for client in (http_client, decisions_http_client, authorities_http_client):
        new = ThrottledHttpClient()
        for name in ("_session", "_session_lock", "_semaphores", "_request_locks", "_flights"):
            monkeypatch.setattr(client, name, getattr(new, name))


NORMATTIVA = Path(__file__).parent / "fixtures" / "normattiva"
#: the acts whose page is saved, by what their address holds
SAVED_ACTS = {
    "legge:1990-08-07;241": NORMATTIVA / "akn_comma_div.html",
    "regio.decreto:1942-03-16;262": NORMATTIVA / "attachment.html",
}


def act_index_page(tree) -> str:
    """A page that carries an act's index as Normattiva draws it, invented from a tree `get_tree` returns: for
    an act whose page is not saved, the very index the test gives it."""
    lines, part = ['<li class="box_articoli"><span>Articoli</span></li>'], 0
    for entry in tree[0]:
        annex = int(entry["allegato"] or 0)
        if annex and not part:
            lines.append('<li class="box_articoli"><span>Allegati</span></li>')
        lines += [f'<li class="box_allegati_small"><span>Allegato {n}</span></li>' for n in range(part + 1, annex + 1)]
        part = annex
        lines.append('<li><a class="numero_articolo" href="" onclick="return showArticle(\'/atto/caricaArticolo?'
                     f'art.idArticolo={entry["numero"].split()[0]}&amp;\', this);">{entry["numero"]}</a></li>')
    return f'<html><body><div id="albero"><ul>{"".join(lines)}</ul></div></body></html>'


class SavedPage:
    status = 200

    def __init__(self, text):
        self._text, self.headers = text, {"Content-Type": "text/html"}

    async def text(self, encoding=None):
        return self._text

    def raise_for_status(self):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


@pytest.fixture
def normattiva_pages(monkeypatch):
    """Normattiva answered from saved pages, under the shared client, whose checks and retries run. Returns the
    pages by what an address holds, to which a test adds its own act; an address of no act in it fails the test."""
    pages = dict(SAVED_ACTS)

    def request(_session, _method, url, **_kwargs):
        for act, page in pages.items():
            if act in str(url):
                return SavedPage(page if isinstance(page, str) else page.read_text(encoding="utf-8"))
        _asked.append(str(url))
        raise aiohttp.ClientConnectionError("no saved page")

    monkeypatch.setattr(aiohttp.ClientSession, "request", request)
    return pages


@pytest.fixture(autouse=True)
def _no_eu_act_dates_from_the_network(monkeypatch):
    """An EU article read through the app asks CELLAR for the act's dates (`eurlex_dates`, F20): in
    the suite it is never asked, and the article goes without them as when the source is down.
    `test_eurlex_dates.py` puts its own answers in place of this."""
    from visualex_api.services import eurlex_dates

    async def unreachable(_sparql):
        raise OSError("no network in the test suite")

    monkeypatch.setattr(eurlex_dates, "_query", unreachable)


@pytest.fixture(autouse=True)
def _no_akn_index_warmed_in_the_background(monkeypatch):
    """A Normattiva article read through the app with its act's AKN index cold starts fetching it
    apart, for the commi's starts of the next read (`akn_fetch.warm_act_index`, R2): in the suite
    nothing is fetched. `test_comma_starts.py` checks the call itself."""
    from visualex_api.services import akn_fetch

    monkeypatch.setattr(akn_fetch, "warm_act_index", lambda act_url: None)

    # Nor is an index read from the cache on disk a run may have left: none is kept.
    async def none_kept(act_urls, data_vigenza=None):
        return None

    monkeypatch.setattr(akn_fetch, "cached_act_index", none_kept)


class MemoryStore:
    """A cache namespace in memory: what two processes would share."""

    def __init__(self):
        self.kept = {}

    async def get(self, key):
        return self.kept.get(key)

    async def set(self, key, value, ttl=None):
        self.kept[key] = value


@pytest.fixture(autouse=True)
def _no_pause_left_by_another_test(monkeypatch):
    """A site that refused a test's request would be paused for the next one (`source_pause`), in
    memory and on disk: each test starts with none, kept in memory."""
    from visualex_api.services import source_pause

    monkeypatch.setattr(source_pause.source_pauses, "_sites", {})
    monkeypatch.setattr(source_pause.source_pauses, "_read_at", {})
    monkeypatch.setattr(source_pause.source_pauses, "_store_override", MemoryStore())


@pytest.fixture
def memory_store():
    return MemoryStore()
