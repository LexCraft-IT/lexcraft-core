"""The documents of CONSOB's Bollettino, from consob.it: its search and a document's page (design
2026-12-12 §1, §4).

**Where the code comes from.** The search's parameters, the kinds' values and the reading of a
result are mcp-legal-it's (v2.17.2, commit 4e529c61, `src/lib/consob/client.py`, Copyright
2025-2026 capazme, Apache License 2.0: `LICENSE-mcp-legal-it`, beside this file). Changed here:
the requests go through the readers' gate, three seconds apart as the site's `robots.txt` asks,
with VisuaLex's own User-Agent; a document is opened only at the address a search result gave
(mcp-legal-it builds `/-/delibera-n.-<n>`, which is a 404 for the delibere published as
`/-/delibera-n-<n>`); a kind and a number are read from the result's title, letters included
(«DEM/6064293»); the document is read from its own element; a page that is not what the reader
knows is an error, never «nothing found».

- **The search bounds the day a document was published**, not the act's, and reads a number as
  a word (measured on 12 December 2026). It lists fifty results a page, newest publication first.
- **The Bollettino lists** delibere («Delibera n. 23623»), communications («Comunicazione n.
  13/25 del 4 luglio 2025», «Comunicazione n. 0117520 dell'11 dicembre 2025»), warnings
  («Richiamo di attenzione n. 14/25 del 7 luglio 2025») and documents with no number («Avviso
  Consob del …», «Orientamenti di vigilanza …»), each with the act's date and its page.
- **A measure** is a result whose title names one of those three kinds and a number: its identity
  is the kind, the number as written, and the act's date as the list gives it (a delibera's page
  does not state its date in a fixed place). A document with no number is read by its page and
  has no identity.
- **The text** (root rule 23) is the document's element, `div.documentContent`, whole: nothing of
  the portal's is inside it.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from urllib.parse import urlsplit

from bs4 import BeautifulSoup

from ...tools.exceptions import DocumentNotFoundError
from .html_text import blocks, join
from .http import SiteGate
from .model import CONSOB, NOMI, NUMERO_DELIBERA, NUMERO_PROTOCOLLO, Identity, Measure, is_slug

_HOST = "www.consob.it"
_BASE = "https://www.consob.it"
SEARCH_URL = _BASE + "/web/area-pubblica/bollettino/ricerca"
PAGE_PREFIX = "/web/area-pubblica/-/"
_PORTLET = "it_consob_BollettinoRicercaPortlet"
RESULTS_PER_PAGE = 50
INTERVAL = 3.0  # robots.txt: Crawl-delay: 3

# The kinds the Bollettino's search filters by, as its form sends them.
TIPOLOGIE: dict[str, str] = {
    "delibere": "delibera",
    "comunicazioni": "comunicazione",
    "provvedimenti_urgenti": "provvedimento",
    "altre_decisioni": "ric114|opael|oicvmcom|prospel|oicrprosp|rapmag|verisp",
    "opa": "opael",
    "appendice": "decmef|decca|dectar|dectc",
    "tutti": "delibera|comunicazione|provvedimento|quesito|ric114|opael|oicvmcom|prospel|oicrprosp|rapmag|verisp|decmef|decca|dectar|dectc|cca",
}
_KIND_NAMES: dict[str, str] = {
    "tutti": "Tutto il Bollettino",
    "delibere": "Delibere",
    "comunicazioni": "Comunicazioni, richiami di attenzione e avvisi",
    "provvedimenti_urgenti": "Provvedimenti urgenti",
    "altre_decisioni": "Altre decisioni",
    "opa": "Offerte pubbliche di acquisto",
    "appendice": "Appendice: decisioni dei giudici e del Ministero",
}
#: the form's kind that holds each kind of measure
LIST_OF: dict[str, str] = {"delibera": "delibere", "comunicazione": "comunicazioni",
                           "richiamo_attenzione": "comunicazioni"}
# What a title opens with, for the three kinds that have an identity.
_DESIGNATION = re.compile(
    r"(?P<kind>Delibera|Comunicazione|Richiamo\s+di\s+attenzione)\s+n\.\s*"
    r"(?P<number>[A-Za-z0-9]{1,12}(?:/[A-Za-z0-9]{1,12}){0,4})(?![A-Za-z0-9/-])", re.IGNORECASE)
_KIND_OF = {"delibera": "delibera", "comunicazione": "comunicazione", "richiamo di attenzione": "richiamo_attenzione"}
_WS = re.compile(r"\s+")
_DAY = re.compile(r"(\d{2})/(\d{2})/(\d{4})")
_TOTAL = re.compile(r"(\d[\d.]*)\s+Risultati\s+trovati", re.IGNORECASE)


def kinds() -> list[dict[str, str]]:
    return [{"id": key, "nome": name} for key, name in _KIND_NAMES.items()]


class SourceChanged(ValueError):
    """The page is not what the reader knows: never read as «nothing found»."""


@dataclass(frozen=True)
class Result:
    """One document the Bollettino's search lists."""
    titolo: str
    pagina: str | None          # the slug after /web/area-pubblica/-/, when it is one a request may name
    url: str | None             # the page at the source
    data: str | None            # ISO, the act's
    data_pubblicazione: str | None
    identita: Identity | None

    def to_dict(self) -> dict:
        out: dict = {"titolo": self.titolo}
        for name in ("pagina", "url", "data", "data_pubblicazione"):
            if getattr(self, name):
                out[name] = getattr(self, name)
        if self.identita:
            out["identita"] = self.identita.to_dict()
        return out


@dataclass(frozen=True)
class SearchPage:
    totale: int | None          # None: the list shows results and does not state how many it holds
    risultati: list[Result] = field(default_factory=list)


def search_params(keywords: str, kind: str, dal: str | None, al: str | None, pagina: int) -> dict[str, str]:
    prefix = f"_{_PORTLET}_"
    return {
        "p_p_id": _PORTLET, "p_p_lifecycle": "0", "p_p_state": "normal", "p_p_mode": "view",
        f"{prefix}mvcRenderCommandName": "/search",
        f"{prefix}keywords": keywords,
        f"{prefix}tipologia": TIPOLOGIE[kind],
        f"{prefix}argomento": "",
        f"{prefix}startDate": dal or "",
        f"{prefix}endDate": al or "",
        f"{prefix}delta": str(RESULTS_PER_PAGE),
        f"{prefix}cur": str(pagina),
    }


def _clean(text: str) -> str:
    return _WS.sub(" ", text).strip()


def designation(title: str) -> tuple[str, str] | None:
    """The kind and the number a title opens with, when they are ones an identity may hold."""
    found = _DESIGNATION.match(title.strip())
    if not found:
        return None
    tipo = _KIND_OF[_clean(found.group("kind")).lower()]
    numero = found.group("number").upper()
    pattern = NUMERO_DELIBERA if tipo == "delibera" else NUMERO_PROTOCOLLO
    if not pattern.fullmatch(numero) or not any(c.isdigit() for c in numero):
        return None
    return tipo, numero


_GENERE = (("avviso", re.compile(r"Avviso\b", re.IGNORECASE)),
           ("orientamenti", re.compile(r"Orientamenti\b", re.IGNORECASE)),
           ("comunicazione_congiunta", re.compile(r"Comunicazione\s+congiunta\b", re.IGNORECASE)))
_WRITTEN_DAY = re.compile(r"\bdel(?:l['’])?\s*(\d{1,2})[°º]?\s+([a-zà-ù]+)\s+(\d{4})\b", re.IGNORECASE)
_MONTHS = ("gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto",
           "settembre", "ottobre", "novembre", "dicembre")


def genere_of(title: str) -> str:
    """What a document with no number is, from the start of its title; «documento» otherwise."""
    for genere, pattern in _GENERE:
        if pattern.match(title.strip()):
            return genere
    return "documento"


def day_in_title(title: str) -> str | None:
    """The day a title bears («Avviso Consob del 24 marzo 2026»), ISO; None when it bears none."""
    found = _WRITTEN_DAY.search(title)
    if not found or found.group(2).lower() not in _MONTHS:
        return None
    try:
        return date(int(found.group(3)), _MONTHS.index(found.group(2).lower()) + 1, int(found.group(1))).isoformat()
    except ValueError:
        return None


def unnumbered_identity(titolo: str, slug: str | None, data: str | None) -> Identity | None:
    """A document with no number, by its page and the day it bears (G-753); None without either."""
    if not slug or not data or designation(titolo) is not None:
        return None
    return Identity(CONSOB, None, data, pagina=slug, genere=genere_of(titolo))


def _iso(text: str) -> str | None:
    found = _DAY.search(text)
    if not found:
        return None
    try:
        return date(int(found.group(3)), int(found.group(2)), int(found.group(1))).isoformat()
    except ValueError:
        return None


def page_of(href: str) -> tuple[str | None, str | None]:
    """The slug and the address of a result's page, when it is a page of the Bollettino on
    consob.it; the back-link to the search (`?redirect=…`) is dropped."""
    parts = urlsplit(href.strip())
    if parts.scheme != "https" or parts.hostname != _HOST or not parts.path.startswith(PAGE_PREFIX):
        return None, None
    slug = parts.path[len(PAGE_PREFIX):]
    if not is_slug(slug):
        return None, None
    return slug, _BASE + PAGE_PREFIX + slug


def _asset_title(article) -> str:
    """The portal's own title of a document; some are internal names («ca_roma_2023…», «Comunicazione
    comunicazione cg n. 0»), never shown as a heading."""
    title = _clean(article.get("data-analytics-asset-title", ""))
    low = title.lower()
    return "" if "_" in low or "comunicazione cg" in low or re.search(r"n\.\s*0$", low) else title


def read_results(page: str) -> SearchPage:
    soup = BeautifulSoup(page, "lxml")
    box = soup.find("div", class_="ricercaBollettino")
    if box is None or box.find("form") is None:
        raise SourceChanged("consob: la pagina della ricerca non è riconoscibile")
    results: list[Result] = []
    seen: set[str] = set()
    for listing in box.find_all("ul", class_="consobResult"):
        for article in listing.find_all("div", class_="journal-content-article"):
            link = article.find("a", href=True)
            if link is None:
                continue
            titolo = _clean(link.get_text(" ", strip=True))
            slug, url = page_of(link["href"])
            data = pubblicazione = None
            for line in article.find_all("p", class_="dwn"):
                words = line.get_text(" ", strip=True)
                if "Pubblicazione" in words:
                    pubblicazione = _iso(words)
                else:
                    data = _iso(words) or data
            named = designation(titolo) or designation(_asset_title(article))
            identita = (Identity(CONSOB, named[1], data, named[0]) if named and data
                        else None if named else unnumbered_identity(titolo, slug, data))
            # one line per document: the page, or what the list says of it when it has none
            mark = slug or f"{titolo}|{data}"
            if not titolo or mark in seen:
                continue
            seen.add(mark)
            results.append(Result(titolo, slug, url, data, pubblicazione, identita))
    total = _TOTAL.search(box.get_text(" ", strip=True))
    if total:
        return SearchPage(int(total.group(1).replace(".", "")), results)
    return SearchPage(None if results else 0, results)


def read_document(page: str, slug: str) -> Measure | None:
    """The document of a Bollettino page; None when the page holds no text."""
    soup = BeautifulSoup(page, "lxml")
    article = next((a for a in soup.find_all("div", class_="journal-content-article")
                    if a.get("data-analytics-asset-title")
                    and "footer" not in a.get("data-analytics-asset-title", "").lower()), None)
    element = article.find("div", class_="documentContent") if article is not None else None
    if element is None:
        raise SourceChanged("consob: la pagina del documento non è riconoscibile")
    parts = blocks(element)
    if not parts:
        return None
    titolo = _asset_title(article) or parts[0].split("\n")[0][:300]
    day = day_in_title(titolo)
    return Measure(autorita=CONSOB, testo=join(parts), titolo=titolo, pagina=slug, data=day,
                   identita=unnumbered_identity(titolo, slug, day),
                   fonte={"nome": NOMI[CONSOB], "url": _BASE + PAGE_PREFIX + slug})


class ConsobReader:
    def __init__(self, gate: SiteGate | None = None) -> None:
        self.gate = gate or SiteGate("consob", INTERVAL)

    async def search(self, keywords: str, kind: str, dal: str | None, al: str | None,
                     pagina: int = 1) -> SearchPage:
        return read_results(await self.gate.get(SEARCH_URL, search_params(keywords, kind, dal, al, pagina)))

    async def page(self, slug: str) -> Measure | None:
        if not is_slug(slug):
            raise ValueError("consob: pagina non valida")
        try:
            body = await self.gate.get(_BASE + PAGE_PREFIX + slug)
        except DocumentNotFoundError:
            return None
        return read_document(body, slug)
