"""One reference in, one outcome out (design 2026-12-12 §4).

- **Read on request, kept briefly, no archive** (the owner, G-531): a document read is kept 24
  hours, an absence 1 hour, an error never. `sweep_measure_caches` deletes what expired, since a
  copy holds a whole text with the names the authority published in it.
- **The source is always asked first** (the owner, G-891). One of the Garante's guidelines is also kept
  aside 30 days, in reserve: it is served only when the source refuses, is in pause or stays silent, never
  in place of asking, always as a copy and only to a caller that says it shows so (`resolve(reserve=True)`).
  What is asked of the site is the same with a reserve and without.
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
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta, timezone
from typing import Any

import structlog

from ...tools import cache_manager
from ...tools.cache_manager import get_cache_manager
from ...tools.exceptions import DocumentNotFoundError, NetworkError, SourceSuspendedError, refusal_in
from ...tools.failure_log import failure
from ..normattiva_validity import _today_in_rome
from . import consob as consob_site
from . import garante as garante_site
from .html_text import projection
from .model import CONSOB, GARANTE, Identity, Measure, Reference

log = structlog.get_logger()

FOUND_NS, ABSENT_NS, SEARCH_NS = "measures_found", "measures_absent", "measures_search"
MEASURE_NAMESPACES = (FOUND_NS, ABSENT_NS, SEARCH_NS)
#: how long a document read answers in the source's place
MEASURE_TTL = 24 * 3600
#: a source silent this long is answered for by the reserve, while its reading goes on
SILENCE = 8.0
#: a guideline by the portal's kind; only while that is not known (a document's own page does not say
#: it) by how its title begins
_GUIDELINE = re.compile(r"\s*linee\s+guida\b", re.IGNORECASE)
# Bump when the shape of what is kept changes, so copies made before are not served again.
# v2: a Garante document with no line of the measures' register no longer begins with the portal's links.
CACHE_VERSION = "v2"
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
    copia: str | None = None                     # rifiuto | silenzio: why the reserve answers for the source

    def to_dict(self) -> dict[str, Any]:
        if self.esito == "trovata":
            # beside the text, not in the copy: what a mark made on it is stored with (rule 23)
            return {"esito": "trovata", **self.provvedimento.to_dict(),
                    "proiezione_sha256": hashlib.sha256(projection(self.provvedimento.testo).encode("utf-8")).hexdigest(),
                    **({"copia": self.copia} if self.copia else {})}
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


def reserve_key(docweb: int) -> str:
    return f"{CACHE_VERSION}:reserve:{GARANTE}:{docweb}"


def kind_key(docweb: int) -> str:
    """The key the portal's kind of a document is remembered by, once a search said it."""
    return f"{CACHE_VERSION}:reserve:kind:{GARANTE}:{docweb}"


def reserve_pages_key(numero: str, year: int | str | None) -> str:
    """The key the pages known for a number are remembered by, for the reserve."""
    return ":".join((CACHE_VERSION, "reserve", "pages", GARANTE, numero, str(year or "-")))


def is_guideline(measure: Measure, kind: str | None = None) -> bool:
    """`kind`: the portal's, when a search said it before."""
    return measure.autorita == GARANTE and bool(_GUIDELINE.match(measure.tipologia or kind or measure.titolo or ""))


def _why_no_answer(exc: BaseException) -> str | None:
    """Why the reserve may answer for the source: `rifiuto` (a refusal, a pause, a check for a robot) or
    `silenzio` (no answer, a site that is down, or a page that is not the portal's). None for what is neither:
    a page of the portal the reader does not know, and a reading the owners suspended, which is not made up
    for with a copy."""
    if isinstance(exc, SourceSuspendedError) or not isinstance(exc, (NetworkError, garante_site.NotThePortal, asyncio.TimeoutError, OSError)):
        return None
    refused = refusal_in(exc) is not None or getattr(exc, "status_code", None) in (401, 403, 429)
    return "rifiuto" if refused else "silenzio"


def pages_key(numero: str, year: int | str | None) -> str:
    """The key the pages of the Garante already opened are remembered by: the number and the year of
    their own register line, whatever request opened them."""
    return ":".join((CACHE_VERSION, "pages", GARANTE, numero, str(year or "-")))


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
        #: the lookups a reserve may answer for, by what was asked: the same question is not put twice at once
        self._lookups: dict[str, asyncio.Task[Outcome]] = {}
        #: the documents being read at the source, and how many wait for each: read once, whoever asks
        self._reading: dict[int, tuple[asyncio.Task[Measure | None], list[None]]] = {}

    async def _source(self, fonte: str, timeout: float, call: Callable[[], Awaitable[Any]]) -> Any:
        try:
            return await asyncio.wait_for(call(), timeout)
        except _SOURCE_ERRORS as exc:
            # The class and the place only: a source's error carries the address it was sent.
            log.warning("Measure source failed", fonte=fonte, **failure(exc))
            raise SourceUnavailable(fonte) from exc

    async def resolve(self, ref: Reference, reserve: bool = False) -> Outcome:
        """`reserve`: the caller shows a copy as a copy, with its date. Any other is told that the source
        does not answer, as before there was a reserve."""
        if ref.autorita == GARANTE:
            if reserve and await self._reserve_for(ref) is not None:
                return await self._garante_or_reserve(ref)
            return await self._garante(ref)
        return await self._consob(ref)

    async def close(self) -> None:
        """Stop the lookups left behind by an answer from the reserve."""
        lookups = list(self._lookups.values())
        for lookup in lookups:
            lookup.cancel()
        await asyncio.gather(*lookups, return_exceptions=True)

    # --- the Garante ---------------------------------------------------------------------

    async def _garante_document(self, docweb: int, tipologia: str | None = None) -> Measure | None:
        """The document of a web document number, from the copy or the portal. A kind the search
        gave is added to it: a document's own page does not say its kind."""
        key = garante_document_key(docweb)
        cached = await self.found.get(key)
        if cached is not None:
            measure = Measure.from_dict(cached)
            renewed = bool(tipologia and not measure.tipologia)
            if renewed:
                measure.tipologia = tipologia
                # what is left of its day: a kind learnt later never puts off the next reading
                await self.found.set(key, measure.to_dict(), ttl=self._left(measure, MEASURE_TTL))
                await self._keep_in_reserve(measure, tipologia)
            await self._remember_page(measure, renewed)
            return measure
        if await self.absent.get(key) is not None:
            return None
        measure = await self._read_once(docweb)
        if measure is None:
            await self.absent.set(key, True)
            return None
        if tipologia and not measure.tipologia:
            measure.tipologia = tipologia
            await self.found.set(key, measure.to_dict(), ttl=self._left(measure, MEASURE_TTL))
            await self._keep_in_reserve(measure, tipologia)
        await self._remember_page(measure, True)
        return measure

    async def _remember_page(self, measure: Measure, renewed: bool) -> None:
        """A page opened by its web document answers for its number too, even one the portal's search
        does not list. Written again whenever the page's copy is (`renewed`), so it never ends before
        the copy; a page served from its copy puts back an entry that was lost."""
        identita = measure.identita
        if identita is None or identita.numero is None:
            return
        key = pages_key(identita.numero, identita.data[:4])
        pages = (await self.found.get(key) or {}).get("docweb", [])
        if renewed or measure.docweb not in pages:
            await self.found.set(key, {"docweb": list(dict.fromkeys([*pages, measure.docweb]))})

    # --- the reserve ---------------------------------------------------------------------

    def _read_at(self) -> str:
        return self.now().isoformat(timespec="seconds")

    def _left(self, measure: Measure, lifetime: int) -> int:
        """The seconds left of a lifetime counted from when the source was read, never from a later
        writing; one at least. A copy of the version before does not say when: the whole of it."""
        if measure.letto_il is None:
            return lifetime
        return max(1, int(lifetime - (self.now() - datetime.fromisoformat(measure.letto_il)).total_seconds()))

    async def _read_once(self, docweb: int) -> Measure | None:
        """A document read at the source, one request for all who want it at the same moment. It stops when
        none of them waits any more, as a reading of one's own would."""
        reading, waiting = self._reading.get(docweb) or (None, [])
        if reading is None:
            reading = asyncio.create_task(self._read_document(docweb))
            # looked at as soon as it ends: asyncio logs, with the address, a failure nobody looked at
            reading.add_done_callback(lambda done: done.cancelled() or done.exception())
            self._reading[docweb] = (reading, waiting)
        waiting.append(None)
        try:
            await asyncio.wait({reading})  # not `shield`: it logs a failure nobody waits for, with the address asked
            measure = reading.result()
        finally:
            waiting.pop()
            if reading.done() or not waiting:
                reading.cancel()
                if (self._reading.get(docweb) or (None,))[0] is reading:
                    del self._reading[docweb]
        return replace(measure) if measure is not None else None  # each caller adds the kind it knows

    async def _read_document(self, docweb: int) -> Measure | None:
        """The document as the source has it now. One taken away takes its copy in reserve with it, and so does
        one the portal shows without its text. A page that is not the portal's says nothing of the document:
        a check for a robot of another shape never deletes a copy."""
        try:
            measure = await self.garante.document(docweb)
        except (NetworkError, garante_site.PageEmptied) as exc:
            if isinstance(exc, garante_site.PageEmptied) or exc.status_code in (410, 451):
                await self.found.delete(reserve_key(docweb))
            raise
        if measure is None:
            await self.found.delete(reserve_key(docweb))
            return None
        measure.letto_il = self._read_at()
        # kept here too: whoever asked may have gone
        await self.found.set(garante_document_key(docweb), measure.to_dict())
        await self._keep_in_reserve(measure)
        return measure

    async def _keep_in_reserve(self, measure: Measure, kind: str | None = None) -> None:
        """Keep a guideline aside, in place of its earlier copy; a document that is none has none. `kind`: the
        portal's, just learnt from a search. It is remembered: the document's page does not say it."""
        lifetime = cache_manager.GUIDELINES_TTL
        if lifetime <= MEASURE_TTL:
            return  # the desktop app: no copy on a user's computer outlives its day
        kind = kind or await self.found.get(kind_key(measure.docweb))
        if kind:
            await self.found.set(kind_key(measure.docweb), kind, ttl=lifetime)
        identita = measure.identita
        if identita is not None and identita.numero is not None:
            # every page of the number, guideline or not: the reserve answers for a number only when it holds them all
            pages = reserve_pages_key(identita.numero, identita.data[:4])
            known = (await self.found.get(pages) or {}).get("docweb", [])
            await self.found.set(pages, {"docweb": list(dict.fromkeys([*known, measure.docweb]))}, ttl=lifetime)
        if is_guideline(measure, kind) and measure.letto_il is not None:
            await self.found.set(reserve_key(measure.docweb), measure.to_dict(), ttl=self._left(measure, lifetime))
        else:
            await self.found.delete(reserve_key(measure.docweb))

    async def _drop_unlisted(self, ref: Reference, matching: dict[int, Measure], since: datetime) -> None:
        """The portal showed its whole list for a number: a copy in reserve of a page that is not in it, nor
        opened within the day, may be of one taken away. The number's pages are now those found. `since`: when
        the search began; a page read after it is there, whatever the list says."""
        key = reserve_pages_key(ref.numero, ref.year())
        pages = (await self.found.get(key) or {}).get("docweb", [])
        gone = [docweb for docweb in pages if docweb not in matching and await self._may_be_gone(docweb, ref, since)]
        for docweb in gone:
            await self.found.delete(reserve_key(docweb))
        if gone:
            await self.found.set(key, {"docweb": [docweb for docweb in pages if docweb not in gone]},
                                 ttl=cache_manager.GUIDELINES_TTL)

    async def _may_be_gone(self, docweb: int, ref: Reference, since: datetime) -> bool:
        """Not when its copy bears another day than the one asked for, or was read since the search began."""
        kept = await self.found.get(reserve_key(docweb))
        if kept is None:
            return True
        copy = Measure.from_dict(kept)
        return _matches(copy.identita, ref) and datetime.fromisoformat(copy.letto_il) < since

    async def _reserve_for(self, ref: Reference) -> Measure | None:
        """The one copy in reserve that is what is asked for. A page the request names answers alone: when it
        has no copy, that of another page with its number is not what the reader asked for. A number answers
        only when it has one page and that is in reserve: of two, the source would ask the reader which."""
        if ref.docweb:
            pages = [ref.docweb]
        else:
            pages = (await self.found.get(reserve_pages_key(ref.numero, ref.year())) or {}).get("docweb", [])
        if len(pages) != 1 or (kept := await self.found.get(reserve_key(pages[0]))) is None:
            return None
        copy = Measure.from_dict(kept)
        return copy if not ref.numbered or _matches(copy.identita, ref) else None

    async def _garante_or_reserve(self, ref: Reference) -> Outcome:
        """The source's answer, asked for as ever; the reserve's when the source refuses or fails, or after
        `SILENCE`. The lookup then goes on by itself, for whoever opens the document next: the same
        question put again meanwhile waits for it and starts none."""
        asked = f"{reference_key(ref)}:{ref.docweb or '-'}"
        lookup = self._lookups.get(asked)
        if lookup is None:
            lookup = self._lookups[asked] = asyncio.create_task(self._garante(ref))
            lookup.add_done_callback(lambda done: self._lookup_over(done, asked))
        await asyncio.wait({lookup}, timeout=SILENCE)
        why = "silenzio"
        if lookup.done():
            if lookup.cancelled():
                raise SourceUnavailable(GARANTE)
            exc = lookup.exception()
            if exc is None:
                return lookup.result()
            why = _why_no_answer(exc.__cause__ or exc) if isinstance(exc, SourceUnavailable) else None
        # looked for again: since the question was put, the copy may have been corrected, or removed
        copy = await self._reserve_for(ref) if why else None
        if copy is None:
            await asyncio.wait({lookup})  # as without a reserve: its error, or its answer when it comes
            return lookup.result()
        log.info("Measure served from the reserve", fonte=GARANTE, reason=why)
        return Outcome("trovata", copy, copia=why)

    def _lookup_over(self, lookup: asyncio.Task, asked: str) -> None:
        if self._lookups.get(asked) is lookup:
            del self._lookups[asked]
        if not lookup.cancelled():
            lookup.exception()  # said by `_source` already: nobody may be waiting for it any more

    async def forget_document(self, docweb: int) -> bool:
        """Delete the kept copies of a Garante document; whether there was one. Raises `CacheNotWritten`
        when the cache does not answer or a copy is still there: never «removed» on trust. The next
        reader is served the page as the portal shows it then."""
        probe = f"{CACHE_VERSION}:probe"
        try:
            await self.found.set(probe, True, ttl=60)
            answers = await self.found.get(probe) is not None
        except OSError as exc:
            raise CacheNotWritten from exc
        if not answers:
            raise CacheNotWritten
        had = False
        for key in (garante_document_key(docweb), reserve_key(docweb)):
            had = await self.found.get(key) is not None or had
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

        began = self.now().replace(microsecond=0)  # as `letto_il` is kept
        matching, whole = await self._source(GARANTE, GARANTE_TIMEOUT, lookup)
        if searched and whole:
            await self._drop_unlisted(ref, {measure.docweb: measure for measure in matching}, began)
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


async def close_measure_resolver() -> None:
    if _resolver is not None:
        await _resolver.close()
