"""The counts of the norms read: one row per norm and Rome's day, with the number of readings.

Nothing else is kept: no account, address, session, time of day or searched word (design
2026-12-15-norm-reading-counts §1). Counting is off unless `READING_COUNTS=on` (§2), and a count never
fails or slows a reading: `count_reading` runs off the event loop and swallows its own failure, which
is logged by its class and place only, never the norm (services/visualex/CLAUDE.md, «What the log holds»).
A reader counts once per norm and day (§1): who has already read a norm today is told by an
in-memory set of keyed digests of the reader's address and the norm, under a salt drawn at random
for the day. The salt and the set are never written anywhere; both go at Rome's midnight and with the
process, and the salt is never logged. So the exports' floor of `MIN_READINGS` (§3) counts readers.
"""
from __future__ import annotations

import asyncio
import csv
import hashlib
import hmac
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
# The day's readers (§1): the day, its random salt, and the digests of (address, norm) seen. Memory
# only. Past `MAX_SEEN` digests a day, a reading is not counted rather than the set growing.
MAX_SEEN = 500_000
_today_seen: dict[str, Any] = {"day": None, "salt": b"", "seen": set()}

# The version at the end of an article's URN (urngenerator: `!vig=`, `!vig=<date>`, `@originale`).
_VERSION = re.compile(r"(!vig=(\d{4}-\d{2}-\d{2})?|@originale)$")


MONITOR_HEADER = "X-Lexcraft-Monitor"
MONITOR_TOKEN_NAME = "monitor-token"
_monitor_token: dict[str, Any] = {"stamp": None, "value": ""}


def monitor_token_path() -> Path:
    """`READING_COUNTS_MONITOR_TOKEN_FILE` when set, else `monitor-token` beside the store."""
    override = os.getenv("READING_COUNTS_MONITOR_TOKEN_FILE", "").strip()
    return Path(override) if override else default_path().parent / MONITOR_TOKEN_NAME


def _monitor_secret() -> str:
    """The monitors' secret, read again when its file changes; empty when there is none (or it is
    shorter than 24 characters, which is no secret)."""
    path = monitor_token_path()
    try:
        info = path.stat()
        stamp = (info.st_mtime_ns, info.st_size)
    except OSError:
        _monitor_token.update(stamp=None, value="")
        return ""
    if _monitor_token["stamp"] != stamp:
        try:
            value = path.read_text(encoding="utf-8").strip()
        except OSError:
            value = ""
        _monitor_token.update(stamp=stamp, value=value if len(value) >= 24 else "")
    return _monitor_token["value"]


def from_a_monitor(headers: Any) -> bool:
    """Whether a request is the plancia's own check (Uptime Kuma), which sends the secret kept in the
    file `monitor_token_path()` names in `X-Lexcraft-Monitor`. Its address is the VPS's, which other
    visitors share, so the secret tells it apart, never the address (§1)."""
    sent = (headers.get(MONITOR_HEADER) or "").strip()
    secret = _monitor_secret()
    return bool(sent and secret) and hmac.compare_digest(sent.encode("utf-8"), secret.encode("utf-8"))


def from_a_reader(headers: Any) -> bool:
    """Whether a request is a reader's: it came through the ingress, which always adds X-Forwarded-For,
    and it is not the plancia's check. The server (the saved norms' watcher) and MERL-T call the
    scrapers directly and send none, so their readings, machines' and repeated for one person's saved
    norms, are not counted (§1)."""
    return bool((headers.get("X-Forwarded-For") or "").strip()) and not from_a_monitor(headers)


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


def first_today(address: str, reading: dict, day: str) -> bool:
    """Whether `address` reads `reading`'s norm for the first time on `day`, remembering that it now
    has. The address enters only a keyed digest under the day's salt; nothing of it is kept beyond the
    day or the process."""
    if _today_seen["day"] != day:
        _today_seen.update(day=day, salt=os.urandom(32), seen=set())
    seen: set = _today_seen["seen"]
    norm = "\x1f".join(reading[name] for name in KEY)
    digest = hmac.new(_today_seen["salt"], f"{address}\x1e{norm}".encode("utf-8"), hashlib.sha256).digest()[:16]
    if digest in seen or len(seen) >= MAX_SEEN:
        return False
    seen.add(digest)
    return True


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


async def _write(reading: dict, day: str) -> None:
    try:
        await asyncio.to_thread(add, [reading], day)
    except Exception as exc:
        log.warning("Reading count failed", **failure(exc))


def count_in_background(result: Any, address: str) -> None:
    """Count `result` for the reader at `address` when counting is on, it is a reading and that
    reader has not read its norm today; the write runs without being waited for (a stream sends the
    article first) and never raises."""
    if not enabled() or not address:
        return
    reading = reading_of(result)
    if reading is None:
        return
    day = today()
    if not first_today(address, reading, day):
        return
    task = asyncio.ensure_future(_write(reading, day))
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
    """The norms read most on `day`, by at least `MIN_READINGS` readers each, most read first."""
    rows = _rows(path or default_path(), "giorno = ?", (day,),
                 "letture DESC, " + ", ".join(KEY), limit)
    return [{**{name: row[name] for name in KEY}, "urn": row["urn"], "letture": row["letture"]}
            for row in rows]


def month_csv(month: str, path: Optional[Path] = None) -> str:
    """The month's rows read by at least `MIN_READINGS` readers in their day, as CSV."""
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
