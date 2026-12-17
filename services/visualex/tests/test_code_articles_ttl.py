"""The five codes' articles in force are kept a week and a day (T195, owner 17/12/2026).

Another machine reads them all again every week, and a whole code the night its act's update date
changes, and lays them in the cache; their text in force carries a lifetime of its own. Anything else
keeps the namespace's day, or the 30 days of a dated text.
"""
import json
from datetime import date
from unittest.mock import patch

import pytest

from visualex_api.services import normattiva_scraper as scraper_module
from visualex_api.services.normattiva_scraper import CODE_ARTICLE_TTL, NormattivaScraper, code_article_ttl
from visualex_api.tools.cache import PersistentCache
from visualex_api.tools.cache_manager import get_cache_manager
from visualex_api.tools.norma import Norma, NormaVisitata

pytestmark = pytest.mark.asyncio

BASE = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:"
CC = BASE + "regio.decreto:1942-03-16;262:2~art2043"


@pytest.fixture
def today():
    with patch.object(scraper_module, "today_in_rome", return_value=date(2026, 12, 17)):
        yield


@pytest.mark.parametrize("urn", [
    CC + "!vig=", CC,
    BASE + "regio.decreto:1930-10-19;1398:1~art575!vig=",                           # c.p.
    BASE + "regio.decreto:1940-10-28;1443:1~art183",                                # c.p.c.
    BASE + "decreto.del.presidente.della.repubblica:1988-09-22;447~art191!vig=",    # c.p.p.
    BASE + "costituzione~art3", BASE + "costituzione:1947-12-27~art3!vig=",
    CC.replace("2043", "2043bis"),
])
async def test_a_code_article_in_force_lives_a_week_and_a_day(today, urn):
    assert code_article_ttl(urn) == CODE_ARTICLE_TTL == 8 * 24 * 3600


@pytest.mark.parametrize("urn", [
    CC + "!vig=2010-01-01",                                  # a dated text: its own rule
    CC + "!vig=2026-12-17",                                  # a text at today: the day
    CC + "@originale",
    CC + "#frammento", CC + "#commi701-800", CC + "#indice",  # extras, parts, an index page
    BASE + "regio.decreto:1942-03-16;262:1~art12",           # the preleggi
    BASE + "regio.decreto:1942-03-16;262:2",                 # the act, no article
    BASE + "legge:1990-08-07;241~art3",                      # another act
    BASE + "regio.decreto:1942-03-16;262:2bis~art1",          # not the code's own address
    BASE + "regio.decreto:1942-03-16;262~art3!vig=",          # the bare decree (and the preleggi so built)
    BASE + "regio.decreto:1930-10-19;1398~art1",
    None, "",
])
async def test_anything_else_keeps_its_lifetime(today, urn):
    assert code_article_ttl(urn) is None


# --- the scraper stores them so ------------------------------------------------------------------

@pytest.fixture
def cache(tmp_path):
    store = PersistentCache("normattiva")
    store.directory = tmp_path / "normattiva"
    store.directory.mkdir(parents=True, exist_ok=True)
    return store


def _page(number):
    return ('<html><body><div class="bodyTesto"><h2 class="article-num-akn">Art. %s</h2>'
            '<div class="art-comma-div-akn">Qualunque fatto doloso o colposo</div></div></body></html>' % number)


@pytest.fixture
async def scraper(cache, monkeypatch):
    monkeypatch.setitem(get_cache_manager().persistent, "normattiva", cache)
    await NormattivaScraper.get_document.cache.clear()
    instance = NormattivaScraper()

    async def read_act_page(urn, max_retries=None):
        return _page(urn.split("~art")[1].split("!")[0])

    instance.read_act_page = read_act_page
    yield instance
    await NormattivaScraper.get_document.cache.clear()


def stored_ttl(cache, key):
    return json.loads(cache._path_for_key(key).read_text()).get("ttl")


async def test_the_page_of_a_code_article_is_stored_for_a_week_and_a_day(today, scraper, cache):
    code = NormaVisitata(norma=Norma(tipo_atto="codice civile"), allegato="2", numero_articolo="2043")
    other = NormaVisitata(norma=Norma(tipo_atto="legge", data="1990-08-07", numero_atto="241"), numero_articolo="3")
    _, code_url = await scraper.get_document(code)
    _, other_url = await scraper.get_document(other)
    assert stored_ttl(cache, code_url) == CODE_ARTICLE_TTL
    assert stored_ttl(cache, other_url) is None


async def test_a_code_page_without_the_article_s_text_keeps_the_day(today, scraper, cache):
    async def maintenance(urn, max_retries=None):
        return "<html><body>Servizio momentaneamente non disponibile</body></html>"

    async def no_akn(*args, **kwargs):
        return None

    scraper.read_act_page = maintenance
    code = NormaVisitata(norma=Norma(tipo_atto="codice civile"), allegato="2", numero_articolo="2043")
    with patch.object(scraper_module, "fetch_act_article", no_akn), pytest.raises(Exception):
        await scraper.get_document(code)
    assert stored_ttl(cache, code.urn) is None
