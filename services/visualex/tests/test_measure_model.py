"""A measure's identity and the reference a request carries (design 2026-12-12 §3): pinned to the
convention's golden file (`measures`), which the server and the web assert as they adopt it."""
import json
from datetime import date
from pathlib import Path

import pytest

from visualex_api.services.authorities.model import (
    Identity, InvalidReference, Measure, is_slug, parse_reference)

TODAY = date(2026, 12, 12)
ASSERTED = ("decided", "current", "proposed")


def _golden() -> dict:
    for directory in Path(__file__).resolve().parents:
        candidate = directory / "conventions" / "sources" / "golden.json"
        if candidate.exists():
            return json.loads(candidate.read_text(encoding="utf-8"))
    raise FileNotFoundError("conventions/sources/golden.json not found above " + __file__)


MEASURES = _golden()["measures"]


def test_the_golden_file_has_the_measures():
    assert len(MEASURES) >= 8
    assert {m["input"]["reference"]["autorita"] for m in MEASURES} == {"garante_privacy", "consob"}


@pytest.mark.parametrize("case", MEASURES, ids=[m["id"] for m in MEASURES])
def test_the_identity_and_its_key_are_the_golden_file_s(case):
    identita = Identity.from_dict(case["input"]["reference"])
    fields, key = case["identity"]["fields"], case["identity"]["key"]
    if fields["status"] in ASSERTED:
        assert identita.to_dict() == fields["value"]
    if key["status"] in ASSERTED:
        assert identita.key() == key["value"]


@pytest.mark.parametrize("case", MEASURES, ids=[m["id"] for m in MEASURES])
def test_an_identity_is_a_reference_the_route_takes(case):
    given = case["input"]["reference"]
    if "numero" not in given:
        # a document with no number is asked for by what opens it, never by its day
        body = {k: given[k] for k in ("autorita", "docweb", "pagina") if k in given}
        reference = parse_reference(body, TODAY)
        assert (reference.docweb, reference.pagina) == (given.get("docweb"), given.get("pagina"))
        return
    reference = parse_reference(given, TODAY)
    assert (reference.autorita, reference.numero, reference.data, reference.tipo) == tuple(
        given.get(name) for name in ("autorita", "numero", "data", "tipo"))


def test_a_key_never_holds_what_parts_it():
    for case in MEASURES:
        identita = Identity.from_dict(case["input"]["reference"])
        if identita.numero is None:
            # what opens it, after the authority: the page of the Bollettino may hold «/», never «:»
            opener = ["docweb", str(identita.docweb)] if identita.docweb else ["pagina", identita.pagina]
            assert identita.key().split(":") == [identita.autorita, *opener]
            continue
        parts = [identita.autorita, identita.tipo, identita.data, identita.numero]
        assert identita.key().split(":") == [p for p in parts if p]


def test_a_measure_goes_to_a_dictionary_and_back():
    measure = Measure(autorita="garante_privacy", testo="Registro dei provvedimenti\nn. 1 del 2 gennaio 2024",
                      identita=Identity("garante_privacy", "1", "2024-01-02"), intestazione="VEDI ANCHE",
                      titolo="Provvedimento del 2 gennaio 2024", data="2024-01-02", docweb=9990001,
                      tipologia="Linee guida", fonte={"nome": "Garante", "url": "https://www.garanteprivacy.it/x"})
    data = measure.to_dict()
    assert data["testo"] == {"testo": measure.testo} and data["intestazione"] == "VEDI ANCHE"
    assert data["attributi"] == {"titolo": "Provvedimento del 2 gennaio 2024", "data": "2024-01-02",
                                 "tipologia": "Linee guida", "docweb": 9990001}
    assert Measure.from_dict(json.loads(json.dumps(data))) == measure
    bare = Measure(autorita="consob", testo="Avviso", pagina="avviso-consob-del-9-maggio-2025-1")
    assert bare.to_dict()["identita"] is None and "intestazione" not in bare.to_dict()
    assert Measure.from_dict(bare.to_dict()) == bare


# --- what a request may carry -------------------------------------------------------------

@pytest.mark.parametrize("body", [
    {"autorita": "garante_privacy", "numero": "112", "data": "2023-03-30"},
    {"autorita": "garante_privacy", "numero": "112", "anno": 2023},
    {"autorita": "garante_privacy", "numero": "231", "data": "2021-06-10", "docweb": 9677876},
    {"autorita": "garante_privacy", "docweb": 1712680},
    {"autorita": "consob", "tipo": "delibera", "numero": "23623"},
    {"autorita": "consob", "tipo": "delibera", "numero": "11971", "anno": 1999},
    {"autorita": "consob", "tipo": "comunicazione", "numero": "DEM/6064293", "data": "2006-07-28"},
    {"autorita": "consob", "tipo": "richiamo_attenzione", "numero": "14/25"},
    {"autorita": "consob", "pagina": "avviso-consob/banca-d-italia-del-2-luglio-2025"},
    {"autorita": "consob", "pagina": "comunicazione-n.-3/26-del-10-dicembre-2026"},
])
def test_a_reference_the_route_takes(body):
    reference = parse_reference(body, TODAY)
    assert reference.autorita == body["autorita"] and reference.numbered == ("numero" in body)


def test_a_date_makes_the_year_redundant():
    reference = parse_reference({"autorita": "garante_privacy", "numero": "112", "data": "2023-03-30", "anno": 2023}, TODAY)
    assert reference.data == "2023-03-30" and reference.anno is None and reference.year() == 2023
    assert parse_reference({"autorita": "garante_privacy", "numero": "112", "anno": 2023}, TODAY).year() == 2023


@pytest.mark.parametrize("body,field", [
    (None, "body"), ([], "body"), ("garante_privacy", "body"),
    ({}, "autorita"), ({"autorita": "agcom", "numero": "1", "anno": 2020}, "autorita"),
    # the Garante: a number needs its day or its year; no kind, no page
    ({"autorita": "garante_privacy"}, "numero"),
    ({"autorita": "garante_privacy", "numero": "112"}, "data"),
    ({"autorita": "garante_privacy", "numero": 112, "anno": 2023}, "numero"),
    ({"autorita": "garante_privacy", "numero": "0112", "anno": 2023}, "numero"),
    ({"autorita": "garante_privacy", "numero": "12345", "anno": 2023}, "numero"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": 1996}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": 2027}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": True}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": "2023"}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "data": "30/03/2023"}, "data"),
    ({"autorita": "garante_privacy", "numero": "112", "data": "2023-02-30"}, "data"),
    ({"autorita": "garante_privacy", "numero": "112", "data": "2026-12-13"}, "data"),
    ({"autorita": "garante_privacy", "numero": "112", "data": "2023-03-30", "anno": 2022}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": 2023, "tipo": "delibera"}, "tipo"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": 2023, "pagina": "x"}, "pagina"),
    ({"autorita": "garante_privacy", "docweb": 0}, "docweb"),
    ({"autorita": "garante_privacy", "docweb": "9870832"}, "docweb"),
    ({"autorita": "garante_privacy", "docweb": 100_000_000}, "docweb"),
    ({"autorita": "garante_privacy", "docweb": True}, "docweb"),
    ({"autorita": "garante_privacy", "docweb": 9870832, "anno": 2023}, "anno"),
    ({"autorita": "garante_privacy", "numero": "112", "anno": 2023, "testo": "x"}, "body"),
    # CONSOB: a number needs its kind; a page stands alone
    ({"autorita": "consob"}, "numero"),
    ({"autorita": "consob", "numero": "23623"}, "tipo"),
    ({"autorita": "consob", "tipo": "avviso", "numero": "1"}, "tipo"),
    ({"autorita": "consob", "tipo": "delibera"}, "numero"),
    ({"autorita": "consob", "tipo": "delibera", "numero": "23256-1"}, "numero"),
    ({"autorita": "consob", "tipo": "delibera", "numero": "DEM/1"}, "numero"),
    ({"autorita": "consob", "tipo": "comunicazione", "numero": "dem/6064293"}, "numero"),
    ({"autorita": "consob", "tipo": "comunicazione", "numero": "13:25"}, "numero"),
    ({"autorita": "consob", "tipo": "comunicazione", "numero": "13_25"}, "numero"),
    ({"autorita": "consob", "tipo": "comunicazione", "numero": "1/2/3/4/5/6"}, "numero"),
    ({"autorita": "consob", "tipo": "delibera", "numero": "23623", "anno": 1973}, "anno"),
    ({"autorita": "consob", "tipo": "delibera", "numero": "23623", "docweb": 1}, "docweb"),
    ({"autorita": "consob", "tipo": "delibera", "numero": "23623", "pagina": "delibera-n-23623"}, "pagina"),
    ({"autorita": "consob", "pagina": "delibera-n-23623", "tipo": "delibera"}, "tipo"),
    ({"autorita": "consob", "pagina": "delibera-n-23623", "data": "2025-07-02"}, "data"),
])
def test_what_a_request_may_not_carry_is_named(body, field):
    with pytest.raises(InvalidReference) as refused:
        parse_reference(body, TODAY)
    assert field in refused.value.errors


def test_an_unknown_key_is_refused_without_repeating_its_name():
    """A key's name is the caller's own words: the refusal does not carry them back."""
    with pytest.raises(InvalidReference) as refused:
        parse_reference({"autorita": "consob", "pagina": "delibera-n-1", "nome-del-cliente": 1}, TODAY)
    assert refused.value.errors == {"body": "campi non previsti"}
    assert "cliente" not in str(refused.value)


@pytest.mark.parametrize("slug", [
    "delibera-n-23623", "delibera-n.-23257", "c0073137", "avviso-consob-del-30-aprile-2025-1-",
    "comunicazione-n.-3/26-del-10-dicembre-2026", "comunicazione-n.-0104577/24-del-14-novembre-2024",
])
def test_a_page_of_the_bollettino(slug):
    assert is_slug(slug)


@pytest.mark.parametrize("slug", [
    "", "/", "/delibera", "delibera/", "a//b", "..", "a/../b", "a/./b", "a/...", "Delibera-n-1", "delibera n 1",
    "delibera?x=1", "delibera#x", "delibera%2F..", "https://www.consob.it/x", "//evil.example/x", "a\\b",
    "delibera\n", "à", "a" * 201, "a/b/c/d/e", None, 12, ["delibera-n-1"],
])
def test_what_is_not_a_page_of_the_bollettino(slug):
    assert not is_slug(slug)
