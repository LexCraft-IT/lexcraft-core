"""The authorities' readers against the real sites (`-m live`), design 2026-12-12 §1 and §4.

Excluded from the default run and never run in CI: nine requests in all, through the readers' own
gate (one at a time, a second apart to garanteprivacy.it, three to consob.it, each sent once). A
site that refuses closes its gate and the rest of its tests skip. It is how the readers are
re-checked when a portal changes its markup. The copies are kept in memory: nothing is written.

    cd services/visualex && .venv/bin/python -m pytest tests/test_authorities_live.py -m live -q
"""
from datetime import date

import pytest
import pytest_asyncio

from tests.conftest import TRANSPORT_ERRORS, skip_if_unreachable
from visualex_api.services.authorities.http import authorities_http_client
from visualex_api.services.authorities.model import parse_reference
from visualex_api.services.authorities.resolver import MeasureResolver, SourceUnavailable

pytestmark = [pytest.mark.live, pytest.mark.asyncio(loop_scope="module")]


class _Store(dict):
    async def get(self, key):
        return super().get(key)

    async def set(self, key, value):
        self[key] = value


class _Memory:
    def __init__(self):
        self.stores = {}

    def get_persistent(self, ns):
        return self.stores.setdefault(ns, _Store())


@pytest.fixture(scope="module")
def resolver():
    return MeasureResolver(cache=_Memory())


@pytest_asyncio.fixture(scope="module", loop_scope="module", autouse=True)
async def close_the_client():
    yield
    await authorities_http_client.close()


async def _resolve(resolver, body):
    try:
        return await resolver.resolve(parse_reference(body, date.today()))
    except SourceUnavailable as exc:
        skip_if_unreachable(exc.fonte, exc)


async def test_a_garante_measure_is_found_by_its_number_and_its_year(resolver):
    out = await _resolve(resolver, {"autorita": "garante_privacy", "numero": "112", "anno": 2023})
    assert out.esito == "trovata"
    measure = out.provvedimento
    assert measure.identita.key() == "garante_privacy:2023-03-30:112" and measure.docweb == 9870832
    assert measure.testo.startswith("Registro dei provvedimenti\nn. 112 del 30 marzo 2023\n\nIL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI")
    assert "[doc. web n. 9870832]" in measure.intestazione and "VEDI ANCHE" not in measure.testo
    assert measure.tipologia  # the search's


async def test_a_garante_document_with_no_register_line_is_read_and_has_no_identity(resolver):
    out = await _resolve(resolver, {"autorita": "garante_privacy", "docweb": 1712680})
    assert out.esito == "trovata" and out.provvedimento.identita is None
    assert "videosorveglianza" in out.provvedimento.titolo and out.provvedimento.data == "2010-04-08"


async def test_the_garante_s_search_lists_guidelines(resolver):
    try:
        page = await resolver.garante.search("cookie", "10516", "2021-01-01", "2021-12-31")
    except TRANSPORT_ERRORS as exc:
        skip_if_unreachable("garante_privacy", exc)
    assert page.totale >= 1 and 9677876 in [card.docweb for card in page.risultati]
    assert all(card.tipologia == "Linee guida" for card in page.risultati)


async def test_a_consob_delibera_is_found_in_the_bollettino_and_read_at_its_page(resolver):
    out = await _resolve(resolver, {"autorita": "consob", "tipo": "delibera", "numero": "23623"})
    assert out.esito == "trovata"
    measure = out.provvedimento
    assert measure.identita.key() == "consob:delibera:2025-07-02:23623"
    # the address the list gave: the dotted form mcp-legal-it builds is a 404 for this one
    assert measure.pagina == "delibera-n-23623"
    assert measure.testo.startswith("Delibera n. 23623") and "Indietro" not in measure.testo


async def test_a_consob_communication_is_found_by_its_number_and_its_day(resolver):
    out = await _resolve(resolver, {"autorita": "consob", "tipo": "comunicazione", "numero": "13/25", "data": "2025-07-04"})
    assert out.esito == "trovata"
    assert out.provvedimento.identita.key() == "consob:comunicazione:2025-07-04:13/25"
    assert out.provvedimento.testo.startswith("Comunicazione n. 13/25 del 4 luglio 2025")


async def test_a_consob_number_that_is_not_there_is_not_found(resolver):
    out = await _resolve(resolver, {"autorita": "consob", "tipo": "delibera", "numero": "999999"})
    assert out.esito == "non_trovata" and out.motivo == "inesistente"
