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
