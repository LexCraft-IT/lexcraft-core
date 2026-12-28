"""A measure's text is a data contract (design 2026-12-12 §4, root rule 23).

Highlights and notes on a measure will be pinned by offset and text over its projection: the text
the reader serves (`testo`), stripped of ASCII whitespace at its two edges, every `\\n` removed. A
reader may add or move a `\\n`; it may never add, drop or change another character. What the
portal writes above a Garante measure (`intestazione`) is outside the projection: it grows.

`fixtures/measures/frozen_projections.json` stores, per page, the SHA-256 of the projection's
UTF-8 and its length, never the text. The pages here are synthetic (`fixtures/measures/README.md`);
the same check on real pages runs in `test_measures_text_frozen_local.py`, which skips without the
git-ignored `fixtures/measures/private/` folder.

**The Garante's texts are frozen since 28 December 2026** (G-886), the characters and where they begin: a
reader's change of either is refused, and these values are never recorded again to make a test pass. A
page the source changed is another matter: its marks are found again by their context. CONSOB's text
takes no mark yet and may still be corrected, once, in the step that opens it to them.
"""
import hashlib
import json
import pathlib
from datetime import date

import pytest

from visualex_api.services.authorities import consob, garante
from visualex_api.services.authorities.html_text import projection

FIX = pathlib.Path(__file__).parent / "fixtures" / "measures"
GOLDEN_PATH = FIX / "frozen_projections.json"
GOLDEN = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
TODAY = date(2026, 12, 12)


def fingerprint(testo: str) -> dict:
    text = projection(testo)
    return {"sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(), "length": len(text)}


def synthetic_cases() -> dict:
    return {
        "synthetic_garante_measure": garante.read_document(
            (FIX / "garante_measure.html").read_text(encoding="utf-8"), 9990001, TODAY).testo,
        "synthetic_garante_old_document": garante.read_document(
            (FIX / "garante_old_document.html").read_text(encoding="utf-8"), 1990001, TODAY).testo,
        # every kind of block and of character the rule knows, where the real pages are not at hand (CI)
        "synthetic_garante_shapes": garante.read_document(
            (FIX / "garante_shapes.html").read_text(encoding="utf-8"), 9990005, TODAY).testo,
        "synthetic_consob_document": consob.read_document(
            (FIX / "consob_document.html").read_text(encoding="utf-8"), "comunicazione-n.-7/26-del-4-giugno-2026").testo,
    }


CASES = synthetic_cases()


def test_every_synthetic_page_is_in_the_golden_file():
    assert set(CASES) <= set(GOLDEN)
    assert len(CASES) == 4


@pytest.mark.parametrize("key", sorted(CASES))
def test_the_projection_did_not_change_a_character(key):
    assert fingerprint(CASES[key]) == GOLDEN[key], (
        f"{key}: the reader's text changed, and users' marks count its characters. "
        "The reader is wrong: correct it, never this value (root CLAUDE.md, rule 23). Only CONSOB's, which takes no mark yet, "
        "may still change, once and said in the pull request.")


def test_the_projection_has_no_line_end_and_no_edge_space():
    for text in CASES.values():
        flat = projection(text)
        assert "\n" not in flat and flat == flat.strip(" \t\r\f\v")


def test_a_line_end_moved_does_not_change_the_projection_and_a_character_does():
    text = CASES["synthetic_garante_measure"]
    assert fingerprint(text.replace("\n\n", "\n")) == fingerprint(text)
    assert fingerprint(text.replace("GARANTE", "Garante", 1)) != fingerprint(text)
    assert fingerprint(text.replace("euro 10.000", "euro 10.000")) != fingerprint(text)


def test_the_portal_s_lines_above_a_measure_are_outside_the_projection():
    measure = garante.read_document((FIX / "garante_measure.html").read_text(encoding="utf-8"), 9990001, TODAY)
    assert measure.intestazione and projection(measure.testo).startswith("Registro dei provvedimentin. 301 del 14 maggio 2024IL GARANTE")
