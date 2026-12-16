"""The norms read, counted per norm and day (design 2026-12-15-norm-reading-counts).

The store keeps the norm, the day and the number of readers only; a reader counts once per norm and
day, told by in-memory digests under a daily salt; the exports hold the rows read by at least three;
the two reading routes count each article they hand back with its text, and nothing when counting is
off, when a reading fails or when the store cannot be written.
"""
import asyncio
import csv
import io
import json
import sqlite3

import pytest

from visualex_api.services.readings import __main__ as cli
from visualex_api.services.readings import store
from tests.test_request_logs import CIVIL_CODE, LAW_241, client, isolated  # noqa: F401 (fixtures)

READER = {"X-Forwarded-For": "203.0.113.7"}  # what the ingress adds to every request it passes on
ANOTHER = {"X-Forwarded-For": "198.51.100.4"}


@pytest.fixture(autouse=True)
def fresh_day():
    store._today_seen.update(day=None, salt=b"", seen=set())
    yield
    store._today_seen.update(day=None, salt=b"", seen=set())

NORM = {"tipo_atto": "codice civile", "data": "1942-03-16", "numero_atto": "262", "allegato": None,
        "numero_articolo": "2043", "versione": "vigente", "data_versione": None,
        "urn": "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262:2~art2043!vig=2026-12-15"}


def _result(**norma):
    return {"article_text": "Qualunque fatto doloso o colposo…", "norma_data": {**NORM, **norma}}


@pytest.fixture
def path(tmp_path, monkeypatch):
    file = tmp_path / "letture.sqlite3"
    monkeypatch.setenv("READING_COUNTS_STORE", str(file))
    monkeypatch.setenv("READING_COUNTS", "on")
    return file


def _rows(file):
    db = sqlite3.connect(file)
    try:
        return db.execute("SELECT giorno, tipo_atto, numero_articolo, urn, letture FROM letture ORDER BY 1, 3").fetchall()
    finally:
        db.close()


def test_a_reading_is_the_norm_without_its_version():
    reading = store.reading_of(_result(versione="originale", data_versione="2019-01-01"))
    assert reading == {"tipo_atto": "codice civile", "data": "1942-03-16", "numero_atto": "262", "allegato": "",
                       "numero_articolo": "2043",
                       "urn": "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262:2~art2043"}


@pytest.mark.parametrize("ending", ["!vig=", "!vig=2019-01-01", "@originale", ""])
def test_the_urn_loses_the_version_asked_for(ending):
    base = NORM["urn"].split("!vig=")[0]
    assert store.reading_of(_result(urn=base + ending))["urn"] == base


def test_only_a_request_through_the_ingress_is_a_readers():
    assert store.from_a_reader(READER)
    assert not store.from_a_reader({})
    assert not store.from_a_reader({"X-Forwarded-For": "  "})


SECRET = "a-monitor-secret-of-thirty-two-c"


def test_the_plancias_check_is_not_a_reader(tmp_path, monkeypatch):
    token = tmp_path / "monitor-token"
    monkeypatch.setenv("READING_COUNTS_MONITOR_TOKEN_FILE", str(token))
    monitor = {**READER, "X-Lexcraft-Monitor": SECRET}
    assert store.from_a_reader(monitor)  # no secret file: the header means nothing
    token.write_text(SECRET + "\n")
    assert not store.from_a_reader(monitor)
    assert store.from_a_reader({**READER, "X-Lexcraft-Monitor": "a-guess-of-the-same-length-00000"})
    assert store.from_a_reader(READER)
    token.write_text("short")  # under 24 characters is no secret: every header counts as a reader's
    assert store.from_a_reader({**READER, "X-Lexcraft-Monitor": "short"})


def test_yesterday_is_romes(monkeypatch):
    monkeypatch.setattr(store, "today", lambda: "2027-01-01")
    assert cli._day("yesterday") == "2026-12-31"
    assert cli._day("2026-12-14") == "2026-12-14"


def test_the_day_is_romes_not_the_machines(monkeypatch):
    from datetime import datetime, timezone

    class Late(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 14, 23, 30, tzinfo=timezone.utc).astimezone(tz)
    monkeypatch.setattr(store, "datetime", Late)
    assert store.today() == "2026-12-15"


def test_a_reader_counts_once_per_norm_and_day():
    reading, other = store.reading_of(_result()), store.reading_of(_result(numero_articolo="2044"))
    assert store.first_today("203.0.113.7", reading, "2026-12-14")
    assert not store.first_today("203.0.113.7", reading, "2026-12-14")
    assert store.first_today("203.0.113.7", other, "2026-12-14")
    assert store.first_today("198.51.100.4", reading, "2026-12-14")
    salt = store._today_seen["salt"]
    # A new day: a new random salt, the day before forgotten.
    assert store.first_today("203.0.113.7", reading, "2026-12-15")
    assert store._today_seen["salt"] != salt and len(store._today_seen["seen"]) == 1
    # The set holds digests only, never an address.
    assert all(isinstance(d, bytes) and len(d) == 16 for d in store._today_seen["seen"])


def test_a_full_set_counts_nothing_more(monkeypatch):
    monkeypatch.setattr(store, "MAX_SEEN", 1)
    reading = store.reading_of(_result())
    assert store.first_today("203.0.113.7", reading, "2026-12-14")
    assert not store.first_today("198.51.100.4", reading, "2026-12-14")


def test_the_backup_is_a_whole_copy(path, tmp_path):
    reading = store.reading_of(_result())
    store.add([reading] * 4, day="2026-12-14")
    target = tmp_path / "copia" / "letture.sqlite3"
    assert cli.main(["backup", "--to", str(target)]) == 0
    assert _rows(target) == _rows(path)


@pytest.mark.parametrize("result", [
    {"error": "Article not found", "norma_data": NORM},
    {"article_text": "", "norma_data": NORM},
    {"article_text": "   ", "norma_data": NORM},
    {"article_text": "testo"},
    {"error": "Caricamento interrotto", "kind": "time_budget", "missing": ["1"]},
    {"article_text": "testo", "norma_data": {**NORM, "numero_articolo": None}},
    "not a result",
])
def test_what_is_not_a_reading(result):
    assert store.reading_of(result) is None


def test_the_store_adds_per_norm_and_day(path):
    reading = store.reading_of(_result())
    store.add([reading, reading], day="2026-12-14")
    store.add([reading], day="2026-12-15")
    store.add([store.reading_of(_result(numero_articolo="2044"))], day="2026-12-15")
    assert [(g, n, c) for g, _, n, _, c in _rows(path)] == [
        ("2026-12-14", "2043", 2), ("2026-12-15", "2043", 1), ("2026-12-15", "2044", 1)]
    # Nothing but the norm, the day and the count: no column for a reader, an address or a time.
    db = sqlite3.connect(path)
    columns = [row[1] for row in db.execute("PRAGMA table_info(letture)")]
    db.close()
    assert columns == ["giorno", "tipo_atto", "data", "numero_atto", "allegato", "numero_articolo", "urn", "letture"]


def test_the_exports_hold_only_norms_read_three_times_that_day(path, capsys):
    often, twice = store.reading_of(_result()), store.reading_of(_result(numero_articolo="2044"))
    store.add([often] * 5 + [twice] * 2, day="2026-12-14")
    store.add([twice], day="2026-12-15")  # three over two days: still under the floor each day
    store.add([often] * 3, day="2026-11-30")

    assert [(item["numero_articolo"], item["letture"]) for item in store.top("2026-12-14", 10)] == [("2043", 5)]
    assert store.top("2026-12-15", 10) == []

    rows = list(csv.reader(io.StringIO(store.month_csv("2026-12"))))
    assert rows[0] == ["giorno", "tipo_atto", "data", "numero_atto", "allegato", "numero_articolo", "urn", "letture"]
    assert [(r[0], r[5], r[7]) for r in rows[1:]] == [("2026-12-14", "2043", "5")]

    assert cli.main(["top", "--day", "2026-12-14", "--limit", "1"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert [json.loads(line)["letture"] for line in lines] == [5]
    assert cli.main(["month", "--month", "2026-11"]) == 0
    assert capsys.readouterr().out.count("\n") == 2


def test_the_floor_is_not_an_argument():
    with pytest.raises(SystemExit):
        cli.main(["top", "--day", "2026-12-14", "--min", "1"])


def test_the_exports_of_a_missing_store_are_empty(tmp_path):
    assert store.top("2026-12-14", 10, tmp_path / "none.sqlite3") == []
    assert store.month_csv("2026-12", tmp_path / "none.sqlite3").count("\n") == 1


async def _settled():
    while store._pending:
        await asyncio.gather(*list(store._pending))


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["/fetch_article_text", "/stream_article_text"])
async def test_the_reading_routes_count_what_they_hand_back(isolated, client, path, route, monkeypatch):
    import app as app_module
    monkeypatch.setattr(app_module, "TRUSTED_PROXIES", 1)  # the deployment's: the ingress
    for headers in (READER, READER, ANOTHER):  # the same reader twice counts once
        response = await client.post(route, json=CIVIL_CODE, headers=headers)
        assert response.status_code == 200
        await response.get_data(as_text=True)
    # An article whose page cannot be reached is no reading.
    response = await client.post(route, json={**LAW_241, "article": "3"}, headers=READER)
    await response.get_data(as_text=True)
    await _settled()
    rows = _rows(path)
    assert [(tipo, numero, count) for _, tipo, numero, _, count in rows] == [("codice civile", "2043", 2)]
    assert rows[0][0] == store.today()


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["/fetch_article_text", "/stream_article_text"])
async def test_a_call_from_inside_the_stack_is_not_counted(isolated, client, path, route):
    # The saved norms' watcher and MERL-T call the scrapers directly, with no X-Forwarded-For.
    response = await client.post(route, json=CIVIL_CODE)
    assert "Qualunque fatto" in await response.get_data(as_text=True)
    await _settled()
    assert not path.exists()


@pytest.mark.asyncio
async def test_the_plancias_check_is_not_counted(isolated, client, path, tmp_path, monkeypatch):
    token = tmp_path / "monitor-token"
    token.write_text(SECRET)
    monkeypatch.setenv("READING_COUNTS_MONITOR_TOKEN_FILE", str(token))
    response = await client.post("/fetch_article_text", json=CIVIL_CODE,
                                 headers={**READER, "X-Lexcraft-Monitor": SECRET})
    assert "Qualunque fatto" in await response.get_data(as_text=True)
    await _settled()
    assert not path.exists()


@pytest.mark.asyncio
async def test_nothing_is_counted_when_counting_is_off(isolated, client, path, monkeypatch):
    monkeypatch.delenv("READING_COUNTS")
    response = await client.post("/fetch_article_text", json=CIVIL_CODE, headers=READER)
    assert response.status_code == 200
    await _settled()
    assert not path.exists()


@pytest.mark.asyncio
async def test_a_store_that_cannot_be_written_never_fails_a_reading(isolated, client, tmp_path, monkeypatch):
    blocker = tmp_path / "a-file"
    blocker.write_text("")
    monkeypatch.setenv("READING_COUNTS", "on")
    monkeypatch.setenv("READING_COUNTS_STORE", str(blocker / "letture.sqlite3"))
    response = await client.post("/fetch_article_text", json=CIVIL_CODE, headers=READER)
    body = await response.get_data(as_text=True)
    assert response.status_code == 200 and "Qualunque fatto" in body
    await _settled()
