"""What citex reads and when: only texts this service has served (G-623), one at a time, once.

A text is registered as it is served: its SHA-256 goes beside it in the answer, the text stays
in this process. What is registered depends on the surfaces that are on (`CITEX_SURFACES`): the
notes of an article, the whole text of a Normattiva article, each block of a decision. The browser then asks for the spans by fingerprint, and that request starts the
reading. Nothing is read for a caller that never asks (MERL-T, the archive, an export). What
citex answered is kept on disk per engine and text; the answer for a reader is computed from it
each time, since it depends on the act being read. A text longer than one reading (`CITEX_MAX_CHARS`)
is read in windows, one after the other, and the spans are joined as if it had been read whole.

A text a user wrote (a gloss, a discussion message: the surface `community`) is not served by this
service: the web's server sends it when it is saved (`register_community`), and takes it back when it is
edited or deleted (`forget_community`). It is public, so its reading is kept with the text beside the spans,
under a key that holds no engine id: one deletion is enough, and a restart answers from the stored text.

Every failure is an item status the web answers with its own parser, never an error.
"""
from __future__ import annotations

import asyncio
import hashlib
import time
from bisect import bisect_left
from collections import OrderedDict
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

import structlog

from ...tools import config
from ...tools.cache_manager import get_cache_manager
from ...tools.failure_log import failure
from .client import CitexBusy, CitexClient, CitexTooLong, CitexUnavailable
from .spans import Offsets, contract_spans, keep_readable, notes_start

log = structlog.get_logger()

CACHE = "citex"
CONTRACT = "citations/1"
MAX_ITEMS = 50
# The texts kept to be read: what one process serves in a while, under a ceiling of memory.
SERVED_MAX_CHARS = 20_000_000
# The readings wanted at once; past it the web keeps its own links and nothing is lost.
MAX_WAITING = 50
# How long a request waits for its readings before it says `pending`: one or two windows.
PATIENCE = 2.0
RETRY_AFTER_MS = 1500
# After a failure citex is left alone this long: a reader never waits on a model that is down.
COOLDOWN = 30.0
ENGINE_TTL = 60.0
# Characters two consecutive windows share, so that the antecedent of «ivi», «cit.» or `same_act` is read
# beside the reference that needs it (the window starts at the beginning of the line that holds the edge).
WINDOW_OVERLAP = 2000
# The surface of the texts users write; kept apart from the served ones in memory and on disk.
COMMUNITY = "community"
# What was forgotten is remembered as forgotten for a while, so that a read of the cache already under way when the
# text left cannot bring it back: bounded in number and in time (the race lasts seconds).
FORGOTTEN_MAX = 10_000
FORGOTTEN_TTL = 3600.0
# The nightly comparison with the glosses that still exist (`keep_community`) leaves alone what is younger than this:
# the server computed its list a moment before, and a text written since is not in it.
KEEP_GRACE = 3600.0


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def windows(text: str, size: Optional[int] = None, overlap: Optional[int] = None) -> list[tuple[int, int]]:
    """`(start, end)` of the consecutive windows a text is read in, in code points.

    A text that fits in `size` (`CITEX_MAX_CHARS`) is one window. A longer one is cut after the last `\\n`
    before `start + size` (the break stays in the window), or exactly at `start + size` when the stretch has
    none (a hard cut). The next window begins at the first line that starts at or after `end - overlap`, or
    at `end - overlap` itself, in the middle of a line, when no line starts between there and the end of the
    window (a paragraph longer than the overlap): so two windows share at most `overlap` characters, and
    never a whole long paragraph. A window always begins after the one before began and no later than where
    it ended, so no stretch is left unread; and when the window that would follow could only end where this
    one ended (a short stretch before a long line), it begins where this one ended, with no overlap."""
    size = size or config.CITEX_MAX_CHARS
    overlap = WINDOW_OVERLAP if overlap is None else overlap

    def end_of(start: int) -> int:
        limit = start + size
        if limit >= len(text):
            return len(text)
        cut = text.rfind("\n", start + 1, limit)
        return cut + 1 if cut >= 0 else limit

    out, start = [], 0
    while True:
        end = end_of(start)
        out.append((start, end))
        if end >= len(text):
            return out
        edge = max(end - overlap, start + 1)
        if text[edge - 1] == "\n":
            start = edge
        else:
            line = text.find("\n", edge, end - 1)
            start = line + 1 if line >= 0 else edge
        if end_of(start) <= end:  # it would only read again what this window read: no overlap here
            start = end


def _moved(span: dict, by: int, window: int) -> dict:
    """A span of a window, in the whole region's code points. What it carries that counts positions
    (`citation`, `deduced.from`) moves with it; the UTF-16 positions of the window are of no use after.
    Its `group` is the window's own (every window numbers its groups from `g1`): past the first window it
    is written `w<window>:<group>`, so two windows never share a group."""
    def shift(place):
        if not (isinstance(place, dict) and type(place.get("start")) is int and type(place.get("end")) is int):
            return place
        return {**{k: v for k, v in place.items() if k not in ("start_utf16", "end_utf16")},
                "start": place["start"] + by, "end": place["end"] + by}

    out = {**{k: v for k, v in span.items() if k not in ("start_utf16", "end_utf16")},
           "start": span["start"] + by, "end": span["end"] + by}
    if window and span.get("group"):
        out["group"] = f"w{window}:{span['group']}"
    if "citation" in out:
        out["citation"] = shift(out["citation"])
    if isinstance(out.get("deduced"), dict) and "from" in out["deduced"]:
        out["deduced"] = {**out["deduced"], "from": shift(out["deduced"]["from"])}
    return out


def join_windows(readings: list[tuple[int, list, Optional[int]]]) -> list:
    """The spans of the windows as one answer: `(window start, its raw spans, hard cut)` in order → raw
    spans of the whole region. `hard cut` is where the window was cut in the middle of a line, relative
    to its start, or None: a span that ends exactly there may be the head of a longer one («art. 12» of
    «art. 123»), so it is left to the next window, which overlaps. Where two windows find the same words,
    or words that overlap, the first window's span stays: citex's primary spans of one window never
    overlap, so the ones already taken are in order and none over another. What is not a primary span
    with a position is passed on as it is, for `keep_readable` to count."""
    taken: list[dict] = []
    out: list = []
    for window, (by, found, hard_cut) in enumerate(readings):
        fresh = []
        starts = [span["start"] for span in taken]
        for span in found:
            if not isinstance(span, dict):
                out.append(span)  # `keep_readable` counts it
                continue
            if span.get("primary") is not True:
                continue  # a second reading of words another span covers
            if type(span.get("start")) is not int or type(span.get("end")) is not int:
                out.append(span)  # `keep_readable` counts it
                continue
            if hard_cut is not None and span["end"] == hard_cut:
                continue  # may be cut short: the next window reads it whole
            span = _moved(span, by, window)
            before = bisect_left(starts, span["end"]) - 1
            if before >= 0 and taken[before]["end"] > span["start"]:
                continue
            fresh.append(span)
        taken = sorted(taken + fresh, key=lambda span: span["start"])
        out.extend(fresh)
    return out


@dataclass(frozen=True)
class Served:
    """A text as served, from which code point on citex reads it, and what it is: `surface` is
    `note`, `article`, `decision` (a block of a decision, whose projection strips its edges) or
    `community` (a gloss or a message, registered when written)."""
    text: str
    start: int
    surface: str = "note"

    @property
    def region(self) -> str:
        return self.text[self.start:]


class CitexService:
    def __init__(self, client: Optional[CitexClient] = None, cache=None) -> None:
        self._client = client
        self._cache = cache
        self._served: OrderedDict[str, Served] = OrderedDict()
        self._served_chars = 0
        self._readings: dict[str, asyncio.Task] = {}
        self._one_at_a_time = asyncio.Lock()
        self._engine: Optional[dict] = None
        self._engine_until = 0.0
        self._engine_lock = asyncio.Lock()
        self._down_until = 0.0
        self._beginnings: set[asyncio.Task] = set()
        self._forgotten: OrderedDict[str, float] = OrderedDict()
        self._registered: OrderedDict[str, float] = OrderedDict()   # when each user's text was last registered

    @property
    def client(self) -> CitexClient:
        if self._client is None:
            self._client = CitexClient()
        return self._client

    @property
    def cache(self):
        return self._cache if self._cache is not None else get_cache_manager().get_persistent(CACHE)

    @staticmethod
    def surface_on(surface: str) -> bool:
        return config.CITEX_ENABLED and surface in config.CITEX_SURFACES

    # ── serving ─────────────────────────────────────────────────

    @staticmethod
    def _slot(sha: str, surface: str) -> str:
        """Where a text is held in memory. A user's text has a slot of its own: the same words may also be a
        served article's, and forgetting the one must never drop the other."""
        return f"{COMMUNITY}|{sha}" if surface == COMMUNITY else sha

    def _register(self, text: str, start: int, surface: str = "note") -> str:
        key = sha256(text)
        slot = self._slot(key, surface)
        if slot in self._served:
            self._served.move_to_end(slot)
            return key
        self._served[slot] = Served(text, start, surface)
        self._served_chars += len(text)
        while self._served_chars > SERVED_MAX_CHARS and len(self._served) > 1:
            _, oldest = self._served.popitem(last=False)
            self._served_chars -= len(oldest.text)
        return key

    def mark(self, answer: dict) -> None:
        """Put the fingerprints beside an article answer's texts, in place, and never touch a text (rule 23).

        With the surface `article` on, a Normattiva article's whole text is registered from its first
        character (`article_text_surface: "article"`). An EU act stays out: its text is read after a
        measurement of its own (spec §4.5). Otherwise, with `note` on, the text is registered from its
        «AGGIORNAMENTO (N)» notes when it holds some (`article_text_surface: "note"`), and the notes of
        an answer that keeps them apart each by themselves. Nothing is added when the switch is off."""
        article, note = self.surface_on("article"), self.surface_on("note")
        if not (article or note):
            return
        text = answer.get("article_text")
        if isinstance(text, str):
            if article and text and _is_normattiva(answer.get("url")):
                answer["article_text_sha256"] = self._register(text, 0, "article")
                answer["article_text_surface"] = "article"
            elif note:
                start = notes_start(text)
                if start is not None:
                    answer["article_text_sha256"] = self._register(text, start, "note")
                    answer["article_text_surface"] = "note"
        notes = answer.get("note_aggiornamento")
        # In the codes' format the text holds the notes already: one reading, not two.
        if note and notes and not answer.get("note_nel_testo"):
            answer["note_aggiornamento"] = [
                {**item, "testo_sha256": self._register(item["testo"], 0, "note")} if item.get("testo") else item
                for item in notes]

    def mark_decision(self, payload: dict) -> None:
        """Put `testo_sha256` beside a decision's `testo`, in place: one fingerprint per block that has
        words (epigrafe, motivazione, dispositivo), each read apart. Only for a decision found, with the
        surface `decision` on; a decision names no act, so none is ever being read. The text is never touched."""
        if not self.surface_on("decision") or payload.get("esito") != "trovata":
            return
        blocks = payload.get("testo")
        if not isinstance(blocks, dict):
            return
        keys = {name: self._register(block, 0, "decision") for name, block in blocks.items()
                if isinstance(block, str) and block}
        if keys:
            payload["testo_sha256"] = keys

    # ── texts users write ───────────────────────────────────────

    @staticmethod
    def _community_key(sha: str) -> str:
        """What a user's text is kept under: no engine id, so that forgetting it is one deletion whatever
        engine read it (the stored entry says which one did)."""
        return f"{COMMUNITY}|deduced|{sha}" if config.CITEX_DEDUCED else f"{COMMUNITY}|{sha}"

    async def register_community(self, text: str) -> dict:
        """A gloss or a message, public, as the server saved it: its fingerprint, and its reading started
        in the background at once, through the queue every reading goes through. Nothing is registered
        while the surface is off. The caller never waits for the reading."""
        sha = sha256(text)
        if not self.surface_on(COMMUNITY):
            return {"sha256": sha, "status": "disabled"}
        self._forgotten.pop(sha, None)  # written again: no longer forgotten
        self._registered.pop(sha, None)
        self._registered[sha] = time.time()
        while len(self._registered) > FORGOTTEN_MAX:
            self._registered.popitem(last=False)
        self._register(text, 0, COMMUNITY)
        task = asyncio.create_task(self._begin(sha))
        self._beginnings.add(task)
        task.add_done_callback(self._beginnings.discard)
        return {"sha256": sha}

    async def _begin(self, sha: str) -> None:
        try:
            await self._now({"sha256": sha, "context": {"surface": COMMUNITY}})
        except Exception as exc:  # noqa: BLE001 - a reading that did not start is asked for again by the reader
            log.warning("Citations not read", **failure(exc))

    async def forget_community(self, sha: str) -> bool:
        """A user's text is gone (deleted, edited, removed): its entry on disk, in either mode, and its place
        in memory. Whether the surface is on or not: a text that left must not stay. A reading in flight ends
        and is not stored (`_read` checks the text is still held). True when something was there."""
        sha = sha.lower()
        found = False
        self._mark_forgotten(sha)  # before anything is deleted: a read of the cache under way finds the mark
        self._registered.pop(sha, None)  # a text that left is not one «written lately»
        for key in (f"{COMMUNITY}|deduced|{sha}", f"{COMMUNITY}|{sha}"):
            if await self.cache.get(key) is not None:
                await self.cache.delete(key)
                found = True
        held = self._served.pop(self._slot(sha, COMMUNITY), None)
        if held is not None:
            self._served_chars -= len(held.text)
            found = True
        return found

    @staticmethod
    def _community_sha(digest: str, data) -> Optional[str]:
        """The fingerprint of a user's text if this entry of the cache is one, else None. A file does not keep its
        key, so an entry is recognised by its own value: a text whose key, in either mode, is the file's name. That
        is exact (no entry of another surface has such a name) and holds for the entries written before they
        carried `surface`."""
        text = data.get("text") if isinstance(data, dict) else None
        if not isinstance(text, str) or not text:
            return None
        sha = sha256(text)
        keys = (f"{COMMUNITY}|deduced|{sha}", f"{COMMUNITY}|{sha}")
        return sha if digest in {hashlib.sha256(key.encode("utf-8")).hexdigest() for key in keys} else None

    async def keep_community(self, shas: set[str]) -> dict:
        """The server's nightly list of the fingerprints of the glosses and messages that still exist and are public,
        `complete`: every entry of a user's text whose fingerprint is not in it goes, from disk (either mode), from
        memory, and is marked forgotten, so a forget that was lost lasts a day at most. Left alone: an entry younger
        than `KEEP_GRACE` and a text registered within it (the list may be older than they are), and every entry of
        another surface. The cache is read one entry at a time, in a thread. Counts only. Needs the filesystem
        cache (`NotImplementedError` otherwise: the server answers 501)."""
        scan = getattr(self.cache, "entries", None)
        if scan is None:
            raise NotImplementedError("the cache cannot be listed")
        now = time.time()
        recent = {sha for sha, at in self._registered.items() if now - at < KEEP_GRACE}

        def doomed() -> tuple[int, list[tuple[str, str]]]:
            kept, going = 0, []
            for digest, written, data in scan():
                sha = self._community_sha(digest, data)
                if sha is None:
                    continue
                if sha in shas or sha in recent or now - written < KEEP_GRACE:
                    kept += 1
                else:
                    going.append((digest, sha))
            return kept, going

        kept, going = await asyncio.to_thread(doomed)
        # What was registered while the cache was being read is not in the list either: asked again here, with no
        # await before the marks, so that nothing can register between the question and the answer.
        now = time.time()
        recent = {sha for sha, at in self._registered.items() if now - at < KEEP_GRACE}
        kept += sum(1 for _, sha in going if sha in recent)
        going = [(digest, sha) for digest, sha in going if sha not in recent]
        for _, sha in going:
            self._mark_forgotten(sha)  # first: a read of the cache under way finds the mark
            held = self._served.pop(self._slot(sha, COMMUNITY), None)
            if held is not None:
                self._served_chars -= len(held.text)
        removed = await asyncio.to_thread(lambda: sum(self.cache.delete_digest(digest) for digest, _ in going))
        return {"kept": kept, "forgotten": removed}

    def _mark_forgotten(self, sha: str) -> None:
        self._forgotten.pop(sha, None)
        self._forgotten[sha] = time.monotonic()
        while len(self._forgotten) > FORGOTTEN_MAX:
            self._forgotten.popitem(last=False)

    def _is_forgotten(self, sha: str) -> bool:
        since = self._forgotten.get(sha)
        if since is None:
            return False
        if time.monotonic() - since > FORGOTTEN_TTL:
            del self._forgotten[sha]
            return False
        return True

    async def _recalled(self, sha: str) -> Optional[Served]:
        """A user's text this process no longer holds (a restart, the memory's ceiling), from the entry kept
        beside its reading: put back only when its text is the one the fingerprint names, and it has not been
        forgotten since (also while the entry was being read: the mark is checked after the read)."""
        if self._is_forgotten(sha):
            return None
        stored = await self.cache.get(self._community_key(sha))
        text = stored.get("text") if isinstance(stored, dict) else None
        if not isinstance(text, str) or not text or sha256(text) != sha or self._is_forgotten(sha):
            return None
        self._register(text, 0, COMMUNITY)
        return self._served.get(self._slot(sha, COMMUNITY))

    # ── answering ───────────────────────────────────────────────

    async def answer(self, items: list[dict]) -> list[dict]:
        """One answer per item, in order. Waits `PATIENCE` at most for the readings it starts."""
        answers: list[Optional[dict]] = [None] * len(items)
        waiting: list[int] = []
        for index, item in enumerate(items):
            answers[index] = await self._now(item)
            if answers[index] is None:
                waiting.append(index)
        if waiting:
            tasks = {self._readings[key] for key in (self._reading_of(items[i]) for i in waiting) if key in self._readings}
            if tasks:
                await asyncio.wait(tasks, timeout=PATIENCE)
            for index in waiting:
                answers[index] = await self._now(items[index], start=False) or {
                    "sha256": items[index]["sha256"], "status": "pending", "retry_after_ms": RETRY_AFTER_MS}
        return answers

    @staticmethod
    def _reading_key(region: str) -> str:
        """What a reading is kept under, beside the engine: the region's fingerprint, and the mode when the
        deduced references are on, so that a reading made without them never answers for one made with
        them (and the entries of before stay valid for the mode they were made in)."""
        return f"deduced|{sha256(region)}" if config.CITEX_DEDUCED else sha256(region)

    def _reading_of(self, item: dict) -> str:
        """What the reading of an item's text is called while it is going on, or an empty string."""
        served = self._served.get(self._slot(item["sha256"], item["context"]["surface"]))
        return self._key_of(served) if served is not None else ""

    def _key_of(self, served: Served) -> str:
        if served.surface == COMMUNITY:
            return self._community_key(sha256(served.text))
        return self._reading_key(served.region)

    async def _now(self, item: dict, start: bool = True) -> Optional[dict]:
        """The answer there is now, or None while the text is being read."""
        def status(name: str) -> dict:
            return {"sha256": item["sha256"], "status": name}

        if not self.surface_on(item["context"]["surface"]):
            return status("disabled")
        surface = item["context"]["surface"]
        served = self._served.get(self._slot(item["sha256"], surface))
        if served is None and surface == COMMUNITY:
            served = await self._recalled(item["sha256"])
        if served is None:
            return status("unknown")
        if surface != served.surface:
            return status("disabled")  # the reader asks for a surface this text was not served for
        region = served.region
        if len(region) > config.CITEX_MAX_TEXT_CHARS:
            return status("too_long")
        key = self._key_of(served)
        engine = await self._current_engine()
        stored = await self.cache.get(key if served.surface == COMMUNITY else f"{engine['id']}|{key}") if engine else None
        if (served.surface == COMMUNITY and isinstance(stored, dict)
                and (stored.get("engine") or {}).get("id") != engine["id"]):
            stored = None  # read by another engine: read again
        if isinstance(stored, dict) and isinstance(stored.get("spans"), list):
            return await asyncio.to_thread(self._ready, item, served, region, stored)
        if key in self._readings:
            return None
        if engine is None or self._down_until > time.monotonic():
            return status("unavailable")
        if len(self._readings) >= MAX_WAITING or not start:
            return status("busy") if start else status("unavailable")
        self._readings[key] = asyncio.create_task(self._read(key, region, config.CITEX_DEDUCED, served.surface == COMMUNITY))
        return None

    @staticmethod
    def _ready(item: dict, served: Served, region: str, stored: dict) -> dict:
        decision = served.surface == "decision"
        offsets = Offsets(served.text, strip_edges=decision)
        # A decision, a gloss or a message names no act being read, whatever the reader sent.
        context = {"surface": served.surface} if served.surface in ("decision", COMMUNITY) else item["context"]
        spans, counts = contract_spans(offsets, region, served.start, stored["spans"], context)
        length = offsets.utf16(len(served.text))
        return {"sha256": item["sha256"], "status": "ready", "engine": stored["engine"],
                "text_length_utf16": length, "region": {"start": offsets.utf16(served.start), "end": length},
                "spans": spans, "counts": counts}

    async def _current_engine(self) -> Optional[dict]:
        """The engine whose answers are valid now. The last one known while citex is down: its
        answers on disk are still good."""
        async with self._engine_lock:
            now = time.monotonic()
            if now < self._engine_until or now < self._down_until:
                return self._engine
            try:
                self._engine = await self.client.health()
                self._engine_until = time.monotonic() + ENGINE_TTL
            except CitexUnavailable as exc:
                self._down_until = time.monotonic() + COOLDOWN
                log.warning("citex does not answer", **failure(exc))
            return self._engine

    async def _read(self, key: str, region: str, deduced: bool, community: bool = False) -> None:
        """Read a region, in windows when it is longer than `CITEX_MAX_CHARS`, one after the other (citex
        reads one window at a time, whoever asks), and keep what citex found. A window that fails fails
        the whole reading: nothing is stored, so a text is never kept half read."""
        try:
            began = time.monotonic()
            cuts = windows(region)
            engine, readings = None, []
            for low, high in cuts:
                # The lock is taken for one window, not for the whole text: a note asked for meanwhile
                # waits for the window being read, not for the rest of a decision.
                async with self._one_at_a_time:
                    if self._down_until > time.monotonic():
                        return
                    found_by, spans = await self.client.extract(region[low:high], deduced=deduced)
                if engine is not None and found_by["id"] != engine["id"]:
                    raise CitexUnavailable("the engine changed during a reading")
                engine = found_by
                hard = high < len(region) and region[high - 1] != "\n"
                readings.append((low, spans, high - low if hard else None))
            kept, dropped = await asyncio.to_thread(lambda: keep_readable(region, join_windows(readings)))
            if not community:
                await self.cache.set(f"{engine['id']}|{key}", {"engine": engine, "spans": kept})
            elif self._slot(sha256(region), COMMUNITY) in self._served:
                # The text beside its spans: it is public, and it is what answers after a restart. Not when
                # it was forgotten while being read: nothing of it stays.
                await self.cache.set(key, {"engine": engine, "spans": kept, "text": region, "surface": COMMUNITY})
                if self._slot(sha256(region), COMMUNITY) not in self._served:
                    await self.cache.delete(key)  # forgotten while the entry was being written
            self._engine, self._engine_until = engine, time.monotonic() + ENGINE_TTL
            log.info("Citations read", spans=len(kept), dropped=dropped, windows=len(cuts),
                     duration=round(time.monotonic() - began, 3))
        except (CitexBusy, CitexTooLong) as exc:
            log.info("Citations not read", **failure(exc))
        except Exception as exc:  # noqa: BLE001 - the web keeps its own links
            self._down_until = time.monotonic() + COOLDOWN
            log.warning("Citations not read", **failure(exc))
        finally:
            self._readings.pop(key, None)

    async def close(self) -> None:
        tasks = list(self._readings.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def _is_normattiva(url) -> bool:
    """Whether an answer's `url` is a Normattiva page: its host, never a substring of the address."""
    try:
        host = (urlparse(url).hostname or "") if isinstance(url, str) else ""
    except ValueError:
        return False
    return host == "normattiva.it" or host.endswith(".normattiva.it")


def request_error(data) -> Optional[str]:
    """What is wrong with a body of `/extract_citations_spans`, or None. It never repeats a value."""
    if not isinstance(data, dict) or data.get("contract") != CONTRACT:
        return f"contract must be {CONTRACT}"
    items = data.get("items")
    if not isinstance(items, list) or not items:
        return "items must be a non-empty list"
    if len(items) > MAX_ITEMS:
        return f"At most {MAX_ITEMS} items"
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("sha256"), str) or len(item["sha256"]) != 64:
            return "Each item needs the sha256 of a served text"
        context = item.get("context")
        if not isinstance(context, dict) or not isinstance(context.get("surface"), str):
            return "Each item needs a context with its surface"
        if any(not isinstance(value, (str, int, type(None))) for value in context.values()):
            return "The context holds strings"
    return None
