"""One reference in, one outcome out (design 2026-12-12 §4).

- **Read on request, kept briefly, no archive** (the owner, G-531): a document read is kept 24
  hours, one of the Garante's guidelines 30 days (the owner, G-886: they are few and seldom
  change), an absence 1 hour, an error never. `sweep_measure_caches` deletes what expired, since a
  copy holds a whole text with the names the authority published in it.
- **A source that cannot be reached is never «not found»**: a refusal, a timeout or a page the
  reader does not know raises `SourceUnavailable`.
- **A numbered measure is confirmed at the source.** The Garante's: the documents of that year
  whose text holds that number's register line, then the page whose own line says that number
  and that day (or year). CONSOB's: the Bollettino's results for the number as a word, of which
  the one whose title names that kind and number, then the page at the address that result
  gave. None is `non_trovata`, two are `ambigua`.
- **The Bollettino bounds the day a document was published, not the act's** (measured on 12
  December 2026: a communication of 4 July published on the 7th is listed under the 7th). A
  lookup asks from the act's day, or its year's first, to a year later: an act is never
  published before it is adopted. A list longer than `MAX_LIST_PAGES` pages that names no such
  measure is `non_verificabile`, never «it does not exist».
- **The same measure has the same identity however it was reached**: the Garante's is read from
  its page, CONSOB's from the Bollettino's list, which a lookup always goes through.
"""
from __future__ import annotations

import asyncio
import hashlib
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any

import structlog

from ...tools import cache_manager
from ...tools.cache_manager import get_cache_manager
from ...tools.exceptions import DocumentNotFoundError, NetworkError
from ...tools.failure_log import failure
from ..normattiva_validity import _today_in_rome
from . import consob as consob_site
from . import garante as garante_site
from .html_text import projection
from .model import CONSOB, GARANTE, Identity, Measure, Reference

log = structlog.get_logger()

FOUND_NS, ABSENT_NS, SEARCH_NS = "measures_found", "measures_absent", "measures_search"
MEASURE_NAMESPACES = (FOUND_NS, ABSENT_NS, SEARCH_NS)
#: how long a copy lasts; a guideline of the Garante's, `cache_manager.GUIDELINES_TTL`
MEASURE_TTL = 24 * 3600
#: a guideline by the portal's kind; only while that is not known (a document's own page does not say
#: it) by how its title begins
_GUIDELINE = re.compile(r"\s*linee\s+guida\b", re.IGNORECASE)
# Bump when the shape of what is kept changes, so copies made before are not served again.
CACHE_VERSION = "v1"
#: a lookup is a search and the pages of its candidates, each behind the site's gate
GARANTE_TIMEOUT = 60.0
CONSOB_TIMEOUT = 60.0
#: the pages a Garante lookup opens at most: a register number bounded to its year names one
MAX_CANDIDATES = 4
#: the pages of the Bollettino's list a lookup reads at most (50 results each)
MAX_LIST_PAGES = 3
#: «does not exist» is said only where the source is known to be whole. The Garante enters a
#: measure in its register from the end of 2011 (the older documents carry no register line); the
#: Bollettino's depth was not measured (the issuers' regulation, delibera n. 11971 of 1999, is not
#: in it), so only the years seen are claimed. An act of an earlier year, or of no year the
#: request names, that the source does not show is `non_verificabile`, never `inesistente`.
GARANTE_REGISTER_FROM = 2012
BOLLETTINO_SEEN_FROM = 2020
_SOURCE_ERRORS = (NetworkError, DocumentNotFoundError, asyncio.TimeoutError, ValueError, OSError)


class CacheNotWritten(Exception):
    """The cache does not answer, or keeps what it was told to delete."""


class SourceUnavailable(Exception):
    def __init__(self, fonte: str):
        super().__init__(f"{fonte} non raggiungibile")
        self.fonte = fonte


@dataclass
class Outcome:
    esito: str                                   # trovata | ambigua | non_trovata
    provvedimento: Measure | None = None
    candidati: list[dict[str, Any]] = field(default_factory=list)
    motivo: str | None = None                    # inesistente | non_disponibile | non_verificabile

    def to_dict(self) -> dict[str, Any]:
        if self.esito == "trovata":
            # beside the text, not in the copy: what a mark made on it is stored with (rule 23)
            return {"esito": "trovata", **self.provvedimento.to_dict(),
                    "proiezione_sha256": hashlib.sha256(projection(self.provvedimento.testo).encode("utf-8")).hexdigest()}
        if self.esito == "ambigua":
            return {"esito": "ambigua", "candidati": self.candidati}
        return {"esito": "non_trovata", "motivo": self.motivo}


def _matches(identita: Identity | None, ref: Reference) -> bool:
    if identita is None or identita.numero != ref.numero or identita.tipo != ref.tipo:
        return False
    if ref.data:
        return identita.data == ref.data
    return ref.anno is None or identita.data[:4] == str(ref.anno)


def _candidate(measure: Measure) -> dict[str, Any]:
    return {"identita": measure.identita.to_dict() if measure.identita else None,
            "attributi": measure.attributes()}


def _year_bounds(ref: Reference) -> tuple[str, str]:
    """The year of a Garante reference: its portal bounds the document's own date, and the year is
    as narrow as the register needs (a number is one measure a year)."""
    year = ref.year()
    return f"{year}-01-01", f"{year}-12-31"


def _publication_bounds(ref: Reference, today: date) -> tuple[str | None, str | None]:
    """The days of publication a CONSOB reference may fall in: from the act's day, or its year's
    first, to a year later; unbounded when the reference names neither."""
    if ref.data:
        start = date.fromisoformat(ref.data)
        end = start + timedelta(days=366)
    elif ref.anno:
        start, end = date(ref.anno, 1, 1), date(ref.anno + 1, 12, 31)
    else:
        return None, None
    return start.isoformat(), end.isoformat() if end <= today else None


def reference_key(ref: Reference) -> str:
    """The key a numbered reference is remembered by: what was asked, not what was found."""
    return ":".join((CACHE_VERSION, "ref", ref.autorita, ref.tipo or "-", ref.numero or "-",
                     ref.data or (str(ref.anno) if ref.anno else "-")))


def garante_document_key(docweb: int) -> str:
    return f"{CACHE_VERSION}:doc:{GARANTE}:{docweb}"


def pages_key(numero: str, year: int | str | None) -> str:
    """The key the pages of the Garante already opened are remembered by: the number and the year of
    their own register line, whatever request opened them."""
    return ":".join((CACHE_VERSION, "pages", GARANTE, numero, str(year or "-")))


def is_guideline(measure: Measure) -> bool:
    return measure.autorita == GARANTE and bool(_GUIDELINE.match(measure.tipologia or measure.titolo or ""))


def identity_key(identita: Identity) -> str:
    return reference_key(Reference(identita.autorita, numero=identita.numero, data=identita.data,
                                   tipo=identita.tipo))


class MeasureResolver:
    def __init__(self, garante=None, consob=None, cache=None,
                 today: Callable[[], date] = _today_in_rome,
                 now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> None:
        self.garante = garante if garante is not None else garante_site.GaranteReader()
        self.consob = consob if consob is not None else consob_site.ConsobReader()
        self.today, self.now = today, now
        manager = cache or get_cache_manager()
        self.found = manager.get_persistent(FOUND_NS)
        self.absent = manager.get_persistent(ABSENT_NS)

    async def _source(self, fonte: str, timeout: float, call: Callable[[], Awaitable[Any]]) -> Any:
        try:
            return await asyncio.wait_for(call(), timeout)
        except _SOURCE_ERRORS as exc:
            # The class and the place only: a source's error carries the address it was sent.
            log.warning("Measure source failed", fonte=fonte, **failure(exc))
            raise SourceUnavailable(fonte) from exc

    async def resolve(self, ref: Reference) -> Outcome:
        if ref.autorita == GARANTE:
            return await self._garante(ref)
        return await self._consob(ref)

    # --- the Garante ---------------------------------------------------------------------

    async def _garante_document(self, docweb: int, tipologia: str | None = None) -> Measure | None:
        """The document of a web document number, from the copy or the portal. A kind the search
        gave is added to it: a document's own page does not say its kind."""
        key = garante_document_key(docweb)
        cached = await self.found.get(key)
        if cached is not None:
            measure = Measure.from_dict(cached)
            learnt = bool(tipologia and not measure.tipologia)
            measure.tipologia = measure.tipologia or tipologia
            left = self._left(measure)
            if left is None or left > 0:  # else the kind just learnt gives it a shorter life, already over
                if learnt and left is not None:
                    await self.found.set(key, measure.to_dict(), ttl=left)
                await self._remember_page(measure)
                return measure
        elif await self.absent.get(key) is not None:
            return None
        measure = await self.garante.document(docweb)
        if measure is None:
            if cached is not None:
                await self.found.delete(key)  # its life was over
            await self.absent.set(key, True)
            return None
        measure.letto_il = self._read_at()
        measure.tipologia = measure.tipologia or tipologia
        await self.found.set(key, measure.to_dict(), ttl=self._left(measure))
        await self._remember_page(measure)
        return measure

    def _read_at(self) -> str:
        return self.now().isoformat(timespec="seconds")

    def _left(self, measure: Measure) -> int | None:
        """The seconds a copy still lasts, counted from when its source was read and never from a later
        writing; None for a copy made before that moment was kept with it."""
        if measure.letto_il is None:
            return None
        lifetime = cache_manager.GUIDELINES_TTL if is_guideline(measure) else MEASURE_TTL
        return int(lifetime - (self.now() - datetime.fromisoformat(measure.letto_il)).total_seconds())

    async def _remember_page(self, measure: Measure) -> None:
        """A page opened by its web document answers for its number too, even one the portal's search
        does not list. The memory never ends before the last of its pages' copies (`fino`)."""
        identita = measure.identita
        if identita is None or identita.numero is None:
            return
        key, now = pages_key(identita.numero, identita.data[:4]), self.now().timestamp()
        kept = await self.found.get(key) or {}
        pages = kept.get("docweb", [])
        left = self._left(measure)
        until = now + (MEASURE_TTL if left is None else left)
        known_until = kept.get("fino", 0)
        if measure.docweb not in pages or until > known_until + 1:
            fino = max(until, known_until)
            await self.found.set(key, {"docweb": list(dict.fromkeys([*pages, measure.docweb])), "fino": fino},
                                 ttl=max(1, int(fino - now)))

    async def forget_document(self, docweb: int) -> bool:
        """Delete the kept copy of a Garante document; whether there was one. Raises `CacheNotWritten`
        when the cache does not answer or the copy is still there: never «removed» on trust. The next
        reader is served the page as the portal shows it then."""
        key, probe = garante_document_key(docweb), f"{CACHE_VERSION}:probe"
        try:
            await self.found.set(probe, True, ttl=60)
            answers = await self.found.get(probe) is not None
        except OSError as exc:
            raise CacheNotWritten from exc
        if not answers:
            raise CacheNotWritten
        had = await self.found.get(key) is not None
        await self.found.delete(key)
        if await self.found.get(key) is not None:
            raise CacheNotWritten
        return had

    async def _garante(self, ref: Reference) -> Outcome:
        if not ref.numbered:
            measure = await self._source(GARANTE, GARANTE_TIMEOUT, lambda: self._garante_document(ref.docweb))
            if measure is None:
                return Outcome("non_trovata", motivo="non_disponibile")
            return Outcome("trovata", measure)
        key = reference_key(ref)
        known = await self.found.get(key)
        # the search found none a little while ago
        absent = not known and await self.absent.get(key) is not None
        opened = (await self.found.get(pages_key(ref.numero, ref.year())) or {}).get("docweb", [])
        if absent and not opened and not ref.docweb:
            return Outcome("non_trovata", motivo="inesistente")
        searched = False

        async def lookup() -> tuple[list[Measure], bool]:
            """The pages that are the measure, and whether every candidate was read."""
            nonlocal searched
            # The page the request names is read first and alone: two pages may bear one register line,
            # and the reader asked for this one.
            if ref.docweb:
                measure = await self._garante_document(ref.docweb)
                if measure is not None and _matches(measure.identita, ref):
                    return [measure], True
            # then the pages of that number already opened, and the one the search found before
            matching: dict[int, Measure] = {}
            for docweb in dict.fromkeys([*([known["docweb"]] if known else []), *opened]):
                measure = await self._garante_document(docweb)
                if measure is not None and _matches(measure.identita, ref):
                    matching[docweb] = measure
            if absent or (known and matching):
                return list(matching.values()), True  # the portal was asked a little while ago
            searched = True
            dal, al = _year_bounds(ref)
            page = await self.garante.candidates(ref.numero, dal, al)
            # the documents the portal dates to the day asked for are opened first
            cards = sorted(page.risultati, key=lambda card: card.data != ref.data)
            for card in cards[:MAX_CANDIDATES]:
                measure = await self._garante_document(card.docweb, card.tipologia)
                if measure is not None and _matches(measure.identita, ref):
                    matching[card.docweb] = measure
            return list(matching.values()), len(cards) <= MAX_CANDIDATES and page.totale <= len(cards)

        matching, whole = await self._source(GARANTE, GARANTE_TIMEOUT, lookup)
        if not matching and not whole:
            # more documents hold that line than were opened: the source did not say
            return Outcome("non_trovata", motivo="non_verificabile")
        if not matching:
            if (ref.year() or 0) < GARANTE_REGISTER_FROM:
                return Outcome("non_trovata", motivo="non_verificabile")
            if searched:  # an absence already remembered is not renewed: the portal is asked again after its hour
                await self.absent.set(key, True)
            return Outcome("non_trovata", motivo="inesistente")
        if len(matching) > 1:
            return Outcome("ambigua", candidati=[_candidate(m) for m in matching])
        if searched:
            # only what the portal was asked for: a page the request named says nothing of the others
            await self.found.set(key, {"docweb": matching[0].docweb})
        return Outcome("trovata", matching[0])

    # --- CONSOB --------------------------------------------------------------------------

    async def _consob_page(self, slug: str, listed: consob_site.Result | None = None) -> Measure | None:
        """The document of a Bollettino page, from the copy or the site. What the list said of it
        (its identity, its title, its dates) is added: the page alone does not say them."""
        key = f"{CACHE_VERSION}:doc:{CONSOB}:{slug}"
        cached = await self.found.get(key)
        measure = Measure.from_dict(cached) if cached is not None else None
        if measure is None:
            if await self.absent.get(key) is not None:
                return None
            measure = await self.consob.page(slug)
            if measure is None:
                await self.absent.set(key, True)
                return None
            measure.letto_il = self._read_at()
        elif listed is None or measure.identita is not None:
            return measure
        if listed is not None:
            measure.identita = listed.identita
            measure.titolo = listed.titolo or measure.titolo
            measure.data = listed.data
            measure.data_pubblicazione = listed.data_pubblicazione
        await self.found.set(key, measure.to_dict())
        return measure

    async def remember_listed(self, results: list[consob_site.Result]) -> None:
        """What a search listed, so that opening one of its measures costs the page alone. A kind,
        number and day the list gives to two pages is not remembered: a lookup must say `ambigua`."""
        # a numbered measure only: a document with no number is opened by its page, which needs no lookup
        named = [result for result in results
                 if result.identita is not None and result.identita.numero is not None and result.pagina]
        keys = [result.identita.key() for result in named]
        for result in named:
            if keys.count(result.identita.key()) == 1:
                await self.found.set(identity_key(result.identita), {"listed": _listed(result)})

    async def _consob(self, ref: Reference) -> Outcome:
        if not ref.numbered:
            measure = await self._source(CONSOB, CONSOB_TIMEOUT, lambda: self._consob_page(ref.pagina))
            if measure is None:
                return Outcome("non_trovata", motivo="non_disponibile")
            return Outcome("trovata", measure)
        key = reference_key(ref)
        known = await self.found.get(key)
        if not known and await self.absent.get(key) is not None:
            return Outcome("non_trovata", motivo="inesistente")

        async def lookup() -> tuple[list[consob_site.Result], bool]:
            """The results that are the measure, and whether the whole list was read."""
            if known and _matches(_unlisted(known["listed"]).identita, ref):
                return [_unlisted(known["listed"])], True
            dal, al = _publication_bounds(ref, self.today())
            matching: list[consob_site.Result] = []
            read = 0
            for pagina in range(1, MAX_LIST_PAGES + 1):
                page = await self.consob.search(ref.numero, consob_site.LIST_OF[ref.tipo], dal, al, pagina)
                # one line per document: a list that moves between two pages shows one twice
                matching += [r for r in page.risultati if r.pagina and _matches(r.identita, ref)
                             and r.pagina not in {m.pagina for m in matching}]
                read += consob_site.RESULTS_PER_PAGE
                # a list that does not state its total is whole only when its page is not full
                last = (read >= page.totale if page.totale is not None
                        else len(page.risultati) < consob_site.RESULTS_PER_PAGE)
                if not page.risultati or last:
                    return matching, True
            return matching, False

        listed, whole = await self._source(CONSOB, CONSOB_TIMEOUT * MAX_LIST_PAGES, lookup)
        if not listed and not whole:
            return Outcome("non_trovata", motivo="non_verificabile")
        if not listed:
            if (ref.year() or 0) < BOLLETTINO_SEEN_FROM:
                return Outcome("non_trovata", motivo="non_verificabile")
            await self.absent.set(key, True)
            return Outcome("non_trovata", motivo="inesistente")
        if len(listed) > 1:
            return Outcome("ambigua", candidati=[
                {"identita": r.identita.to_dict(),
                 "attributi": {k: v for k, v in r.to_dict().items() if k not in ("identita", "url")}}
                for r in listed])
        measure = await self._source(CONSOB, CONSOB_TIMEOUT, lambda: self._consob_page(listed[0].pagina, listed[0]))
        if measure is None:
            return Outcome("non_trovata", motivo="non_disponibile")
        remembered = {"listed": _listed(listed[0])}
        await self.found.set(key, remembered)
        await self.found.set(identity_key(listed[0].identita), remembered)
        return Outcome("trovata", measure)


def _listed(result: consob_site.Result) -> dict[str, Any]:
    return {"titolo": result.titolo, "pagina": result.pagina, "url": result.url, "data": result.data,
            "data_pubblicazione": result.data_pubblicazione, "identita": result.identita.to_dict()}


def _unlisted(data: dict[str, Any]) -> consob_site.Result:
    return consob_site.Result(data["titolo"], data["pagina"], data.get("url"), data.get("data"),
                              data.get("data_pubblicazione"), Identity.from_dict(data["identita"]))


async def sweep_measure_caches(manager=None) -> int:
    """Delete the expired entries of the measures' caches and return how many went: the filesystem
    cache deletes an expired entry only when its key is read again, and these copies hold whole
    texts. The app runs it with the decisions' sweep."""
    manager = manager or get_cache_manager()
    removed = 0
    for namespace in MEASURE_NAMESPACES:
        sweep = getattr(manager.get_persistent(namespace), "sweep_expired", None)
        if sweep is not None:
            removed += await asyncio.to_thread(sweep)
    log.info("Measure caches swept", removed=removed)
    return removed


_resolver: MeasureResolver | None = None


def get_measure_resolver() -> MeasureResolver:
    global _resolver
    if _resolver is None:
        _resolver = MeasureResolver()
    return _resolver
