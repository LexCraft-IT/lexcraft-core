"""The Corte costituzionale's decisions searched by words, from a local index of its open data
(design 2026-12-12-case-law-search §B; the owners' walkthrough of 12 December 2026: «cerchiamo anche
una corte costituzionale»).

The court's site is never contacted: the index is built from the range bundles `corte_cost.py`
already keeps on disk, every year from 1956, into SQLite FTS5 (`unicode61 remove_diacritics 2`, as
the Massimario's store). What is indexed is the text `to_decision` serves — the epigrafe, the reasons
and the dispositivo joined by a blank line, without the court's head (its name and the bench: a judge's
name would find every decision they sat on) — so a hit opens the same text the reader shows (root rule
23: the index reads the text, never writes it). The index is rebuilt whole when a bundle on disk is
newer than it, at most once a day for the current years' bundle. A build writes the new index year
by year (one year's rows in memory at a time, never the whole court), in a thread, and puts it in
place whole; a search that finds none ready waits for it up to `BUILD_WAIT` seconds, then answers
that the index is being prepared. A build that fails is not tried again for `RETRY_AFTER`: the old
index serves meanwhile, and with none the answer is «fonte_non_raggiungibile» without the
«in preparation» note.

The words come from a user: each is quoted for FTS5 (`match_expression`), so no FTS5 syntax of the
user's reaches the index; a phrase keeps its words in order. Nothing of a request is logged.
"""
from __future__ import annotations

import asyncio
import os
import re
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path

import structlog

from ...tools.exceptions import refusal_in
from ...tools.failure_log import failure
from ..source_pause import unreachable
from .corte_cost import BUNDLES, CorteCostReader, clean, court_head, to_decision
from .italgiure import fragment_ranges

log = structlog.get_logger()

INDEX_VERSION = 2
BUILD_WAIT = 25.0
RETRY_AFTER = 3600.0  # seconds without a new build after one failed
FIRST_YEAR = 1956
ROWS = 20
MAX_PAGE = 10
_WORD = re.compile(r"\w+", re.UNICODE)
_MAX_WORDS = 12
_MAX_WORD = 40


class IndexNotReady(Exception):
    """The index is being built and did not finish within the wait."""


class IndexUnavailable(Exception):
    """There is no index and the last build failed: nothing to serve until the next attempt."""


def words_fit(raw: object) -> bool:
    """Whether a field's words are all kept by `words_of`: at most `_MAX_WORDS`, none past `_MAX_WORD`."""
    if not isinstance(raw, str):
        return True
    found = _WORD.findall(raw)
    return len(found) <= _MAX_WORDS and all(len(w) <= _MAX_WORD for w in found)


@dataclass(frozen=True)
class Mask:
    """What must be in a decision («tutte»: each word; «frase»: these words in this order) and what
    must not («nessuna»). Words only."""
    tutte: tuple[str, ...] = ()
    frase: tuple[str, ...] = ()
    nessuna: tuple[str, ...] = ()

    @property
    def positive(self) -> bool:
        return bool(self.tutte or self.frase)


def words_of(raw: object) -> tuple[str, ...]:
    """The words of a field, lower-cased, at most `_MAX_WORDS` of at most `_MAX_WORD` characters."""
    if not isinstance(raw, str):
        return ()
    return tuple(w[:_MAX_WORD].lower() for w in _WORD.findall(raw))[:_MAX_WORDS]


def mask_of(tema: object = None, maschera: object = None) -> Mask:
    """A topic is one phrase (today's search); a mask its three fields."""
    if isinstance(maschera, dict):
        return Mask(words_of(maschera.get("tutte")), words_of(maschera.get("frase")),
                    words_of(maschera.get("nessuna")))
    return Mask(frase=words_of(tema))


def match_expression(mask: Mask) -> str:
    """The FTS5 query: every term quoted, the phrase as one quoted string. Needs a positive term."""
    if not mask.positive:
        raise ValueError("no word to look for")
    parts = [f'"{w}"' for w in mask.tutte]
    if mask.frase:
        parts.append('"' + " ".join(mask.frase) + '"')
    expr = " AND ".join(parts)
    for w in mask.nessuna:
        expr = f"({expr}) NOT \"{w}\""
    return expr


_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS pronunce (
  id INTEGER PRIMARY KEY, numero INTEGER, anno INTEGER, tipo TEXT, data_deposito TEXT,
  relatore TEXT, presidente TEXT, testo TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS pronunce_fts USING fts5(
  testo, content='pronunce', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
"""


def _open_building(path: Path) -> tuple[sqlite3.Connection, Path]:
    """A new index file beside the old one, with its schema. It is written by one thread at a time
    (a build inserts year by year, each in a thread of the pool), so the connection may cross threads."""
    tmp = path.with_suffix(".building")
    tmp.unlink(missing_ok=True)
    db = sqlite3.connect(tmp, check_same_thread=False)
    db.executescript(_SCHEMA)
    return db, tmp


def _insert_year(db: sqlite3.Connection, records: list[dict]) -> int:
    """One year's decisions into the index file; the number written."""
    rows = [r for r in (_row(rec) for rec in records) if r]
    db.executemany("INSERT INTO pronunce (numero, anno, tipo, data_deposito, relatore, presidente, testo)"
                   " VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
    db.commit()
    return len(rows)


def _finish(db: sqlite3.Connection, tmp: Path, path: Path) -> None:
    """The full-text index over what was inserted, then the file put in place whole."""
    try:
        db.execute("INSERT INTO pronunce_fts(pronunce_fts) VALUES ('rebuild')")
        db.execute("INSERT INTO meta VALUES ('version', ?), ('built_at', ?)", (str(INDEX_VERSION), str(time.time())))
        db.commit()
    finally:
        db.close()
    os.replace(tmp, path)


def _row(rec: dict) -> tuple | None:
    try:
        d = to_decision(rec)
    except (KeyError, ValueError):
        return None
    epigrafe = d.testo.get("epigrafe") or ""
    head = court_head(clean(rec.get("collegio")))
    if head and epigrafe.startswith(head):
        # the bench is not searched: a judge's name would find every decision they sat on
        epigrafe = epigrafe[len(head):].lstrip("\n")
    parts = (epigrafe, d.testo.get("motivazione"), d.testo.get("dispositivo"))
    testo = "\n\n".join(part for part in parts if part)
    if not testo:
        return None
    return (d.identita.numero, d.identita.anno, d.tipo, d.data_deposito, d.relatore, d.presidente, testo)


def _search(path: Path, expr: str, dal: int | None, al: int | None, pagina: int) -> dict:
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        bounds, params = "", []
        if dal is not None:
            bounds += " AND p.anno >= ?"
            params.append(dal)
        if al is not None:
            bounds += " AND p.anno <= ?"
            params.append(al)
        base = "FROM pronunce_fts f JOIN pronunce p ON p.id = f.rowid WHERE pronunce_fts MATCH ?"
        totale = db.execute(f"SELECT count(*) {base}{bounds}", [expr, *params]).fetchone()[0]
        # the page's ids first: snippet() is costly and must run on 20 rows, not on every match
        ids = [r[0] for r in db.execute(
            f"SELECT p.id {base}{bounds} ORDER BY p.data_deposito DESC, p.anno DESC, p.numero DESC LIMIT ? OFFSET ?",
            [expr, *params, ROWS, (pagina - 1) * ROWS])]
        found = {r[0]: r[1:] for r in db.execute(
            f"SELECT p.id, p.numero, p.anno, p.tipo, p.data_deposito, p.relatore,"
            f" snippet(pronunce_fts, 0, '<em>', '</em>', '', 24) {base}"
            f" AND p.id IN ({','.join('?' * len(ids))})", [expr, *ids])} if ids else {}
        rows = [found[i] for i in ids if i in found]
        anni = db.execute(f"SELECT p.anno, count(*) {base} GROUP BY p.anno ORDER BY p.anno DESC", [expr]).fetchall()
    finally:
        db.close()
    return {
        "totale": totale,
        "decisioni": [{
            "identita": {"corte": "corte_costituzionale", "numero": n, "anno": a},
            "attributi": {k: v for k, v in (("tipo", t), ("data_deposito", dep), ("relatore", rel)) if v},
            "trovata": "testo",
            "frammento": fragment_ranges(snip) if snip else None,
        } for n, a, t, dep, rel, snip in rows],
        "anni": [{"anno": a, "n": c} for a, c in anni],
    }


class CorteCostIndex:
    def __init__(self, reader: CorteCostReader, path: Path, today=None):
        self.reader, self.path = reader, path
        self.today = today or reader.today
        self._lock = asyncio.Lock()
        self._building: asyncio.Task | None = None
        self._failed_at: float | None = None

    def _stale(self) -> bool:
        if not self.path.exists():
            return True
        built = self.path.stat().st_mtime
        bundles = [self.reader.cache_dir / name for *_, name in BUNDLES]
        if any(b.exists() and b.stat().st_mtime > built for b in bundles):
            return True
        return time.time() - built > 24 * 3600

    async def _rebuild(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db, tmp = await asyncio.to_thread(_open_building, self.path)
        count = 0
        try:
            for year in range(FIRST_YEAR, self.today().year + 1):
                records, _stale = await self.reader._records(year)
                count += await asyncio.to_thread(_insert_year, db, records)
                del records
            await asyncio.to_thread(_finish, db, tmp, self.path)
        except BaseException:
            db.close()
            tmp.unlink(missing_ok=True)
            raise
        log.info("Corte costituzionale index built", count=count)

    def _built(self, task: asyncio.Task) -> None:
        """Done-callback of a build: a failure starts the pause and is logged by its class and place."""
        if task.cancelled():
            return
        exc = task.exception()
        if exc is None:
            self._failed_at = None
            return
        self._failed_at = time.monotonic()
        log.warning("Corte costituzionale index build failed", **failure(exc))

    def _paused(self) -> bool:
        """No new build for an hour after one failed, or for the source's own pause when it refused us."""
        failed = self._building.exception() if self._building and self._building.done() and not self._building.cancelled() else None
        refusal = refusal_in(failed)
        rest = refusal.retry_after if refusal else RETRY_AFTER
        return self._failed_at is not None and time.monotonic() - self._failed_at < rest

    async def ready(self) -> None:
        """The index, built or refreshed when needed; an existing index serves while a refresh runs
        and after one failed."""
        async with self._lock:
            if self._stale() and not self._paused() and (self._building is None or self._building.done()):
                self._building = asyncio.ensure_future(self._rebuild())
                self._building.add_done_callback(self._built)
            task = self._building
        if self.path.exists():
            return  # the old index serves meanwhile
        if task is None or (task.done() and not task.cancelled() and task.exception() is None):
            return
        if task.done():
            raise IndexUnavailable() from (None if task.cancelled() else task.exception())
        try:
            await asyncio.wait_for(asyncio.shield(task), BUILD_WAIT)
        except asyncio.TimeoutError as exc:
            if task.done() and not task.cancelled() and task.exception() is not None:
                raise IndexUnavailable() from exc
            raise IndexNotReady() from exc
        except Exception as exc:  # the build failed: its callback has logged it
            raise IndexUnavailable() from exc

    async def search(self, mask: Mask, dal: int | None, al: int | None, pagina: int) -> dict:
        await self.ready()
        return await asyncio.to_thread(_search, self.path, match_expression(mask), dal, al, pagina)


_index: CorteCostIndex | None = None


def get_corte_cost_index() -> CorteCostIndex:
    global _index
    if _index is None:
        from .resolver import get_resolver
        reader = get_resolver().corte_cost
        _index = CorteCostIndex(reader, reader.cache_dir / f"index-v{INDEX_VERSION}.sqlite3")
    return _index


async def search_corte_cost(mask: Mask, dal: int | None, al: int | None, pagina: int) -> tuple[dict, int]:
    try:
        page = await get_corte_cost_index().search(mask, dal, al, pagina)
    except IndexNotReady:
        return {"esito": "fonte_non_raggiungibile", "fonte": "corte_costituzionale", "in_preparazione": True}, 503
    except IndexUnavailable as exc:  # the build's failure is logged where it happened
        return unreachable("corte_costituzionale", exc), 503
    except Exception as exc:  # noqa: BLE001 - the source or the index failed: never an empty list
        log.warning("Corte costituzionale search failed", **failure(exc))
        return unreachable("corte_costituzionale", exc), 503
    return {"esito": "risultati", "pagina": pagina, "modo": "testo", "archivio": None,
            "archivio_dal": f"{FIRST_YEAR}-01-01", **page}, 200
