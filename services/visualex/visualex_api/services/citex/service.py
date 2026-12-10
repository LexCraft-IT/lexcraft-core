"""What citex reads and when: only texts this service has served (G-623), one at a time, once.

A text is registered as it is served: its SHA-256 goes beside it in the answer, the text stays
in this process. The browser then asks for the spans by fingerprint, and that request starts the
reading. Nothing is read for a caller that never asks (MERL-T, the archive, an export). What
citex answered is kept on disk per engine and text; the answer for a reader is computed from it
each time, since it depends on the act being read.

Every failure is an item status the web answers with its own parser, never an error.
"""
from __future__ import annotations

import asyncio
import hashlib
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Optional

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


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


@dataclass(frozen=True)
class Served:
    """A text as served, and from which code point on citex reads it."""
    text: str
    start: int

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

    def _register(self, text: str, start: int) -> str:
        key = sha256(text)
        if key in self._served:
            self._served.move_to_end(key)
            return key
        self._served[key] = Served(text, start)
        self._served_chars += len(text)
        while self._served_chars > SERVED_MAX_CHARS and len(self._served) > 1:
            _, oldest = self._served.popitem(last=False)
            self._served_chars -= len(oldest.text)
        return key

    def mark(self, answer: dict) -> None:
        """Put the fingerprints beside an article answer's texts, in place. Adds nothing when the
        switch is off or the article has no notes, and never touches a text (rule 23)."""
        if not self.surface_on("note"):
            return
        text = answer.get("article_text")
        if isinstance(text, str):
            start = notes_start(text)
            if start is not None:
                answer["article_text_sha256"] = self._register(text, start)
        notes = answer.get("note_aggiornamento")
        # In the codes' format the text holds the notes already: one reading, not two.
        if notes and not answer.get("note_nel_testo"):
            answer["note_aggiornamento"] = [
                {**note, "testo_sha256": self._register(note["testo"], 0)} if note.get("testo") else note
                for note in notes]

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
            tasks = {self._readings[key] for key in (self._region_key(items[i]) for i in waiting) if key in self._readings}
            if tasks:
                await asyncio.wait(tasks, timeout=PATIENCE)
            for index in waiting:
                answers[index] = await self._now(items[index], start=False) or {
                    "sha256": items[index]["sha256"], "status": "pending", "retry_after_ms": RETRY_AFTER_MS}
        return answers

    def _region_key(self, item: dict) -> str:
        return sha256(self._served[item["sha256"]].region) if item["sha256"] in self._served else ""

    async def _now(self, item: dict, start: bool = True) -> Optional[dict]:
        """The answer there is now, or None while the text is being read."""
        def status(name: str) -> dict:
            return {"sha256": item["sha256"], "status": name}

        if not self.surface_on(item["context"]["surface"]):
            return status("disabled")
        served = self._served.get(item["sha256"])
        if served is None:
            return status("unknown")
        region = served.region
        if len(region) > config.CITEX_MAX_CHARS:
            return status("too_long")
        key = sha256(region)
        engine = await self._current_engine()
        stored = await self.cache.get(f"{engine['id']}|{key}") if engine else None
        if isinstance(stored, dict) and isinstance(stored.get("spans"), list):
            return await asyncio.to_thread(self._ready, item, served, region, stored)
        if key in self._readings:
            return None
        if engine is None or self._down_until > time.monotonic():
            return status("unavailable")
        if len(self._readings) >= MAX_WAITING or not start:
            return status("busy") if start else status("unavailable")
        self._readings[key] = asyncio.create_task(self._read(key, region))
        return None

    @staticmethod
    def _ready(item: dict, served: Served, region: str, stored: dict) -> dict:
        offsets = Offsets(served.text)
        spans, counts = contract_spans(offsets, region, served.start, stored["spans"], item["context"])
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

    async def _read(self, key: str, region: str) -> None:
        try:
            async with self._one_at_a_time:
                if self._down_until > time.monotonic():
                    return
                began = time.monotonic()
                engine, spans = await self.client.extract(region)
            kept, dropped = await asyncio.to_thread(keep_readable, region, spans)
            await self.cache.set(f"{engine['id']}|{key}", {"engine": engine, "spans": kept})
            self._engine, self._engine_until = engine, time.monotonic() + ENGINE_TTL
            log.info("Citations read", spans=len(kept), dropped=dropped, duration=round(time.monotonic() - began, 3))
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
