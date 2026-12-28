import os
import socket
import tempfile
from pathlib import Path

import pytest

# Before the service is imported: its caches on disk start empty and are thrown away. With those a run
# before had left, a test that asked a source was answered from them here and by the network in CI.
_DATA = tempfile.TemporaryDirectory(prefix="visualex-tests-", ignore_cleanup_errors=True)
os.environ["VISUALEX_DATA_DIR"] = _DATA.name

import aiohttp  # noqa: E402

pytest_plugins = ("pytest_asyncio",)

from visualex_api.tools.exceptions import NetworkError  # noqa: E402

#: What ThrottledHttpClient.request raises once its own retries are spent. A 404
#: (DocumentNotFoundError) is not here: it means a moved endpoint, and fails a live test.
TRANSPORT_ERRORS = (NetworkError,)


def skip_if_unreachable(source: str, exc: Exception) -> None:
    """A live source that cannot be reached is a skip, never a failure."""
    pytest.skip(f"{source} unreachable: {exc}")


#: what a test asked of the network. The service answers without a source that is down, so a refusal alone
#: would go unseen: the test fails when it ends.
_asked: list[str] = []
_LOOPBACK = {None, "", "localhost", "127.0.0.1", "::1", "0.0.0.0", "::"}


def _is_outside(host) -> bool:
    return (host.decode() if isinstance(host, bytes) else host) not in _LOOPBACK


@pytest.fixture(autouse=True)
def _no_network(request, monkeypatch):
    """No test leaves this computer, but those marked `live`. One that needs a source's page serves a saved
    one (`normattiva_pages`)."""
    if request.node.get_closest_marker("live"):
        yield
        return
    lookup, connect, connect_ex = socket.getaddrinfo, socket.socket.connect, socket.socket.connect_ex

    def refuse(host):
        _asked.append(str(host))
        raise socket.gaierror(f"the test suite has no network: {host}")

    def guarded_lookup(host, *args, **kwargs):
        return refuse(host) if _is_outside(host) else lookup(host, *args, **kwargs)

    def guarded(original):
        def call(self, address):
            return refuse(address[0]) if isinstance(address, tuple) and _is_outside(address[0]) else original(self, address)
        return call

    monkeypatch.setattr(socket, "getaddrinfo", guarded_lookup)
    monkeypatch.setattr(socket.socket, "connect", guarded(connect))
    monkeypatch.setattr(socket.socket, "connect_ex", guarded(connect_ex))
    _asked.clear()
    yield
    asked = sorted(set(_asked))
    _asked.clear()
    assert not asked, f"this test asked the network for {asked}: serve a saved page"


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
