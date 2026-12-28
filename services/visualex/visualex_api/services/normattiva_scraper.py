import asyncio
import re
from datetime import timedelta
import warnings
from typing import Any, Dict, List, Optional, Tuple, Union
from weakref import WeakValueDictionary

from bs4 import BeautifulSoup, NavigableString, Tag, XMLParsedAsHTMLWarning
from aiocache import cached, Cache
from aiocache.serializers import JsonSerializer
import structlog

from ..tools.norma import NormaVisitata
from ..tools.sys_op import BaseScraper
from ..tools.cache_manager import get_cache_manager
from ..tools.exceptions import (
    DocumentNotFoundError, IndexUnavailableError, ParsingError, ResourceNotFoundError, WrongArticleError,
)
from ..tools.failure_log import failure
from ..tools.text_op import parse_date
from ..tools.selectors import NormattivaSelectors
from ..tools.single_flight import SingleFlight, call_key, single_flight
from .akn_fetch import fetch_act_article
from .http_client import http_client
from .normattiva_completeness import missing_text, opens_a_comma, untangle_links
from .normattiva_cut import article_soup
from .normattiva_parts import extract_parts, part_cache_key, part_range, ranges_in_words
from .normattiva_fragments import INDEX_MARK, ActSessions, act_of, fragment_link, fragment_meta_key
from .normattiva_identity import another_article
from .normattiva_validity import extract_validity, read_act_updated, today_in_rome

# Configure structured logger
log = structlog.get_logger()

# A part's page opens with an XML declaration; html.parser reads it as before.
warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)


#: The line break before a comma's printed number («\n((2. »), in the block before the commi.
_BEFORE_A_COMMA = re.compile(r"[ \t]*\n\s*(?=[ (]*\d{1,4}(?:-[a-z]+)?\. )", re.I)


def _akn_vigenza(version_date) -> "str | None":
    """The request's day as the AKN export's `dataVigenza` (YYYYMMDD), or None for
    the text in force today (also when the day cannot be read)."""
    if not (isinstance(version_date, str) and version_date.strip()):
        return None
    try:
        return parse_date(version_date).replace("-", "")
    except Exception:  # noqa: BLE001 - an unreadable day was refused before the request
        return None


# A text at a date at least 30 days back, or the original, is kept 30 days, as the decisions are
# (owner, G-648 and G-653). A more recent date keeps the namespace's day, as the text in force
# and a text at today do: Normattiva consolidates an amendment days or weeks after it comes into
# force, so a page at a recent date may still lack it.
DATED_PAGE_TTL = 30 * 24 * 3600
DATED_PAGE_MIN_AGE_DAYS = 30
_DATED = re.compile(r"!vig=(\d{4}-\d{2}-\d{2})")


def dated_page_ttl(urn) -> "int | None":
    """The lifetime of the page stored for `urn`: `DATED_PAGE_TTL` for the original
    (`@originale`) or a date at least `DATED_PAGE_MIN_AGE_DAYS` before today in Rome
    (`!vig=<day>`), None (the namespace's) for anything else. A part's key («<URN>#commi701-800»)
    is its article's URN with a mark."""
    if not isinstance(urn, str):
        return None
    if "@originale" in urn:
        return DATED_PAGE_TTL
    day = _DATED.search(urn)
    if day:
        threshold = (today_in_rome() - timedelta(days=DATED_PAGE_MIN_AGE_DAYS)).isoformat()
        if day.group(1) <= threshold:
            return DATED_PAGE_TTL
    return None


# The five codes' articles in force (T195, owner 17/12/2026): another machine reads all of them again
# every week, and the whole code the night its act's update date changes, and lays them in this cache;
# so their text in force is kept CODE_ARTICLE_TTL instead of the namespace's day. A week and a day:
# the machine's rotation comes back to an article every seven nights, and its copy is laid hours after
# it was written. Matched on the act's part of the URN, as `urngenerator` writes it for the code names.
CODE_ARTICLE_TTL = 8 * 24 * 3600
CODE_ACTS = frozenset({
    # Each code with its annex, as a request naming the code writes it (app.py gives the annex from
    # the table before any tree is read). The bare decree is the decree's own articles, «;262:1» the
    # preleggi: neither is the code.
    "regio.decreto:1942-03-16;262:2",                             # codice civile
    "regio.decreto:1930-10-19;1398:1",                            # codice penale
    "regio.decreto:1940-10-28;1443:1",                            # codice di procedura civile
    "decreto.del.presidente.della.repubblica:1988-09-22;447",     # codice di procedura penale
})
_STATE_PREFIX = "urn:nir:stato:"


def code_article_ttl(urn) -> "int | None":
    """`CODE_ARTICLE_TTL` for the text in force of an article of the Costituzione or of the four
    codes (`CODE_ACTS`), None (the namespace's day) for anything else: a dated or original text,
    another act, an act's whole address, any key with a mark («#commi…», «#frammento», «#indice»).
    A fragment's extras are stored under their own key with the article's lifetime: the caller asks
    with the article's URN."""
    if not isinstance(urn, str) or "~art" not in urn or "#" in urn or "@originale" in urn or _DATED.search(urn):
        return None
    act = urn.split("~art", 1)[0]
    if _STATE_PREFIX not in act:
        return None
    act = act.split(_STATE_PREFIX, 1)[1]
    return CODE_ARTICLE_TTL if act in CODE_ACTS or act == "costituzione" or act.startswith("costituzione:") else None


async def store_page(cache, key: str, page: str, urn) -> None:
    """Keep a Normattiva page under `key`, with the lifetime `dated_page_ttl(urn)` gives; an
    undated page is stored as it always was."""
    ttl = dated_page_ttl(urn)
    if ttl is None:
        await cache.set(key, page)
    else:
        await cache.set(key, page, ttl=ttl)


def _reads_text_in_force(nv) -> bool:
    """A request for an article's text in force: no day, not the original."""
    day, version = nv.data_versione, nv.versione
    return (bool(nv.numero_articolo) and not (isinstance(day, str) and day.strip())
            and not (isinstance(version, str) and version.strip().lower() == "originale"))


def _asks_for_original(normavisitata) -> bool:
    """A request for the original text: «originale» and no day (a day wins, G-353)."""
    version = normavisitata.versione
    day = normavisitata.data_versione
    return (isinstance(version, str) and version.strip().lower() == "originale"
            and not (isinstance(day, str) and day.strip()))


class AknArticleText(str):
    """An article's text read from Normattiva's AKN export, the last-resort fallback.

    The characters are the export's, untouched; the type is the mark. It is not the
    display text the anchors live in (root CLAUDE.md, rule 23: the export transliterates
    accents and opens with a markdown heading), so it travels with its origin
    (`text_source_of`, the `text_source` field on the wire) and is never kept in
    `get_document`'s 24-hour memory, where a JSON round trip would drop the mark and the
    next request would take it for the HTML text.
    """

    __slots__ = ()


def text_source_of(text) -> str:
    """Where an article's text comes from: "akn" for the AKN fallback, "html" otherwise
    (the extractor's text of the source's page)."""
    return "akn" if isinstance(text, AknArticleText) else "html"


def _is_akn_result(result) -> bool:
    """`get_document`'s cache skips an AKN text: the next request tries the HTML again."""
    return isinstance(result, tuple) and bool(result) and isinstance(result[0], AknArticleText)


class NormattivaScraper(BaseScraper):
    def __init__(self) -> None:
        self.base_url: str = "https://www.normattiva.it/"
        self.selectors = NormattivaSelectors()
        log.info("Normattiva scraper initialized")
        self.cache = get_cache_manager().get_persistent("normattiva")
        # The acts open on Normattiva, for the fragments of their following articles (G-652).
        self.sessions = ActSessions()
        self._act_pages = SingleFlight()
        # The open session an article's whole page was last read in (`_the_article`).
        self._read_in: "WeakValueDictionary[str, Any]" = WeakValueDictionary()

    # Readers asking for the same text at once share one read (one request, one parse): the
    # memory cache answers the hits, the single flight joins the misses that arrive together.
    @cached(ttl=86400, cache=Cache.MEMORY, serializer=JsonSerializer(), skip_cache_func=_is_akn_result)
    @single_flight(call_key)
    async def get_document(self, normavisitata: NormaVisitata) -> Tuple[str, str]:
        # What is read is named at debug only: the log keeps the route, the outcome and counts.
        log.info("Fetching Normattiva document")
        log.debug("Fetching Normattiva document", norma=str(normavisitata))
        if normavisitata.parte:
            return await self._get_part(normavisitata)
        urn: str = normavisitata.urn
        log.debug("Requesting URL", urn=urn[:100])

        cache_key = urn
        keep_long = False
        code_ttl = None
        html_content: Optional[str] = await self._stored_page(cache_key, normavisitata.numero_articolo)
        if html_content:
            log.info("Cache hit", source="normattiva_persistent")
        elif _reads_text_in_force(normavisitata):
            # The first article of an act from its whole page, the following ones from the
            # fragment (G-652, `normattiva_fragments`).
            html_content = await self._from_fragment(normavisitata, urn)
            if html_content is None:
                html_content = await self._the_article(
                    await self.read_act_page(urn), normavisitata, urn)
                await self.cache.set(cache_key, html_content)
                # A code's article page is kept its week and a day only once the extractor found
                # the article's text in it (below), as a dated page is.
                code_ttl = code_article_ttl(urn)
        else:
            html_content = await self._the_article(
                await self.request_document(urn, source="normattiva"), normavisitata, urn)
            # A dated article's page is kept 30 days only once the extractor found its text in
            # it (below); until then, and for anything else, it is stored as it always was.
            keep_long = bool(normavisitata.numero_articolo) and dated_page_ttl(urn) is not None
            if not keep_long:
                await self.cache.set(cache_key, html_content)

        if not html_content:
            log.error("Document not found or malformed")
            log.debug("Document not found or malformed", urn=urn)
            raise DocumentNotFoundError(
                f"Document not found for {normavisitata}",
                urn=urn
            )

        if normavisitata.numero_articolo:
            try:
                document_text = await self.estrai_da_html(html_content)
            except Exception as exc:  # noqa: BLE001
                log.warning("HTML extraction failed, trying the AKN export", **failure(exc))
                log.debug("HTML extraction failed, trying the AKN export", urn=urn[:100])
                document_text = None

            if not document_text or not document_text.strip():
                if keep_long:
                    await self.cache.set(cache_key, html_content)  # no text in it: a day, as before
                # Last resort. This text differs from the HTML rendering — it
                # transliterates accents and carries a markdown heading — so it
                # is served only when the alternative is an error, and the
                # text carries its origin (AknArticleText, never cached).
                # The export is read at the day the request names (G-353: a date is
                # always the text in force on it); it has no original text, so a
                # request for the original gets the error rather than today's text.
                if _asks_for_original(normavisitata):
                    raise ParsingError(f"Impossibile estrarre il testo dell'articolo da {urn}")
                akn_text = await fetch_act_article(
                    normavisitata.norma, normavisitata.numero_articolo,
                    _akn_vigenza(normavisitata.data_versione),
                )
                if akn_text:
                    log.info("Served article text from the AKN export")
                    log.debug("Served article text from the AKN export", urn=urn[:100])
                    return AknArticleText(akn_text), urn
                raise ParsingError(f"Impossibile estrarre il testo dell'articolo da {urn}")

            if keep_long:
                await store_page(self.cache, cache_key, html_content, urn)
            elif code_ttl is not None:
                await self.cache.set(cache_key, html_content, ttl=code_ttl)
            return document_text, urn
        else:
            log.info("Returning full document text")
            return html_content, urn

    async def _stored_page(self, key: str, article: Optional[str]) -> Optional[str]:
        """The page kept under `key`, or None. A page of another article, kept before the check
        below existed, is thrown away here and read again: a cache mends itself as it is read."""
        page = await self.cache.get(key)
        found = another_article(page, article, key) if page else None
        if found is None:
            return page
        log.warning("Stored page is another article, read again")
        log.debug("Stored page is another article, read again", key=key[:100], found=found)
        await self.cache.delete(key)
        return None

    async def _the_article(self, page: str, nv: NormaVisitata, urn: str) -> str:
        """`page`, once it is the article asked for (`normattiva_identity`). Another article's is
        read again once, in a new session, because a session can go wrong. When the address
        itself is not resolved («~art154.5» opens art. 154), the text in force is read from the
        fragment the page's own index links. After that it is an error with the link, never a text."""
        if another_article(page, nv.numero_articolo, urn) is None:
            return page
        log.warning("Normattiva answered another article, asked again in a new session")
        act = act_of(urn)
        # Only the session that page was read in is left, and not closed under its other readers:
        # one may have opened the act anew meanwhile, others are still reading in this one.
        spoilt = self._read_in.pop(urn, None)
        if act and spoilt is not None:
            self.sessions.retire(act, spoilt)
        elif not _reads_text_in_force(nv):
            await http_client.forget_cookies(self.base_url)   # a past text is read in the shared session
        session = self.sessions.new()
        kept = False
        try:
            page = await self.request_document(urn, source="normattiva", session=session)
            if another_article(page, nv.numero_articolo, urn) is None:
                return page
            if act and _reads_text_in_force(nv) and fragment_link(page, nv.numero_articolo):
                # Read in this session, with this index, though the breaker pauses the others:
                # nothing else gives the article.
                index_key = f"{urn}{INDEX_MARK}"
                await self.cache.set(index_key, page)
                piece = await self._read_fragment(nv, urn, session, index_key, page)
                if piece is not None:
                    kept = self.sessions.keep(act, session, index_key)
                    return piece
        finally:
            if not kept:
                await session.close()
        self._refuse_another_article(page, nv, urn)
        return page

    @staticmethod
    def _refuse_another_article(page: str, nv: NormaVisitata, urn: str) -> None:
        found = another_article(page, nv.numero_articolo, urn)
        if found is None:
            return
        log.error("Normattiva answered another article")
        log.debug("Normattiva answered another article", urn=urn[:100], found=found)
        raise WrongArticleError(
            f"Normattiva ha restituito l'art. {found} al posto dell'art. {nv.numero_articolo} di {nv.norma}: "
            f"il testo non viene mostrato. Riprova tra poco, oppure leggilo su Normattiva: {urn}", urn=urn)

    async def read_act_page(self, urn: str, max_retries: Optional[int] = None) -> str:
        """An article's whole page, read in its act's own session, which is kept when the page
        carries the act's index: the act is open, and its following articles can be read from
        the fragment (G-652). Errors as `request_document` raises them."""
        # Readers of the same page at once share one read (as the shared client joins its GETs,
        # which a request in a session of its own is not).
        return await self._act_pages.run((urn, max_retries), lambda: self._read_act_page(urn, max_retries))

    async def _read_act_page(self, urn: str, max_retries: Optional[int]) -> str:
        act = act_of(urn)
        open_act = self.sessions.get(act) if act else None
        if open_act is not None:
            # The act is open: its session is shared with the fragments other readers may be
            # reading in it now, so it is used, never replaced.
            self._read_in[urn] = open_act.session
            return await self.request_document(urn, source="normattiva", session=open_act.session,
                                               max_retries=max_retries)
        session = self.sessions.new()
        kept = False
        try:
            page = await self.request_document(urn, source="normattiva", session=session, max_retries=max_retries)
            if act and isinstance(page, str) and "showArticle(" in page:
                kept = self.sessions.keep(act, session, urn)
                if kept:
                    self._read_in[urn] = session
            return page
        finally:
            if not kept:
                await session.close()

    async def _from_fragment(self, nv: NormaVisitata, urn: str) -> Optional[str]:
        """The article's fragment, stored under `urn` with its extras (`fragment_meta_key`), when
        its act is open and the fragment is unmistakably the article; else None, and the whole
        page is read as before. A refused or unreadable answer costs that one attempt."""
        act = act_of(urn)
        entry = self.sessions.get(act) if act and not self.sessions.paused() else None
        if entry is None:
            return None
        index_page = await self.cache.get(entry.index_key)
        return await self._read_fragment(nv, urn, entry.session, entry.index_key, index_page)

    async def _read_fragment(self, nv: NormaVisitata, urn: str, session, index_key: str,
                             index_page: Optional[str]) -> Optional[str]:
        """The article's fragment at the address `index_page` gives, read in `session` (its act's)
        and stored; None on any doubt."""
        act = act_of(urn)
        path = fragment_link(index_page, nv.numero_articolo) if index_page else None
        if path is None:
            return None
        try:
            piece = (await http_client.request("GET", self.base_url.rstrip("/") + path, source="normattiva",
                                               session=session, max_retries=0)).text
        except Exception as exc:  # noqa: BLE001 - the whole page, as before
            log.info("Fragment not read, the whole page instead", error_type=type(exc).__name__)
            self.sessions.drop(act, session)
            self.sessions.failed()
            return None
        checked = await asyncio.to_thread(self._is_the_article, piece, nv.numero_articolo, urn)
        if not checked:
            log.info("Fragment is not the article asked for, the whole page instead")
            self.sessions.failed()
            return None
        self.sessions.succeeded()
        meta = {
            "index": index_key,
            "act_updated": read_act_updated(index_page),
            "parts": await asyncio.to_thread(extract_parts, index_page, article=nv.numero_articolo),
        }
        await self.cache.set(urn, piece, ttl=code_article_ttl(urn))
        await self.cache.set(fragment_meta_key(urn), meta, ttl=code_article_ttl(urn))
        log.info("Article read from the fragment", bytes=len(piece))
        return piece

    def _is_the_article(self, piece: str, article: str, urn: Optional[str] = None) -> bool:
        """The fragment holds the article asked for: its validity reads (which checks the
        article's label) and the extractor finds a text."""
        if not piece or another_article(piece, article, urn) or extract_validity(piece, article=article) is None:
            return False
        try:
            text = self.estrai_testo(piece)
        except Exception:  # noqa: BLE001
            return False
        return isinstance(text, str) and bool(text.strip())

    async def _get_part(self, nv: NormaVisitata) -> Tuple[str, str]:
        """`(text, key)` of one part of an article Normattiva splits into parts (G-387 (a)).

        The part's page is kept in the persistent cache under `part_cache_key` («<URN>#commi
        701-800»), which is also the `url` the answer carries; read when missing
        (`read_part_page`). Its text is the same extractor's on that page (gotcha 23), and
        never the AKN export's: the export holds the whole article, about 1.3 M characters
        for art. 1 l. 296/2006, never one part of it.
        """
        key = part_cache_key(nv.urn, nv.parte)
        page = await self._stored_page(key, nv.numero_articolo)
        if page:
            log.info("Cache hit", source="normattiva_persistent")
            return await self._part_text(page, nv), key
        _, text = await self._read_part(nv)
        return text, key

    async def read_part_page(self, nv: NormaVisitata) -> str:
        """A part's page, read from Normattiva and stored under its key (`_read_part`)."""
        page, _ = await self._read_part(nv)
        return page

    async def _read_part(self, nv: NormaVisitata) -> Tuple[str, str]:
        """`(page, text)` of a part, read from Normattiva; the page stored under its key.

        The page (`/atto/caricaArticolo?…&art.progressivo=k`) opens only with the cookies of a
        page of its act (without them Normattiva answers 500). When the act is open
        (`ActSessions`, G-652: its article has just been read, or another of its parts), the
        part is the one request, in that session (`_read_part_in_open_act`): Normattiva takes
        about 18 s to make the page of an article of fourteen parts, and 2 s for a part.

        Otherwise both are read in a session of their own, with its own cookie jar: the shared
        client's session has one jar for every request, and two parts of two acts read at once
        would share it. For the text in force that session is then kept as the act's, so the
        next part costs one request. The rate limit, the host check and the retry budget are the
        shared client's. The part's address is the one the article page's tree gives; the article
        page is the request's own (its date, its version), stored as `get_document` stores it
        when the cache lacks it. A page that is not the part asked for is never stored.
        """
        read = await self._read_part_in_open_act(nv)
        if read is None:
            read = await self._read_part_after_its_article(nv)
        page, text = read
        await store_page(self.cache, part_cache_key(nv.urn, nv.parte), page, nv.urn)
        log.info("Read a part of a split article")
        log.debug("Read a part of a split article", norma=str(nv))
        return page, text

    async def _read_part_in_open_act(self, nv: NormaVisitata) -> Optional[Tuple[str, str]]:
        """`(page, text)` of a part of an act already open, in one request; None on any doubt —
        a past text, no open act, its article page gone from the cache, a refused or unreadable
        answer, another part's page — and the article page is read first, as before."""
        act = act_of(nv.urn)
        if not act or not _reads_text_in_force(nv) or self.sessions.paused():
            return None
        entry = self.sessions.get(act)
        # The article's own page is what the answer reads its list of parts from.
        if entry is None or not await self._stored_page(nv.urn, nv.numero_articolo):
            return None
        index_page = await self.cache.get(entry.index_key)
        try:
            parts = await asyncio.to_thread(extract_parts, index_page or "", article=nv.numero_articolo)
            part = self._listed_part(nv, parts)
        except (IndexUnavailableError, ResourceNotFoundError):
            return None  # the article's page of now says whether the part is there
        try:
            page = (await http_client.request("GET", part["url"], source="normattiva", session=entry.session,
                                              max_retries=0)).text
            text = await self._part_text(page, nv)
        except Exception as exc:  # noqa: BLE001 - the article page first, as before
            log.info("Part not read in the open act, its article first", error_type=type(exc).__name__)
            self.sessions.drop(act, entry.session)
            self.sessions.failed()
            return None
        self.sessions.succeeded()
        return page, text

    async def _read_part_after_its_article(self, nv: NormaVisitata) -> Tuple[str, str]:
        """`(page, text)` of a part, its article's page read first, in one session: kept as the
        act's once the part is read, for a request of the text in force."""
        act = act_of(nv.urn)
        session = self.sessions.new()
        kept = False
        try:
            article_page = (await http_client.request("GET", nv.urn, source="normattiva", session=session)).text
            # The session is new: another article's page is refused, not asked again.
            self._refuse_another_article(article_page, nv, nv.urn)
            index_key = nv.urn
            if article_page and await self._stored_page(nv.urn, nv.numero_articolo):
                # The stored page stays. An open act's addresses come from the page that opened
                # it, never an older one: kept beside, under a key of its own.
                index_key = f"{nv.urn}{INDEX_MARK}"
            elif article_page:
                await self.cache.set(nv.urn, article_page)
            parts = await asyncio.to_thread(extract_parts, article_page or "", article=nv.numero_articolo)
            part = self._listed_part(nv, parts)
            page = (await http_client.request("GET", part["url"], source="normattiva", session=session)).text
            text = await self._part_text(page, nv)
            if act and _reads_text_in_force(nv):
                if index_key != nv.urn:
                    await self.cache.set(index_key, article_page)
                kept = self.sessions.keep(act, session, index_key)
            return page, text
        finally:
            if not kept:
                await session.close()

    @staticmethod
    def _listed_part(nv: NormaVisitata, parts) -> Dict[str, Any]:
        """The part `nv` names among those the article page lists, or the error in words: a
        part saved before Normattiva split the article again is refused with today's parts,
        never answered with another range (G-389, Q3). The first part is the article itself
        (Q1): asked as a part, it is refused, never kept under a second key."""
        article = f"L'art. {nv.numero_articolo} di {nv.norma}"
        if parts is None:
            raise IndexUnavailableError(f"Non riesco a leggere le parti dell'art. {nv.numero_articolo} di {nv.norma} su Normattiva")
        if not parts:
            raise ResourceNotFoundError(f"{article} non è diviso in parti")
        if part_range(parts[0]) == nv.parte:
            raise ResourceNotFoundError(f"I commi {nv.parte} sono l'art. {nv.numero_articolo} di {nv.norma} stesso: va chiesto senza parte")
        for part in parts:
            if part_range(part) == nv.parte:
                return part
        raise ResourceNotFoundError(
            f"{article} non ha la parte commi {nv.parte}: oggi è diviso in "
            f"{ranges_in_words([part_range(p) for p in parts])}")

    async def _part_text(self, page: str, nv: NormaVisitata) -> str:
        """The extractor's text of a part's page, checked to open the part asked for: its first
        comma («701.») stands at the start of a line. Anything else is an error."""
        self._refuse_another_article(page, nv, nv.urn)
        text = await self.estrai_da_html(page) if page else None
        first = nv.parte.split("-", 1)[0]
        if not isinstance(text, str) or not re.search(rf"(?m)^[\W_]{{0,6}}{re.escape(first)}(?![0-9])", text):
            log.error("A part's page is not the part asked for")
            log.debug("A part's page is not the part asked for", norma=str(nv))
            raise ParsingError(f"Impossibile leggere i commi {nv.parte} dell'art. {nv.numero_articolo} di {nv.norma}")
        return text

    async def estrai_da_html(
        self, atto: str, comma: Optional[str] = None, get_link_dict: bool = False
    ) -> Union[str, Dict[str, Any]]:
        """The article's text in a Normattiva page (`estrai_testo`), read in a thread: parsing a
        page of a code (2.6 MB) takes 0.2-0.4 s of CPU, which on the event loop held every other
        request for as long (T133). The same function on the same page: the text is the same."""
        return await asyncio.to_thread(self.estrai_testo, atto, comma, get_link_dict)

    def estrai_testo(
        self, atto: str, comma: Optional[str] = None, get_link_dict: bool = False
    ) -> Union[str, Dict[str, Any]]:
        """The article's text. A text that lacks words the page prints as the article is read again
        with the page's crossed links undone and the block before the commi; every other article
        gets what the first reading gave, to the character (root CLAUDE.md, rule 23)."""
        first = self._extract(atto, get_link_dict)
        try:
            if missing_text(atto, self._text_of(first)) is None:
                return first
            again = self._extract(untangle_links(atto), get_link_dict, before_commi=True)
            if missing_text(atto, self._text_of(again)) is None:
                log.info("Article text read again, whole")
                return again
        except Exception as exc:  # noqa: BLE001 - the first text stands, and its answer says it is incomplete
            log.warning("Incomplete article text could not be read again", **failure(exc))
        log.warning("Article text is incomplete")
        return first

    def _blocks_before_the_commi(self, corpo: Tag) -> List[Tag]:
        """The blocks that stand before the first comma and hold none, in order. One of any other shape
        is left out: put first it would double or displace commi. The text then stays incomplete, and
        its answer says so."""
        blocks = []
        for block in corpo.find_all('div', class_=[self.selectors.AKN_BEFORE_COMMI, self.selectors.AKN_COMMA_DIV]):
            if self.selectors.AKN_COMMA_DIV in block.get('class', []):
                break
            if block.find(class_=self.selectors.AKN_COMMA_DIV) is None:
                blocks.append(block)
        return blocks

    @staticmethod
    def _heading_of(heading: Optional[Tag], again: bool) -> str:
        """The rubrica in the heading. The first reading glues its lines («…, art. 3)Controllo e vigilanza»), and
        the texts it gives are frozen so; a text read again was never whole, and gets its spaces."""
        if heading is None:
            return ""
        return " ".join(heading.get_text().split()) if again else heading.get_text(strip=True)

    @staticmethod
    def _printed_lines(block: Tag) -> str:
        """The block's text with a line where the page prints one (`<br>`), not where its source breaks,
        as `missing_text` reads it: the two must agree on what opens a line."""
        return "".join("\n" if isinstance(node, Tag) else re.sub(r"\s+", " ", node)
                       for node in block.descendants
                       if isinstance(node, NavigableString) or node.name == "br")

    @staticmethod
    def _rubrica_line(block_text: str) -> str:
        """A rubrica on one line, as the heading writes it. An amendment's «((» that opens on the commi
        after it (art. 580 c.p.p.) stays theirs, in its own paragraph."""
        line = " ".join(block_text.split())
        opens_on_commi = re.fullmatch(r"(.*\S) \(\(", line)
        return f"{opens_on_commi.group(1)}\n\n((" if opens_on_commi else line

    @staticmethod
    def _text_of(extracted: Union[str, Dict[str, Any]]) -> str:
        return extracted["testo"] if isinstance(extracted, dict) else extracted

    def _extract(
        self, atto: str, get_link_dict: bool = False, before_commi: bool = False
    ) -> Union[str, Dict[str, Any]]:
        try:
            soup: BeautifulSoup = self._article_tree(atto)
            corpo: Optional[Tag] = soup.find('div', class_=self.selectors.BODY_TESTO)
            if corpo is None:
                log.warning("Missing expected div.bodyTesto in document")
                raise ParsingError(
                    "Missing expected div.bodyTesto in Normattiva response",
                    html_snippet=atto
                )

            if corpo.find(class_=self.selectors.AKN_COMMA_DIV):
                # SCENARIO 1: Formattazione AKN Dettagliata
                return self._estrai_testo_akn_dettagliato(corpo, link=get_link_dict, before_commi=before_commi)
            elif corpo.find(class_=self.selectors.AKN_JUST_TEXT):
                # SCENARIO 2: Formattazione Semplice con `akn-just-text`
                return self._estrai_testo_akn_semplice(corpo, link=get_link_dict, before_commi=before_commi)
            elif corpo.find(class_=self.selectors.ATTACHMENT_TEXT):
                # SCENARIO 3: Allegato o Testo senza Formattazione AKN
                return self._estrai_testo_allegato(corpo, link=get_link_dict)
            else:
                # SCENARIO 4: Fallback - estrai tutto il testo visibile
                log.warning("Unknown HTML formatting structure, using fallback extraction")
                return self._estrai_testo_fallback(corpo, link=get_link_dict)
        except ParsingError:
            # Re-raise ParsingError as-is
            raise
        except Exception as e:
            log.error("Failed to extract text from HTML", **failure(e))
            raise ParsingError(f"Failed to extract text from HTML: {e}", html_snippet=atto)

    def extract_text_recursive(
        self, element: Tag, link: bool = False, link_dict: Optional[Dict[str, str]] = None
    ) -> Tuple[str, Dict[str, str]]:
        if link_dict is None:
            link_dict = {}
        text_parts = []

        for child in element.children:
            if isinstance(child, NavigableString):
                text_parts.append(str(child))
            elif isinstance(child, Tag):
                if child.name == 'br':
                    text_parts.append('\n')
                elif child.name == 'p':
                    inner_text, _ = self.extract_text_recursive(child, link=link, link_dict=link_dict)
                    text_parts.append(inner_text + '\n')
                elif child.name == 'li':
                    inner_text, _ = self.extract_text_recursive(child, link=link, link_dict=link_dict)
                    text_parts.append(' - ' + inner_text + '\n')
                elif child.name == 'a':
                    link_text = ''.join(child.stripped_strings)
                    link_url = child.get('href', '').strip()
                    if link:
                        link_dict[link_text] = link_url
                    inner_text, _ = self.extract_text_recursive(child, link=link, link_dict=link_dict)
                    text_parts.append(inner_text)
                else:
                    inner_text, _ = self.extract_text_recursive(child, link=link, link_dict=link_dict)
                    text_parts.append(inner_text)
        return ''.join(text_parts), link_dict

    def _estrai_testo_akn_dettagliato(
        self, corpo: Tag, link: bool = False, before_commi: bool = False
    ) -> Union[str, Dict[str, Any]]:
        try:
            link_dict: Dict[str, str] = {}

            # Estrazione del numero e del titolo dell'articolo
            article_number_tag = corpo.find('h2', class_=self.selectors.AKN_ARTICLE_NUMBER)
            article_title_tag = corpo.find('div', class_=self.selectors.AKN_ARTICLE_TITLE)
            article_number = article_number_tag.get_text(strip=True) if article_number_tag else "Articolo non trovato"
            article_title = self._heading_of(article_title_tag, before_commi)

            # Composizione del testo iniziale
            final_text = f"{article_number}\n{article_title}\n\n"

            # The block before the commi, where Normattiva puts a first comma an amendment rewrote
            # (art. 533 c.p.p.) or, with no heading of its own, the rubrica (art. 280 c.p.p.). Asked for
            # only when the text lacks words without it (`estrai_testo`).
            if before_commi:
                for block in self._blocks_before_the_commi(corpo):
                    block_text, _ = self.extract_text_recursive(block, link=link, link_dict=link_dict)
                    if article_title or opens_a_comma(self._printed_lines(block)):
                        # Two commi in one block stand apart as everywhere else (art. 307 c.p.p.).
                        final_text += _BEFORE_A_COMMA.sub('\n\n', block_text.strip()) + '\n\n'
                    else:
                        final_text = f"{article_number}\n{self._rubrica_line(block_text)}\n\n"

            # Estrazione dei commi
            commi = corpo.find_all('div', class_=self.selectors.AKN_COMMA_DIV)
            for comma_div in commi:
                comma_text, _ = self.extract_text_recursive(comma_div, link=link, link_dict=link_dict)
                final_text += comma_text.strip() + '\n\n'

            # Pulizia finale del testo
            final_text = re.sub(r'\n{3,}', '\n\n', final_text).strip()
            final_text = re.sub(r'[ \t]+', ' ', final_text)

            if link:
                return {"testo": final_text, "link": link_dict}
            return final_text
        except Exception as e:
            # Raise, never return a sentinel string. A returned "Error in ..."
            # is truthy, so it flows past get_document's emptiness guard and
            # is rendered to the reader as the text of the article, with HTTP
            # 200, and cached for 24h. Raising is what lets the AKN fallback
            # fire for the failure it was built for: a selector break here.
            log.error("Article extraction failed", extractor="_estrai_testo_akn_dettagliato", **failure(e))
            raise ParsingError(f"_estrai_testo_akn_dettagliato: {e}") from e

    def _estrai_testo_akn_semplice(
        self, corpo: Tag, link: bool = False, before_commi: bool = False
    ) -> Union[str, Dict[str, Any]]:
        try:
            link_dict: Dict[str, str] = {}

            # Estrazione del numero e del titolo dell'articolo
            article_number_tag = corpo.find('h2', class_=self.selectors.AKN_ARTICLE_NUMBER)
            article_title_tag = corpo.find('div', class_=self.selectors.AKN_ARTICLE_TITLE)
            article_number = article_number_tag.get_text(strip=True) if article_number_tag else ""
            article_title = self._heading_of(article_title_tag, before_commi)

            final_text = f"{article_number}\n{article_title}\n\n"

            # Estrazione del contenuto del testo semplice
            just_text = corpo.find('span', class_=self.selectors.AKN_JUST_TEXT)
            if just_text:
                content_text, _ = self.extract_text_recursive(just_text, link=link, link_dict=link_dict)
                final_text += content_text.strip()

            final_text = re.sub(r'\n{3,}', '\n\n', final_text).strip()
            final_text = re.sub(r'[ \t]+', ' ', final_text)

            if link:
                return {"testo": final_text, "link": link_dict}
            return final_text
        except Exception as e:
            # Raise, never return a sentinel string. A returned "Error in ..."
            # is truthy, so it flows past get_document's emptiness guard and
            # is rendered to the reader as the text of the article, with HTTP
            # 200, and cached for 24h. Raising is what lets the AKN fallback
            # fire for the failure it was built for: a selector break here.
            log.error("Article extraction failed", extractor="_estrai_testo_akn_semplice", **failure(e))
            raise ParsingError(f"_estrai_testo_akn_semplice: {e}") from e

    def _estrai_testo_allegato(self, corpo: Tag, link: bool = False) -> Union[str, Dict[str, Any]]:
        try:
            link_dict: Dict[str, str] = {}

            # Estrazione del contenuto dell'allegato
            attachment_text = corpo.find('span', class_=self.selectors.ATTACHMENT_TEXT)
            final_text = ""
            if attachment_text:
                content_text, _ = self.extract_text_recursive(attachment_text, link=link, link_dict=link_dict)
                final_text += content_text.strip()

            # A repealed article's notice normally sits INSIDE the attachment
            # span and is read with it (c.p. art. 544: "Art. 544. \n\n((ARTICOLO
            # ABROGATO ...))"). For c.p. art. 524 — and 523-526, 530, 539,
            # 541-543, 545-555 — Normattiva opens the span inside an <a> and
            # closes it after it; html.parser repairs that by closing the span
            # early, so the `div.ins-akn.art_abrogato-akn` lands in `corpo` as
            # a sibling of the span and the article came back as its label
            # alone ('Codice Penale-art. 524', HTTP 200). Read every ins-akn
            # block the span does not contain, in document order, appended the
            # way the in-span case already reads, so the text is never only
            # the act label. Blocks inside the span are untouched (gotcha 23:
            # that output is frozen); `art_aggiornamento-akn` has its own pass.
            for block in corpo.find_all('div', class_='ins-akn'):
                if 'art_aggiornamento-akn' in (block.get('class') or []):
                    continue
                if any(parent is attachment_text or 'ins-akn' in (parent.get('class') or [])
                       for parent in block.parents):
                    continue
                block_text, _ = self.extract_text_recursive(block, link=link, link_dict=link_dict)
                if block_text.strip():
                    log.info("ins-akn block found outside the attachment span, appended",
                             classes=block.get('class'))
                    final_text += '\n\n' + block_text.strip()

            # Estrazione degli aggiornamenti (se presenti)
            aggiornamenti = corpo.find_all('div', class_='art_aggiornamento-akn')
            for aggiornamento in aggiornamenti:
                agg_text, _ = self.extract_text_recursive(aggiornamento, link=link, link_dict=link_dict)
                final_text += '\n\n' + agg_text.strip()

            final_text = re.sub(r'\n{3,}', '\n\n', final_text).strip()
            final_text = re.sub(r'[ \t]+', ' ', final_text)

            if link:
                return {"testo": final_text, "link": link_dict}
            return final_text
        except Exception as e:
            # Raise, never return a sentinel string. A returned "Error in ..."
            # is truthy, so it flows past get_document's emptiness guard and
            # is rendered to the reader as the text of the article, with HTTP
            # 200, and cached for 24h. Raising is what lets the AKN fallback
            # fire for the failure it was built for: a selector break here.
            log.error("Article extraction failed", extractor="_estrai_testo_allegato", **failure(e))
            raise ParsingError(f"_estrai_testo_allegato: {e}") from e

    def _estrai_testo_fallback(self, corpo: Tag, link: bool = False) -> Union[str, Dict[str, Any]]:
        """
        Fallback extraction when no specific HTML pattern is recognized.
        Extracts all visible text from the body, useful for abrogated articles
        or articles with unusual structure.
        """
        try:
            link_dict: Dict[str, str] = {}

            # Extract all text content from corpo
            final_text, link_dict = self.extract_text_recursive(corpo, link=link, link_dict=link_dict)

            # Clean up the text
            final_text = re.sub(r'\n{3,}', '\n\n', final_text).strip()
            final_text = re.sub(r'[ \t]+', ' ', final_text)

            # If no text found, indicate the article may be empty/abrogated
            if not final_text.strip():
                final_text = "[Articolo senza contenuto o abrogato]"

            if link:
                return {"testo": final_text, "link": link_dict}
            return final_text
        except Exception as e:
            # Raise, never return a sentinel string. A returned "Error in ..."
            # is truthy, so it flows past get_document's emptiness guard and
            # is rendered to the reader as the text of the article, with HTTP
            # 200, and cached for 24h. Raising is what lets the AKN fallback
            # fire for the failure it was built for: a selector break here.
            log.error("Article extraction failed", extractor="_estrai_testo_fallback", **failure(e))
            raise ParsingError(f"_estrai_testo_fallback: {e}") from e

    def _article_tree(self, atto: str) -> BeautifulSoup:
        """The tree the text is read from: the page from the article's box on when that gives the same box
        (`normattiva_cut`), else the whole page. The cut only saves processor: its failure costs no text."""
        try:
            soup = article_soup(atto)
        except Exception as exc:  # noqa: BLE001 - the whole page, as before
            log.warning("Page could not be cut, parsed whole", **failure(exc))
            soup = None
        return self.parse_document(atto) if soup is None else soup

    def parse_document(self, atto: str) -> BeautifulSoup:
        return BeautifulSoup(atto, 'html.parser')
