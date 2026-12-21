# services/visualex/visualex_api/services/massimario/store.py
"""The reviews' store: one SQLite file keyed by norm URN (design 2026-10-30-rassegne-without-merlt
§3 (a)).

The file name carries the schema version (`rassegne-v2.sqlite3`, in the API's data directory,
which git ignores). Every build writes a temporary file beside it and puts it in place whole
(`os.replace`), so a reader never sees half a store: a build of some volumes copies the other
volumes' rows from the current store, `remove_volumes` copies all but the ones named, and a
build deletes the files of older schema versions. Two builds never run at once (a lock file).

Reading is one indexed query per summary or page, on a read-only connection opened per call:
a missing store answers like a store with no paragraph for the norm (the panel draws nothing),
a store that exists but cannot be read, or whose schema version this code does not know, is
`StoreUnavailable` (a 503 at the route; design §2.5, §8: never a guess at an older layout).

A keyword search over a norm's paragraphs reads a full-text index (SQLite FTS5) of their text and
of where they sit (the volume, part, chapter and section titles, the chapter's authors). The index
is contentless (it keeps no copy of the text) and is written whole at the end of every build, from
the paragraphs the new file holds. A query is a list of words, each read as the start of a word
(`terms`): never the user's text as FTS syntax.

A volume is also read as a book (design 2026-12-12-massimario-volumes): the volumes the store
holds (`catalogue`), a volume's index (`volume_index`) and a chapter whole (`chapter`). Nothing new
is stored for it: where a paragraph sits is in its record, and a volume's skeleton is read from
the first paragraph of each of its sections.

The store is derived: deleting it costs one rebuild, and it is not in `scripts/datakit`.
"""
from __future__ import annotations

import contextlib
try:  # Mac and Linux; Windows (the desktop app's scrapers' process) locks with msvcrt instead
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None
    import msvcrt
import html
import json
import os
import re
import sqlite3
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Iterator, Optional

from ...tools.config import DATA_PATH
from .records import FONTE, VolumeRecords, volume_dict

# 2: the full-text index `paragraphs_fts` (31 October 2026).
SCHEMA_VERSION = 2
STORE_NAME = f"rassegne-v{SCHEMA_VERSION}.sqlite3"
_OLDER = re.compile(r"rassegne-v(\d+)\.sqlite3")

# A record is a JSON text of 1-2 KB, so most rows overflow a 4 KB page: 16 KB pages hold the
# corpus in about 225 MB instead of 270 (measured on the 63 volumes, 31 October 2026).
_SCHEMA = """
PRAGMA page_size = 16384;
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE volumes (
  id INTEGER PRIMARY KEY, titolo TEXT NOT NULL, anno INTEGER NOT NULL, archivio TEXT NOT NULL,
  numero INTEGER, parser_version INTEGER NOT NULL, built_at TEXT NOT NULL, source TEXT NOT NULL,
  report TEXT NOT NULL
);
CREATE TABLE sections (
  id INTEGER NOT NULL, volume_id INTEGER NOT NULL, numero TEXT NOT NULL, titolo TEXT NOT NULL,
  PRIMARY KEY (volume_id, id)
);
CREATE TABLE paragraphs (
  key TEXT PRIMARY KEY, volume_id INTEGER NOT NULL, section_id INTEGER NOT NULL,
  ordine INTEGER NOT NULL, anno INTEGER NOT NULL, archivio TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX paragraphs_by_volume ON paragraphs (volume_id, ordine);
CREATE TABLE norm_links (
  urn TEXT NOT NULL, paragraph_key TEXT NOT NULL, volume_id INTEGER NOT NULL,
  anno INTEGER NOT NULL, archivio TEXT NOT NULL, ordine INTEGER NOT NULL,
  PRIMARY KEY (urn, paragraph_key)
);
CREATE INDEX norm_links_by_urn ON norm_links (urn, anno, archivio, ordine);
CREATE TABLE decision_links (
  decision_key TEXT NOT NULL, paragraph_key TEXT NOT NULL, volume_id INTEGER NOT NULL,
  PRIMARY KEY (decision_key, paragraph_key)
);
CREATE TABLE resolved_acts (year_only_urn TEXT PRIMARY KEY, full_urn TEXT NOT NULL, resolved_at TEXT NOT NULL);
CREATE VIRTUAL TABLE paragraphs_fts USING fts5(
  testo, contesto, content='', prefix='2', tokenize='unicode61 remove_diacritics 2'
);
"""
# The index's rows, one per paragraph by its rowid: the text, and where it sits. `content=''` keeps
# no copy of the text; `prefix='2'` makes the two-letter starts of words cheap. Measured on the 63
# volumes, 31 October 2026: the index adds about 73 MB to their 222; a search within a norm's
# paragraphs takes a few ms, and about 220 ms for eight three-letter starts, the worst the limits
# allow (`services/visualex/CLAUDE.md`). Accents are folded both ways.
_INDEX = """
INSERT INTO paragraphs_fts (rowid, testo, contesto)
SELECT rowid, json_extract(record, '$.text'),
  ifnull(json_extract(record, '$.volume.titolo'), '') || ' ' ||
  ifnull(json_extract(record, '$.parte.titolo'), '') || ' ' ||
  ifnull(json_extract(record, '$.capitolo.nome'), '') || ' ' ||
  ifnull(json_extract(record, '$.capitolo.titolo'), '') || ' ' ||
  ifnull(json_extract(record, '$.sezione.titolo'), '') || ' ' ||
  ifnull((SELECT group_concat(value, ' ') FROM json_each(record, '$.capitolo.autori')), '')
FROM paragraphs
"""

# The limits of a keyword query (the route refuses more): its length, its words, a word's length.
MAX_QUERY_CHARS = 200
MAX_TERMS = 8
MIN_TERM_CHARS = 2
_WORD = re.compile(r"[^\W_]+")
_VOLUME_TABLES = ("volumes", "sections", "paragraphs", "norm_links", "decision_links")
_VOLUME_COLUMN = {"volumes": "id", "sections": "volume_id", "paragraphs": "volume_id",
                  "norm_links": "volume_id", "decision_links": "volume_id"}


class StoreUnavailable(Exception):
    """The store exists but cannot be read, or its schema version is not this code's."""


class StoreBusy(Exception):
    """Another build holds the store."""


def default_path() -> Path:
    """`RASSEGNE_STORE` when set (a file path), else the API's data directory (`DATA_PATH`)."""
    override = os.getenv("RASSEGNE_STORE", "").strip()
    return Path(override) if override else DATA_PATH / "data" / STORE_NAME


# --- Reading --------------------------------------------------------------------------------

@contextlib.contextmanager
def _read(path: Path) -> Iterator[Optional[sqlite3.Connection]]:
    """A read-only connection to the store, or None when there is no store."""
    if not path.is_file():
        yield None
        return
    try:
        conn = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    except sqlite3.Error as exc:
        raise StoreUnavailable(str(exc)) from exc
    try:
        try:
            row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        except sqlite3.Error as exc:
            raise StoreUnavailable(str(exc)) from exc
        if row is None or row[0] != str(SCHEMA_VERSION):
            raise StoreUnavailable(f"schema del deposito sconosciuto: {row[0] if row else None!r}")
        yield conn
    except sqlite3.Error as exc:
        raise StoreUnavailable(str(exc)) from exc
    finally:
        conn.close()


def _record(text: str) -> dict:
    """A stored JSON value; one that does not parse is a store that cannot be read (a 503)."""
    try:
        return json.loads(text)
    except (TypeError, ValueError) as exc:
        raise StoreUnavailable(f"record illeggibile: {exc}") from exc


def terms(query: str) -> list[str]:
    """The words of a keyword query, as the index reads them: letters and digits, the rest a
    separator, words shorter than `MIN_TERM_CHARS` dropped, each once, in the order typed. The
    caller checks the limits (`MAX_QUERY_CHARS`, `MAX_TERMS`)."""
    return list(dict.fromkeys(w for w in _WORD.findall(query) if len(w) >= MIN_TERM_CHARS))


def _match(words: list[str]) -> str:
    """The FTS5 query for `words`: every one, as the start of a word. Each is letters and digits
    only (`terms`), so quoting it leaves no operator, column filter or syntax error to the user."""
    return " ".join(f'"{w}"*' for w in words)


def _empty(urn: str) -> dict:
    return {"urn": urn, "total": 0, "anni": [], "archivi": [], "anno": None, "items": [], "next_cursor": None}


_PRONUNCIA_FIELDS = ("key", "corte", "archivio", "numero", "anno", "sezione", "rv")


# A whole entity, with its semicolon. `html.unescape` alone also reads the old names without one
# (`&parte` → «¶rte»), which would spoil a title that holds a plain «&».
_ENTITY = re.compile(r"&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});")


def _label(text):
    """A title as it reads. The portal writes its titles with HTML entities (`L&apos;ordine
    pubblico`) and the records keep them as they came; a paragraph's text never has any (it comes
    out of the HTML parser). Titles and names only: a paragraph's text is served as stored. On the
    63 volumes (12 December 2026): `&apos;`, `&quot;`, `&laquo;`, `&raquo;`, `&lt;`, `&gt;`, `&amp;`."""
    return _ENTITY.sub(lambda found: html.unescape(found[0]), text) if isinstance(text, str) else text


def _part(parte: Optional[dict]) -> Optional[dict]:
    return {"nome": _label(parte["nome"]), "titolo": _label(parte["titolo"])} if parte else None


def _section(sezione: dict) -> dict:
    return {"id": sezione["id"], "numero": _label(sezione["numero"]), "titolo": _label(sezione["titolo"])}


def _authors(capitolo: Optional[dict]) -> list[str]:
    return [_label(name) for name in capitolo["autori"]] if capitolo else []


def _decisions(record: dict) -> list[dict]:
    return [{k: d.get(k) for k in _PRONUNCIA_FIELDS} for d in record.get("decisioni", [])]


def _item(record: dict, urn: str) -> dict:
    """A record as the panel reads it (`RassegnePasso`); no `label` on a decision: the web
    writes it from the fields (design §5)."""
    capitolo = record.get("capitolo")
    volume = record["volume"]
    return {
        "id": record["paragraph_key"], "anno": record["anno"], "archivio": record["archivio"],
        "volume": {**volume, "titolo": _label(volume["titolo"])}, "parte": _part(record.get("parte")),
        "capitolo": {"nome": _label(capitolo["nome"]), "titolo": _label(capitolo["titolo"])} if capitolo else None,
        "sezione": _section(record["sezione"]), "autori": _authors(capitolo),
        "url": record["url"], "testo": record["text"],
        "evidenziazioni": [
            {"start": n["start"], "end": n["end"], "citazione": n["citazione"], "comma": n.get("comma")}
            for n in record.get("norme", []) if n["urn"] == urn
        ],
        "pronunce": _decisions(record),
        "fonte": record["fonte"],
    }


# Only the paragraphs in the index's answer: read as a set of rowids that the norm's own
# paragraphs are checked against (the norm's links come first, so a common word costs one pass
# over the index's list for it, not a lookup of every paragraph that holds it).
_IN_INDEX = " AND p.rowid IN (SELECT rowid FROM paragraphs_fts WHERE paragraphs_fts MATCH ?)"
_LINKS = "norm_links n JOIN paragraphs p ON p.key = n.paragraph_key"


def by_norma(path: Path, urn: str, *, anno: Optional[int], archivio: Optional[str],
             offset: int, limit: int, words: Optional[list[str]] = None) -> dict:
    """The paragraphs citing `urn` (already the norm's identity), grouped by year, newest year
    first: the page of `anno` when it has paragraphs, else of the newest year. With `words`
    (from `terms`), only the paragraphs holding every one of them: the counts, the archives and
    the pages alike."""
    with _read(path) as conn:
        if conn is None:
            return _empty(urn)
        source = _LINKS if words else "norm_links n"
        where, params = "n.urn = ?", [urn]
        if words:
            where, params = where + _IN_INDEX, params + [_match(words)]
        # one pass for the years and the archives (the index is read once for both)
        groups = conn.execute(
            f"SELECT n.anno, n.archivio, COUNT(*) FROM {source} WHERE {where} GROUP BY n.anno, n.archivio",
            params).fetchall()
        archivi = sorted({g[1] for g in groups if g[1]})
        counts: dict[int, int] = {}
        for year, kind, count in groups:
            if not archivio or kind == archivio:
                counts[year] = counts.get(year, 0) + count
        if not counts:
            return _empty(urn)
        if archivio:
            where, params = where + " AND n.archivio = ?", params + [archivio]
        years = sorted(counts, reverse=True)
        target = anno if anno in counts else years[0]
        rows = conn.execute(
            f"SELECT p.record FROM {_LINKS} WHERE {where} AND n.anno = ? ORDER BY n.ordine LIMIT ? OFFSET ?",
            params + [target, limit + 1, offset]).fetchall()
    page = [_record(r[0]) for r in rows[:limit]]
    return {
        "urn": urn,
        "total": sum(counts.values()),
        "anni": [{"anno": y, "passi": counts[y]} for y in years],
        "archivi": archivi,
        "anno": target,
        "items": [_item(record, urn) for record in page],
        "next_cursor": str(offset + limit) if len(rows) > limit else None,
    }


def _articles(record: dict) -> list[dict]:
    """The articles a paragraph cites, each once, in the order the text first cites them: the
    norm's URN and the words that cite it there. An act cited without an article is left out."""
    seen: dict[str, dict] = {}
    for norm in sorted(record.get("norme", []), key=lambda n: n["start"]):
        if norm.get("articolo") and norm["urn"] not in seen:
            seen[norm["urn"]] = {"urn": norm["urn"], "citazione": norm["citazione"]}
    return list(seen.values())


# The matches with what sorts and counts them, read once (`MATERIALIZED`, SQLite 3.35+): one row per
# archive and year with its count (rowid NULL), then the page's rowids, newest review first or oldest
# first (`{order}`, only ASC or DESC), each volume in reading order.
_SEARCH = """
WITH hits AS MATERIALIZED (
  SELECT p.rowid AS id, p.archivio, p.anno, p.volume_id, p.ordine FROM paragraphs p
  WHERE p.rowid IN (SELECT rowid FROM paragraphs_fts WHERE paragraphs_fts MATCH ?)
)
SELECT NULL, archivio, anno, COUNT(*) FROM hits GROUP BY archivio, anno
UNION ALL
SELECT * FROM (SELECT id, NULL, NULL, NULL FROM hits {keep}ORDER BY anno {order}, volume_id {order}, ordine LIMIT ? OFFSET ?)
"""


def search(path: Path, words: list[str], *, archivio: Optional[str], offset: int, limit: int,
           anno_dal: Optional[int] = None, anno_al: Optional[int] = None, ascending: bool = False) -> dict:
    """The paragraphs of every volume holding each of `words` (from `terms`), newest review first
    (oldest first with `ascending`), then in reading order (design 2026-11-01-rassegne-search-page
    §2). `anno_dal` and `anno_al` keep the reviews of those years. `archivi` counts the matches of
    each archive in those years whatever `archivio` keeps; `anni` counts the matches of each year
    in the archive kept, whatever the years kept (the chips of a year filter); `volumi` is how many
    volumes the store holds, so a store not built (0) is told apart from a search that finds
    nothing. The page's rowids are chosen first and their records read after, so the sort never
    carries the prose."""
    with _read(path) as conn:
        if conn is None:
            return {"total": 0, "volumi": 0, "archivi": [], "anni": [], "items": [], "next_cursor": None}
        (volumi,) = conn.execute("SELECT COUNT(*) FROM volumes").fetchone()
        clauses, params = [], []
        if archivio:
            clauses.append("archivio = ?")
            params.append(archivio)
        if anno_dal is not None:
            clauses.append("anno >= ?")
            params.append(anno_dal)
        if anno_al is not None:
            clauses.append("anno <= ?")
            params.append(anno_al)
        keep = f"WHERE {' AND '.join(clauses)} " if clauses else ""
        order = "ASC" if ascending else "DESC"
        # One statement, so the index is read once for the counts and the page alike.
        rows = conn.execute(_SEARCH.format(keep=keep, order=order),
                            [_match(words), *params, limit + 1, offset]).fetchall()
        groups = [(kind, year, count) for rowid, kind, year, count in rows if rowid is None]
        in_years = [(kind, year, count) for kind, year, count in groups
                    if (anno_dal is None or year >= anno_dal) and (anno_al is None or year <= anno_al)]
        counts: dict[str, int] = {}
        for kind, _year, count in in_years:
            counts[kind] = counts.get(kind, 0) + count
        per_year: dict[int, int] = {}
        for kind, year, count in groups:
            if not archivio or kind == archivio:
                per_year[year] = per_year.get(year, 0) + count
        rowids = [rowid for rowid, _, _, _ in rows if rowid is not None]
        page = rowids[:limit]
        by_rowid = dict(conn.execute(
            f"SELECT rowid, record FROM paragraphs WHERE rowid IN ({','.join('?' * len(page))})",
            page).fetchall()) if page else {}
    total = counts.get(archivio, 0) if archivio else sum(counts.values())
    items = []
    for rowid in page:
        record = _record(by_rowid[rowid])
        items.append({**_item(record, ""), "articoli": _articles(record)})
    return {
        "total": total,
        "volumi": volumi,
        "archivi": [{"archivio": kind, "passi": counts[kind]} for kind in sorted(k for k in counts if k)],
        "anni": [{"anno": year, "passi": per_year[year]} for year in sorted(per_year, reverse=True)],
        "items": items,
        "next_cursor": str(offset + limit) if len(rowids) > limit else None,
    }


def volume_records(path: Path, volume_id: int) -> Optional[dict]:
    """A volume's records in reading order, with its parse report; None when the store does not
    hold it (or there is no store)."""
    with _read(path) as conn:
        if conn is None:
            return None
        row = conn.execute(
            "SELECT id, titolo, anno, archivio, numero, parser_version, built_at, source, report "
            "FROM volumes WHERE id = ?", (volume_id,)).fetchone()
        if row is None:
            return None
        records = [_record(r[0]) for r in conn.execute(
            "SELECT record FROM paragraphs WHERE volume_id = ? ORDER BY ordine", (volume_id,))]
        report = _record(row[8])
    return {
        "volume": {"id": row[0], "titolo": row[1], "anno": row[2], "archivio": row[3], "numero": row[4]},
        "parser_version": row[5], "built_at": row[6], "source": row[7],
        "report": report, "records": records,
    }


def list_volumes(path: Path) -> list[dict]:
    with _read(path) as conn:
        if conn is None:
            return []
        return [
            {"id": r[0], "titolo": r[1], "anno": r[2], "archivio": r[3], "numero": r[4],
             "parser_version": r[5], "built_at": r[6], "source": r[7], "paragrafi": r[8]}
            for r in conn.execute(
                "SELECT v.id, v.titolo, v.anno, v.archivio, v.numero, v.parser_version, v.built_at, v.source, "
                "(SELECT COUNT(*) FROM paragraphs p WHERE p.volume_id = v.id) FROM volumes v ORDER BY v.id")
        ]


# --- The volumes, read as books (design 2026-12-12-massimario-volumes) ------------------------

_ARCHIVES = {"civile": 0, "penale": 1}  # then the volume of both

# A volume's sections in reading order, each with its first and last paragraph, how many it holds
# and where it sits, read from its first paragraph's record alone: one JSON read a section, never
# one a paragraph (the largest volume has 4,047 paragraphs in 365 sections). `CROSS JOIN` is
# SQLite's way to fix the order of a join: the sections first, then one indexed read each. Left to
# itself the planner walks the volume's paragraphs once per section (3.7 s on that volume, not 6 ms).
_SKELETON = """
WITH runs AS MATERIALIZED (
  SELECT section_id, MIN(ordine) AS primo, MAX(ordine) AS ultimo, COUNT(*) AS passi
  FROM paragraphs WHERE volume_id = ?1 GROUP BY section_id
)
SELECT r.primo, r.ultimo, r.passi, json_extract(p.record, '$.parte'),
  json_extract(p.record, '$.capitolo'), json_extract(p.record, '$.sezione')
FROM runs r CROSS JOIN paragraphs p ON p.volume_id = ?1 AND p.ordine = r.primo
ORDER BY r.primo
"""


@dataclass
class _Unit:
    """What is read in one go: a chapter, or a section outside any chapter alone."""
    parte: Optional[dict]
    capitolo: Optional[dict]
    sezioni: list[dict]
    primo: int
    ultimo: int

    @property
    def passi(self) -> int:
        return sum(s["passi"] for s in self.sezioni)

    def chapter(self) -> Optional[dict]:
        c = self.capitolo
        return {"id": c["id"], "nome": _label(c["nome"]), "titolo": _label(c["titolo"]),
                "autori": _authors(c)} if c else None

    def ref(self) -> dict:
        """The unit as a link to it: its first section, which `chapter` reads it by, what it is
        (a chapter, or a section outside any) and its name (a section's is its number and title)."""
        first = self.sezioni[0]
        named = self.chapter()
        if named is None:
            return {"sezione": first["id"], "tipo": "sezione", "nome": first["numero"], "titolo": first["titolo"]}
        return {"sezione": first["id"], "tipo": "capitolo", "nome": named["nome"], "titolo": named["titolo"]}


def _volume(conn: sqlite3.Connection, volume_id: int) -> Optional[dict]:
    row = conn.execute("SELECT id, titolo, anno, archivio, numero FROM volumes WHERE id = ?", (volume_id,)).fetchone()
    if row is None:
        return None
    return {"id": row[0], "anno": row[2], "archivio": row[3], "numero": row[4], "titolo": _label(row[1])}


def _units(conn: sqlite3.Connection, volume_id: int) -> list[_Unit]:
    """A volume's units in reading order. A chapter is the run of sections that name it; a section
    that names none is a unit of its own."""
    units: list[_Unit] = []
    for primo, ultimo, passi, parte, capitolo, sezione in conn.execute(_SKELETON, (volume_id,)):
        parte = _record(parte) if parte is not None else None
        capitolo = _record(capitolo) if capitolo is not None else None
        section = {**_section(_record(sezione)), "passi": passi}
        last = units[-1] if units else None
        if capitolo is not None and last is not None and last.capitolo is not None \
                and last.capitolo["id"] == capitolo["id"]:
            last.sezioni.append(section)
            last.ultimo = ultimo
        else:
            units.append(_Unit(parte, capitolo, [section], primo, ultimo))
    return units


def catalogue(path: Path) -> list[dict]:
    """The volumes the store holds, as a reader lists them: newest review first, a year's civil
    volumes before its penal ones, then by number. [] when there is no store."""
    with _read(path) as conn:
        if conn is None:
            return []
        rows = conn.execute(
            "SELECT v.id, v.titolo, v.anno, v.archivio, v.numero, "
            "(SELECT COUNT(*) FROM paragraphs p WHERE p.volume_id = v.id) FROM volumes v").fetchall()
    rows.sort(key=lambda r: (-r[2], _ARCHIVES.get(r[3], len(_ARCHIVES)), r[4] or 0, r[0]))
    return [{"id": r[0], "anno": r[2], "archivio": r[3], "numero": r[4], "titolo": _label(r[1]), "passi": r[5]}
            for r in rows]


def volume_index(path: Path, volume_id: int) -> Optional[dict]:
    """A volume's index: its parts in reading order, each with its chapters and their sections,
    and how many paragraphs each holds. A section outside any chapter comes as an entry with no
    chapter (`id` null, no name) holding that section alone; what sits outside any part comes
    under a part with no name. None when the store does not hold the volume (or there is no store)."""
    with _read(path) as conn:
        if conn is None:
            return None
        volume = _volume(conn, volume_id)
        if volume is None:
            return None
        units = _units(conn, volume_id)
    parts: list[dict] = []
    current: Optional[dict] = None
    for unit in units:
        if not parts or unit.parte != current:
            current = unit.parte
            parts.append({**(_part(current) or {"nome": None, "titolo": None}), "capitoli": []})
        chapter = unit.chapter() or {"id": None, "nome": "", "titolo": "", "autori": []}
        parts[-1]["capitoli"].append({**chapter, "passi": unit.passi, "sezioni": unit.sezioni})
    return {"volume": {**volume, "passi": sum(u.passi for u in units)}, "parti": parts}


def chapter(path: Path, volume_id: int, section_id: int) -> Optional[dict]:
    """The chapter that holds a section, whole and in reading order: its sections, each with its
    paragraphs (the text as the other readers serve it, the articles and the decisions it cites),
    and the units before and after it in the volume. A section outside any chapter is read alone.
    None when the store does not hold the volume or the section (or there is no store)."""
    with _read(path) as conn:
        if conn is None:
            return None
        volume = _volume(conn, volume_id)
        if volume is None:
            return None
        units = _units(conn, volume_id)
        at = next((i for i, u in enumerate(units) if any(s["id"] == section_id for s in u.sezioni)), None)
        if at is None:
            return None
        unit = units[at]
        rows = conn.execute(
            "SELECT section_id, record FROM paragraphs WHERE volume_id = ? AND ordine BETWEEN ? AND ? ORDER BY ordine",
            (volume_id, unit.primo, unit.ultimo)).fetchall()
    items: dict[int, list[dict]] = {}
    urls: dict[int, str] = {}
    archivio = volume["archivio"]
    for section, text in rows:
        record = _record(text)
        # in the volume of both archives a chapter is civil or penal by its titles
        archivio = record["archivio"]
        urls.setdefault(section, record["url"])
        items.setdefault(section, []).append({
            "id": record["paragraph_key"], "testo": record["text"],
            "articoli": _articles(record), "pronunce": _decisions(record),
        })
    return {
        "volume": volume,
        "archivio": archivio,
        "parte": _part(unit.parte),
        "capitolo": unit.chapter(),
        "sezioni": [{"id": s["id"], "numero": s["numero"], "titolo": s["titolo"], "url": urls[s["id"]],
                     "items": items[s["id"]]} for s in unit.sezioni],
        "passi": unit.passi,
        "precedente": units[at - 1].ref() if at > 0 else None,
        "successivo": units[at + 1].ref() if at + 1 < len(units) else None,
        "fonte": FONTE,
    }


def known_resolutions(path: Path) -> dict[str, str]:
    """Year-only URNs the store has already resolved: a rebuild does not ask Normattiva again."""
    with _read(path) as conn:
        if conn is None:
            return {}
        return dict(conn.execute("SELECT year_only_urn, full_urn FROM resolved_acts").fetchall())


# --- Writing --------------------------------------------------------------------------------

@contextlib.contextmanager
def _build_lock(path: Path) -> Iterator[None]:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path.with_name(path.name + ".lock"), "w") as handle:
        try:
            _lock(handle)
        except (BlockingIOError, PermissionError) as exc:  # flock's EWOULDBLOCK, msvcrt's EACCES: another build holds it
            raise StoreBusy(f"un'altra costruzione del deposito è in corso: {path}") from exc
        try:
            yield
        finally:
            _unlock(handle)


def _lock(handle) -> None:
    """An exclusive lock on the open file, never waiting: Mac and Linux `flock`, Windows `msvcrt.locking`."""
    if fcntl is not None:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    else:  # pragma: no cover - Windows
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)


def _unlock(handle) -> None:
    if fcntl is not None:
        fcntl.flock(handle, fcntl.LOCK_UN)
    else:  # pragma: no cover - Windows
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _insert_volume(conn: sqlite3.Connection, volume: VolumeRecords, source: str, built_at: str) -> None:
    meta = volume.meta
    v = volume_dict(meta)
    conn.execute("INSERT INTO volumes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                 (v["id"], v["titolo"], v["anno"], v["archivio"], v["numero"],
                  volume.report["parser_version"], built_at, source,
                  json.dumps(volume.report, ensure_ascii=False, sort_keys=True)))
    sections: dict[int, tuple] = {}
    for record in volume.records:
        section = record["sezione"]
        sections.setdefault(section["id"], (section["id"], meta.volume_id, section["numero"], section["titolo"]))
        key = record["paragraph_key"]
        conn.execute("INSERT INTO paragraphs VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (key, meta.volume_id, section["id"], record["ordine"], record["anno"], record["archivio"],
                      json.dumps(record, ensure_ascii=False, separators=(",", ":"))))
        conn.executemany("INSERT INTO norm_links VALUES (?, ?, ?, ?, ?, ?)",
                         [(urn, key, meta.volume_id, record["anno"], record["archivio"], record["ordine"])
                          for urn in sorted({n["urn"] for n in record["norme"]})])
        conn.executemany("INSERT INTO decision_links VALUES (?, ?, ?)",
                         [(k, key, meta.volume_id)
                          for k in dict.fromkeys(d["key"] for d in record["decisioni"] if d["key"])])
    conn.executemany("INSERT INTO sections VALUES (?, ?, ?, ?)", list(sections.values()))


class Rewrite:
    """A new store being written beside the current one: `add` volumes and `remember`
    resolutions, then `rewrite`'s exit puts it in place whole; on an error nothing changes."""

    def __init__(self, conn: sqlite3.Connection, built_at: str, replacing: set[int]) -> None:
        self._conn, self._built_at, self._replacing = conn, built_at, replacing
        self._added: set[int] = set()

    def add(self, volume: VolumeRecords, source: str) -> None:
        volume_id = volume.meta.volume_id
        if volume_id not in self._replacing or volume_id in self._added:
            raise ValueError(f"volume {volume_id} non annunciato, o già aggiunto")
        _insert_volume(self._conn, volume, source, self._built_at)
        self._added.add(volume_id)

    def remember(self, resolved: dict[str, Optional[str]]) -> None:
        self._conn.executemany("INSERT OR REPLACE INTO resolved_acts VALUES (?, ?, ?)",
                               [(k, v, self._built_at) for k, v in sorted(resolved.items()) if v])


@contextlib.contextmanager
def rewrite(path: Path, replacing: Iterable[int]) -> Iterator[Rewrite]:
    """Copy the current store without the volumes in `replacing` into a temporary file beside
    it, let the caller add volumes, then put the file in place whole and delete the stores of
    older schema versions. A current store that cannot be read stops the build (its volumes
    would be lost): delete it, or move it away, and build again."""
    replacing = set(replacing)
    with _build_lock(path):
        built_at = _now()
        fd, tmp_name = tempfile.mkstemp(prefix=".rassegne-", suffix=".sqlite3.tmp", dir=path.parent)
        os.close(fd)
        tmp = Path(tmp_name)
        try:
            conn = sqlite3.connect(tmp.as_uri(), uri=True)
            try:
                conn.executescript(_SCHEMA)
                conn.execute("INSERT INTO meta VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
                conn.commit()
                with _read(path) as current:  # refuses a store it cannot read
                    readable = current is not None
                if readable:
                    _copy(path, conn, replacing)
                yield Rewrite(conn, built_at, replacing)
                # the index of every paragraph the new file holds, copied and added alike
                conn.execute(_INDEX)
                conn.execute("INSERT INTO paragraphs_fts (paragraphs_fts) VALUES ('optimize')")
                conn.commit()
            finally:
                conn.close()
            os.chmod(tmp, 0o644)
            os.replace(tmp, path)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    for older in path.parent.iterdir():
        found = _OLDER.fullmatch(older.name)
        if found and int(found.group(1)) < SCHEMA_VERSION:  # a newer release's store is left alone
            older.unlink(missing_ok=True)


def _copy(path: Path, conn: sqlite3.Connection, replacing: set[int]) -> None:
    """The current store's volumes but `replacing`, and every known resolution, copied inside
    SQLite (the corpus never passes through Python's memory)."""
    conn.execute("ATTACH DATABASE ? AS cur", (f"{path.resolve().as_uri()}?mode=ro",))
    try:
        # ints only, so the list is safe to write into the statement; with none to drop there is no
        # WHERE at all (`NOT IN (NULL)` would keep nothing)
        dropped = ",".join(str(int(v)) for v in sorted(replacing))
        for table in _VOLUME_TABLES:
            where = f" WHERE {_VOLUME_COLUMN[table]} NOT IN ({dropped})" if dropped else ""
            conn.execute(f"INSERT INTO main.{table} SELECT * FROM cur.{table}{where}")
        conn.execute("INSERT INTO main.resolved_acts SELECT * FROM cur.resolved_acts")
        conn.commit()
    finally:
        conn.execute("DETACH DATABASE cur")


def write_volumes(path: Path, volumes: list[tuple[VolumeRecords, str]],
                  resolved: Optional[dict[str, Optional[str]]] = None) -> None:
    """Put `volumes` (each with the source it was read from) in the store, replacing those
    volumes if present and keeping every other one; `resolved` joins the known resolutions."""
    ids = [v.meta.volume_id for v, _ in volumes]
    if len(set(ids)) != len(ids):
        raise ValueError("lo stesso volume due volte")
    with rewrite(path, ids) as new:
        for volume, source in volumes:
            new.add(volume, source)
        new.remember(resolved or {})


def remove_volumes(path: Path, volume_ids: Iterable[int]) -> None:
    """Take volumes out of the store (all their paragraphs and links), keeping the others."""
    if not path.is_file():
        return
    with rewrite(path, volume_ids):
        pass
