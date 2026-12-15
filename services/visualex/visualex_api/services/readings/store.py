"""The counts of the norms read: one row per norm and Rome's day, with the number of readings.

Nothing else is kept: no account, address, session, time of day or searched word (design
2026-12-15-norm-reading-counts §1). Counting is off unless `READING_COUNTS=on` (§2), and a count never
fails or slows a reading: `count_reading` runs off the event loop and swallows its own failure, which
is logged by its class and place only, never the norm (services/visualex/CLAUDE.md, «What the log holds»).
The exports hold only the rows read at least `MIN_READINGS` times that day (§3): the floor is fixed here.
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import re
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable, Optional
from zoneinfo import ZoneInfo

import structlog

from ...tools.config import DATA_PATH
from ...tools.failure_log import failure

log = structlog.get_logger()

STORE_NAME = "letture.sqlite3"
ROME = ZoneInfo("Europe/Rome")
MIN_READINGS = 3
# The norm's identity: the columns of `norma_data` a reading is keyed by, in order. The version asked
# for is left out: reading the text of 2019 is reading the same article.
KEY = ("tipo_atto", "data", "numero_atto", "allegato", "numero_articolo")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS letture (
    giorno TEXT NOT NULL,
    tipo_atto TEXT NOT NULL,
    data TEXT NOT NULL,
    numero_atto TEXT NOT NULL,
    allegato TEXT NOT NULL,
    numero_articolo TEXT NOT NULL,
    urn TEXT NOT NULL,
    letture INTEGER NOT NULL,
    PRIMARY KEY (giorno, tipo_atto, data, numero_atto, allegato, numero_articolo)
) WITHOUT ROWID
"""
_ADD = (
    "INSERT INTO letture (giorno, tipo_atto, data, numero_atto, allegato, numero_articolo, urn, letture) "
    "VALUES (?, ?, ?, ?, ?, ?, ?, 1) "
    "ON CONFLICT (giorno, tipo_atto, data, numero_atto, allegato, numero_articolo) "
    "DO UPDATE SET letture = letture + 1, urn = excluded.urn"
)

_lock = threading.Lock()
# The version at the end of an article's URN (urngenerator: `!vig=`, `!vig=<date>`, `@originale`).
_VERSION = re.compile(r"(!vig=(\d{4}-\d{2}-\d{2})?|@originale)$")


def from_a_reader(headers: Any) -> bool:
    """Whether a request came through the ingress, which always adds X-Forwarded-For: a reader's.
    The server (the saved norms' watcher) and MERL-T call the scrapers directly and send none, so
    their readings, machines' and repeated for one person's saved norms, are not counted (§1)."""
    return bool((headers.get("X-Forwarded-For") or "").strip())


def enabled() -> bool:
    return os.getenv("READING_COUNTS", "").strip().lower() == "on"


def default_path() -> Path:
    """`READING_COUNTS_STORE` when set (a file path), else the API's data directory."""
    override = os.getenv("READING_COUNTS_STORE", "").strip()
    return Path(override) if override else DATA_PATH / "data" / STORE_NAME


def today() -> str:
    return datetime.now(ROME).date().isoformat()


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def reading_of(result: Any) -> Optional[dict]:
    """The norm a route's result hands back read, or None when it is not a reading: an error, a
    time-budget line, an empty text, a result without its act's type or article."""
    if not isinstance(result, dict) or "error" in result:
        return None
    text = result.get("article_text")
    norma = result.get("norma_data")
    if not isinstance(text, str) or not text.strip() or not isinstance(norma, dict):
        return None
    reading = {name: _text(norma.get(name)) for name in KEY}
    if not reading["tipo_atto"] or not reading["numero_articolo"]:
        return None
    urn = _text(norma.get("urn"))
    reading["urn"] = _VERSION.sub("", urn)
    return reading


def _connect(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute(_SCHEMA)
    return db


def add(readings: Iterable[dict], day: Optional[str] = None, path: Optional[Path] = None) -> None:
    """Add one reading per item, all on `day` (Rome's today by default)."""
    rows = [(day or today(), *(r[name] for name in KEY), r["urn"]) for r in readings]
    if not rows:
        return
    with _lock:
        db = _connect(path or default_path())
        try:
            with db:
                db.executemany(_ADD, rows)
        finally:
            db.close()


def backup(target: Path, path: Optional[Path] = None) -> None:
    """A consistent copy of the store into `target`, through SQLite's backup (never a copy of the
    open file's bytes): what the nightly copy takes."""
    source_path = path or default_path()
    if not source_path.exists():
        raise FileNotFoundError("no reading counts store")
    target.parent.mkdir(parents=True, exist_ok=True)
    source = sqlite3.connect(source_path, timeout=5)
    copy = sqlite3.connect(target)
    try:
        with copy:
            source.backup(copy)
    finally:
        copy.close()
        source.close()


async def count_reading(result: Any) -> None:
    """Count `result` when counting is on and it is a reading; never raises."""
    if not enabled():
        return
    reading = reading_of(result)
    if reading is None:
        return
    try:
        await asyncio.to_thread(add, [reading])
    except Exception as exc:
        log.warning("Reading count failed", **failure(exc))


def count_in_background(result: Any) -> None:
    """`count_reading` without waiting for it: a stream sends the article first."""
    if not enabled() or reading_of(result) is None:
        return
    task = asyncio.ensure_future(count_reading(result))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


_pending: set[asyncio.Task] = set()


# --- Reading out (§3) ---------------------------------------------------------------------------

def _rows(path: Path, where: str, args: tuple, order: str, limit: Optional[int] = None) -> list[sqlite3.Row]:
    if not path.exists():
        return []
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        sql = f"SELECT * FROM letture WHERE {where} AND letture >= ? ORDER BY {order}"
        params: tuple = (*args, MIN_READINGS)
        if limit is not None:
            sql += " LIMIT ?"
            params += (limit,)
        return db.execute(sql, params).fetchall()
    finally:
        db.close()


def top(day: str, limit: int, path: Optional[Path] = None) -> list[dict]:
    """The norms read most on `day`, at least `MIN_READINGS` times each, most read first."""
    rows = _rows(path or default_path(), "giorno = ?", (day,),
                 "letture DESC, " + ", ".join(KEY), limit)
    return [{**{name: row[name] for name in KEY}, "urn": row["urn"], "letture": row["letture"]}
            for row in rows]


def month_csv(month: str, path: Optional[Path] = None) -> str:
    """The month's rows read at least `MIN_READINGS` times in their day, as CSV."""
    rows = _rows(path or default_path(), "substr(giorno, 1, 7) = ?", (month,),
                 "giorno, letture DESC, " + ", ".join(KEY))
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["giorno", *KEY, "urn", "letture"])
    for row in rows:
        writer.writerow([row["giorno"], *(row[name] for name in KEY), row["urn"], row["letture"]])
    return out.getvalue()


def top_lines(day: str, limit: int, path: Optional[Path] = None) -> str:
    return "".join(json.dumps(item, ensure_ascii=False) + "\n" for item in top(day, limit, path))
