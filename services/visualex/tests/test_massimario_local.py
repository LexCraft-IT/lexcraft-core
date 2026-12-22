"""The reviews' records on real volumes (design 2026-10-30-rassegne-without-merlt §5, §10).

The raw archive is local only (the repository is public, and the reviews' text is the Office's):
set `MASSIMARIO_ARCHIVE` to its folder (`<dir>/json/<volume>/…`) to run this module, and
`MASSIMARIO_VOLUMES` (e.g. "96,99") to keep it to some volumes. Without it the module is
skipped; the same checks run on the synthetic volume in `test_massimario_records.py`. No
request leaves: year-only acts stay unresolved here.
"""
import os
from pathlib import Path

import pytest

from visualex_api.services.massimario import store
from visualex_api.services.massimario.records import build_records
from visualex_api.services.massimario.volume import archive_volumes, load_archive_volume
from visualex_api.tools.sources import normalize_norm_urn

ARCHIVE = Path(os.environ["MASSIMARIO_ARCHIVE"]) if os.getenv("MASSIMARIO_ARCHIVE") else None
pytestmark = pytest.mark.skipif(ARCHIVE is None, reason="MASSIMARIO_ARCHIVE not set (real volumes are local only)")


def _volumes():
    if ARCHIVE is None:
        return []
    chosen = os.getenv("MASSIMARIO_VOLUMES", "")
    return [int(v) for v in chosen.split(",") if v.strip()] or archive_volumes(ARCHIVE)


@pytest.mark.parametrize("volume_id", _volumes())
def test_a_real_volume(volume_id):
    out = build_records(load_archive_volume(ARCHIVE / "json" / str(volume_id)), resolved={})
    keys = [r["paragraph_key"] for r in out.records]
    assert len(keys) == len(set(keys)) == out.report["paragrafi"]
    assert [r["ordine"] for r in out.records] == sorted(r["ordine"] for r in out.records)
    for r in out.records:
        assert "\n" not in r["text"]  # the projection anchors would count, if ever decided (§4)
        assert r["pieces"][0][0] == 0 and r["pieces"][-1][1] == len(r["text"])
        for n in r["norme"]:
            assert normalize_norm_urn(n["urn"]) == n["urn"]  # §5: every stored URN is a fixed point
            assert r["text"][n["start"]:n["end"]] == n["citazione"]


@pytest.mark.parametrize("volume_id", _volumes())
def test_a_real_volume_read_as_a_book(volume_id, tmp_path):
    """Design 2026-12-12-massimario-volumes: the index's chapters, read one after the other, give
    every paragraph of the volume once, in reading order, with its text as stored."""
    out = build_records(load_archive_volume(ARCHIVE / "json" / str(volume_id)), resolved={})
    path = tmp_path / store.STORE_NAME
    store.write_volumes(path, [(out, "archivio")])
    index = store.volume_index(path, volume_id)
    assert index["volume"]["passi"] == len(out.records)
    read, following = [], None
    for part in index["parti"]:
        for entry in part["capitoli"]:
            first = entry["sezioni"][0]["id"]
            chapter = store.chapter(path, volume_id, first)
            assert following is None or following["sezione"] == first  # «successivo» leads here
            assert [s["id"] for s in chapter["sezioni"]] == [s["id"] for s in entry["sezioni"]]
            assert [len(s["items"]) for s in chapter["sezioni"]] == [s["passi"] for s in entry["sezioni"]]
            read += [(item["id"], item["testo"]) for s in chapter["sezioni"] for item in s["items"]]
            following = chapter["successivo"]
    assert following is None
    assert read == [(r["paragraph_key"], r["text"]) for r in out.records]
