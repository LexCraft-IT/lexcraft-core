"""A cold page is parsed in a thread, not on the event loop (T133).

Parsing a code's page (2.6 MB) takes 0.2-0.4 s of CPU; on the event loop it held every other
request for as long: the longest stall during a cold read of art. 2043 c.c. was 279 ms, 21 ms now
(replayed, a 10 ms ticker). The same functions on the same pages: the text is the same.
"""
import asyncio
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from visualex_api.services.normattiva_scraper import NormattivaScraper
from visualex_api.tools import treextractor

pytestmark = pytest.mark.asyncio

FIXTURES = Path(__file__).parent / "fixtures"
LANDING = (FIXTURES / "akn" / "landing_legge_241_1990.html").read_text(encoding="utf-8")
ARTICLE = (FIXTURES / "normattiva" / "art2043_cc_in_force_no_notes_trimmed.html").read_text(encoding="utf-8")


async def test_an_articles_text_is_read_in_a_thread_and_is_the_same_text():
    scraper = NormattivaScraper.__new__(NormattivaScraper)
    scraper.selectors = NormattivaScraper().selectors
    threads = []
    original = NormattivaScraper.estrai_testo

    def recording(self, *args, **kwargs):
        threads.append(threading.current_thread() is threading.main_thread())
        return original(self, *args, **kwargs)

    with patch.object(NormattivaScraper, "estrai_testo", recording):
        text = await scraper.estrai_da_html(ARTICLE)
    assert threads == [False]
    assert text == original(scraper, ARTICLE)


class MemoryCache:
    def __init__(self):
        self.data = {}

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value):
        self.data[key] = value


async def test_an_acts_tree_is_parsed_in_a_thread():
    url = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"
    threads = []
    original = treextractor.parse_normattiva_tree

    def recording(*args, **kwargs):
        threads.append(threading.current_thread() is threading.main_thread())
        return original(*args, **kwargs)

    async def request(method, address, **kwargs):
        return SimpleNamespace(text=LANDING)

    await treextractor.get_tree.cache.clear()
    with patch.object(treextractor, "parse_normattiva_tree", recording), \
            patch.object(treextractor, "_tree_cache", MemoryCache()), \
            patch.object(treextractor.http_client, "request", request):
        articles, count, _ = await treextractor.get_tree(url, return_metadata=True)
    await treextractor.get_tree.cache.clear()
    assert threads == [False]
    assert count > 0


# --- the loop stays free while a page is read for its tree ---------------------------------------

ACT = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"
EU_ACT = "https://eur-lex.europa.eu/eli/dir/2002/58/oj/ita"
EU_PAGE = (FIXTURES / "eurlex" / "eprivacy_oj_legacy.html").read_text(encoding="utf-8")


async def loop_answers_during(reading, step):
    """(what `reading()` answers, whether the event loop ran another task while `step` of the module was
    at work). The step waits for that task: on the loop itself it would wait for nothing, and gives up."""
    started, answered = threading.Event(), threading.Event()
    original = getattr(treextractor, step)
    free = []

    def held(*args, **kwargs):
        started.set()
        free.append(answered.wait(1))
        return original(*args, **kwargs)

    async def another_request():
        while not started.is_set():
            await asyncio.sleep(0.001)
        answered.set()

    with patch.object(treextractor, step, held):
        other = asyncio.create_task(another_request())
        answer = await reading()
        await asyncio.wait_for(other, 5)  # a step nobody calls fails here, it does not hang
    return answer, bool(free) and all(free)


@pytest.mark.parametrize("step", ["BeautifulSoup", "parse_normattiva_tree"])
async def test_the_loop_is_free_while_an_articles_page_gives_the_tree(step):
    cache = MemoryCache()
    with patch.object(treextractor, "_tree_cache", cache):
        entries, free = await loop_answers_during(lambda: treextractor.seed_tree_from_page(ACT, LANDING), step)
    assert free
    result, count, metadata = treextractor.parse_normattiva_tree(
        treextractor.BeautifulSoup(LANDING, "html.parser"), ACT, False, True, return_metadata=True)
    assert entries == result
    assert cache.data == {treextractor._full_key(ACT, False): {"result": result, "count": count, "metadata": metadata}}


@pytest.mark.parametrize("step", ["BeautifulSoup", "parse_eurlex_tree"])
async def test_the_loop_is_free_while_an_eu_acts_page_gives_the_tree(step):
    async def page(_url):
        return EU_PAGE, True

    with patch.object(treextractor, "_tree_cache", MemoryCache()), patch.object(treextractor, "_eurlex_page", page):
        await treextractor.get_tree.cache.clear()
        answer, free = await loop_answers_during(
            lambda: treextractor.get_tree(EU_ACT, details=True, return_metadata=True), step)
        await treextractor.get_tree.cache.clear()
    assert free
    assert answer[1] > 0
    assert tuple(answer) == treextractor.parse_eurlex_tree(
        treextractor.BeautifulSoup(EU_PAGE, "html.parser"), EU_ACT, False, True)
