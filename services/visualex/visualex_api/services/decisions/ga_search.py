"""The administrative courts searched by words: the Consiglio di Stato, the C.G.A.R.S. and the TAR
(design 2026-12-12-case-law-search §B; measured with the owner's leave, G-737).

- **Where.** The portal's own «Decisioni e pareri» search, the form `giustizia_amministrativa` already
  reads for a measure by number, in its word fields: «Che contenga tutte le seguenti parole»
  (`searchAllWords`), «Che contenga la seguente frase» (`searchPhrase`), «Non deve contenere le seguenti
  parole» (`searchNotWords`), the three fields of our mask. A topic is the phrase, as for the Corte
  costituzionale. Measured on 12 December 2026 (11 requests in all): 0.4 s for the form, 0.4 s for a page
  of 20, newest first, «perdita chance» 11,576 measures across every seat.
- **Pages.** The portal pages its list with a link that carries the words and the page (`cur`): no
  session is needed, so page N is one GET of the form's action with the fields (page 2 measured: 20 rows,
  the same count). Two requests a page: the search page (for the action and its fields' prefix, which the
  portal renames) and the page asked.
- **Rows.** Each row is read as `read_results` reads one (`ga.read_row`), its court and seat from the name
  the row writes («CONSIGLIO DI STATO», «C.G.A.R.S», «ROMA»), never guessed: a row whose seat the table
  does not hold is a changed source. A parere, or a row with no ECLI the reader reads, is left out of the
  list and counted in `esclusi` (decided for the lookup, D5: pareri are not read). The fragment is the
  portal's snippet, its `<em>` the words it matched (`fragment_ranges`).
- **Words.** Only the words of the mask (`words_of`: letters and digits), never the user's text as typed:
  nothing reaches the portal's query syntax but words. Never logged.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from urllib.parse import urlencode

import structlog
from bs4 import BeautifulSoup, NavigableString
from bs4.element import PreformattedString

from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from ..source_pause import unreachable
from . import giustizia_amministrativa as ga
from .corte_cost_search import Mask
from .http import decisions_http_client, http_headers
from .resolver import _SOURCE_ERRORS, SEARCH_NS
from .tar_seats import fold, seat_named

log = structlog.get_logger()

PAGE = 20  # the portal's own page; its paging links ask for this many
CACHE_VERSION = "ga-search:v1"
_TIMEOUT = 20
_BUDGET = 30
_COURTS = {fold(name): corte for corte, name in ga._PORTAL_COURT.items()}
_SPACES = re.compile(r"\s+")


def court_of(sede_name: str) -> tuple[str, str | None]:
    """The court and the seat a row names: «CONSIGLIO DI STATO» → the Consiglio di Stato, «ROMA» → the
    TAR's seat «roma». A name neither holds is a changed source, never a seat guessed."""
    corte = _COURTS.get(fold(sede_name))
    if corte:
        return corte, None
    seat = seat_named(sede_name)
    if seat is None:
        raise ga.SourceChanged("giustizia-amministrativa: una sede che la tabella non conosce")
    return "tar", seat.slug


def word_fields(prefix: str, mask: Mask, pagina: int) -> dict[str, str]:
    """The fields of a search by words, as the portal's own paging link writes them."""
    fields: dict[str, str] = {}
    if mask.tutte:
        fields[f"{prefix}searchAllWords"] = " ".join(mask.tutte)
    if mask.frase:
        fields[f"{prefix}searchPhrase"] = " ".join(mask.frase)
    if mask.nessuna:
        fields[f"{prefix}searchNotWords"] = " ".join(mask.nessuna)
    fields.update({f"{prefix}pageSize": str(PAGE), f"{prefix}delta": str(PAGE),
                   f"{prefix}changePage": "true", f"{prefix}cur": str(int(pagina))})
    return fields


def _inside_em(piece, root) -> bool:
    """Whether a text sits in an `<em>` under the snippet's own node."""
    for parent in piece.parents:
        if parent is root:
            return False
        if parent.name == "em":
            return True
    return False


def _snippet(card) -> dict | None:
    """The portal's snippet as plain text and the ranges it emphasised (an `<em>` at any depth), read from the
    tree: a text that holds «<em>» is never read as markup, a comment is not text. Whitespace runs are one space."""
    node = card.select_one(".mdp-provvedimento-card__snippet")
    if node is None:
        return None
    text, ranges = "", []
    for piece in node.descendants:
        if not isinstance(piece, NavigableString) or isinstance(piece, PreformattedString):
            continue  # tags, and comments, CDATA and the like
        chunk = _SPACES.sub(" ", str(piece))
        if text.endswith(" ") or not text:
            chunk = chunk.lstrip()
        if not chunk:
            continue
        start = len(text)
        text += chunk
        if _inside_em(piece, node):
            word_start = start + (len(chunk) - len(chunk.lstrip()))
            word_end = len(text.rstrip())
            if word_end > word_start:
                if ranges and ranges[-1][1] == word_start:
                    ranges[-1][1] = word_end
                else:
                    ranges.append([word_start, word_end])
    text = text.rstrip()
    ranges = [[a, min(b, len(text))] for a, b in ranges if a < len(text)]
    return {"testo": text, "evidenziati": ranges} if text else None


def read_word_page(page: str, pagina: int) -> dict:
    """A page of the answer: the portal's count, the measures it lists (pareri and unreadable rows
    counted apart), each with its fragment. Rows other than the count implies are a changed source."""
    soup = BeautifulSoup(page, "lxml")
    total = ga._count(soup)
    if total and (pagina - 1) * PAGE >= total:
        # a page past the end (a count that shrank since page 1 was kept): nothing more, whatever the portal drew
        return {"totale": total, "decisioni": [], "esclusi": 0}
    references = soup.select(".service-card .mdp-provvedimento-card__reference")
    if len(references) != min(PAGE, max(0, total - (pagina - 1) * PAGE)):
        raise ga.SourceChanged("giustizia-amministrativa: risultati diversi da quelli annunciati")
    hits, left_out = [], 0
    for reference in references:
        result = ga.read_row(reference, link_required=False)
        corte, sede = court_of(result.sede)
        decision = ga.to_decision(result, corte, sede)
        if decision is None:
            left_out += 1
            continue
        attributi = {k: v for k, v in (("sezione", decision.sezione), ("tipo", decision.tipo),
                                         ("ecli", decision.ecli)) if v}
        hits.append({"identita": decision.identita.to_dict(), "attributi": attributi, "trovata": "testo",
                     "frammento": _snippet(reference.find_parent(class_="service-card"))})
    return {"totale": total, "decisioni": hits, "esclusi": left_out}


async def _fetch(mask: Mask, pagina: int) -> dict:
    form_page = await decisions_http_client.request(
        "GET", ga.SEARCH_PAGE, source="giustizia_amministrativa", timeout=_TIMEOUT, max_retries=1,
        headers=http_headers())
    form = ga.read_search_form(form_page.text)
    answer = await decisions_http_client.request(
        "GET", f"{form.action}&{urlencode(word_fields(form.prefix, mask, pagina))}",
        source="giustizia_amministrativa", timeout=_TIMEOUT, max_retries=1, headers=http_headers())
    return read_word_page(answer.text, pagina)


async def search_admin(mask: Mask, pagina: int) -> tuple[dict, int]:
    """`/search_decisions` for `corte: giustizia_amministrativa`. Kept a day; a failure is never an
    empty list and never kept."""
    key = hashlib.sha256(json.dumps([CACHE_VERSION, mask.tutte, mask.frase, mask.nessuna, pagina]).encode()).hexdigest()
    cache = get_cache_manager().get_persistent(SEARCH_NS)
    try:
        cached = await cache.get(key)
    except Exception as exc:  # noqa: BLE001 - a broken cache costs a request, not the answer
        log.warning("Search cache not read", error_type=type(exc).__name__)
        cached = None
    if cached is not None:
        return cached, 200
    try:
        page = await asyncio.wait_for(_fetch(mask, pagina), _BUDGET)
    except (*_SOURCE_ERRORS, ga.SourceChanged) as exc:
        log.warning("Administrative courts search failed", **failure(exc))
        return unreachable("giustizia_amministrativa", exc), 503
    answer = {"esito": "risultati", "pagina": pagina, "modo": "testo", "archivio": None, "archivio_dal": None,
              **page}
    try:
        await cache.set(key, answer)
    except Exception as exc:  # noqa: BLE001 - the answer stands without its copy
        log.warning("Search cache not written", error_type=type(exc).__name__)
    return answer, 200
