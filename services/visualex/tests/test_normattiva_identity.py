"""A page of another article is never served, never kept, and thrown away when a cache holds it.

The case (24 December 2026): art. 154.1-154.5 TUF asked one after the other, then art. 154-bis. Each
dotted fragment was refused (its label was read without the dot), the fifth refusal paused the
fragments, and every whole page asked in that session came back as art. 1, answered and kept as the
article asked for. `Portal` answers as Normattiva did.
"""
import asyncio
import re
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from quart import Quart

from app import NormaController
from visualex_api.services import normattiva_scraper as scraper_module
from visualex_api.services.normattiva_identity import another_article, declared_article
from visualex_api.services.normattiva_parts import part_cache_key
from visualex_api.services.normattiva_scraper import NormattivaScraper
from visualex_api.services.normattiva_validity import extract_validity
from visualex_api.tools.cache import PersistentCache
from visualex_api.tools.cache_manager import get_cache_manager
from visualex_api.tools.exceptions import NetworkError, WrongArticleError
from visualex_api.tools.norma import Norma, NormaVisitata
from visualex_api.tools.page_memo import PAGE_MEMO

ARTICLES = ("1", "23", "154", "154.1", "154.2", "154.3", "154.4", "154.5", "154 bis", "155")


def fragment(number, declared=None, annex=0):
    label = number.replace(" ", "-")
    return (f'<html><body><div class="vigore my-5"><span>Testo in vigore dal:</span> <span id="artInizio">&nbsp;1-1-2026</span></div><!-- <p> flagTipoArticolo: {annex}</p>'
            f'<p> descrizione: {declared or number}</p><p> version: 1</p> -->'
            f'<div class="bodyTesto"><h2 class="article-num-akn" id="art_{label}">Art. {label}</h2>'
            f'<div class="art-comma-div-akn"><span class="comma-num-akn">1. </span>'
            f'<span class="art_text_in_comma">Testo dell\'articolo {label}.</span></div></div></body></html>')


INDEX = "".join(
    f"""<a href="" onclick="return showArticle('/atto/caricaArticolo?art.idArticolo={a.replace(' ', '-')}&', this);" """
    f"""class="numero_articolo">{a}</a>""" for a in ARTICLES)


def whole(number):
    return fragment(number).replace("<body>", "<body>" + INDEX)


class Portal:
    """Normattiva: after a dotted article's whole page, a session's whole pages are art. 1's."""

    def __init__(self, always_first=False):
        self.spoilt, self.pages, self.fragments, self.always_first = set(), [], [], always_first

    async def request_document(self, url, *, source="base_scraper", session=None, **_):
        number = re.search(r"~art([^!@]+)", url).group(1)
        number = re.sub(r"(?<=\d)(?=[a-z])", " ", number)
        self.pages.append((number, session))
        if self.always_first or (session is None and None in self.spoilt) or id(session) in self.spoilt:
            return whole("1")
        if "." in number:                             # the address of 154.5 opens 154
            self.spoilt.add(id(session) if session is not None else None)
            return whole(number.split(".")[0])
        return whole(number)

    async def request(self, method, url, **kwargs):
        number = re.search(r"idArticolo=([^&]+)", url).group(1).replace("-", " ")
        self.fragments.append(number)
        return SimpleNamespace(text=fragment(number), status=200, headers={})


def tuf(article, **kwargs):
    return NormaVisitata(norma=Norma("decreto legislativo", "1998-02-24", "58"), numero_articolo=article, **kwargs)


@pytest.fixture
async def scraper(tmp_path, monkeypatch):
    cache = PersistentCache("normattiva")
    cache.directory = tmp_path / "normattiva"
    cache.directory.mkdir()
    monkeypatch.setitem(get_cache_manager().persistent, "normattiva", cache)
    await NormattivaScraper.get_document.cache.clear()
    PAGE_MEMO.clear()
    instance = NormattivaScraper()
    yield instance
    await instance.sessions.close_all()
    await NormattivaScraper.get_document.cache.clear()


async def read(scraper, portal, *articles, **kwargs):
    scraper.request_document = portal.request_document
    texts = {}
    with patch.object(scraper_module.http_client, "request", portal.request):
        for article in articles:
            texts[article], _ = await scraper.get_document(tuf(article, **kwargs))
    return texts


SEQUENCE = ("1", "154", "154.1", "154.2", "154.3", "154.4", "154.5", "154-bis", "155", "23")


@pytest.mark.asyncio
async def test_five_dotted_articles_in_a_row_then_any_other_are_each_their_own(scraper):
    portal = Portal()
    texts = await read(scraper, portal, *SEQUENCE)
    assert all(f"dell'articolo {a}." in t for a, t in texts.items())
    assert [n for n, _ in portal.pages] == ["1"]      # the dotted ones are fragments like the others
    assert not scraper.sessions.paused()


@pytest.mark.asyncio
async def test_a_spoilt_session_is_left_and_the_article_read_in_a_new_one(scraper):
    portal = Portal()
    with patch.object(scraper.sessions, "paused", return_value=True):    # whole pages only, as in the pause
        texts = await read(scraper, portal, *SEQUENCE)
    assert all(f"dell'articolo {a}." in t for a, t in texts.items())
    for a in SEQUENCE:
        assert declared_article(await scraper.cache.get(tuf(a).urn)) == a.replace("-", " ")


@pytest.mark.asyncio
async def test_a_dotted_article_asked_first_is_read_from_the_index_of_the_page_that_opened(scraper):
    portal = Portal()
    texts = await read(scraper, portal, "154.5", "155", "154.1")
    assert all(f"dell'articolo {a}." in t for a, t in texts.items())
    assert len(portal.pages) == 2 and portal.fragments == ["154.5", "155", "154.1"]
    assert declared_article(await scraper.cache.get(tuf("154.5").urn)) == "154.5"


@pytest.mark.asyncio
@pytest.mark.parametrize("version", [{"versione": "originale"}, {"versione": "vigente", "data_versione": "2010-01-01"}])
async def test_a_past_text_is_never_answered_with_the_one_in_force(scraper, version):
    portal = Portal()
    with pytest.raises(WrongArticleError):
        await read(scraper, portal, "154.5", **version)
    assert portal.fragments == []


@pytest.mark.asyncio
@pytest.mark.parametrize("version", [{}, {"versione": "originale"}, {"versione": "vigente", "data_versione": "2010-01-01"}])
async def test_another_article_twice_is_an_error_with_the_link_and_nothing_is_kept(scraper, version):
    portal = Portal(always_first=True)
    with pytest.raises(WrongArticleError) as refused:
        await read(scraper, portal, "156", **version)
    urn = tuf("156", **version).urn
    assert len(portal.pages) == 2 and portal.pages[1][1] is not None   # once more, in a session of its own
    assert "art. 156" in str(refused.value) and urn in str(refused.value) and refused.value.code == "wrong_article"
    assert await scraper.cache.get(urn) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("version", [{}, {"versione": "originale"}, {"versione": "vigente", "data_versione": "2010-01-01"}])
async def test_a_stored_page_of_another_article_is_thrown_away_and_read_again(scraper, version):
    urn = tuf("155", **version).urn
    await scraper.cache.set(urn, whole("1"))
    texts = await read(scraper, Portal(), "155", **version)
    assert "dell'articolo 155." in texts["155"]
    assert declared_article(await scraper.cache.get(urn)) == "155"


@pytest.mark.asyncio
async def test_a_stored_part_of_another_article_is_thrown_away(scraper):
    nv = tuf("155", parte="101-200")
    key = part_cache_key(nv.urn, nv.parte)
    await scraper.cache.set(key, fragment("1", "1 (commi 101-200)"))
    assert await scraper._stored_page(key, "155") is None and await scraper.cache.get(key) is None


@pytest.mark.asyncio
async def test_the_route_answers_503_with_its_code():
    async with Quart(__name__).test_request_context("/fetch_article_text", method="POST"):
        response, status = NormaController._error_response(WrongArticleError("un altro articolo"), "x")
        body = await response.get_json()
    assert status == 503 and body == {"error": "un altro articolo", "code": "wrong_article"}


@pytest.mark.parametrize("declared, asked", [
    ("154.1", "154.1"), ("154 bis", "154-bis"), ("154 bis", "154bis"), ("1", "1"), ("60 bis.4-bis", "60-bis.4-bis"),
    ("CODICE DI PROCEDURA CIVILE-art. 473 bis.12", "473-bis.12"), ("190.1 bis", "190.1-bis"),
    ("135 sex decies", "135-sexdecies"), ("25 quinquiesdecies", "25-quindecies"), ("391 nonies", "391-novies"),
    ("171 octies 1", "171-octies.1"), ("Codice Penale-art. 648 ter.1", "648-TER.1"), ("1 (commi 101-200)", "1"),
    ("Allegato 2 Codice del processo amministrativo-art. 120", "120"),
    ("Disciplina del fallimento e delle procedure concorsuali-art. 1", "1"),
    # No number on one side or the other: nothing to compare.
    ("unico", "1"), ("Allegato 2", "1"), ("", "1"), ("2", "unico"), ("2", None),
])
def test_the_article_asked_is_never_refused(declared, asked):
    assert another_article(fragment("9", declared) if declared else "<p>descrizione: </p>", asked) is None


@pytest.mark.parametrize("declared, asked", [
    ("1", "154-bis"), ("154", "154.1"), ("154.1", "154"), ("154.1", "1541"), ("154", "154-bis"), ("648 ter", "648-ter.1"),
    ("CODICE CIVILE-art. 1", "2043"), ("1 (commi 101-200)", "2"), ("114.5", "114.6"), ("2", "2-ter"),
])
def test_another_article_is_told(declared, asked):
    assert another_article(fragment("9", declared), asked) is not None


def test_a_page_that_says_nothing_is_not_judged():
    assert another_article("<html><body>Art. 1</body></html>", "2") is None and another_article(None, "2") is None


@pytest.mark.parametrize("number", ["154.1", "190.1 bis", "60 bis.4 bis", "473 bis.12", "2043"])
def test_the_validity_of_a_dotted_article_is_read(number):
    asked = number.replace(" ", "-")
    assert extract_validity(fragment(number), article=asked) is not None
    assert extract_validity(fragment(number), article="154") is None


def test_the_decree_s_article_is_not_the_code_s_of_the_same_number():
    code = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262"
    decree, annex = fragment("1"), fragment("1", "CODICE CIVILE-art. 1", annex=2)
    assert another_article(decree, "1", f"{code}:2~art1!vig=")
    assert another_article(annex, "1", f"{code}:2~art1!vig=") is None
    # An address that names no annex may be answered with one; the decree, asked, is the decree.
    assert another_article(annex, "1", f"{code}~art1") is None
    assert another_article(decree, "1", f"{code}~art1") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("articles", [
    ("154.4", "154.5"), ("154.1", "154.2", "154.3", "154.4", "154.5"), ("154.5", "155", "154.1", "23")])
@pytest.mark.parametrize("pace", [2, 3, 5])
async def test_articles_read_at_once_are_each_their_own_and_none_is_refused(scraper, articles, pace):
    """/fetch_article_text reads its articles together: no reader closes the session another uses."""
    portal, count = Portal(), iter(range(1, 1000))

    def slowly(answer):
        async def run(*args, **kwargs):
            await asyncio.sleep(0.003 * (next(count) % pace))
            result = await answer(*args, **kwargs)
            await asyncio.sleep(0.003 * (next(count) % pace))
            session = kwargs.get("session")
            if session is not None and session.closed:
                raise NetworkError("the session was closed under the request")
            return result
        return run

    scraper.request_document = slowly(portal.request_document)
    with patch.object(scraper_module.http_client, "request", slowly(portal.request)):
        read_ = await asyncio.gather(*(scraper.get_document(tuf(a)) for a in articles))
    assert all(f"dell'articolo {a}." in text for a, (text, _) in zip(articles, read_))


@pytest.mark.asyncio
async def test_a_page_read_again_for_its_extras_is_the_article_or_is_not_kept(scraper):
    portal, past = Portal(), tuf("154.5", versione="originale")
    scraper.request_document = portal.request_document
    with patch.object(scraper_module.http_client, "request", portal.request):
        for article in ("155", "154.5"):
            nv = tuf(article)
            assert await NormaController._page_left_the_cache(scraper, nv.urn, nv) is True
            assert declared_article(await scraper.cache.get(nv.urn)) == article
        assert await NormaController._page_left_the_cache(scraper, past.urn, past) is False
    assert await scraper.cache.get(past.urn) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("pace", [2, 3, 5])
async def test_the_readers_of_a_spoilt_session_finish_in_it(scraper, pace):
    """The act's tree read from 154.5 leaves a spoilt session open; three articles then share it."""
    portal, count = Portal(), iter(range(1, 1000))

    def slowly(answer):
        async def run(*args, **kwargs):
            session = kwargs.get("session")
            await asyncio.sleep(0.003 * (next(count) % pace))
            if session is not None and session.closed:
                raise NetworkError("Session is closed")
            return await answer(*args, **kwargs)
        return run

    scraper.request_document = slowly(portal.request_document)
    with patch.object(scraper_module.http_client, "request", slowly(portal.request)):
        await scraper.read_act_page(tuf("154.5").urn)
        spoilt = scraper.sessions.get(scraper_module.act_of(tuf("154.5").urn)).session
        read_ = await asyncio.gather(*(scraper.get_document(tuf(a)) for a in ("154.5", "155", "23")))
    assert [t.split("dell'articolo ")[1].strip() for t, _ in read_] == ["154.5.", "155.", "23."]
    assert not spoilt.closed
    await scraper.sessions.close_all()
    assert spoilt.closed


@pytest.mark.asyncio
async def test_a_past_text_leaves_the_shared_session_s_state(scraper):
    with patch.object(scraper_module.http_client, "forget_cookies") as forget, pytest.raises(WrongArticleError):
        await read(scraper, Portal(), "154.5", versione="originale")
    forget.assert_awaited_once()
