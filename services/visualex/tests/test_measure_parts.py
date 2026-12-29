"""Where an annexed guideline and a translation begin in a Garante page (design 2026-12-28-marks-on-every-act
§6): ranges beside the text, never a change of it. Invented blocks, in the forms of the real pages."""
import time

import pytest

from visualex_api.services.authorities.html_text import projection
from visualex_api.services.authorities.model import Measure
from visualex_api.services.authorities.parts import text_parts

ACT = ["Registro dei provvedimenti\nn. 301 del 14 maggio 2024", "IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI", "adotta le linee guida allegate \U0001f4c4;"]
SIGNED = ["Roma, 14 maggio 2024", "IL PRESIDENTE\nTizio", "IL RELATORE\nCaio", "IL SEGRETARIO GENERALE REGGENTE\nSempronio"]
RULE = "__________"
ENGLISH = ["Guidelines of a test", "IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI", "Whereas", "THE PRESIDENT\nTizio", "NOTES"]


def cut(parts):
    """Each part with its own words, taken at its offsets in UTF-16 units."""
    units = "".join(projection(block) for block in parts).encode("utf-16-le")
    return [(p["parte"], units[2 * p["da"]:2 * p["a"]].decode("utf-16-le")) for p in text_parts(parts)]


@pytest.mark.parametrize("annex", [
    ["Linee guida di prova", "1. Premessa"], ["\u201cLinee guida di prova\u201d", "SOMMARIO"], ["LINEE GUIDA", "testo"],
    ["Allegato 1", "IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI", "Linee guida"], ["All: n. 1", "Prime indicazioni"], ["Premessa di un rigo", "Linee guida di prova"],
])
@pytest.mark.parametrize("rule", [[], [RULE], [RULE, "---"]])
def test_an_annex_begins_right_after_the_signatures(annex, rule):
    parts = cut(ACT + SIGNED + rule + annex)
    assert [name for name, _ in parts] == ["atto", "allegato"]
    assert parts[0][1].endswith("Sempronio" + "".join(rule)) and parts[1][1] == "".join(annex)


@pytest.mark.parametrize("opens", ["All.\u00a01", "Allegato\u00a0n.\u00a01", "ALLEGATO \u00a0 12", "all : n \u00b0 3", "Allegato1"])
def test_an_annex_is_told_whatever_spaces_its_number_has(opens):
    assert [name for name, _ in cut(ACT + SIGNED + [opens, "Prime indicazioni"])] == ["atto", "allegato"]


@pytest.mark.parametrize("opens", ["Allegato", "Allegato A", "All. n.", "Allegato 123", "Allegato 1 bis", "All.. 1", "Allegati 1"])
def test_a_line_that_is_no_annex_s_number_opens_none(opens):
    assert text_parts(ACT + SIGNED + [opens, "Prime indicazioni"]) == []


def test_a_long_line_after_the_signatures_is_read_at_once():
    wide = "\u00a0" * 1000
    began = time.perf_counter()
    assert text_parts(ACT + SIGNED + [f"all{wide}n{wide}x"]) == []
    assert time.perf_counter() - began < 2  # milliseconds: the room is for a loaded machine


@pytest.mark.parametrize("after", [
    [], ["NOTE", "(1) V. le linee guida del 2007."], ["(1) Cfr. il parere n. 8/2001"], [RULE, "ALLEGATI", "- Allegato A - LINEE GUIDA"], ["NOTE", "(1) Nota", "Linee guida citate"],
])
def test_notes_and_a_list_of_files_are_the_measure_s_own(after):
    assert text_parts(ACT + SIGNED + after) == []


def test_a_translation_begins_after_the_last_rule_before_the_heading_written_again():
    parts = cut(ACT + SIGNED + ["NOTE", "(1) Nota", RULE] + ENGLISH)
    assert [name for name, _ in parts] == ["atto", "traduzione"] and parts[1][1].startswith("Guidelines of a test")


def test_an_annex_and_a_translation():
    parts = cut(ACT + SIGNED + ["Linee guida di prova", "testo", RULE] + ENGLISH)
    assert [name for name, _ in parts] == ["atto", "allegato", "traduzione"]


@pytest.mark.parametrize("parts", [[], ACT, ACT + ["Roma, 14 maggio 2024", "Linee guida di prova"], ACT + SIGNED[1:] + ["Linee guida di prova"], ["FAQ", "1. Che cosa sono"]])
def test_a_page_without_those_forms_has_one_part(parts):
    assert text_parts(parts) == []


def test_the_parts_cover_the_text_and_travel_with_the_copy():
    blocks = ACT + SIGNED + ["Linee guida di prova"]
    parts = text_parts(blocks)
    assert parts[0]["da"] == 0 and parts[0]["a"] == parts[1]["da"] and parts[1]["a"] == len(projection("\n\n".join(blocks)).encode("utf-16-le")) // 2
    kept = Measure("garante_privacy", "x", parti=parts).to_dict()
    assert Measure.from_dict(kept).parti == parts and "parti" not in Measure("garante_privacy", "x").to_dict()
