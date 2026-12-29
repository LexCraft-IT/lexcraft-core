"""An EU act's page is read in a thread, not on the event loop: for its recitals at every read, for an
article the first time, and for the whole text (T133's rule; the GDPR's page is 824 KB, about 0.1 s).
"""
import asyncio
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from visualex_api.services import eurlex_scraper
from visualex_api.services.eurlex_scraper import EurlexScraper, extract_recitals
from visualex_api.tools.cache import PersistentCache
from visualex_api.tools.exceptions import DocumentNotFoundError
from visualex_api.tools.page_memo import PAGE_MEMO

pytestmark = pytest.mark.asyncio

GDPR = (Path(__file__).parent / "fixtures" / "eurlex" / "gdpr_oj_trimmed.html").read_text(encoding="utf-8")
URL = "https://eur-lex.europa.eu/eli/reg/2016/679/oj/ita"


@pytest.fixture(params=["kept", "fetched"])
async def scraper(request, tmp_path):
    """The reader with the act's page in its cache, or with an empty one and the page at the source."""
    instance = EurlexScraper.__new__(EurlexScraper)
    instance.cache = PersistentCache("eurlex")
    instance.cache.directory = tmp_path / "eurlex"
    instance.cache.directory.mkdir()

    async def request_document(url, **kwargs):
        assert request.param == "fetched"
        return GDPR

    instance.request_document = request_document
    PAGE_MEMO.clear()
    if request.param == "kept":
        await instance.cache.set(URL, GDPR)
    yield instance
    assert await instance.cache.get(URL) == GDPR
    PAGE_MEMO.clear()


async def loop_answers_during(reading, owner, step):
    """(what `reading()` answers, whether the event loop ran another task while `step` was at work).
    The step waits for that task: on the loop itself it would wait for nothing, and gives up."""
    started, answered = threading.Event(), threading.Event()
    original = getattr(owner, step)
    free = []

    def held(*args, **kwargs):
        started.set()
        free.append(answered.wait(1))
        return original(*args, **kwargs)

    async def another_request():
        while not started.is_set():
            await asyncio.sleep(0.001)
        answered.set()

    with patch.object(owner, step, held):
        other = asyncio.create_task(another_request())
        answer = await reading()
        await asyncio.wait_for(other, 5)
    return answer, bool(free) and all(free)


@pytest.mark.parametrize("step", ["parse_document", "extract_recitals"])
async def test_the_loop_is_free_while_the_recitals_are_read(scraper, step):
    owner = scraper if step == "parse_document" else eurlex_scraper
    answer, free = await loop_answers_during(lambda: scraper.get_recitals(SimpleNamespace(url=URL)), owner, step)
    assert free
    expected = extract_recitals(scraper.parse_document(GDPR))
    assert expected and answer == (expected, URL)


@pytest.mark.parametrize("step", ["parse_document", "article_text_of"])
async def test_the_loop_is_free_while_an_article_is_read_the_first_time(scraper, step):
    answer, free = await loop_answers_during(lambda: scraper.get_document(urn=URL, article="2"), scraper, step)
    assert free
    assert answer == (scraper.article_text_of(scraper.parse_document(GDPR), "2"), URL)


async def test_the_loop_is_free_while_the_whole_text_is_read(scraper):
    answer, free = await loop_answers_during(lambda: scraper.get_document(urn=URL), scraper, "parse_document")
    assert free
    assert answer == (scraper.parse_document(GDPR).get_text(), URL)


async def test_an_article_the_act_lacks_is_the_same_error(scraper):
    with pytest.raises(DocumentNotFoundError):
        await scraper.get_document(urn=URL, article="9999")
