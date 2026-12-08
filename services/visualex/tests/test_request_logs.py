"""What the sources service writes in its log about a request: the route, the outcome and counts.
Never the body, a text, the norm or the decision asked for, a searched word or an exception's
message, which may quote any of them (G-621, G-678).

On the model of `test_fetch_norm_links_logs.py`: the network is faked at the HTTP layer (the
shared client's session and the session a Normattiva act is read in), so the lines of the
scrapers, of the shared client and of the readers of a page run with the route's own. Records are
captured at INFO, the level the deployed app logs at: structlog's, routed to the standard library
by app.py, and the standard `logging` module's.

The body carries what a client must not send and an older one did: the label of the place the
result lands in, which is the name of a dossier, of a practice or of a file dropped on the desk.
"""
import logging
import re
from datetime import date
from pathlib import Path
from unittest.mock import AsyncMock, patch

import aiohttp
import pytest

import app as app_module
from app import NormaController
from visualex_api.services import act_dates
from visualex_api.services.decisions import search_route
from visualex_api.services.http_client import http_client
from visualex_api.services.normattiva_fragments import ActSessions
from visualex_api.services.normattiva_scraper import NormattivaScraper
from visualex_api.tools import treextractor
from visualex_api.tools.exceptions import NetworkError
from visualex_api.tools.page_memo import PAGE_MEMO

pytestmark = pytest.mark.asyncio

FIXTURES = Path(__file__).parent / "fixtures"
ARTICLE_2043 = (FIXTURES / "normattiva" / "art2043_cc_in_force_no_notes_trimmed.html").read_text(encoding="utf-8")
LANDING_241 = (FIXTURES / "akn" / "landing_legge_241_1990.html").read_text(encoding="utf-8")

# What only the screen needs, and an older client sent with every search.
LABEL = "fascicolo-riservato-del-cliente"
DESK = {"tabLabel": LABEL, "targetPracticeId": "pratica-7f3a", "besideId": "finestra-9c1d"}

CIVIL_CODE = {"act_type": "codice civile", "article": "2043", "version": "vigente", **DESK}
LAW_241 = {"act_type": "legge", "date": "1990-08-07", "act_number": "241", **DESK}

# What would name the norm of a request or its address, the place it came from, or its text.
WORDS = ("codice", "civile", "regio", "legge", "decreto", "urn:nir", "n2ls", "uri-res", "normattiva.it/",
         "1942-03-16", "1990-08-07", "nonies", "fascicolo", "riservato", "pratica-7f3a", "finestra-9c1d",
         "tablabel", "qualunque fatto", "risarcire", "danno ingiusto")
NUMBERS = re.compile(r"(?<![\d.])(2043|9999|262|241|1942|1990)(?![\d])")
# A count, a duration or a line of the code may hold any digits.
MEASURES = re.compile(r"\b(duration|duration_ms|tokens|bytes|size|length|count|sent|total)=\S+|(?<=\.py):\d+")


class MemoryCache:
    def __init__(self, data=None):
        self.data = dict(data or {})

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, *args, **kwargs):
        self.data[key] = value

    async def delete(self, key):
        self.data.pop(key, None)


class Manager:
    def __init__(self):
        self.caches = {}

    def get_persistent(self, namespace):
        return self.caches.setdefault(namespace, MemoryCache())


class FakeResponse:
    def __init__(self, text, status=200):
        self._text, self.status, self.headers = text, status, {"Content-Type": "text/html"}

    async def text(self, encoding=None):
        return self._text

    def raise_for_status(self):
        if self.status >= 400:
            raise aiohttp.ClientResponseError(None, (), status=self.status, message="error")

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class FakeSession:
    """The aiohttp session under the shared client and under an act's own reads: the retries, the
    errors and the log lines above it run. It serves art. 2043 c.c. and the index of l. 241/1990;
    every other address fails with the address in the error, as aiohttp's errors carry it."""
    closed = False

    def request(self, method, url, **kwargs):
        if "regio.decreto:1942-03-16;262" in url and "~art2043" in url:
            return FakeResponse(ARTICLE_2043)
        if "legge:1990-08-07;241" in url and "~art" not in url:
            return FakeResponse(LANDING_241)
        raise aiohttp.ClientConnectionError(f"Cannot connect to {url}")

    async def close(self):
        self.closed = True


async def _no_wait(*args, **kwargs):
    return None


@pytest.fixture
async def isolated():
    manager = Manager()
    await treextractor.get_tree.cache.clear()
    await NormattivaScraper.get_document.cache.clear()
    PAGE_MEMO.clear()
    scraper = app_module.normattiva_scraper
    with patch.object(treextractor, "_tree_cache", MemoryCache()), \
            patch.object(treextractor, "get_cache_manager", lambda: manager), \
            patch.object(act_dates, "get_cache_manager", lambda: manager), \
            patch.object(scraper, "cache", MemoryCache()), \
            patch.object(scraper, "sessions", ActSessions()), \
            patch.object(ActSessions, "new", staticmethod(FakeSession)), \
            patch.object(http_client, "_get_session", AsyncMock(return_value=FakeSession())), \
            patch.object(http_client, "_wait_before", _no_wait), \
            patch.object(http_client, "_respect_min_interval", _no_wait), \
            patch.object(app_module, "today_in_rome", return_value=date(2026, 12, 5)):
        yield
    await treextractor.get_tree.cache.clear()
    await NormattivaScraper.get_document.cache.clear()
    PAGE_MEMO.clear()


@pytest.fixture
async def client():
    controller = NormaController()
    controller.fetch_queue.spacing = 0
    await controller.fetch_queue.start()
    yield controller.app.test_client()
    await controller.fetch_queue.stop()


def _plain(record):
    text = record.getMessage()
    if record.args:
        text += " " + " ".join(map(str, record.args))
    if record.exc_info and record.exc_info[1] is not None:
        text += " " + logging.Formatter().formatException(record.exc_info)
    if record.exc_text:
        text += " " + record.exc_text
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    return MEASURES.sub("", text)


def _written(caplog):
    """Every line at the deployed level, as the log would hold it."""
    return [_plain(r) for r in caplog.records if r.levelno >= logging.INFO]


def _leaks(texts, words=WORDS, numbers=NUMBERS):
    return [t for t in texts if any(w in t.lower() for w in words) or (numbers and numbers.search(t))]


READING_ROUTES = ["/fetch_article_text", "/stream_article_text", "/fetch_all_data"]


@pytest.mark.parametrize("route", READING_ROUTES)
async def test_a_reading_logs_no_body_no_norm_and_no_text(isolated, client, caplog, route):
    caplog.set_level(logging.INFO)

    # An article read from its page.
    response = await client.post(route, json=CIVIL_CODE)
    body = await response.get_data(as_text=True)
    assert response.status_code == 200, body
    assert "Qualunque fatto" in body and "risarcire il danno" in body

    # An article whose page cannot be reached: the error is the article's, with the address in it.
    response = await client.post(route, json={**LAW_241, "article": "3"})
    body = await response.get_data(as_text=True)
    assert response.status_code == 200 and '"error"' in body, body

    # An article the act does not hold, and a body with no article: the refusals name the norm.
    response = await client.post(route, json={**LAW_241, "article": "9999"})
    assert response.status_code == 404, await response.get_data(as_text=True)
    response = await client.post(route, json=LAW_241)
    assert response.status_code == 400

    texts = _written(caplog)
    # Both kinds of record are in the capture, so an empty one cannot pass for a clean one: the
    # route's own lines (structlog) and the index's parse (the standard module).
    assert any("Query statistics" in t for t in texts)
    assert any("Request failed" in t and "404" in t for t in texts)
    assert any("Parsing Normattiva structure" in t for t in texts)
    assert _leaks(texts) == [], "\n".join(_leaks(texts))


async def test_the_norm_of_a_request_and_its_index_log_no_norm(isolated, client, caplog):
    caplog.set_level(logging.INFO)
    response = await client.post("/fetch_norma_data", json=CIVIL_CODE)
    assert response.status_code == 200
    urn = (await response.get_json())["norma_data"][0]["urn"]
    assert "regio.decreto:1942-03-16;262" in urn

    act = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"
    response = await client.post("/fetch_tree", json={"urn": act, **DESK})
    assert response.status_code == 200 and (await response.get_json())["count"] > 0
    # An index that cannot be reached, one that is not an address, and the acts' other readings.
    await client.post("/fetch_tree", json={"urn": urn})
    await client.post("/fetch_tree", json={"urn": "codice civile 2043"})
    await client.post("/fetch_rubriche", json={"urn": urn})
    await client.post("/fetch_act_fingerprints", json={"urn": urn})
    await client.post("/resolve_act_dates", json={"urns": ["urn:nir:stato:legge:1990;241"]})

    texts = _written(caplog)
    assert any("Tree fetched successfully" in t for t in texts)
    assert _leaks(texts) == [], "\n".join(_leaks(texts))


async def test_an_export_logs_no_address(isolated, client, caplog, tmp_path, monkeypatch):
    caplog.set_level(logging.INFO)
    monkeypatch.chdir(tmp_path)
    urn = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"

    async def no_browser(*args, **kwargs):
        raise RuntimeError(f"Timeout 60000ms exceeded navigating to {urn}")

    with patch.object(app_module, "extract_pdf", no_browser):
        response = await client.post("/export_pdf", json={"urn": urn, **DESK})
    assert response.status_code >= 400

    texts = _written(caplog)
    assert any("export_pdf" in t for t in texts)
    assert _leaks(texts) == [], "\n".join(_leaks(texts))


QUERY = "art. 2043 codice civile"
QUERY_WORDS = WORDS + ("art. 2043",)


async def test_parse_query_logs_no_word_of_the_query(isolated, client, caplog):
    caplog.set_level(logging.INFO)
    response = await client.post("/parse_query", json={"query": QUERY})
    answer = await response.get_json()
    assert response.status_code == 200 and answer["recognized"] is True and "2043" in answer["urn"]

    # The address cannot be built: the reading stands, and the failure quotes the query.
    async def refused(self, data):
        raise ValueError(f"cannot build the address of {data}")

    with patch.object(NormaController, "create_norma_visitata_from_data", refused):
        response = await client.post("/parse_query", json={"query": QUERY})
    assert response.status_code == 200 and (await response.get_json())["urn"] is None

    # The parser itself fails on the words.
    def broken(query):
        raise RuntimeError(f"unreadable: {query}")

    with patch.object(app_module, "read_norm_query", broken):
        response = await client.post("/parse_query", json={"query": QUERY})
    assert response.status_code == 500

    texts = _written(caplog)
    assert any("parse_query" in t for t in texts)
    assert _leaks(texts, QUERY_WORDS) == [], "\n".join(_leaks(texts, QUERY_WORDS))


TOPIC = "responsabilità precontrattuale"
SEARCH = {"norma": {"tipo_atto": "codice civile", "numero_articolo": "2043"}, "tema": TOPIC}
SEARCH_WORDS = WORDS + ("responsabilit", "precontrattuale")


class Searcher:
    """Italgiure's search, failing as a source fails: the error carries the query it was sent."""

    def __init__(self, error):
        self.error = error

    async def search(self, q, *args, **kwargs):
        raise self.error(f"500, message='Server Error', url='https://www.italgiure.giustizia.it/sncass/isapi/hc.dll/sn.solr/sn-collection/select?q={q}'")


async def _since(archivio):
    return None


# A failure of the source (503), and one the route does not expect (500, «a bug»).
@pytest.mark.parametrize("error,status", [(NetworkError, 503), (RuntimeError, 500)])
async def test_a_search_of_decisions_logs_no_word_of_the_search(isolated, client, caplog, error, status):
    caplog.set_level(logging.INFO)
    with patch.object(search_route, "get_cache", lambda: MemoryCache()), \
            patch.object(search_route, "get_searcher", lambda: Searcher(error)), \
            patch.object(search_route, "archive_since", _since):
        response = await client.post("/search_decisions", json=SEARCH)
    assert response.status_code == status, await response.get_data(as_text=True)

    texts = _written(caplog)
    assert any("Decision search failed" in t for t in texts)
    assert _leaks(texts, SEARCH_WORDS) == [], "\n".join(_leaks(texts, SEARCH_WORDS))


async def test_a_text_sent_for_its_citations_is_not_logged(isolated, client, caplog):
    caplog.set_level(logging.INFO)

    def broken(text, **kwargs):
        raise RuntimeError(f"unreadable: {text[:80]}")

    with patch.object(app_module, "extract_citations_from_text", broken):
        response = await client.post("/extract_citations", json={"text": f"Il {LABEL} cita l'art. 2043 c.c."})
    assert response.status_code == 500

    texts = _written(caplog)
    assert any("extract_citations" in t for t in texts)
    assert _leaks(texts) == [], "\n".join(_leaks(texts))
