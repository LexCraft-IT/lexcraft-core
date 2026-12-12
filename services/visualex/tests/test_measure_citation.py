"""Measures in words (design 2026-12-12 §3): `read_measure_citation`, and `POST /parse_decision`
asking it before the decisions' reader.

The cases are the convention's golden file (`measure_citations`), which the web palette's reader
asserts too: the two readers cannot drift apart.
"""
import json
import random
import string
import time
from datetime import date
from pathlib import Path

import pytest

from app import NormaController
from visualex_api.services.authorities.citation import MAX_SCANNED, read_measure_citation
from visualex_api.services.authorities.model import parse_reference
from visualex_api.services.decisions.citation import read_decision_citation


def _golden() -> dict:
    for directory in Path(__file__).resolve().parents:
        candidate = directory / "conventions" / "sources" / "golden.json"
        if candidate.exists():
            return json.loads(candidate.read_text(encoding="utf-8"))
    raise FileNotFoundError("conventions/sources/golden.json not found above " + __file__)


_SECTION = _golden()["measure_citations"]
TODAY = date.fromisoformat(_SECTION["today"])
ASSERTED = ("decided", "current", "proposed")
CASES = [c for c in _SECTION["cases"] if c["reference"]["status"] in ASSERTED]
OPEN = [c for c in _SECTION["cases"] if c["reference"]["status"] not in ASSERTED]
READ = [c for c in CASES if c["reference"]["value"]]


def test_the_golden_file_has_the_cases():
    assert len(CASES) >= 25
    assert len({c["id"] for c in _SECTION["cases"]}) == len(_SECTION["cases"])


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_the_words_read_as_the_golden_file_says(case):
    assert read_measure_citation(case["input"], TODAY) == case["reference"]["value"]


@pytest.mark.parametrize("case", OPEN, ids=[c["id"] for c in OPEN])
def test_open_cases_wait_for_the_owner(case):
    pytest.skip(f"{case['reference']['status']}: not asserted until the owner answers")


@pytest.mark.parametrize("case", READ, ids=[c["id"] for c in READ])
def test_every_reference_is_one_fetch_measure_takes(case):
    read = read_measure_citation(case["input"], TODAY)
    reference = parse_reference(read, TODAY)
    assert reference.autorita == read["autorita"]
    assert reference.numero == read.get("numero")
    assert reference.docweb == read.get("docweb")


def test_a_no_break_space_reads_as_a_space():
    assert read_measure_citation("Garante privacy, provv. n. 112/2023", TODAY) == {
        "autorita": "garante_privacy", "numero": "112", "anno": 2023}
    assert read_measure_citation("delibera Consob n. 23623", TODAY) == {
        "autorita": "consob", "tipo": "delibera", "numero": "23623"}


@pytest.mark.parametrize("words", [
    "", "   ", "Garante privacy", "Consob", "Garante privacy, comunicato del 31 marzo 2023",
    # another authority's «Garante», and prose that only mentions one
    "Garante della concorrenza, provv. n. 5/2021", "Garante del contribuente, n. 5/2021",
    "art. 5, reg. (UE) 2016/679, come letto dal Garante privacy nel provv. n. 112/2023",
    "Cass. civ., sez. I, n. 12/2020, Garante privacy c. Alfa",
    # a number the register cannot hold, a leading zero is not another measure
    "Garante privacy, provv. n. 0/2023", "Garante privacy, provv. n. 12345/2023",
    "delibera Consob n. 1234567", "Consob, comunicazione n. DEM",
    "Consob, comunicazione n. " + "A" * 13 + "/1",
])
def test_what_is_not_a_measure_is_not_read(words):
    assert read_measure_citation(words, TODAY) is None


def test_a_leading_zero_is_dropped_from_a_register_number_and_kept_in_a_protocol():
    assert read_measure_citation("Garante privacy, provv. n. 007/2023", TODAY)["numero"] == "7"
    assert read_measure_citation("Consob, comunicazione n. 0117520", TODAY)["numero"] == "0117520"


def test_anything_but_a_string_is_not_read():
    for value in (None, 12, ["Garante privacy, provv. n. 1/2020"], {"autorita": "consob"}):
        assert read_measure_citation(value, TODAY) is None


def test_only_the_first_characters_are_read():
    padded = "Garante privacy, provv. " + " " * MAX_SCANNED + "n. 5/2020"
    assert read_measure_citation(padded, TODAY) is None


def test_the_decisions_reader_still_names_the_garante_as_a_court_it_does_not_read():
    """The golden file's `decision_citations` case stays as it is: the measure is read by this
    reader, which the route asks first."""
    words = "Garante privacy, provv. 10 giugno 2021, n. 234"
    assert read_decision_citation(words, TODAY).corte_non_supportata == "Garante per la protezione dei dati personali"
    assert read_measure_citation(words, TODAY) == {"autorita": "garante_privacy", "numero": "234", "data": "2021-06-10"}


# --- hostile input ------------------------------------------------------------------------

HOSTILE = [
    "Garante privacy " + "n. 1 " * 5000,
    "Garante privacy, provv. " + "1/" * 5000,
    "Consob, delibera " + "del " * 5000,
    "Consob, comunicazione n. " + "A/" * 5000,
    "doc. web " * 5000,
    "Garante " * 5000 + "privacy",
    "provv. " + "30 marzo " * 3000,
    "Consob, richiamo d" + "i " * 5000 + "attenzione",
    "Garante privacy, provv. " + "1" * 10000 + "/2020",
    "delib" + "era" * 5000,
]


@pytest.mark.parametrize("words", HOSTILE, ids=[f"hostile-{i}" for i in range(len(HOSTILE))])
def test_a_hostile_text_is_read_quickly(words):
    start = time.perf_counter()
    read_measure_citation(words, TODAY)
    assert time.perf_counter() - start < 0.2


def test_random_text_is_read_quickly_and_never_raises():
    rng = random.Random(20261212)
    alphabet = string.ascii_letters + string.digits + " .,/-()[]°àèìòù‑\n\t"
    pieces = ["Garante", "privacy", "GPDP", "Consob", "provv.", "delibera", "comunicazione", "richiamo di attenzione",
              "n.", "del", "/", "2024", "marzo", "30", "doc. web", "DEM/6064293", "13/25", "1", "[", "]"]
    start = time.perf_counter()
    for _ in range(3000):
        if rng.random() < 0.5:
            words = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 400)))
        else:
            words = " ".join(rng.choice(pieces) for _ in range(rng.randint(1, 80)))
        read = read_measure_citation(words, TODAY)
        if read is not None:
            parse_reference(read, TODAY)  # always a reference the route takes
    assert time.perf_counter() - start < 10


# --- the route ----------------------------------------------------------------------------

@pytest.fixture
def client():
    return NormaController().app.test_client()


async def test_the_route_reads_a_measure_before_a_decision(client):
    resp = await client.post("/parse_decision", json={"citazioni": [
        "Garante privacy, provv. n. 5/2021", "delibera Consob n. 23623",
        "Cass. civ., sez. un., n. 31310/2024", "C. giust. trib. 5/2023", "Garante privacy, provv. n. 5",
        "art. 2043 c.c."]})
    assert resp.status_code == 200
    assert (await resp.get_json()) == {"risultati": [
        # the authority's name travels beside the reference until the server stores measures: a
        # server that does not read `provvedimento` yet answers which authority it recognised
        {"provvedimento": {"autorita": "garante_privacy", "numero": "5", "anno": 2021},
         "corte_non_supportata": "Garante per la protezione dei dati personali"},
        {"provvedimento": {"autorita": "consob", "tipo": "delibera", "numero": "23623"},
         "corte_non_supportata": "Commissione nazionale per le società e la borsa (Consob)"},
        {"riferimento": {"corte": "cassazione", "archivio": "civile", "sezione": "U",
                         "numero": 31310, "anno": 2024}},
        {"corte_non_supportata": "Corte di giustizia tributaria"},
        # words the measures' reader refuses (a register number with no year) are the decisions'
        {"corte_non_supportata": "Garante per la protezione dei dati personali"},
        {"non_riconosciuta": True},
    ]}
