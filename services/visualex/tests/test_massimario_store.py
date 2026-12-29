"""The reviews' store, its build command and its routes (design 2026-10-30-rassegne-without-merlt
§2, §3 (a), §10; the volumes read as books, design 2026-12-12-massimario-volumes), on synthetic
volumes. No request leaves: the year-only acts come resolved, or the build is told not to ask."""
import copy
import json
import re
import sqlite3

import pytest

from app import NormaController
from tests.massimario_fixture import volume_9001
from visualex_api.services.massimario import build as build_cli
from visualex_api.services.massimario import store
from visualex_api.services.massimario.records import build_records
from visualex_api.services.massimario.rv_bands import RvBands
from visualex_api.services.massimario.urns import NORMATTIVA_PREFIX

BANDS = RvBands({("civile", 2024): (669000, 673000)})
RESOLVED = {"urn:nir:stato:legge:1983;184": "urn:nir:stato:legge:1983-05-04;184"}
CC_2043 = NORMATTIVA_PREFIX + "urn:nir:stato:regio.decreto:1942-03-16;262:2~art2043"
CC_1453 = NORMATTIVA_PREFIX + "urn:nir:stato:regio.decreto:1942-03-16;262:2~art1453"


def volume(volume_id=9001, year=2024, kind="CIVILE"):
    """The synthetic volume, renumbered: another volume id (its elements too) and another year."""
    raw = volume_9001()
    text = json.dumps(raw).replace("9001", str(volume_id))
    raw = json.loads(text)
    raw["volume_id"] = volume_id
    raw["index"]["items"][0]["text"] = f"Massimario {year} {kind} Vol. 1"
    raw["capitoli"] = {int(k): v for k, v in raw["capitoli"].items()}
    raw["sezioni"] = {int(k): v for k, v in raw["sezioni"].items()}
    return raw


def records(raw=None):
    return build_records(raw or volume(), resolved=RESOLVED, bands=BANDS)


@pytest.fixture
def path(tmp_path):
    return tmp_path / store.STORE_NAME


def read(path, urn=CC_2043, **kw):
    return store.by_norma(path, urn, **{"anno": None, "archivio": None, "offset": 0, "limit": 10, **kw})


# --- Reading ----------------------------------------------------------------------------------

def test_no_store_reads_as_no_paragraph(path):
    assert read(path) == {"urn": CC_2043, "total": 0, "anni": [], "archivi": [], "anno": None,
                          "items": [], "next_cursor": None}
    assert store.volume_records(path, 9001) is None and store.list_volumes(path) == []


def test_a_norm_cited_by_stored_paragraphs(path):
    store.write_volumes(path, [(records(), "archivio")])
    answer = read(path)
    assert answer["total"] == 2 and answer["anni"] == [{"anno": 2024, "passi": 2}]
    assert answer["archivi"] == ["civile"] and answer["anno"] == 2024 and answer["next_cursor"] is None
    first, second = answer["items"]
    assert first["id"] == "massimario|9001|9111|0" and second["id"] == "massimario|9001|9121|0"
    assert set(first) == {"id", "anno", "archivio", "volume", "parte", "capitolo", "sezione", "autori",
                          "url", "testo", "evidenziazioni", "pronunce", "fonte"}
    assert first["capitolo"] == {"nome": "CAPITOLO I", "titolo": "LA RESPONSABILITÀ"}
    assert first["autori"] == ["Anna Rossi", "Bruno Verdi"]
    (mark,) = first["evidenziazioni"]
    assert first["testo"][mark["start"]:mark["end"]] == "art. 2043 c.c." and mark["comma"] is None
    assert first["pronunce"][0] == {"key": "cassazione:civile:1234:2024", "corte": "cassazione",
                                    "archivio": "civile", "numero": 1234, "anno": 2024, "sezione": "U",
                                    "rv": ["670001-01"]}
    # the paragraph also cites art. 1453: only this article's citation is highlighted
    assert [m["citazione"] for m in second["evidenziazioni"]] == ["art. 2043 c.c."]


def test_years_newest_first_and_a_page_per_year(path):
    store.write_volumes(path, [(records(volume(9001, 2024)), "archivio"), (records(volume(9002, 2019)), "archivio")])
    answer = read(path)
    assert answer["anni"] == [{"anno": 2024, "passi": 2}, {"anno": 2019, "passi": 2}] and answer["total"] == 4
    assert answer["anno"] == 2024 and {i["anno"] for i in answer["items"]} == {2024}
    older = read(path, anno=2019)
    assert older["anno"] == 2019 and [i["volume"]["id"] for i in older["items"]] == [9002, 9002]
    assert read(path, anno=2001)["anno"] == 2024  # a year with no paragraph: the newest


def test_paging(path):
    store.write_volumes(path, [(records(), "archivio")])
    first = read(path, limit=1)
    assert len(first["items"]) == 1 and first["next_cursor"] == "1"
    second = read(path, limit=1, offset=1)
    assert second["items"][0]["id"] == "massimario|9001|9121|0" and second["next_cursor"] is None


def test_the_archive_filter(path):
    store.write_volumes(path, [(records(volume(9001, 2024, "CIVILE")), "archivio"),
                               (records(volume(9002, 2023, "PENALE")), "archivio")])
    assert read(path)["archivi"] == ["civile", "penale"]
    penale = read(path, archivio="penale")
    assert penale["anni"] == [{"anno": 2023, "passi": 2}] and penale["archivi"] == ["civile", "penale"]
    assert read(path, archivio="penale", anno=2024)["anno"] == 2023


def test_an_unknown_schema_is_unavailable(path):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    with pytest.raises(store.StoreUnavailable):
        read(path)
    with pytest.raises(store.StoreUnavailable):
        store.volume_records(path, 9001)


def test_an_unreadable_store_is_unavailable(path):
    path.write_bytes(b"not a database at all" * 100)
    with pytest.raises(store.StoreUnavailable):
        read(path)
    with pytest.raises(store.StoreUnavailable):  # and a build does not drop what it cannot read
        store.write_volumes(path, [(records(), "archivio")])
    assert path.read_bytes().startswith(b"not a database")


# --- Building ---------------------------------------------------------------------------------

def test_a_volume_build_keeps_the_other_volumes(path):
    store.write_volumes(path, [(records(volume(9001)), "archivio"), (records(volume(9002, 2019)), "archivio")])
    changed = volume(9002, 2019)
    changed["capitoli"][9102]["sezioni"][0]["testo"] = "<p>Nulla da citare.</p>"
    store.write_volumes(path, [(records(changed), "portale")])
    listed = {v["id"]: v for v in store.list_volumes(path)}
    assert set(listed) == {9001, 9002} and listed[9002]["source"] == "portale"
    assert read(path, anno=2019)["total"] == 3  # 9002 lost one paragraph citing 2043; 9001 kept both
    assert read(path, urn=CC_1453)["anni"] == [{"anno": 2024, "passi": 1}]  # 9002's citation is gone


def test_remove_a_volume(path):
    store.write_volumes(path, [(records(volume(9001)), "archivio"), (records(volume(9002, 2019)), "archivio")])
    store.remove_volumes(path, [9001])
    assert [v["id"] for v in store.list_volumes(path)] == [9002]
    assert read(path)["anni"] == [{"anno": 2019, "passi": 2}]
    with sqlite3.connect(path) as conn:
        for table in ("sections", "paragraphs", "norm_links", "decision_links"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table} WHERE volume_id = 9001").fetchone()[0] == 0


def test_volume_records_for_merlt(path):
    built = records()
    store.write_volumes(path, [(built, "archivio")], resolved=RESOLVED)
    answer = store.volume_records(path, 9001)
    assert answer["volume"] == built.report["volume"] and answer["source"] == "archivio"
    assert answer["parser_version"] == built.report["parser_version"] and answer["built_at"]
    assert answer["records"] == built.records and answer["report"] == built.report


def test_decision_links_and_resolutions_are_stored(path):
    store.write_volumes(path, [(records(), "archivio")], resolved={**RESOLVED, "urn:nir:stato:legge:1999;1": None})
    with sqlite3.connect(path) as conn:
        keys = {r[0] for r in conn.execute("SELECT decision_key FROM decision_links")}
    assert {"cassazione:civile:1234:2024", "corte_costituzionale:12:2024"} <= keys
    assert store.known_resolutions(path) == RESOLVED  # an act not found is asked again next time
    store.write_volumes(path, [(records(volume(9002)), "archivio")])
    assert store.known_resolutions(path) == RESOLVED  # kept across builds


def test_a_build_removes_older_schema_files_only(path):
    older = path.with_name("rassegne-v0.sqlite3")
    newer = path.with_name(f"rassegne-v{store.SCHEMA_VERSION + 1}.sqlite3")
    older.write_bytes(b"old")
    newer.write_bytes(b"a newer release's")
    store.write_volumes(path, [(records(), "archivio")])
    assert not older.exists() and path.exists() and newer.exists()


def test_an_empty_list_changes_nothing(path):
    store.write_volumes(path, [(records(volume(9001)), "archivio"), (records(volume(9002, 2019)), "archivio")])
    store.write_volumes(path, [])
    store.remove_volumes(path, [])
    with store.rewrite(path, []):
        pass
    assert [v["id"] for v in store.list_volumes(path)] == [9001, 9002]
    assert read(path)["total"] == 4


def test_a_record_that_does_not_parse_is_unavailable(path):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE paragraphs SET record = '{broken' WHERE key = 'massimario|9001|9111|0'")
    with pytest.raises(store.StoreUnavailable):
        read(path)
    with pytest.raises(store.StoreUnavailable):
        store.volume_records(path, 9001)


def test_a_failed_build_leaves_the_store_as_it_was(path):
    store.write_volumes(path, [(records(), "archivio")])
    before = path.read_bytes()
    with pytest.raises(RuntimeError):
        with store.rewrite(path, [9001]) as new:
            raise RuntimeError("the portal stopped answering")
    assert path.read_bytes() == before
    assert not list(path.parent.glob(".rassegne-*"))


def test_two_builds_never_run_at_once(path):
    with store.rewrite(path, [9001]) as new:
        new.add(records(), "archivio")
        with pytest.raises(store.StoreBusy):
            with store.rewrite(path, [9002]):
                pass


def test_a_volume_added_that_was_not_announced_is_refused(path):
    with pytest.raises(ValueError):
        with store.rewrite(path, [9002]) as new:
            new.add(records(), "archivio")
    assert not path.exists()


# --- The build command, from a local archive ----------------------------------------------------

def _archive(root, raw):
    folder = root / "json" / str(raw["volume_id"])
    folder.mkdir(parents=True)
    wrap = lambda data: json.dumps({"valid": True, "objectData": data})  # noqa: E731
    (folder / "index.json").write_text(wrap(raw["index"]))
    for cid, data in raw["capitoli"].items():
        (folder / f"capitolo_{cid}.json").write_text(wrap(data))
    for sid, data in raw["sezioni"].items():
        (folder / f"sezione_{sid}.json").write_text(wrap(data))


def test_the_command_builds_from_an_archive_without_a_request(tmp_path, path, capsys, monkeypatch):
    _archive(tmp_path / "archivio", volume(9001))
    _archive(tmp_path / "archivio", volume(9002, 2019))

    async def no_request(urns):
        raise AssertionError("no request with --no-resolve")

    monkeypatch.setattr(build_cli.act_dates, "resolve_many", no_request)
    build_cli.main(["--archive", str(tmp_path / "archivio"), "--no-resolve", "--store", str(path)])
    assert [v["id"] for v in store.list_volumes(path)] == [9001, 9002]
    out = capsys.readouterr().out
    assert "vol. 9001" in out and "1 non risolti" in out and "MB, 2 volumi" in out
    build_cli.main(["--remove", "9002", "--store", str(path)])
    assert [v["id"] for v in store.list_volumes(path)] == [9001]
    build_cli.main(["--list", "--store", str(path)])
    assert "9001\tMassimario 2024 CIVILE Vol. 1\t6 paragrafi" in capsys.readouterr().out


def test_the_command_resolves_only_what_the_store_does_not_know(tmp_path, path, monkeypatch):
    _archive(tmp_path / "archivio", volume(9001))
    asked = []

    async def resolve_many(urns):
        asked.append(list(urns))
        return {u: RESOLVED.get(u) for u in urns}

    monkeypatch.setattr(build_cli.act_dates, "resolve_many", resolve_many)
    build_cli.main(["--archive", str(tmp_path / "archivio"), "--volume", "9001", "--store", str(path)])
    assert asked == [["urn:nir:stato:legge:1983;184"]]
    assert read(path, urn=NORMATTIVA_PREFIX + "urn:nir:stato:legge:1983-05-04;184")["total"] == 1
    build_cli.main(["--archive", str(tmp_path / "archivio"), "--volume", "9001", "--store", str(path)])
    assert len(asked) == 1  # the second build found it in the store


def test_the_command_reads_the_portal_through_the_paced_client(tmp_path, path, monkeypatch):
    raw = volume(9003)
    served = []

    async def fetch_element(kind, element_id):
        served.append((kind, element_id))
        return {"index": raw["index"], "capitolo": raw["capitoli"].get(int(element_id)),
                "sezione": raw["sezioni"].get(int(element_id))}[kind]

    monkeypatch.setattr(build_cli.act_dates, "resolve_many", lambda urns: _resolved(urns))
    from visualex_api.services import massimario_portal
    monkeypatch.setattr(massimario_portal, "fetch_element", fetch_element)
    build_cli.main(["--portal", "--volume", "9003", "--store", str(path)])
    assert served == [("index", "9003"), ("capitolo", "9101"), ("capitolo", "9102"), ("sezione", "9201")]
    assert store.list_volumes(path)[0]["source"] == "portale"


async def _resolved(urns):
    return {u: RESOLVED.get(u) for u in urns}


# --- The routes -------------------------------------------------------------------------------

@pytest.fixture
def client(path, monkeypatch):
    monkeypatch.setenv("RASSEGNE_STORE", str(path))
    return NormaController().app.test_client()


async def test_route_without_a_store_answers_nothing_to_show(client):
    response = await client.post("/fetch_rassegne", json={"urn": CC_2043})
    assert response.status_code == 200
    assert (await response.get_json())["total"] == 0


async def test_route_normalises_the_urn(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    # Normattiva's alias form of the code, with a version marker
    spelled = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.civile:1942-03-16;262~art2043!vig=2024-01-01"
    response = await client.post("/fetch_rassegne", json={"urn": spelled, "limit": "1"})
    body = await response.get_json()
    assert response.status_code == 200 and body["urn"] == CC_2043
    assert body["total"] == 2 and len(body["items"]) == 1 and body["next_cursor"] == "1"


@pytest.mark.parametrize("query,field", [
    ({}, "urn"),
    ({"urn": "x" * 501}, "urn"),
    ({"urn": CC_2043, "anno": "1899"}, "anno"),
    ({"urn": CC_2043, "anno": "duemila"}, "anno"),
    ({"urn": CC_2043, "archivio": "tributario"}, "archivio"),
    ({"urn": CC_2043, "cursor": "-1"}, "cursor"),
    ({"urn": CC_2043, "cursor": "1234567"}, "cursor"),
    ({"urn": CC_2043, "limit": "51"}, "limit"),
    ({"urn": CC_2043, "limit": "0"}, "limit"),
])
async def test_route_validation(client, query, field):
    response = await client.post("/fetch_rassegne", json=query)
    body = await response.get_json()
    assert response.status_code == 400 and body["detail"] == "richiesta_non_valida" and field in body["errori"]


async def test_route_takes_no_get_a_norm_never_sits_in_an_address(client):
    """G-678: the norm read goes in a body, never in a query string that access logs keep."""
    response = await client.get("/fetch_rassegne", query_string={"urn": CC_2043})
    assert response.status_code == 405


async def test_route_unknown_schema_is_a_503(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    response = await client.post("/fetch_rassegne", json={"urn": CC_2043})
    assert response.status_code == 503
    assert (await response.get_json()) == {"detail": "rassegne_non_disponibili"}


async def test_route_records_of_a_volume(client, path):
    built = records()
    store.write_volumes(path, [(built, "archivio")])
    response = await client.get("/massimario/volume/9001/records")
    body = await response.get_json()
    assert response.status_code == 200 and body["records"] == built.records
    assert (await client.get("/massimario/volume/9002/records")).status_code == 404
    assert (await client.get("/massimario/volume/abc/records")).status_code == 400


def test_the_routes_never_reach_merlt():
    # §2.2: no MERL-T hop on the reader's path and no MERL-T import in the package
    import pathlib

    package = pathlib.Path(store.__file__).parent
    for source in package.glob("*.py"):
        text = source.read_text(encoding="utf-8")
        assert "import merlt" not in text and "from merlt" not in text, source.name


# --- Keywords (G-399) -------------------------------------------------------------------------

def test_the_words_of_a_query():
    assert store.terms("Danno, ingiusto: art. 2043!") == ["Danno", "ingiusto", "art", "2043"]
    assert store.terms("a b c") == []  # a single letter is no word to search
    assert store.terms("danno danno_x \"OR\" NEAR(x)") == ["danno", "OR", "NEAR"]  # each once; '_' separates
    assert store.terms("responsabilità") == ["responsabilità"]


def ids(answer):
    return [item["id"] for item in answer["items"]]


def test_a_keyword_keeps_the_paragraphs_holding_it(path):
    store.write_volumes(path, [(records(), "archivio")])
    only = read(path, words=["ingiust"])  # the start of a word
    assert ids(only) == ["massimario|9001|9111|0"] and only["total"] == 1
    assert only["anni"] == [{"anno": 2024, "passi": 1}] and only["archivi"] == ["civile"]
    # every word, in any order
    assert ids(read(path, words=["richiama", "inadempimento"])) == ["massimario|9001|9121|0"]
    assert read(path, words=["richiama", "ingiusto"])["total"] == 0


def test_a_keyword_reads_where_a_paragraph_sits_and_folds_accents(path):
    store.write_volumes(path, [(records(), "archivio")])
    assert ids(read(path, words=["responsabilita"])) == ["massimario|9001|9111|0"]  # the chapter's title
    assert ids(read(path, words=["Gialli"])) == ["massimario|9001|9121|0"]  # the chapter's author
    assert ids(read(path, words=["inadempimento"])) == ["massimario|9001|9121|0"]  # the section's title
    assert read(path, words=["RISOLUZIONE"])["total"] == 1  # case does not count


def test_a_keyword_with_the_archive_and_the_year(path):
    store.write_volumes(path, [(records(volume(9001, 2024, "CIVILE")), "archivio"),
                               (records(volume(9002, 2023, "PENALE")), "archivio")])
    both = read(path, words=["ingiusto"])
    assert both["anni"] == [{"anno": 2024, "passi": 1}, {"anno": 2023, "passi": 1}]
    assert both["archivi"] == ["civile", "penale"]
    penale = read(path, words=["ingiusto"], archivio="penale")
    assert ids(penale) == ["massimario|9002|9111|0"] and penale["archivi"] == ["civile", "penale"]
    assert read(path, words=["ingiusto"], anno=2023)["anno"] == 2023


def test_the_index_follows_every_build(path):
    store.write_volumes(path, [(records(volume(9001, 2024)), "archivio")])
    store.write_volumes(path, [(records(volume(9002, 2019)), "archivio")])  # 9001 is copied, not built
    assert sorted(ids(read(path, words=["ingiusto"]))) == ["massimario|9001|9111|0"]
    assert read(path, words=["ingiusto"])["total"] == 2  # the 2019 one is on the next year's page
    store.remove_volumes(path, [9001])
    assert ids(read(path, words=["ingiusto"])) == ["massimario|9002|9111|0"]
    assert read(path, words=["ingiusto"])["total"] == 1


def test_the_index_keeps_no_copy_of_the_text(path):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        (row,) = conn.execute("SELECT testo, contesto FROM paragraphs_fts LIMIT 1").fetchall()
    assert row == (None, None)  # contentless: the prose lives in `paragraphs` alone


async def test_route_keyword_search_in_a_post(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.post("/fetch_rassegne", json={"urn": CC_2043, "q": "ingiust", "limit": 5})
    body = await response.get_json()
    assert response.status_code == 200 and ids(body) == ["massimario|9001|9111|0"] and body["total"] == 1
    plain = await client.post("/fetch_rassegne", json={"urn": CC_2043})
    assert (await plain.get_json())["total"] == 2
    blank = await client.post("/fetch_rassegne", json={"urn": CC_2043, "q": "   "})
    assert (await blank.get_json())["total"] == 2  # an empty search is no search


@pytest.mark.parametrize("body,field", [
    ({"urn": CC_2043, "q": "x" * 201}, "q"),
    ({"urn": CC_2043, "q": "a b c"}, "q"),
    ({"urn": CC_2043, "q": " ".join(f"parola{i}" for i in range(9))}, "q"),
    ({"urn": CC_2043, "q": ["danno"]}, "q"),
    ({"urn": CC_2043, "limit": True}, "limit"),
    ({"urn": CC_2043, "anno": 2024.5}, "anno"),
    ({"q": "danno"}, "urn"),
])
async def test_route_post_validation(client, body, field):
    response = await client.post("/fetch_rassegne", json=body)
    answer = await response.get_json()
    assert response.status_code == 400 and answer["detail"] == "richiesta_non_valida" and field in answer["errori"]


async def test_route_post_needs_an_object(client):
    response = await client.post("/fetch_rassegne", json=["urn"])
    assert response.status_code == 400 and "corpo" in (await response.get_json())["errori"]
    response = await client.post("/fetch_rassegne", data="not json", headers={"Content-Type": "application/json"})
    assert response.status_code == 400


async def test_route_never_logs_the_keywords(client, path, capsys, caplog):
    store.write_volumes(path, [(records(), "archivio")])
    secret = "parolasegretissima"
    await client.post("/fetch_rassegne", json={"urn": CC_2043, "q": secret})
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    response = await client.post("/fetch_rassegne", json={"urn": CC_2043, "q": secret})
    assert response.status_code == 503
    out = capsys.readouterr()
    assert secret not in out.out + out.err + caplog.text


# --- A word in every volume (G-404) -----------------------------------------------------------

def find(path, words, **kw):
    return store.search(path, words, **{"archivio": None, "offset": 0, "limit": 10, **kw})


def test_a_search_without_a_store_says_so(path):
    assert find(path, ["danno"]) == {"total": 0, "volumi": 0, "archivi": [], "anni": [], "items": [], "next_cursor": None}


def test_a_search_reads_every_volume_newest_first(path):
    store.write_volumes(path, [(records(volume(9001, 2019, "CIVILE")), "archivio"),
                               (records(volume(9002, 2024, "PENALE")), "archivio")])
    answer = find(path, ["ingiusto"])
    assert ids(answer) == ["massimario|9002|9111|0", "massimario|9001|9111|0"]
    assert answer["total"] == 2 and answer["volumi"] == 2 and answer["next_cursor"] is None
    assert answer["archivi"] == [{"archivio": "civile", "passi": 1}, {"archivio": "penale", "passi": 1}]
    # every word; a paragraph's place counts as in the panel
    assert ids(find(path, ["richiama", "Gialli"])) == ["massimario|9002|9121|0", "massimario|9001|9121|0"]
    assert find(path, ["richiama", "ingiusto"])["total"] == 0


def test_a_search_in_reading_order_within_a_volume_and_paged(path):
    store.write_volumes(path, [(records(), "archivio")])
    every = find(path, ["2043"])  # the citation's words are text too
    assert ids(every) == ["massimario|9001|9111|0", "massimario|9001|9121|0"]
    first = find(path, ["2043"], limit=1)
    assert ids(first) == ["massimario|9001|9111|0"] and first["next_cursor"] == "1" and first["total"] == 2
    second = find(path, ["2043"], limit=1, offset=1)
    assert ids(second) == ["massimario|9001|9121|0"] and second["next_cursor"] is None


def test_a_search_in_one_archive_keeps_the_counts_of_both(path):
    store.write_volumes(path, [(records(volume(9001, 2019, "CIVILE")), "archivio"),
                               (records(volume(9002, 2024, "PENALE")), "archivio")])
    civile = find(path, ["ingiusto"], archivio="civile")
    assert ids(civile) == ["massimario|9001|9111|0"] and civile["total"] == 1
    assert [a["archivio"] for a in civile["archivi"]] == ["civile", "penale"]


def test_a_result_names_the_articles_it_cites_once_in_order(path):
    store.write_volumes(path, [(records(), "archivio")])
    item = find(path, ["richiama"])["items"][0]
    assert [a["urn"] for a in item["articoli"]] == [CC_1453, CC_2043]
    assert item["articoli"][0]["citazione"] == "art. 1453 c.c."
    assert item["evidenziazioni"] == [] and item["volume"]["id"] == 9001 and item["testo"]
    # an act cited without an article is no article to open
    legge = find(path, ["resta", "ferma"])["items"][0]
    assert legge["articoli"] == []


async def test_route_search_in_every_volume(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.post("/search_rassegne", json={"q": "2043", "limit": 1})
    body = await response.get_json()
    assert response.status_code == 200 and body["total"] == 2 and body["next_cursor"] == "1"
    assert ids(body) == ["massimario|9001|9111|0"]
    more = await client.post("/search_rassegne", json={"q": "2043", "cursor": "1", "archivio": "civile"})
    assert ids(await more.get_json()) == ["massimario|9001|9121|0"]


def test_search_keeps_the_years_asked_orders_them_and_counts_every_year(path):
    store.write_volumes(path, [(records(volume(9001, 2019, "CIVILE")), "archivio"),
                               (records(volume(9002, 2024, "PENALE")), "archivio")])
    every = find(path, ["ingiusto"], archivio=None)
    assert every["anni"] == [{"anno": 2024, "passi": 1}, {"anno": 2019, "passi": 1}]
    # the years of the archive kept
    assert find(path, ["ingiusto"], archivio="civile")["anni"] == [{"anno": 2019, "passi": 1}]
    recent = find(path, ["ingiusto"], archivio=None, anno_dal=2020)
    assert ids(recent) == ["massimario|9002|9111|0"] and recent["total"] == 1
    assert recent["archivi"] == [{"archivio": "penale", "passi": 1}]
    # the chips: every year, whatever the years kept
    assert recent["anni"] == every["anni"]
    oldest = find(path, ["ingiusto"], archivio=None, ascending=True)
    assert [i["volume"]["id"] for i in oldest["items"]] == [9001, 9002]
    # oldest first, each volume still in reading order
    newest = find(path, ["2043"], archivio=None)
    ascending = find(path, ["2043"], archivio=None, ascending=True)
    assert len(ascending["items"]) >= 2
    by_volume = lambda answer, v: [i["id"] for i in answer["items"] if i["volume"]["id"] == v]
    assert by_volume(ascending, 9001) == by_volume(newest, 9001)
    assert find(path, ["ingiusto"], archivio=None, anno_dal=2020, anno_al=2023)["items"] == []


async def test_route_search_takes_the_years_and_the_order(client, path):
    store.write_volumes(path, [(records(volume(9001, 2019, "CIVILE")), "archivio"),
                               (records(volume(9002, 2024, "PENALE")), "archivio")])
    response = await client.post("/search_rassegne", json={"q": "ingiusto", "anno_al": 2020, "ordine": "asc"})
    body = await response.get_json()
    assert response.status_code == 200 and [i["volume"]["id"] for i in body["items"]] == [9001]
    assert len(body["anni"]) == 2


async def test_route_search_without_a_store(client):
    response = await client.post("/search_rassegne", json={"q": "danno"})
    assert response.status_code == 200 and (await response.get_json())["volumi"] == 0


@pytest.mark.parametrize("body,field", [
    ({}, "q"),
    ({"q": "   "}, "q"),
    ({"q": "a b c"}, "q"),
    ({"q": "x" * 201}, "q"),
    ({"q": " ".join(f"parola{i}" for i in range(9))}, "q"),
    ({"q": "danno", "archivio": "tributario"}, "archivio"),
    ({"q": "danno", "cursor": "-1"}, "cursor"),
    ({"q": "danno", "limit": 51}, "limit"),
    ({"q": "danno", "urn": CC_2043}, "urn"),
    ({"q": "danno", "anno": 2024}, "anno"),
    ({"q": "danno", "anno_dal": 1899}, "anno_dal"),
    ({"q": "danno", "anno_al": "2020a"}, "anno_al"),
    ({"q": "danno", "anno_dal": 2024, "anno_al": 2020}, "anno_dal"),
    ({"q": "danno", "ordine": "su"}, "ordine"),
    ({"q": ["danno"]}, "q"),
])
async def test_route_search_validation(client, body, field):
    response = await client.post("/search_rassegne", json=body)
    answer = await response.get_json()
    assert response.status_code == 400 and answer["detail"] == "richiesta_non_valida" and field in answer["errori"]


async def test_route_search_takes_no_address(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.get("/search_rassegne", query_string={"q": "ingiusto"})
    assert response.status_code == 405
    response = await client.post("/search_rassegne", json=["q"])
    assert response.status_code == 400


async def test_route_search_unknown_schema_is_a_503_and_never_logs_the_words(client, path, capsys, caplog):
    store.write_volumes(path, [(records(), "archivio")])
    secret = "parolasegretissima"
    await client.post("/search_rassegne", json={"q": secret})
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    response = await client.post("/search_rassegne", json={"q": secret})
    assert response.status_code == 503 and (await response.get_json())["detail"] == "rassegne_non_disponibili"
    out = capsys.readouterr()
    assert secret not in out.out + out.err + caplog.text


# --- The volumes read as books (design 2026-12-12-massimario-volumes) --------------------------

SECTION = "https://www.portaledelmassimario.ipzs.it/frontoffice/rassegneAnnuali/9001/dettaglio.do#{}"
INDEX_9001 = {
    "volume": {"id": 9001, "anno": 2024, "archivio": "civile", "numero": 1,
               "titolo": "Massimario 2024 CIVILE Vol. 1", "passi": 6},
    "parti": [
        {"nome": "PARTE PRIMA", "titolo": "I DIRITTI", "capitoli": [
            {"id": 9101, "nome": "CAPITOLO I", "titolo": "LA RESPONSABILITÀ",
             "autori": ["Anna Rossi", "Bruno Verdi"], "passi": 4,
             "sezioni": [{"id": 9111, "numero": "1", "titolo": "Il danno.", "passi": 2},
                         {"id": 9112, "numero": "1.1", "titolo": "Il nesso.", "passi": 2}]}]},
        {"nome": "PARTE SECONDA", "titolo": "I CONTRATTI", "capitoli": [
            {"id": 9102, "nome": "CAPITOLO II", "titolo": "LA RISOLUZIONE", "autori": ["Carla Gialli"], "passi": 1,
             "sezioni": [{"id": 9121, "numero": "1", "titolo": "L'inadempimento.", "passi": 1}]}]},
        # a section outside any chapter and any part: an entry with no chapter, under a part with no name
        {"nome": None, "titolo": None, "capitoli": [
            {"id": None, "nome": "", "titolo": "", "autori": [], "passi": 1,
             "sezioni": [{"id": 9201, "numero": "1", "titolo": "Una sezione sciolta.", "passi": 1}]}]},
    ],
}


def passages(chapter):
    return [item["id"] for section in chapter["sezioni"] for item in section["items"]]


def test_no_store_has_no_volume_to_read(path):
    assert store.catalogue(path) == []
    assert store.volume_index(path, 9001) is None and store.chapter(path, 9001, 9111) is None


def test_the_volumes_newest_review_first_civil_before_penal(path):
    store.write_volumes(path, [(records(volume(9002, 2023, "PENALE")), "archivio"),
                               (records(volume(9003, 2024, "PENALE")), "archivio"),
                               (records(volume(9004, 2019, "CIVILE E PENALE")), "archivio"),
                               (records(), "archivio")])
    volumes = store.catalogue(path)
    assert [(v["id"], v["anno"], v["archivio"]) for v in volumes] == [
        (9001, 2024, "civile"), (9003, 2024, "penale"), (9002, 2023, "penale"), (9004, 2019, "misto")]
    assert volumes[0] == {"id": 9001, "anno": 2024, "archivio": "civile", "numero": 1,
                          "titolo": "Massimario 2024 CIVILE Vol. 1", "passi": 6}


def test_a_volume_index_in_reading_order(path):
    store.write_volumes(path, [(records(), "archivio"), (records(volume(9002, 2023)), "archivio")])
    assert store.volume_index(path, 9001) == INDEX_9001
    assert store.volume_index(path, 9002)["volume"]["anno"] == 2023
    assert store.volume_index(path, 9009) is None


def test_a_chapter_whole_by_any_of_its_sections(path):
    store.write_volumes(path, [(records(), "archivio")])
    chapter = store.chapter(path, 9001, 9112)
    assert chapter == store.chapter(path, 9001, 9111)
    assert chapter["volume"] == {"id": 9001, "anno": 2024, "archivio": "civile", "numero": 1,
                                 "titolo": "Massimario 2024 CIVILE Vol. 1"}
    assert chapter["archivio"] == "civile" and chapter["fonte"] == "Ufficio del Massimario"
    assert chapter["parte"] == {"nome": "PARTE PRIMA", "titolo": "I DIRITTI"}
    assert chapter["capitolo"] == {"id": 9101, "nome": "CAPITOLO I", "titolo": "LA RESPONSABILITÀ",
                                   "autori": ["Anna Rossi", "Bruno Verdi"]}
    assert [(s["id"], s["numero"], s["titolo"], s["url"]) for s in chapter["sezioni"]] == [
        (9111, "1", "Il danno.", SECTION.format(9111)), (9112, "1.1", "Il nesso.", SECTION.format(9112))]
    assert passages(chapter) == ["massimario|9001|9111|0", "massimario|9001|9111|1",
                                 "massimario|9001|9112|0", "massimario|9001|9112|1"]
    assert chapter["passi"] == 4
    assert chapter["precedente"] is None
    assert chapter["successivo"] == {"sezione": 9121, "tipo": "capitolo", "nome": "CAPITOLO II", "titolo": "LA RISOLUZIONE"}
    first = chapter["sezioni"][0]["items"][0]
    assert set(first) == {"id", "testo", "articoli", "pronunce"}
    assert first["articoli"] == [{"urn": CC_2043, "citazione": "art. 2043 c.c."}]
    assert [p["key"] for p in first["pronunce"]] == ["cassazione:civile:1234:2024"]


def test_a_section_outside_any_chapter_is_read_alone(path):
    store.write_volumes(path, [(records(), "archivio")])
    loose = store.chapter(path, 9001, 9201)
    assert loose["capitolo"] is None and loose["parte"] is None
    assert passages(loose) == ["massimario|9001|9201|0"] and loose["passi"] == 1
    assert loose["precedente"] == {"sezione": 9121, "tipo": "capitolo", "nome": "CAPITOLO II", "titolo": "LA RISOLUZIONE"}
    assert loose["successivo"] is None
    # and the chapter before it names it by its own number and title
    assert store.chapter(path, 9001, 9121)["successivo"] == {
        "sezione": 9201, "tipo": "sezione", "nome": "1", "titolo": "Una sezione sciolta."}


def test_a_volume_or_a_section_the_store_does_not_hold(path):
    store.write_volumes(path, [(records(), "archivio"), (records(volume(9002, 2023)), "archivio")])
    assert store.chapter(path, 9009, 9111) is None
    assert store.chapter(path, 9001, 4242) is None
    # a section is read in its own volume only
    assert passages(store.chapter(path, 9002, 9201)) == ["massimario|9002|9201|0"]


def test_the_text_read_in_a_volume_is_the_text_the_other_readers_serve(path):
    """Rule 23, should a passage ever be marked: one text, whichever route serves it."""
    built = records()
    store.write_volumes(path, [(built, "archivio")])
    stored = {r["paragraph_key"]: r["text"] for r in built.records}
    read_in_volume = {}
    for part in store.volume_index(path, 9001)["parti"]:
        for entry in part["capitoli"]:
            for section in store.chapter(path, 9001, entry["sezioni"][0]["id"])["sezioni"]:
                read_in_volume.update({item["id"]: item for item in section["items"]})
    assert {key: item["testo"] for key, item in read_in_volume.items()} == stored
    found = find(path, ["2043"])["items"] + read(path)["items"]
    assert found and all(read_in_volume[item["id"]]["testo"] == item["testo"] for item in found)
    for item in find(path, ["2043"])["items"]:
        assert read_in_volume[item["id"]]["articoli"] == item["articoli"]
        assert read_in_volume[item["id"]]["pronunce"] == item["pronunce"]


def test_titles_lose_the_portal_entities_and_the_text_keeps_every_character(path):
    """The portal writes its titles with HTML entities; a title is a label, a paragraph's text is not."""
    raw = volume()
    raw["index"]["items"][0]["nodes"][1]["title"] = "L&apos;OBBLIGAZIONE"
    chapter = raw["capitoli"][9102]
    chapter["titolo"] = "LA RISOLUZIONE &quot;DI DIRITTO&quot;"
    chapter["autori"] = [{"nome": "Carla", "cognome": "D&apos;Oro"}]
    chapter["sezioni"][0]["titolo"] = "L&apos;inadempimento."
    # `&amp;apos;` in the portal's HTML is the five characters «&apos;» in the text: they stay
    chapter["sezioni"][0]["testo"] = chapter["sezioni"][0]["testo"].replace("richiama", "richiama (&amp;apos;)")
    store.write_volumes(path, [(records(raw), "archivio")])
    entry = store.volume_index(path, 9001)["parti"][1]
    assert entry["titolo"] == "L'OBBLIGAZIONE"
    assert entry["capitoli"][0]["titolo"] == 'LA RISOLUZIONE "DI DIRITTO"'
    assert entry["capitoli"][0]["autori"] == ["Carla D'Oro"]
    assert entry["capitoli"][0]["sezioni"][0]["titolo"] == "L'inadempimento."
    read_whole = store.chapter(path, 9001, 9121)
    assert read_whole["parte"]["titolo"] == "L'OBBLIGAZIONE" and read_whole["capitolo"]["autori"] == ["Carla D'Oro"]
    assert read_whole["sezioni"][0]["titolo"] == "L'inadempimento."
    assert "richiama (&apos;) l'art. 1453 c.c." in read_whole["sezioni"][0]["items"][0]["testo"]
    assert store.chapter(path, 9001, 9111)["successivo"]["titolo"] == 'LA RISOLUZIONE "DI DIRITTO"'
    # the panel and the search name the same place with the same words
    for item in (read(path, CC_1453)["items"][0], find(path, ["1453"])["items"][0]):
        assert item["parte"]["titolo"] == "L'OBBLIGAZIONE" and item["sezione"]["titolo"] == "L'inadempimento."
        assert item["capitolo"]["titolo"] == 'LA RISOLUZIONE "DI DIRITTO"' and item["autori"] == ["Carla D'Oro"]
        assert "richiama (&apos;) l'art. 1453 c.c." in item["testo"]


def test_a_plain_ampersand_in_a_title_stays(path):
    """Only whole entities are read: `html.unescape` alone would turn «&parte» into «¶rte»."""
    raw = volume()
    raw["capitoli"][9102]["titolo"] = "RICERCA &parte &amp; SVILUPPO R&D &#232; &#xE8; &nonesiste;"
    store.write_volumes(path, [(records(raw), "archivio")])
    assert store.chapter(path, 9001, 9121)["capitolo"]["titolo"] == "RICERCA &parte & SVILUPPO R&D è è &nonesiste;"


def test_a_chapter_of_the_volume_of_both_archives_says_which_it_is(path):
    raw = volume(9004, 2019, "CIVILE E PENALE")
    raw["index"]["items"][0]["nodes"][1]["title"] = "IL DIRITTO PENALE"
    store.write_volumes(path, [(records(raw), "archivio")])
    assert store.catalogue(path)[0]["archivio"] == "misto"
    assert store.chapter(path, 9004, 9121)["archivio"] == "penale"   # its part says so
    assert store.chapter(path, 9004, 9111)["archivio"] == "misto"    # nothing says
    assert store.chapter(path, 9004, 9121)["volume"]["archivio"] == "misto"


@pytest.mark.parametrize("key", ["massimario|9001|9111|0", "massimario|9001|9111|1"])
def test_a_volume_whose_record_does_not_parse_is_unavailable(path, key):
    """The first paragraph of a section is read inside SQLite, the others in Python: either way a 503."""
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE paragraphs SET record = '{not json' WHERE key = ?", (key,))
    with pytest.raises(store.StoreUnavailable):
        store.chapter(path, 9001, 9111)


async def test_route_chapter_with_a_record_that_does_not_parse_is_a_503(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE paragraphs SET record = '{not json' WHERE key = 'massimario|9001|9111|1'")
    response = await client.post("/fetch_rassegne_capitolo", json={"volume": 9001, "sezione": 9111})
    assert response.status_code == 503 and (await response.get_json()) == {"detail": "rassegne_non_disponibili"}
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE paragraphs SET record = '{not json' WHERE key = 'massimario|9001|9111|0'")
    response = await client.post("/fetch_rassegne_indice", json={"volume": 9001})
    assert response.status_code == 503 and (await response.get_json()) == {"detail": "rassegne_non_disponibili"}


def test_a_reader_gets_no_ingestion_report(path):
    store.write_volumes(path, [(records(), "archivio")])
    answers = json.dumps([store.catalogue(path), store.volume_index(path, 9001), store.chapter(path, 9001, 9111)])
    for internal in ("report", "parser_version", "built_at", "source", "pieces", "norme", "materie", "ordine"):
        assert f'"{internal}"' not in answers, internal


async def test_route_volumes(client, path):
    response = await client.post("/fetch_rassegne_volumi", json={})
    assert response.status_code == 200 and (await response.get_json()) == {"volumi": []}
    store.write_volumes(path, [(records(), "archivio"), (records(volume(9002, 2023, "PENALE")), "archivio")])
    response = await client.post("/fetch_rassegne_volumi", json={})
    body = await response.get_json()
    assert response.status_code == 200 and [v["id"] for v in body["volumi"]] == [9001, 9002]
    assert body["volumi"][1] == {"id": 9002, "anno": 2023, "archivio": "penale", "numero": 1,
                                 "titolo": "Massimario 2023 PENALE Vol. 1", "passi": 6}


async def test_route_index_of_a_volume(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.post("/fetch_rassegne_indice", json={"volume": 9001})
    assert response.status_code == 200 and (await response.get_json()) == INDEX_9001
    assert (await (await client.post("/fetch_rassegne_indice", json={"volume": "9001"})).get_json()) == INDEX_9001
    response = await client.post("/fetch_rassegne_indice", json={"volume": 9009})
    assert response.status_code == 404 and (await response.get_json()) == {"detail": "volume_non_presente"}


async def test_route_chapter_of_a_section(client, path):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.post("/fetch_rassegne_capitolo", json={"volume": 9001, "sezione": 9112})
    body = await response.get_json()
    assert response.status_code == 200 and body == store.chapter(path, 9001, 9112)
    assert passages(body)[0] == "massimario|9001|9111|0"
    for missing in ({"volume": 9001, "sezione": 4242}, {"volume": 9009, "sezione": 9111}):
        response = await client.post("/fetch_rassegne_capitolo", json=missing)
        assert response.status_code == 404 and (await response.get_json()) == {"detail": "capitolo_non_presente"}


async def test_route_volumes_without_a_store_have_nothing_to_read(client):
    assert (await client.post("/fetch_rassegne_indice", json={"volume": 9001})).status_code == 404
    assert (await client.post("/fetch_rassegne_capitolo", json={"volume": 9001, "sezione": 9111})).status_code == 404


@pytest.mark.parametrize("route,body,field", [
    ("/fetch_rassegne_volumi", {"q": "danno"}, "q"),
    ("/fetch_rassegne_volumi", {"urn": CC_2043}, "urn"),
    ("/fetch_rassegne_indice", {}, "volume"),
    ("/fetch_rassegne_indice", {"volume": "abc"}, "volume"),
    ("/fetch_rassegne_indice", {"volume": -1}, "volume"),
    ("/fetch_rassegne_indice", {"volume": 1.5}, "volume"),
    ("/fetch_rassegne_indice", {"volume": True}, "volume"),
    ("/fetch_rassegne_indice", {"volume": "1234567890"}, "volume"),
    ("/fetch_rassegne_indice", {"volume": 9001, "q": "danno"}, "q"),
    ("/fetch_rassegne_indice", {"volume": 9001, "urn": CC_2043}, "urn"),
    ("/fetch_rassegne_capitolo", {"volume": 9001}, "sezione"),
    ("/fetch_rassegne_capitolo", {"sezione": 9111}, "volume"),
    ("/fetch_rassegne_capitolo", {"volume": 9001, "sezione": "1 OR 1"}, "sezione"),
    ("/fetch_rassegne_capitolo", {"volume": 9001, "sezione": [9111]}, "sezione"),
    ("/fetch_rassegne_capitolo", {"volume": 9001, "sezione": 9111, "q": "danno"}, "q"),
    ("/fetch_rassegne_volumi", ["volumi"], "corpo"),
    ("/fetch_rassegne_indice", "9001", "corpo"),
])
async def test_route_volumes_validation(client, path, route, body, field):
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.post(route, json=body)
    answer = await response.get_json()
    assert response.status_code == 400 and answer["detail"] == "richiesta_non_valida" and field in answer["errori"]


@pytest.mark.parametrize("route", ["/fetch_rassegne_volumi", "/fetch_rassegne_indice", "/fetch_rassegne_capitolo"])
async def test_route_volumes_take_no_address(client, path, route):
    """What is read goes in a body, never in a query string that access logs keep."""
    store.write_volumes(path, [(records(), "archivio")])
    response = await client.get(route, query_string={"volume": 9001, "sezione": 9111})
    assert response.status_code == 405
    response = await client.post(route, data="not json", headers={"Content-Type": "application/json"})
    assert response.status_code == 400


# The numbers asked for below, each a number of its own: not digits inside a line's time or duration.
READ = re.compile(r"(?<![\d.])(?:918273645|564738291)(?!\d)")


@pytest.mark.parametrize("route", ["/fetch_rassegne_volumi", "/fetch_rassegne_indice", "/fetch_rassegne_capitolo"])
async def test_route_volumes_unknown_schema_is_a_503_and_never_logs_what_is_read(client, path, route, capsys, caplog):
    store.write_volumes(path, [(records(), "archivio")])
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    response = await client.post(route, json={"volume": 918273645, "sezione": 564738291})
    assert response.status_code == 503 and (await response.get_json()) == {"detail": "rassegne_non_disponibili"}
    out = capsys.readouterr()
    assert not READ.search(out.out + out.err + caplog.text)



@pytest.mark.parametrize("route", ["/fetch_rassegne_volumi", "/fetch_rassegne_indice", "/fetch_rassegne_capitolo"])
async def test_route_volumes_unexpected_failure_is_a_500_that_names_the_route_only(client, path, route, monkeypatch, capsys, caplog):
    def broken(*args, **kwargs):
        raise RuntimeError("918273645 564738291")
    for reading in ("catalogue", "volume_index", "chapter"):
        monkeypatch.setattr(store, reading, broken)
    response = await client.post(route, json={"volume": 918273645, "sezione": 564738291})
    assert response.status_code == 500 and (await response.get_json()) == {"detail": "errore_interno"}
    out = capsys.readouterr()
    logged = out.out + out.err + caplog.text
    assert "Rassegne volumes read failed unexpectedly" in logged and route in logged and "RuntimeError" in logged
    assert not READ.search(logged)


def test_the_store_imports_where_there_is_no_fcntl():
    """Windows has no fcntl: the desktop app's scrapers' process imports the store there too (it failed to start on
    Windows, 13 December 2026, `ModuleNotFoundError: No module named 'fcntl'`)."""
    import subprocess
    import sys
    from pathlib import Path

    code = (
        "import sys, types, importlib.abc\n"
        "class Block(importlib.abc.MetaPathFinder):\n"
        "    def find_spec(self, name, path, target=None):\n"
        "        if name == 'fcntl': raise ImportError(name)\n"
        "sys.meta_path.insert(0, Block())\n"
        "sys.modules.pop('fcntl', None)\n"
        "sys.modules['msvcrt'] = types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=lambda fd, mode, n: None)\n"
        "from visualex_api.services.massimario import store\n"
        "assert store.fcntl is None\n"
        "print('ok')\n"
    )
    here = Path(__file__).resolve().parents[1]
    result = subprocess.run([sys.executable, "-c", code], cwd=here, capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr[-1500:]


def test_the_windows_lock_takes_and_frees_the_first_byte(tmp_path, monkeypatch):
    """The Windows branch, in process: msvcrt's lock taken and freed at the file's first byte, a held one StoreBusy."""
    import types

    from visualex_api.services.massimario import store

    calls = []
    held = {"taken": False}

    def locking(fd, mode, nbytes):
        position = __import__("os").lseek(fd, 0, 1)
        calls.append((mode, position, nbytes))
        if mode == 2:  # LK_NBLCK
            if held["taken"]:
                raise PermissionError(13, "locked")
            held["taken"] = True
        else:
            held["taken"] = False

    monkeypatch.setattr(store, "fcntl", None)
    monkeypatch.setattr(store, "msvcrt", types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=locking), raising=False)
    path = tmp_path / "rassegne.sqlite3"
    with store._build_lock(path):
        with pytest.raises(store.StoreBusy):
            with store._build_lock(path):
                pass
    assert calls[0] == (2, 0, 1) and calls[-1] == (0, 0, 1)
    assert held["taken"] is False
