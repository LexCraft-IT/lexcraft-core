"""Playwright on request (spec 2026-12-12-desktop-self-hosted-sources §2, G-765): the service starts and serves
without it, the PDF export says the component is missing, and an EU act not on CELLAR keeps CELLAR's answer."""
import subprocess
import sys
from pathlib import Path

import pytest

from visualex_api.services import eurlex_fetch
from visualex_api.tools import browser
from visualex_api.tools.exceptions import NetworkError

HERE = Path(__file__).resolve().parents[1]


@pytest.fixture
def no_playwright(monkeypatch):
    # A None entry makes the import fail as if the package were not installed.
    monkeypatch.setitem(sys.modules, "playwright", None)
    monkeypatch.setitem(sys.modules, "playwright.async_api", None)


def test_the_browser_is_unavailable_without_playwright(no_playwright):
    assert browser.available() is False
    with pytest.raises(browser.BrowserUnavailable):
        browser.async_playwright()


def test_the_service_imports_and_starts_without_playwright():
    code = (
        "import sys, importlib.abc\n"
        "class Block(importlib.abc.MetaPathFinder):\n"
        "    def find_spec(self, name, path, target=None):\n"
        "        if name == 'playwright' or name.startswith('playwright.'): raise ImportError(name)\n"
        "sys.meta_path.insert(0, Block())\n"
        "from app import NormaController\n"
        "NormaController(cors_origins=[])\n"
        "assert 'playwright' not in sys.modules\n"
        "print('ok')\n"
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=HERE, capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-2000:]
    assert result.stdout.strip().endswith("ok")


async def test_an_eu_act_not_on_cellar_keeps_cellars_answer(no_playwright, monkeypatch):
    refused = NetworkError("CELLAR down", status_code=503)

    async def cellar(_url):
        raise refused

    monkeypatch.setattr(eurlex_fetch, "fetch_from_cellar", cellar)
    with pytest.raises(NetworkError) as caught:
        await eurlex_fetch.fetch_act_page("https://eur-lex.europa.eu/legal-content/IT/TXT/HTML/?uri=CELEX:32016R0679")
    assert caught.value is refused


async def test_the_pdf_export_says_the_component_is_missing(no_playwright, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    from app import NormaController, PDF_NEEDS_BROWSER
    from visualex_api.services import pdfextractor

    # The pool this test makes stays its own.
    monkeypatch.setattr(pdfextractor.BrowserPool, "_instance", None)

    client = NormaController(cors_origins=[]).app.test_client()
    answer = await client.post("/export_pdf", json={"urn": "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241"})
    assert answer.status_code == 503
    body = await answer.get_json()
    assert body == {"esito": "componente_mancante", "componente": "chromium", "error": PDF_NEEDS_BROWSER}
