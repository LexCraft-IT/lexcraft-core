"""The Corte costituzionale's decisions searched by words, from a local index of its open data
(design 2026-12-12-case-law-search §B; the owners' walkthrough of 12 December 2026: «cerchiamo anche
una corte costituzionale»).

The court's site is never contacted: the index is built from the range bundles `corte_cost.py`
already keeps on disk, every year from 1956, into SQLite FTS5 (`unicode61 remove_diacritics 2`, as
the Massimario's store). What is indexed is the text `to_decision` serves — the epigrafe, the reasons
and the dispositivo joined by a blank line — so a hit opens the same text the reader shows (root rule
23: the index reads the text, never writes it). The index is rebuilt whole when a bundle on disk is
newer than it, at most once a day for the current years' bundle: a build runs in a thread, and a
search that finds none ready waits for it up to `BUILD_WAIT` seconds, then answers that the index is
being prepared.

The words come from a user: each is quoted for FTS5 (`match_expression`), so no FTS5 syntax of the
user's reaches the index; a phrase keeps its words in order. Nothing of a request is logged.
"""
from __future__ import annotations

import asyncio
import re
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path

import structlog

from ...tools.failure_log import failure
from .corte_cost import BUNDLES, CorteCostReader, to_decision
from .italgiure import fragment_ranges

log = structlog.get_logger()

INDEX_VERSION = 1
BUILD_WAIT = 25.0
FIRST_YEAR = 1956
ROWS = 20
MAX_PAGE = 10
_WORD = re.compile(r"\w+", re.UNICODE)
_MAX_WORDS = 12
_MAX_WORD = 40


class IndexNotReady(Exception):
    """The index is being built and did not finish within the wait."""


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


def _build(path: Path, rows: list[tuple]) -> None:
    """Write a new index beside the old and put it in place whole."""
    tmp = path.with_suffix(".building")
    tmp.unlink(missing_ok=True)
    db = sqlite3.connect(tmp)
    try:
        db.executescript(_SCHEMA)
        db.executemany("INSERT INTO pronunce (numero, anno, tipo, data_deposito, relatore, presidente, testo)"
                       " VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        db.execute("INSERT INTO pronunce_fts(pronunce_fts) VALUES ('rebuild')")
        db.execute("INSERT INTO meta VALUES ('version', ?), ('built_at', ?)", (str(INDEX_VERSION), str(time.time())))
        db.commit()
    finally:
        db.close()
    tmp.replace(path)


def _row(rec: dict) -> tuple | None:
    try:
        d = to_decision(rec)
    except (KeyError, ValueError):
        return None
    testo = "\n\n".join(d.testo[k] for k in ("epigrafe", "motivazione", "dispositivo") if d.testo.get(k))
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
        rows = db.execute(
            f"SELECT p.numero, p.anno, p.tipo, p.data_deposito, p.relatore,"
            f" snippet(pronunce_fts, 0, '<em>', '</em>', '', 24) {base}{bounds}"
            f" ORDER BY p.data_deposito DESC, p.anno DESC, p.numero DESC LIMIT ? OFFSET ?",
            [expr, *params, ROWS, (pagina - 1) * ROWS]).fetchall()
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

    def _stale(self) -> bool:
        if not self.path.exists():
            return True
        built = self.path.stat().st_mtime
        bundles = [self.reader.cache_dir / name for *_, name in BUNDLES]
        if any(b.exists() and b.stat().st_mtime > built for b in bundles):
            return True
        return time.time() - built > 24 * 3600

    async def _rebuild(self) -> None:
        rows: list[tuple] = []
        for year in range(FIRST_YEAR, self.today().year + 1):
            records, _stale = await self.reader._records(year)
            rows.extend(r for r in (_row(rec) for rec in records) if r)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(_build, self.path, rows)
        log.info("Corte costituzionale index built", count=len(rows))

    async def ready(self) -> None:
        """The index, built or refreshed when needed; an existing index serves while a refresh runs."""
        async with self._lock:
            if self._stale() and (self._building is None or self._building.done()):
                self._building = asyncio.ensure_future(self._rebuild())
            task = self._building
        if task is None or task.done():
            if task is not None and task.exception() is not None and not self.path.exists():
                raise task.exception()
            return
        if self.path.exists():
            return  # the old index serves meanwhile
        try:
            await asyncio.wait_for(asyncio.shield(task), BUILD_WAIT)
        except asyncio.TimeoutError as exc:
            raise IndexNotReady() from exc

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
    except Exception as exc:  # noqa: BLE001 - the source or the index failed: never an empty list
        log.warning("Corte costituzionale search failed", **failure(exc))
        return {"esito": "fonte_non_raggiungibile", "fonte": "corte_costituzionale"}, 503
    return {"esito": "risultati", "pagina": pagina, "modo": "testo", "archivio": None,
            "archivio_dal": f"{FIRST_YEAR}-01-01", **page}, 200
