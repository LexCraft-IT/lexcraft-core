"""The routes that take an act's address ask nobody for any other one (24 December 2026): /fetch_rubriche and
/fetch_act_fingerprints fetched whatever allowed host they were sent, a suspended source's included."""
import json
from pathlib import Path

import pytest

from visualex_api.tools.map import NORMATTIVA_URN_CODICI
from visualex_api.tools.norma import Norma, NormaVisitata
from visualex_api.tools.sources import is_act_address

ACT = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"
OTHERS = [
    "https://www.giustizia-amministrativa.it/it/web/guest/decisione-e-pareri", "https://www.italgiure.giustizia.it/sncass/",
    "https://www.normattiva.it/", "https://www.normattiva.it/do/atto/caricaAKN?dataGU=19900818", "https://www.normattiva.it/uri-res/N2Ls?x=1",
    "https://www.normattiva.it/uri-res/N2Ls?urn:nir:", "https://www.normattiva.it.example.org/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241",
    "https://example.org/?https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241",
    "https://eur-lex.europa.eu/", "https://eur-lex.europa.eu/search.html?text=x", "https://eur-lex.europa.eu/eli/reg/2016/679/oj/../../../search.html",
    "https://eur-lex.europa.eu/legal-content/IT/TXT/HTML/?uri=CELEX:../../sparql", "https://eur-lex.europa.eu/legal-content/IT/TXT/HTML/?uri=CELEX:32016R0679\n",
    ACT + "\nHost: x", ACT + "x" * 400, "codice civile 2043", "", None, 5, [ACT]]


@pytest.fixture(autouse=True)
async def _no_tree_left_behind():
    """`get_tree` remembers its answers: one read here was given to the tests of another file."""
    from visualex_api.tools import treextractor
    yield
    await treextractor.get_tree.cache.clear()


def test_every_address_this_service_writes_is_an_act_s():
    built = [Norma(code) for code in NORMATTIVA_URN_CODICI] + [Norma(t) for t in ("TUE", "TFUE", "CDFUE")] + [
        Norma("legge", "1990-08-07", "241"), Norma("decreto del presidente della repubblica", "1990-10-09", "309"),
        Norma("Regolamento UE", "2016", "679"), Norma("Direttiva UE", "2002", "58"), Norma("Regolamento UE", "1962", "17"),
        Norma("Direttiva UE", "2002", "58", celex_consolidated="02002L0058-20091219")]
    for act in built:
        for address in (act.url, NormaVisitata(norma=act, numero_articolo="2-bis").urn,
                        NormaVisitata(norma=act, numero_articolo="648-ter.1", allegato="2", data_versione="2020-01-01").urn):
            assert is_act_address(address), address


def test_every_address_of_the_convention_is_an_act_s():
    golden = Path(__file__).parents[3] / "conventions" / "sources" / "golden.json"
    found = []

    def walk(node):
        if isinstance(node, dict):
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
        elif isinstance(node, str) and node.startswith("https://www.normattiva.it/"):
            found.append(node)

    walk(json.loads(golden.read_text()))
    assert len(found) > 30 and [a for a in found if not is_act_address(a)] == []


@pytest.mark.parametrize("address", OTHERS)
async def test_any_other_address_is_asked_of_nobody(address, monkeypatch):
    from app import NormaController
    from visualex_api.services import akn_fetch
    from visualex_api.tools import treextractor

    asked = []

    async def request(*args, **kwargs):
        asked.append(args)
        raise OSError("no network in the test suite")

    async def browse(*args, **kwargs):
        asked.append(args)
        raise OSError("no network in the test suite")

    monkeypatch.setattr(treextractor.http_client, "request", request)
    monkeypatch.setattr(akn_fetch.http_client, "request", request)
    monkeypatch.setattr(treextractor.eurlex_fetch, "fetch_act_page", browse)
    assert not is_act_address(address)
    client = NormaController().app.test_client()
    assert (await client.post("/fetch_tree", json={"urn": address})).status_code == 400
    for path in ("/fetch_rubriche", "/fetch_act_fingerprints"):
        assert (await client.post(path, json={"urn": address})).status_code < 500
    assert asked == []


@pytest.mark.parametrize("asked", [
    {"act_number": "../../../search.html?text=x#", "date": "2016"}, {"act_number": "679", "date": "../../search.html"},
    {"act_number": "679/oj/../../../x", "date": "2016"}, {"act_number": "679?x=1", "date": "2016"}])
async def test_an_eu_act_s_number_is_never_a_path(asked, monkeypatch):
    """/fetch_article_text is read without signing in: the number went into the address the browser opened."""
    from app import NormaController
    from visualex_api.services import eurlex_fetch

    opened = []

    async def visit(url, *_args):
        opened.append(url)
        raise OSError("no network in the test suite")

    async def request(*args, **kwargs):
        opened.append(args)
        raise OSError("no network in the test suite")

    monkeypatch.setattr(eurlex_fetch, "_visit_with_browser", visit)
    monkeypatch.setattr(eurlex_fetch.http_client, "request", request)
    client = NormaController().app.test_client()
    for path in ("/fetch_article_text", "/stream_article_text", "/fetch_norma_data"):
        answer = await client.post(path, json={"act_type": "regolamento ue", "article": "1", **asked})
        assert answer.status_code >= 400, path  # an unreadable date is a 500, as before
    assert opened == []


async def test_the_browser_opens_the_page_of_an_act_only(monkeypatch):
    from visualex_api.services import eurlex_fetch
    from visualex_api.tools.exceptions import NetworkError

    async def visit(url, *_args):
        return url

    monkeypatch.setattr(eurlex_fetch, "_visit_with_browser", visit)
    act = "https://eur-lex.europa.eu/eli/reg/2016/679/oj/ita"
    assert await eurlex_fetch.fetch_with_playwright(act) == act
    for url in ("https://eur-lex.europa.eu/search.html?text=x", "https://eur-lex.europa.eu/eli/reg/2016/../../../search.html?text=x#/oj/ita"):
        with pytest.raises(NetworkError):
            await eurlex_fetch.fetch_with_playwright(url)


async def test_a_number_typed_with_a_space_is_trimmed(normattiva_pages):
    from app import NormaController

    client = NormaController().app.test_client()
    answer = await client.post("/fetch_norma_data", json={"act_type": "legge", "date": "1990-08-07", "act_number": " 241 ", "article": "1"})
    assert is_act_address((await answer.get_json())["norma_data"][0]["url"]) and " " not in (await answer.get_json())["norma_data"][0]["url"]
