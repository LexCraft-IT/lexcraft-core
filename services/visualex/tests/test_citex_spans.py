"""citex behind the API: the contract's examples, the act being read, the offsets, and what a
reader gets when citex is off, slow, full or down (conventions/contract/citations.json).

No test runs the model: a fake container answers `citex-service/1`."""
import asyncio
import json
import re
import time
from pathlib import Path

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from app import NormaController
from visualex_api.services.citex import service as service_module
from visualex_api.services.citex.client import CitexBusy, CitexClient, CitexTooLong, CitexUnavailable
from tests.test_decisions_text_frozen import projection as decision_projection
from visualex_api.services.citex.service import CitexService, join_windows, sha256, windows
from visualex_api.services.citex.spans import Offsets, contract_spans, keep_readable, notes_start, read_norm
from visualex_api.tools import config

CONVENTIONS = Path(__file__).resolve().parents[3] / "conventions" / "contract"
CONTRACT = json.loads((CONVENTIONS / "citations.json").read_text(encoding="utf-8"))
ENGINE = {"name": "citex", "version": "1.1.0", "tables": "acbd1789", "id": "citex/1.1.0+test"}
CP = {"surface": "note", "tipo_atto": "codice penale", "numero_articolo": "241"}


def raw(region, fragment, kind="rinvio", status="unresolved", reason="act_named_elsewhere", norm=None, articles=None, **more):
    """A span as the container writes it, for `fragment` in `region`."""
    start = region.index(fragment)
    span = {"id": "s", "group": "g", "primary": True, "start": start, "end": start + len(fragment), "text": fragment,
            "kind": kind, "status": status, "reason": reason, "norm": norm, "decision": None,
            "locators": {"articles": articles} if articles else {}, "confidence": 0.9, "deduced": None}
    span.update(more)
    return span


class FakeClient:
    """The container as the service sees it."""

    def __init__(self, spans=lambda text: [], error=None, gate=None):
        self.spans, self.error, self.gate = spans, error, gate
        self.read, self.deduced, self.asked = [], [], 0

    async def health(self):
        self.asked += 1
        if isinstance(self.error, CitexUnavailable) and not isinstance(self.error, (CitexBusy, CitexTooLong)):
            raise self.error
        return ENGINE

    async def extract(self, text, deduced=False):
        self.read.append(text)
        self.deduced.append(deduced)
        if self.gate:
            await self.gate.wait()
        if self.error:
            raise self.error
        return ENGINE, self.spans(text)


class MemoryCache(dict):
    async def get(self, key):
        return dict.get(self, key)

    async def set(self, key, value):
        self[key] = json.loads(json.dumps(value))

    async def delete(self, key):
        self.pop(key, None)


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setattr(config, "CITEX_ENABLED", True)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note"}))


@pytest.fixture
def everywhere(monkeypatch):
    monkeypatch.setattr(config, "CITEX_ENABLED", True)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note", "article", "decision", "community"}))


def served(service, text):
    answer = {"article_text": text, "note_nel_testo": True}
    service.mark(answer)
    return answer["article_text_sha256"]


NORMATTIVA = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.civile:1942-03-16;262~art12"
EUR_LEX = "https://eur-lex.europa.eu/legal-content/IT/TXT/HTML/?uri=CELEX:32016R0679"


def served_article(service, text, url=NORMATTIVA):
    answer = {"article_text": text, "note_nel_testo": True, "url": url}
    service.mark(answer)
    return answer["article_text_sha256"]


def served_block(service, text, name="motivazione"):
    payload = {"esito": "trovata", "testo": {name: text}}
    service.mark_decision(payload)
    return payload["testo_sha256"][name]


def serve_example(service, example):
    """The example's text registered the way the surface it is for is served."""
    surface = example["context"]["surface"]
    if surface == "decision":
        return served_block(service, example["text"])
    if surface == "community":
        return service._register(example["text"], 0, "community")
    return served_article(service, example["text"]) if surface == "article" else served(service, example["text"])


# ── the contract ────────────────────────────────────────────────

LAW_50 = {"tipo_atto": "legge", "data": "2001-03-02", "numero_atto": "50", "allegato": None}


def as_citex_wrote_it(example):
    """The container's answer behind a contract example: code points of the region, no act being read.
    What citex deduced itself (source citex, status deduced) comes as it wrote it, with its `deduced`
    object; a reference the core held back (`not_certain`) is what citex wrote, deduced by a rule with
    a model that does not agree."""
    text, answer = example["text"], example["answer"]
    units = text.encode("utf-16-le")
    point = lambda unit: len(units[:unit * 2].decode("utf-16-le"))
    base = point(answer["region"]["start"])
    spans = []
    for span in answer["spans"]:
        by_core = span["source"] == "context"
        wrote = {**span, "primary": True, "start": point(span["start"]) - base, "end": point(span["end"]) - base,
                 "status": "unresolved" if by_core else span["status"], "norm": None if by_core else span["norm"],
                 "reason": "act_named_elsewhere" if by_core else span["reason"], "deduced": None}
        if not by_core and span["status"] == "deduced":
            wrote["deduced"] = span["deduced"]
        if span["reason"] == "not_certain":
            wrote.update(status="deduced", reason=None, norm={**LAW_50, "numero_articolo": span["locators"]["articles"][0]},
                         deduced={"rule": "same_act", "model_agrees": False})
        spans.append(wrote)
    return spans


@pytest.mark.asyncio
@pytest.mark.parametrize("example", CONTRACT["examples"], ids=lambda e: e["id"])
async def test_the_contracts_examples_come_out_of_the_service(everywhere, example):
    service = CitexService(FakeClient(lambda text: as_citex_wrote_it(example)), MemoryCache())
    key = serve_example(service, example)
    assert key == example["answer"]["sha256"]
    [answer] = await service.answer([{"sha256": key, "context": example["context"]}])
    assert answer.pop("engine") == ENGINE
    assert answer == example["answer"]


def test_the_codes_words_are_the_contracts():
    from visualex_api.services.citex import spans
    assert set(spans.KINDS) == set(CONTRACT["kinds"])
    assert spans.CITEX_REASONS | spans.CORE_REASONS == set(CONTRACT["reasons"])
    assert spans.DEDUCED_RULES | {"context_act"} == set(CONTRACT["deduced_rules"])  # the core's own rule is not citex's
    assert spans.CERTAIN_RULES <= spans.DEDUCED_RULES
    assert service_module.MAX_ITEMS == CONTRACT["max_items"]
    assert service_module.CONTRACT == CONTRACT["contract"]


def test_the_slices_hold_on_every_text_of_the_anchors():
    for article in json.loads((CONVENTIONS / "anchors.json").read_text(encoding="utf-8"))["articles"]:
        text = article["raw"]
        units = text.encode("utf-16-le")
        projection = article["projection"].encode("utf-16-le")
        offsets = Offsets(text)
        for start in range(0, len(text) - 5, 97):
            fragment = text[start:start + 5]
            low, high = offsets.utf16(start), offsets.utf16(start + 5)
            assert units[low * 2:high * 2].decode("utf-16-le") == fragment
            low, high = offsets.projection(start), offsets.projection(start + 5)
            assert projection[low * 2:high * 2].decode("utf-16-le") == fragment.replace("\n", "")


# ── the act being read ──────────────────────────────────────────

FORMULA = "AGGIORNAMENTO (92)\n\n La L. 29 maggio 1982, n. 304, ha disposto "


@pytest.mark.parametrize("note, fragment", [
    (FORMULA + "che la pena dell'art. 99 è aumentata.", "art. 99"),
    (FORMULA + "(con l'art. 5, comma 2) che i delitti previsti dall'art. 99 sono puniti.", "art. 99"),
    (FORMULA + "(con l'art. 1, comma 1, lettera c)) la modifica dell'art. 99.", "art. 99"),
    (FORMULA + '"una frase" e la modifica dell\'art. 99.', "art. 99"),
])
def test_a_bare_article_goes_to_the_act_being_read(note, fragment):
    kept, _ = keep_readable(note, [raw(note, fragment, articles=["99"])])
    [span], counts = contract_spans(Offsets(note), note, 0, kept, CP)
    assert (span["status"], span["source"], span["deduced"]["rule"]) == ("deduced", "context", "context_act")
    assert span["norm"] == {"tipo_atto": "codice penale", "data": None, "numero_atto": None, "numero_articolo": "99", "allegato": None}
    assert counts["deduced"] == 1


@pytest.mark.parametrize("note", [
    FORMULA + "(con l'art. 99, comma 2) che le pene sono aumentate.",
    FORMULA + "(con l'art. 1, comma 1, lettera a) e con l'art. 99) che le pene sono aumentate.",
    FORMULA + "(con l'art. 1 che la pena dell'art. 99 è aumentata.",       # the bracket never closes
    FORMULA + 'che "le pene dell\'art. 99 sono aumentate".',
    FORMULA + "che «le pene dell'art. 99 sono aumentate».",
    FORMULA + 'che "le pene dell\'art. 99 sono aumentate.',                # the quotation never closes
    FORMULA + "che si applica l'art. 99 della stessa legge.",
    FORMULA + "che si applica l'art. 99, primo comma, della legge medesima.",
    FORMULA + "che si applica l'art. 99, comma 2, lettera b), del presente decreto.",
    FORMULA + "che si applica l'art. 99 dell'ordinamento penitenziario.",
    FORMULA + "che il testo modificato dall'art. 99 resta fermo.",
    "AGGIORNAMENTO (1)\n\n La L. 29 maggio 1982, n. 304, art. 99, ha disposto la modifica.",
    FORMULA + "8con l'art. 99 comma 1) che le pene sono aumentate.",         # the source's own misprint
    FORMULA + "con l'art. 99, che le pene sono aumentate.",
])
def test_an_article_another_act_may_own_is_left_to_the_reader(note):
    for fragment in ("art. 99", "99"):  # citex leaves «art.» outside the span
        kept, _ = keep_readable(note, [raw(note, fragment, articles=["99"])])
        [span], _ = contract_spans(Offsets(note), note, 0, kept, CP)
        assert (span["status"], span["reason"], span["norm"]) == ("unresolved", "act_named_elsewhere", None)


def test_an_act_named_inside_the_span_is_not_the_one_being_read():
    note = FORMULA + "che si applica l'articolo 33 del suddetto D.Lgs. da oggi."
    kept, _ = keep_readable(note, [raw(note, "33 del suddetto D.Lgs.", articles=["33"])])
    assert contract_spans(Offsets(note), note, 0, kept, CP)[0][0]["status"] == "unresolved"


def test_a_quotation_left_open_ends_with_its_note():
    text = 'AGGIORNAMENTO (1)\n\n Ha disposto che "resta.\n\n------\nAGGIORNAMENTO (2)\n\n La pena dell\'art. 99 è aumentata.'
    kept, _ = keep_readable(text, [raw(text, "art. 99", articles=["99"])])
    [span], _ = contract_spans(Offsets(text), text, 0, kept, CP)
    assert span["status"] == "deduced"


def test_no_act_being_read_no_deduction():
    note = FORMULA + "che la pena dell'art. 99 è aumentata."
    kept, _ = keep_readable(note, [raw(note, "art. 99", articles=["99"])])
    for context in ({"surface": "note"}, {"surface": "note", "tipo_atto": "legge"}):
        assert contract_spans(Offsets(note), note, 0, kept, context)[0][0]["status"] == "unresolved"


def test_the_rule_stays_linear_on_a_hostile_note():
    note = "AGGIORNAMENTO (1)\n\n " + "(con l'art. 1, lettera a) " * 300 + '"' + "art. 99 comma 1 e 2, n. 3 " * 900
    spans = [dict(raw(note, "art. 99", articles=["99"]), start=m, end=m + 7) for m in range(len(note)) if note.startswith("art. 99", m)]
    began = time.monotonic()
    contract_spans(Offsets(note), note, 0, keep_readable(note, spans)[0], CP)
    assert time.monotonic() - began < 2


# ── the second reading, and what is dropped ─────────────────────

def test_a_norm_visualex_does_not_identify_is_never_a_link():
    note = "La deliberazione 5/1999, art. 3"
    bad = {"tipo_atto": "deliberazione", "data": "1999", "numero_atto": "5", "numero_articolo": "3", "allegato": None}
    [span], _ = contract_spans(Offsets(note), note, 0, [raw(note, "art. 3", "norma", "resolved", None, bad)], CP)
    assert (span["status"], span["reason"], span["norm"]) == ("unresolved", "not_identified_by_visualex", None)


def test_read_norm_gives_the_conventions_fields():
    def read(**fields):
        return read_norm({"data": None, "numero_atto": None, "numero_articolo": None, "allegato": None, **fields})
    assert read(tipo_atto="Codice penale", data="1930-10-19", numero_atto="1398", allegato="1", numero_articolo="615-ter") == {
        "tipo_atto": "codice penale", "data": None, "numero_atto": None, "numero_articolo": "615-ter", "allegato": None}
    assert read(tipo_atto="TUE", numero_articolo="5")["tipo_atto"] == "TUE"
    assert read(tipo_atto="legge", data="1982-05-29", numero_atto="304")["numero_articolo"] is None
    assert read(tipo_atto="legge", numero_atto="304") is None          # no date: it names no act
    assert read(tipo_atto="legge", data="1990", numero_atto="241", numero_articolo="5 <b>") is None
    assert read_norm(None) is None


def test_a_decision_is_identified_and_not_linked():
    note = "Corte cost. n. 87/1966"
    decision = {"court": "Corte cost.", "section": None, "number": "87", "year": "1966", "date": None}
    [span], _ = contract_spans(Offsets(note), note, 0, [raw(note, note, "giurisprudenza", "resolved", None, decision=decision)], CP)
    assert (span["status"], span["decision"], span["norm"]) == ("identified", decision, None)


def test_a_span_that_is_not_the_slice_is_dropped_and_counted():
    region = "l'art. 5 e l'art. 6"
    good = raw(region, "art. 5", articles=["5"])
    moved = dict(raw(region, "art. 6", articles=["6"]), start=1, end=7)
    second = dict(good, primary=False)
    assert keep_readable(region, [moved, good, second, dict(good, start=True), "x", dict(good)]) == ([good], 4)


def test_the_notes_open_where_the_web_opens_them():
    assert notes_start("Art. 1\n\nTesto.") is None
    assert notes_start("Il testo cita AGGIORNAMENTO (1) in mezzo.") is None
    text = "Testo.\n\n-----\nAGGIORNAMENTO (129a)\n\n La L."
    assert text[notes_start(text):].startswith("AGGIORNAMENTO (129a)")


# ── what is read, and when ──────────────────────────────────────

NOTE = "Testo.\n\n-----\nAGGIORNAMENTO (1)\n\n La pena dell'art. 99 è aumentata."


def test_off_adds_nothing():
    service = CitexService(FakeClient(), MemoryCache())
    answer = {"article_text": NOTE, "note_aggiornamento": [{"testo": "x"}], "note_nel_testo": False}
    before = json.dumps(answer)
    service.mark(answer)
    assert config.CITEX_ENABLED is False and json.dumps(answer) == before


def test_marks_only_what_holds_notes_and_never_the_text(on):
    service = CitexService(FakeClient(), MemoryCache())
    code = {"article_text": NOTE, "note_aggiornamento": [{"testo": "x"}], "note_nel_testo": True}
    service.mark(code)
    assert code == {"article_text": NOTE, "article_text_sha256": sha256(NOTE), "article_text_surface": "note",
                    "note_aggiornamento": [{"testo": "x"}], "note_nel_testo": True}
    law = {"article_text": "Testo.", "note_aggiornamento": [{"testo": "La L."}], "note_nel_testo": False}
    service.mark(law)
    assert law == {"article_text": "Testo.", "note_aggiornamento": [{"testo": "La L.", "testo_sha256": sha256("La L.")}],
                   "note_nel_testo": False}
    plain = {"article_text": "Testo.", "note_aggiornamento": None}
    service.mark(plain)
    assert plain == {"article_text": "Testo.", "note_aggiornamento": None}


@pytest.mark.asyncio
async def test_a_text_is_read_once_and_only_its_notes(on):
    client, cache = FakeClient(lambda text: [raw(text, "art. 99", articles=["99"])]), MemoryCache()
    service = CitexService(client, cache)
    item = {"sha256": served(service, NOTE), "context": CP}
    first, second = await asyncio.gather(service.answer([item, item]), service.answer([item]))
    assert [a["status"] for a in first + second] == ["ready"] * 3
    assert client.read == [NOTE[notes_start(NOTE):]]
    # A new process finds it on disk, and another act being read gets its own answer.
    again = CitexService(FakeClient(error=None), cache)
    served(again, NOTE)
    [other] = await again.answer([{**item, "context": {"surface": "note", "tipo_atto": "codice civile"}}])
    assert again.client.read == [] and other["spans"][0]["norm"]["tipo_atto"] == "codice civile"


@pytest.mark.asyncio
async def test_each_way_back_to_the_webs_own_parser(on, monkeypatch):
    monkeypatch.setattr(service_module, "PATIENCE", 0.05)

    async def status(client, text=NOTE, key=None, surface="note"):
        service = CitexService(client, MemoryCache())
        real = served(service, text)
        [answer] = await service.answer([{"sha256": key or real, "context": {**CP, "surface": surface}}])
        await service.close()
        assert set(answer) <= {"sha256", "status", "retry_after_ms"}
        return answer["status"]

    assert await status(FakeClient(), key="0" * 64) == "unknown"
    assert await status(FakeClient(), surface="article") == "disabled"
    assert await status(FakeClient(), text=NOTE + " e" * config.CITEX_MAX_TEXT_CHARS) == "too_long"
    assert await status(FakeClient(error=CitexUnavailable())) == "unavailable"
    assert await status(FakeClient(error=CitexBusy())) == "unavailable"
    assert await status(FakeClient(gate=asyncio.Event())) == "pending"
    monkeypatch.setattr(service_module, "MAX_WAITING", 0)
    assert await status(FakeClient()) == "busy"


@pytest.mark.asyncio
async def test_a_model_that_is_down_is_left_alone(on):
    client = FakeClient(error=CitexUnavailable())
    service = CitexService(client, MemoryCache())
    item = {"sha256": served(service, NOTE), "context": CP}
    for _ in range(5):
        assert (await service.answer([item]))[0]["status"] == "unavailable"
    assert client.asked == 1 and client.read == []


@pytest.mark.asyncio
async def test_the_texts_kept_have_a_ceiling(on, monkeypatch):
    monkeypatch.setattr(service_module, "SERVED_MAX_CHARS", len(NOTE) * 2 + 10)
    service = CitexService(FakeClient(), MemoryCache())
    keys = [served(service, NOTE + str(n)) for n in range(4)]
    assert list(service._served) == keys[2:]


# ── the whole article ───────────────────────────────────────────

ARTICLE = "Art. 12.\n\nSi applicano le disposizioni dell'art. 7 e poi:\n\n" + NOTE


def test_the_article_surface_marks_every_normattiva_text_and_never_an_eu_one(everywhere):
    service = CitexService(FakeClient(), MemoryCache())
    for text in (ARTICLE, "Art. 3.\n\nTesto senza note.", NOTE):
        answer = {"article_text": text, "url": NORMATTIVA}
        service.mark(answer)
        assert answer == {"article_text": text, "url": NORMATTIVA, "article_text_sha256": sha256(text),
                          "article_text_surface": "article"}
        assert service._served[sha256(text)].start == 0
    # A part of an article (its url opens the article), and a Normattiva address on a sibling host.
    part = {"article_text": ARTICLE, "url": NORMATTIVA + "#commi701-800"}
    service.mark(part)
    assert part["article_text_surface"] == "article"
    for url in (EUR_LEX, "https://example.org/?x=www.normattiva.it", "https://evilnormattiva.it/x", None, ""):
        eu = {"article_text": "Articolo 5\n\nI dati sono trattati.", "url": url}
        service.mark(eu)
        assert eu == {"article_text": "Articolo 5\n\nI dati sono trattati.", "url": url}, url
    # An EU text with «AGGIORNAMENTO» notes would still be read as notes, as before the article surface.
    fresh = CitexService(FakeClient(), MemoryCache())
    held = {"article_text": NOTE, "url": EUR_LEX}
    fresh.mark(held)
    assert held["article_text_surface"] == "note" and fresh._served[sha256(NOTE)].start == notes_start(NOTE)


def test_an_empty_text_is_not_an_article_and_the_notes_stay_apart(everywhere):
    service = CitexService(FakeClient(), MemoryCache())
    answer = {"article_text": "", "url": NORMATTIVA, "note_aggiornamento": [{"testo": "La L."}], "note_nel_testo": False}
    service.mark(answer)
    assert "article_text_sha256" not in answer
    assert answer["note_aggiornamento"] == [{"testo": "La L.", "testo_sha256": sha256("La L.")}]
    only_articles = CitexService(FakeClient(), MemoryCache())
    config.CITEX_SURFACES = frozenset({"article"})  # restored by the fixture's monkeypatch
    law = {"article_text": "Testo.", "url": NORMATTIVA, "note_aggiornamento": [{"testo": "La L."}], "note_nel_testo": False}
    only_articles.mark(law)
    assert law["article_text_surface"] == "article" and law["note_aggiornamento"] == [{"testo": "La L."}]


@pytest.mark.asyncio
async def test_the_whole_article_is_read_from_its_first_character_and_its_context_act_runs_over_it(everywhere):
    client = FakeClient(lambda text: [raw(text, "art. 7", articles=["7"]), raw(text, "art. 99", articles=["99"])])
    service = CitexService(client, MemoryCache())
    text = "Art. 12.\n\nSi applica l'art. 7 e poi.\n\n" + NOTE
    context = {"surface": "article", "tipo_atto": "codice civile", "numero_articolo": "12"}
    [answer] = await service.answer([{"sha256": served_article(service, text), "context": context}])
    assert client.read == [text] and answer["region"] == {"start": 0, "end": len(text)}
    body, note = answer["spans"]
    assert (body["status"], body["source"], body["deduced"]["rule"]) == ("deduced", "context", "context_act")
    assert body["norm"]["tipo_atto"] == "codice civile" and body["norm"]["numero_articolo"] == "7"
    assert (note["status"], note["source"]) == ("deduced", "context")


# ── windows ─────────────────────────────────────────────────────

def lines(count, astral_at=2):
    """A text of numbered lines, each with a reference to find; one holds a character outside the BMP."""
    return "".join(f"Riga {n:02d} 𝑁 vedi art. 99 oltre.\n" if n == astral_at else f"Riga {n:02d} vedi art. 99 oltre.\n"
                   for n in range(count))


def check_windows(text, size, overlap):
    """What every set of windows holds: it covers the text, each starts after the one before and no later
    than it ended, none repeats, two share at most the overlap, and so the characters read stay within the
    text and one overlap per cut."""
    cuts = windows(text, size, overlap)
    assert cuts[0][0] == 0 and cuts[-1][1] == len(text) and len(set(cuts)) == len(cuts)
    assert all(0 < high - low <= size for low, high in cuts)
    for (low, high), (next_low, next_high) in zip(cuts, cuts[1:]):
        assert low < next_low <= high and high < next_high
        assert high - next_low <= overlap                             # at most the overlap is read twice
        assert text[next_low - 1] == "\n" or "\n" not in text[next_low:high - 1]   # a line start, or none to start at
    assert sum(high - low for low, high in cuts) <= len(text) + (len(cuts) - 1) * overlap
    return cuts


def test_windows_cut_at_a_line_break_and_overlap(monkeypatch):
    text = lines(40)
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 200)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 60)
    cuts = check_windows(text, 200, 60)
    assert len(cuts) > 3 and cuts == windows(text)
    for (low, high), (next_low, next_high) in zip(cuts, cuts[1:]):
        assert text[high - 1] == "\n"                                  # cut at a line break, the break kept
        assert text[next_low - 1] == "\n"                              # the next begins at the start of a line
        assert 0 < high - next_low <= 60                              # sharing a line or two, never more than the overlap


def test_a_paragraph_longer_than_the_overlap_is_not_read_twice_over():
    text = "a" * 100 + "\n" + "b" * 9000 + "\n" + "c" * 5000
    assert check_windows(text, 12000, 2000) == [(0, 9102), (7102, 14102)]
    for size, overlap in ((12000, 2000), (3000, 500), (50, 20), (7, 3)):
        for pieces in ([100, 9000, 5000], [3000] * 6, [1, 4000, 1, 1, 8000, 2], [10] * 400, [20000]):
            check_windows("\n".join("x" * n for n in pieces), size, overlap)
    # No line break, lines shorter than the window but longer than the overlap, and a break just inside the edge.
    check_windows("x" * 100 + "\n" + "y" * 20000, 12000, 2000)       # a short line, then a long one
    check_windows("x" * 150 + "\n" + "y" * 400, 200, 120)
    check_windows("x" * 500, 100, 30)
    check_windows(("x" * 70 + "\n") * 40, 100, 30)
    check_windows(("x" * 28 + "\n") * 40, 100, 30)


def test_windows_always_move_forward_even_with_no_line_break(monkeypatch):
    for text in ("x" * 200, "x" * 3 + "\n" + "x" * 200, "\n" * 100, "ab\n" * 50):
        cuts = check_windows(text, 30, 10)
        assert all(c <= b for (_, b), (c, _) in zip(cuts, cuts[1:]))   # no stretch left unread
    assert check_windows("x" * 100, 30, 0) == [(0, 30), (30, 60), (60, 90), (90, 100)]
    assert windows("short", 30, 10) == [(0, 5)]
    assert windows("x" * 30, 30, 10) == [(0, 30)]


@pytest.mark.asyncio
async def test_a_long_text_is_read_in_windows_and_comes_back_whole(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 200)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 60)
    text = lines(40)
    client = FakeClient(lambda window: [raw(window, "art. 99", articles=["99"], start=m, end=m + 7)
                                        for m in range(len(window)) if window.startswith("art. 99", m)])
    service = CitexService(client, MemoryCache())
    context = {"surface": "article", "tipo_atto": "codice civile", "numero_articolo": "12"}
    [answer] = await service.answer([{"sha256": served_article(service, text), "context": context}])
    assert answer["status"] == "ready" and len(client.read) == len(windows(text)) > 3
    assert all(len(window) <= 200 for window in client.read) and client.deduced == [True] * len(client.read)
    assert "".join(client.read) != text and all(window in text for window in client.read)
    # Every reference once, though the overlaps showed some to two windows, and each one is the slice it claims.
    spans, units = answer["spans"], text.encode("utf-16-le")
    assert len(spans) == text.count("art. 99") == 40
    assert len({(span["start"], span["end"]) for span in spans}) == 40
    flat = text.replace("\n", "").encode("utf-16-le")
    for span in spans:
        assert units[span["start"] * 2:span["end"] * 2].decode("utf-16-le") == "art. 99" == span["text"]
        assert flat[span["projection_start"] * 2:span["projection_end"] * 2].decode("utf-16-le") == "art. 99"
    # Past the astral character of the third line the UTF-16 offsets are one unit further than the code points.
    after = spans[-1]
    assert after["start"] == text.rindex("art. 99") + 1 and after["projection_start"] == after["start"] - 39


@pytest.mark.asyncio
async def test_a_window_that_fails_stores_nothing(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 200)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 60)

    class Breaks(FakeClient):
        async def extract(self, text, deduced=False):
            if len(self.read) == 2:
                raise CitexUnavailable("down")
            return await super().extract(text, deduced)

    cache, client = MemoryCache(), Breaks(lambda window: [raw(window, "art. 99", articles=["99"])])
    service = CitexService(client, cache)
    context = {"surface": "article", "tipo_atto": "codice civile", "numero_articolo": "12"}
    [answer] = await service.answer([{"sha256": served_article(service, lines(40)), "context": context}])
    await service.close()
    assert answer["status"] in ("pending", "unavailable") and len(client.read) == 2 and cache == {}


def test_two_windows_that_find_the_same_words_give_one_span_and_the_first_wins():
    def span(start, end, **more):
        return {"primary": True, "group": "g1", "start": start, "end": end, "text": "x" * (end - start), **more}

    first = [span(10, 20, tag="first"), span(40, 50, citation={"start": 40, "end": 50, "start_utf16": 1, "end_utf16": 2})]
    second = [span(0, 10, tag="same"), span(5, 15, tag="over"), span(10, 20, tag="duplicate"), span(25, 30, tag="new"),
              dict(span(0, 3), primary=False), "x", {"primary": True, "start": "1", "end": 2}]
    joined = join_windows([(0, first, None), (30, second, None)])
    assert [(s["start"], s["end"]) for s in joined if isinstance(s, dict) and ("tag" in s or "citation" in s)] == [
        (10, 20), (40, 50), (30, 40), (55, 60)]
    assert [s.get("tag") for s in joined if isinstance(s, dict)][:2] == ["first", None]
    assert "x" in joined and {"primary": True, "start": "1", "end": 2} in joined      # left for keep_readable to count
    assert not any(isinstance(s, dict) and s.get("tag") == "duplicate" for s in joined)
    assert joined[1]["citation"] == {"start": 40, "end": 50}                          # the window's UTF-16 are of no use


def test_a_group_is_the_windows_own_and_never_collides_with_another_windows():
    def span(start, group):
        return {"primary": True, "group": group, "start": start, "end": start + 2, "text": "xx"}

    joined = join_windows([(0, [span(0, "g1"), span(10, "g2"), span(20, None)], None),
                           (100, [span(0, "g1"), span(10, "g2")], None), (200, [span(0, "g1")], None)])
    assert [s["group"] for s in joined] == ["g1", "g2", None, "w1:g1", "w1:g2", "w2:g1"]
    assert [s["start"] for s in joined] == [0, 10, 20, 100, 110, 200]


@pytest.mark.asyncio
async def test_groups_of_two_windows_come_out_distinct(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 200)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 60)
    client = FakeClient(lambda window: [raw(window, "art. 99", articles=["99"], start=m, end=m + 7, group=f"g{n}")
                                        for n, m in enumerate((m for m in range(len(window)) if window.startswith("art. 99", m)), 1)])
    service = CitexService(client, MemoryCache())
    [answer] = await service.answer([{"sha256": served_article(service, lines(40)), "context": {"surface": "article"}}])
    groups = [span["group"] for span in answer["spans"]]
    assert len(groups) == len(set(groups)) == 40 and groups[0] == "g1" and groups[-1].startswith("w")


@pytest.mark.asyncio
async def test_a_reference_across_a_hard_cut_is_left_to_the_window_that_reads_it_whole(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 50)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 20)
    text = "z" * 44 + "art. 123" + "w" * 60                          # no line break: the first window ends in «art. 1»
    assert windows(text)[0] == (0, 50) and text[:50].endswith("art. 1")
    client = FakeClient(lambda window: [raw(window, found.group(), articles=[found.group()[5:]], start=found.start(), end=found.end())
                                        for found in re.finditer(r"art\. \d+", window)])
    service = CitexService(client, MemoryCache())
    [answer] = await service.answer([{"sha256": served_article(service, text), "context": {"surface": "article"}}])
    assert [(span["text"], span["start"]) for span in answer["spans"]] == [("art. 123", 44)]


# ── how much is read ────────────────────────────────────────────

@pytest.mark.asyncio
async def test_too_long_only_above_the_ceiling_of_the_whole_text(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 100)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 20)
    monkeypatch.setattr(service_module, "PATIENCE", 2.0)
    text = lines(10)                                  # over one window, under the ceiling
    assert 100 < len(text) <= 300
    monkeypatch.setattr(config, "CITEX_MAX_TEXT_CHARS", len(text))
    service = CitexService(FakeClient(), MemoryCache())
    item = lambda t: {"sha256": served_article(service, t), "context": {"surface": "article"}}
    assert (await service.answer([item(text)]))[0]["status"] == "ready"
    assert (await service.answer([item(text + "x")]))[0]["status"] == "too_long"


@pytest.mark.asyncio
async def test_the_cache_key_holds_the_mode_only_when_the_deduced_references_are_on(everywhere, monkeypatch):
    cache, client = MemoryCache(), FakeClient()
    service = CitexService(client, cache)
    item = {"sha256": served(service, NOTE), "context": CP}
    monkeypatch.setattr(config, "CITEX_DEDUCED", False)
    assert (await service.answer([item]))[0]["status"] == "ready"
    assert list(cache) == [f"{ENGINE['id']}|{sha256(NOTE[notes_start(NOTE):])}"] and client.deduced == [False]
    monkeypatch.setattr(config, "CITEX_DEDUCED", True)
    assert (await service.answer([item]))[0]["status"] == "ready"          # not answered by the reading without them
    assert sorted(cache) == sorted([f"{ENGINE['id']}|{sha256(NOTE[notes_start(NOTE):])}",
                                    f"{ENGINE['id']}|deduced|{sha256(NOTE[notes_start(NOTE):])}"])
    assert client.deduced == [False, True] and len(client.read) == 2
    await service.answer([item])
    assert len(client.read) == 2                                            # each mode keeps its own


@pytest.mark.asyncio
async def test_a_reader_asking_for_another_surface_starts_no_reading(everywhere):
    client = FakeClient()
    service = CitexService(client, MemoryCache())
    article, note, block = served_article(service, ARTICLE), served(service, NOTE + "!"), served_block(service, "Il ricorso.")
    asked = lambda key, surface: {"sha256": key, "context": {**CP, "surface": surface}}
    answers = await service.answer([asked(article, "note"), asked(note, "article"), asked(block, "article"), asked(article, "decision")])
    assert [a["status"] for a in answers] == ["disabled"] * 4 and client.read == [] and not service._readings
    answers = await service.answer([asked(article, "article"), asked(block, "decision")])
    assert [a["status"] for a in answers] == ["ready"] * 2


@pytest.mark.asyncio
async def test_a_decision_never_has_an_act_being_read_whatever_the_reader_sends(everywhere):
    block = "Si veda l'art. 99 e basta."
    client = FakeClient(lambda text: [raw(text, "art. 99", articles=["99"])])
    service = CitexService(client, MemoryCache())
    context = {"surface": "decision", "tipo_atto": "codice civile", "numero_articolo": "12"}
    [answer] = await service.answer([{"sha256": served_block(service, block), "context": context}])
    [span] = answer["spans"]
    assert (span["status"], span["reason"], span["norm"], span["source"]) == ("unresolved", "act_named_elsewhere", None, "citex")
    # The same words in an article being read do go to its act.
    [other] = await service.answer([{"sha256": served_article(service, "Art. 12.\n\n" + block),
                                     "context": {**context, "surface": "article"}}])
    assert other["spans"][0]["deduced"]["rule"] == "context_act"


@pytest.mark.asyncio
async def test_the_lock_is_a_window_long_and_a_note_does_not_wait_for_a_whole_decision(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_MAX_CHARS", 200)
    monkeypatch.setattr(service_module, "WINDOW_OVERLAP", 60)
    monkeypatch.setattr(service_module, "PATIENCE", 0.02)
    permits = asyncio.Queue()

    class OneByOne(FakeClient):
        async def extract(self, text, deduced=False):
            self.read.append(text)
            await permits.get()                                      # a window is read when the test lets it
            return ENGINE, []

    client = OneByOne()
    service = CitexService(client, MemoryCache())
    long_text = lines(40)
    cuts = windows(long_text)
    assert len(cuts) > 3
    long_item = {"sha256": served_article(service, long_text), "context": {"surface": "article"}}
    note_item = {"sha256": served(service, NOTE), "context": CP}

    async def settle():
        for _ in range(5):
            await asyncio.sleep(0.01)

    await service.answer([long_item])
    await settle()
    assert client.read == [long_text[cuts[0][0]:cuts[0][1]]]         # the first window is being read
    await service.answer([note_item])
    await settle()
    assert len(client.read) == 1                                     # it waits for the lock, which is held
    permits.put_nowait(None)                                         # the first window is done
    await settle()
    assert client.read[1] == NOTE[notes_start(NOTE):]                # the note comes before the second window
    permits.put_nowait(None)                                         # the note is done
    await settle()
    assert client.read[2] == long_text[cuts[1][0]:cuts[1][1]]
    for _ in cuts:
        permits.put_nowait(None)
    await settle()
    assert len(client.read) == len(cuts) + 1 and not service._readings
    [done] = await service.answer([long_item])
    assert done["status"] == "ready"


# ── the deduced references of citex ─────────────────────────────

DEDUCED_TEXT = "La L. 2 marzo 2001, n. 50 dispone. Si applica l'art. 4 ivi previsto."


def deduced_span(rule, agrees, norm=None, kind="rinvio", **more):
    return raw(DEDUCED_TEXT, "art. 4", kind, "deduced", None, {**LAW_50, "numero_articolo": "4"} if norm is None else norm,
               articles=["4"], deduced={"rule": rule, "model_agrees": agrees,
                                        "from": {"start": 3, "end": 25, "start_utf16": 3, "end_utf16": 25, "text": "x"}}, **more)


def read_deduced(span):
    kept, dropped = keep_readable(DEDUCED_TEXT, [span])
    assert dropped == 0
    [out], counts = contract_spans(Offsets(DEDUCED_TEXT), DEDUCED_TEXT, 0, kept, {"surface": "article"})
    return out, counts


@pytest.mark.parametrize("rule, agrees", [("same_act", True), ("single_act", True), ("definition", True),
                                          ("ivi", True), ("ivi", False), ("ivi", None), ("same_article", False)])
def test_a_deduced_reference_over_the_threshold_is_a_link(rule, agrees):
    span, counts = read_deduced(deduced_span(rule, agrees))
    assert (span["status"], span["source"], span["reason"]) == ("deduced", "citex", None)
    assert span["deduced"] == {"rule": rule, "model_agrees": agrees}        # nothing of citex's `from`
    assert span["norm"] == {**LAW_50, "numero_articolo": "4"} and counts["deduced"] == 1


@pytest.mark.parametrize("rule, agrees", [("same_act", False), ("same_act", None), ("single_act", False), ("definition", None),
                                          ("context_act", True), ("a_rule_nobody_knows", True), (None, True)])
def test_a_deduced_reference_under_it_is_found_and_no_link(rule, agrees):
    span, counts = read_deduced(deduced_span(rule, agrees))
    assert (span["status"], span["reason"], span["norm"], span["deduced"]) == ("unresolved", "not_certain", None, None)
    assert counts["unresolved"] == 1 and counts["deduced"] == 0


@pytest.mark.parametrize("rule, agrees, status", [("same_act", False, "unresolved"), ("same_act", True, "deduced"), ("ivi", None, "deduced")])
def test_the_act_being_read_never_takes_a_reference_citex_deduced(rule, agrees, status):
    """`context_act` reads only the rinvii citex left `unresolved, act_named_elsewhere`: one citex deduced
    keeps what citex gave it (or none), whatever act is being read."""
    text = "Si applica l'art. 4 ivi previsto."
    deduced = {"rule": rule, "model_agrees": agrees}
    span = raw(text, "art. 4", "rinvio", "deduced", None, {**LAW_50, "numero_articolo": "4"}, articles=["4"], deduced=deduced)
    kept, _ = keep_readable(text, [span])
    [out], _ = contract_spans(Offsets(text), text, 0, kept, {"surface": "article", "tipo_atto": "codice civile"})
    assert (out["status"], out["source"]) == (status, "citex")
    assert out["deduced"] in (None, deduced) and (out["norm"] or LAW_50)["tipo_atto"] == "legge"


def test_a_deduced_norm_visualex_does_not_identify_is_never_a_link():
    bad = {"tipo_atto": "deliberazione", "data": "1999", "numero_atto": "5", "numero_articolo": "4", "allegato": None}
    for norm in (bad, None, "x"):
        span = deduced_span("ivi", True)
        span["norm"] = norm
        out, _ = read_deduced(span)
        assert (out["status"], out["reason"], out["norm"], out["deduced"]) == ("unresolved", "not_identified_by_visualex", None, None)


def test_only_a_norm_or_a_rinvio_is_deduced():
    span = deduced_span("ivi", True, kind="giurisprudenza")
    assert keep_readable(DEDUCED_TEXT, [span]) == ([], 1)


# ── decisions ───────────────────────────────────────────────────

DECISION = {"esito": "trovata", "identita": {"corte": "cassazione"},
            "testo": {"epigrafe": "\n REPUBBLICA ITALIANA\n", "motivazione": "Il ricorso 𝑁 è infondato.\n\nSi veda l'art. 2043 c.c.\n ",
                      "dispositivo": ""}, "fonte": {}}


def test_a_decision_found_gets_one_fingerprint_per_block_and_its_text_is_never_touched(everywhere):
    service = CitexService(FakeClient(), MemoryCache())
    payload = json.loads(json.dumps(DECISION))
    service.mark_decision(payload)
    assert payload["testo_sha256"] == {"epigrafe": sha256(DECISION["testo"]["epigrafe"]),
                                       "motivazione": sha256(DECISION["testo"]["motivazione"])}
    assert {**payload, "testo_sha256": None} == {**DECISION, "testo_sha256": None}
    assert all(service._served[key].surface == "decision" and service._served[key].start == 0
               for key in payload["testo_sha256"].values())
    for other in ({"esito": "ambigua", "candidati": []}, {"esito": "non_trovata", "motivo": "inesistente"},
                  {"esito": "trovata", "testo": {}}, {"esito": "trovata", "testo": {"motivazione": ""}},
                  {"esito": "trovata", "testo": None}, {"esito": "trovata"}):
        before = json.dumps(other)
        service.mark_decision(other)
        assert json.dumps(other) == before


def test_off_adds_nothing_to_any_surface(monkeypatch):
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note", "article", "decision"}))
    service = CitexService(FakeClient(), MemoryCache())
    payload, article = json.loads(json.dumps(DECISION)), {"article_text": ARTICLE, "url": NORMATTIVA, "note_aggiornamento": [{"testo": "x"}]}
    before = json.dumps(payload), json.dumps(article)
    service.mark_decision(payload)
    service.mark(article)
    assert config.CITEX_ENABLED is False and (json.dumps(payload), json.dumps(article)) == before
    monkeypatch.setattr(config, "CITEX_ENABLED", True)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note"}))
    service.mark_decision(payload)
    assert json.dumps(payload) == before[0]                                 # the surface is not on


BLOCKS = ["\n  Epigrafe 𝑁 uno\ndue \t\n", " \nMotivazione con 𝑁 e\n\nrighe\n 𝑁 ", "P.Q.M.\r\n", "senza margini\na capo", "  \n\t ", "\f\vx\v"]


@pytest.mark.parametrize("block", BLOCKS)
def test_a_decision_blocks_projection_is_the_frozen_one(block):
    flat = decision_projection({"motivazione": block})                       # the freeze's own: stripped, `\n` removed
    units, offsets = flat.encode("utf-16-le"), Offsets(block, strip_edges=True)
    assert offsets.projection(len(block)) * 2 == len(units) and offsets.projection(0) == 0
    for low in range(len(block)):
        for high in range(low, len(block) + 1):
            inside = block[low:high]
            projected = units[offsets.projection(low) * 2:offsets.projection(high) * 2].decode("utf-16-le")
            stripped = block.strip(" \t\n\r\f\v")
            lo = len(block) - len(block.lstrip(" \t\n\r\f\v"))
            assert projected == block[max(low, lo):max(min(high, lo + len(stripped)), max(low, lo))].replace("\n", "")
            if low >= lo and high <= lo + len(stripped):
                assert projected == inside.replace("\n", "")
    assert Offsets(block).projection(len(block)) == len(block.encode("utf-16-le")) // 2 - block.count("\n")   # plain: as before


@pytest.mark.asyncio
async def test_a_decision_block_comes_out_in_the_projection_of_its_reader(everywhere):
    block = " \n" + DECISION["testo"]["motivazione"]          # two characters of margin the projection strips
    client = FakeClient(lambda text: [raw(text, "art. 2043 c.c.", "norma", "resolved", None,
                                          {"tipo_atto": "codice civile", "data": None, "numero_atto": None,
                                           "numero_articolo": "2043", "allegato": None})])
    service = CitexService(client, MemoryCache())
    context = {"surface": "decision"}
    [answer] = await service.answer([{"sha256": served_block(service, block), "context": context}])
    [span] = answer["spans"]
    assert client.read == [block] and span["text"] == "art. 2043 c.c."
    assert block.encode("utf-16-le")[span["start"] * 2:span["end"] * 2].decode("utf-16-le") == span["text"]
    flat = decision_projection({"motivazione": block}).encode("utf-16-le")
    assert flat[span["projection_start"] * 2:span["projection_end"] * 2].decode("utf-16-le") == span["text"]
    assert span["projection_start"] == span["start"] - 2 - 2 and answer["text_length_utf16"] == len(block.encode("utf-16-le")) // 2


# ── the client and the route ────────────────────────────────────

@pytest.mark.asyncio
async def test_the_client_speaks_citex_service_1():
    seen, reply = [], {}

    async def extract(request):
        seen.append((request.headers.get("Authorization"), await request.json()))
        return web.json_response(reply.get("body"), status=reply.get("status", 200))

    async def health(request):
        return web.json_response({"status": "ok", "contract": "citex-service/1", "engine": {**ENGINE, "weights": "sha256:x"}})

    app = web.Application()
    app.router.add_post("/extract", extract)
    app.router.add_get("/health", health)
    async with TestServer(app) as server:
        address = str(server.make_url(""))
        client = CitexClient(address, "segreto", 5)
        assert await client.health() == ENGINE
        reply["body"] = {"contract": "citex-service/1", "engine": ENGINE, "spans": []}
        assert await client.extract(" testo \n") == (ENGINE, [])
        assert seen == [("Bearer segreto", {"text": " testo \n", "deduced": False})]
        assert await client.extract("x", deduced=True) == (ENGINE, [])
        assert seen[-1] == ("Bearer segreto", {"text": "x", "deduced": True})
        for status, error in ((413, CitexTooLong), (503, CitexBusy), (401, CitexUnavailable), (302, CitexUnavailable)):
            reply.update(status=status)
            with pytest.raises(error):
                await client.extract("x")
        reply.update(status=200, body={"contract": "citex-service/2", "engine": ENGINE, "spans": []})
        with pytest.raises(CitexUnavailable):
            await client.extract("x")
    for nowhere in (address, ""):  # stopped, and not configured
        with pytest.raises(CitexUnavailable):
            await CitexClient(nowhere, "", 1).health()


@pytest.mark.asyncio
async def test_the_route(on):
    controller = NormaController()
    controller.citex = CitexService(FakeClient(lambda text: [raw(text, "art. 99", articles=["99"])]), MemoryCache())
    key = served(controller.citex, NOTE)
    post = lambda body: controller.app.test_client().post("/extract_citations_spans", json=body)
    answer = await post({"contract": "citations/1", "items": [{"sha256": key, "context": CP}]})
    body = await answer.get_json()
    assert answer.status_code == 200 and body["contract"] == "citations/1" and body["items"][0]["status"] == "ready"
    item = {"sha256": "a" * 64, "context": CP}
    for wrong in (None, {}, {"contract": "citations/1", "items": []}, {"contract": "citations/1", "items": [item] * 51},
                  {"contract": "citations/1", "items": [{"sha256": "segreto", "context": CP}]},
                  {"contract": "citations/1", "items": [{"sha256": "a" * 64, "context": {"surface": ["segreto"]}}]}):
        refused = await post(wrong)
        assert refused.status_code == 400 and "segreto" not in json.dumps(await refused.get_json())


@pytest.mark.asyncio
async def test_the_decision_route_carries_the_fingerprints_and_the_text_as_it_was(everywhere, monkeypatch):
    from visualex_api.services.decisions.model import Decision, Identity
    from visualex_api.services.decisions.resolver import Outcome

    testo = {"epigrafe": " REPUBBLICA ITALIANA\n", "motivazione": "Il ricorso è infondato.\n\nVedi l'art. 2043 c.c."}
    decision = Decision(identita=Identity("cassazione", 10787, 2024, "civile"), testo=dict(testo), fonte={"nome": "f"})

    class Resolver:
        async def resolve(self, reference):
            return Outcome("trovata", decisione=decision)

    monkeypatch.setattr("app.get_resolver", lambda: Resolver())
    controller = NormaController()
    controller.citex = CitexService(FakeClient(), MemoryCache())
    answer = await controller.app.test_client().post("/fetch_decision", json={"corte": "cassazione", "numero": 10787, "anno": 2024})
    body = await answer.get_json()
    assert body["testo"] == testo
    assert body["testo_sha256"] == {name: sha256(block) for name, block in testo.items()}
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note", "article"}))
    body = await (await controller.app.test_client().post("/fetch_decision", json={"corte": "cassazione", "numero": 10787, "anno": 2024})).get_json()
    assert "testo_sha256" not in body and body["testo"] == testo


# ── the amending act ────────────────────────────────────────────

ACT = "L. 29 maggio 1982, n. 304"
ACT_NORM = {"tipo_atto": "legge", "data": "1982-05-29", "numero_atto": "304", "numero_articolo": None, "allegato": None}
OTHER = "D.L. 1 ottobre 1982, n. 695"
OTHER_NORM = {**ACT_NORM, "tipo_atto": "decreto legge", "data": "1982-10-01", "numero_atto": "695"}


def formula_article(note, article="5"):
    """What becomes of the article of a note's last formula: `(status, act number, article, source)`."""
    spans = []
    for name, norm in ((ACT, ACT_NORM), (OTHER, OTHER_NORM)):
        at = note.find(name)
        while at >= 0:
            spans.append(dict(raw(note, name, "norma", "resolved", None, norm), start=at, end=at + len(name)))
            at = note.find(name, at + 1)
    at = note.rindex(f"art. {article}") + 5
    spans.append(dict(raw(note, article, articles=[article]), start=at, end=at + len(article)))
    kept, dropped = keep_readable(note, spans)
    assert dropped == 0
    answer, _ = contract_spans(Offsets(note), note, 0, kept, CP)
    span = next(s for s in answer if s["start"] == at)
    norm = span["norm"] or {}
    return span["status"], norm.get("numero_atto"), norm.get("numero_articolo"), span["source"]


@pytest.mark.parametrize("note, act", [
    (f"AGGIORNAMENTO (1)\n\n La {ACT}, ha disposto (con l'art. 5, comma 2) che la pena è aumentata.", "304"),
    (f"La {ACT} ha disposto (con l'art. 5) la modifica.", "304"),
    (f"Successivamente la {ACT}, ha disposto (con l'art. 5) la modifica.", "304"),
    (f"Il {OTHER} convertito dalla {ACT}, ha disposto (con l'art. 5) la modifica.", "695"),
    (f"La {ACT}, come modificata dal {OTHER}, ha disposto (con l'art. 5) la modifica.", "304"),
    (f"Il {OTHER}, nel modificare l'art. 12 della {ACT}, ha conseguentemente disposto (con l'art. 5) la modifica.", "695"),
    (f"La {ACT} ha disposto (con l'art. 1) \"una frase. Altra frase\". \n\n Ha inoltre disposto (con l'art. 5) la modifica.", "304"),
    (f"La {ACT} ha disposto: \n\n - (con l'art. 1) la modifica; \n\n - (con l'art. 5) la pena.", "304"),
    (f"La {ACT} ha disposto (con l'art. 1) la modifica.\n\n-----\nAGGIORNAMENTO (2)\n\n Il {OTHER} ha disposto (con l'art. 5) altro.", "695"),
    # A `testo`: its line breaks are collapsed, its notes are not apart.
    (f"La {ACT} ha disposto (con l'art. 1) \"altro\". ---------- AGGIORNAMENTO (2) Il {OTHER} ha disposto (con l'art. 5) altro.", "695"),
])
def test_the_article_of_the_formula_goes_to_the_act_that_amends(note, act):
    assert formula_article(note) == ("resolved", act, "5", "context")


@pytest.mark.parametrize("note", [
    f"La {ACT} e il {OTHER} hanno disposto (con l'art. 5) la modifica.",
    f"La Corte costituzionale, vista la {ACT}, ha disposto (con l'art. 5) altro.",
    f"La {ACT} è abrogata. Il decreto 3 marzo 1990 ha disposto (con l'art. 5) la modifica.",
    f"La {ACT} ha disposto la modifica. La Corte costituzionale ha dichiarato altro (con l'art. 5).",
    f"La {ACT} è richiamata (con l'art. 5) qui.",
    f"Ha inoltre disposto (con l'art. 5) la modifica della {ACT}.",
    f"La {ACT} ha disposto (con l'art. 1) che \"resta (con l'art. 5) fermo\".",
    f"La {ACT} ha disposto (con l'art. 5 della stessa legge) la modifica.",
    f"La {ACT} ha disposto (con l'art. 1) altro.\n\n-----\nAGGIORNAMENTO (2)\n\n Ha disposto (con l'art. 5) la modifica.",
])
def test_with_no_certain_act_the_formula_stays_with_the_reader(note):
    assert formula_article(note)[0] == "unresolved"


def test_a_lieutenancy_decree_keeps_its_own_type():
    name = "D.Lgs. Luogotenenziale 10 maggio 1945, n. 234"
    note = f"Il {name} ha disposto (con l'art. 4) l'aumento."
    norm = {**ACT_NORM, "tipo_atto": "decreto legislativo", "data": "1945-05-10", "numero_atto": "234"}
    kept, _ = keep_readable(note, [raw(note, name, "norma", "resolved", None, norm), raw(note, "4) l", articles=["4"], text="4", end=note.index("4) l") + 1)])
    spans, _ = contract_spans(Offsets(note), note, 0, kept, CP)
    assert [s["norm"]["tipo_atto"] for s in spans] == ["decreto legislativo luogotenenziale"] * 2


# ── glosses and discussion messages (the surface community) ─────

GLOSS = "Secondo me l'art. 2043 c.c. basta; vedi anche l'art. 7 e la sentenza Cass. civ., Sez. III, n. 1234/2020."
COMMUNITY = {"surface": "community"}
HEX = "a" * 64


def reads_gloss(text):
    return [raw(text, "art. 2043 c.c.", kind="norma", status="resolved", reason=None,
                norm={"tipo_atto": "codice civile", "data": None, "numero_atto": None, "numero_articolo": "2043", "allegato": None},
                articles=["2043"]),
            raw(text, "art. 7", articles=["7"])]


async def settle(service):
    """Wait for the readings the registrations started in the background."""
    await asyncio.gather(*service._beginnings)
    await asyncio.gather(*service._readings.values())


def community_key(sha, deduced=True):
    return f"community|deduced|{sha}" if deduced else f"community|{sha}"


@pytest.mark.asyncio
async def test_a_gloss_is_read_in_the_background_when_it_is_registered_and_kept_with_its_text(everywhere):
    client, cache = FakeClient(reads_gloss), MemoryCache()
    service = CitexService(client, cache)
    assert await service.register_community(GLOSS) == {"sha256": sha256(GLOSS)}
    assert client.read == []                                                # it did not wait for the reading
    await settle(service)
    assert client.read == [GLOSS]
    assert list(cache) == [community_key(sha256(GLOSS))]                    # no engine id in the key
    stored = cache[community_key(sha256(GLOSS))]
    assert stored["text"] == GLOSS and stored["engine"] == ENGINE and len(stored["spans"]) == 2
    [answer] = await service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer["status"] == "ready" and len(client.read) == 1            # answered from the reading made at once
    assert [span["text"] for span in answer["spans"]] == ["art. 2043 c.c.", "art. 7"]


@pytest.mark.asyncio
async def test_the_key_holds_the_mode_and_no_engine(everywhere, monkeypatch):
    monkeypatch.setattr(config, "CITEX_DEDUCED", False)
    cache = MemoryCache()
    service = CitexService(FakeClient(), cache)
    await service.register_community(GLOSS)
    await settle(service)
    assert list(cache) == [community_key(sha256(GLOSS), deduced=False)]


@pytest.mark.asyncio
async def test_a_gloss_names_no_act_whatever_the_reader_sends(everywhere):
    service = CitexService(FakeClient(reads_gloss), MemoryCache())
    await service.register_community(GLOSS)
    await settle(service)
    context = {**COMMUNITY, "tipo_atto": "codice penale", "numero_articolo": "241"}
    [answer] = await service.answer([{"sha256": sha256(GLOSS), "context": context}])
    bare = answer["spans"][1]
    assert (bare["status"], bare["reason"], bare["norm"]) == ("unresolved", "act_named_elsewhere", None)


@pytest.mark.asyncio
async def test_forgetting_a_text_deletes_the_entry_and_a_later_ask_is_unknown(everywhere):
    cache = MemoryCache()
    service = CitexService(FakeClient(reads_gloss), cache)
    await service.register_community(GLOSS)
    await settle(service)
    assert await service.forget_community(sha256(GLOSS).upper()) is True
    assert dict(cache) == {} and not service._served and service._served_chars == 0
    [answer] = await service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer == {"sha256": sha256(GLOSS), "status": "unknown"}
    assert await service.forget_community(sha256(GLOSS)) is False


@pytest.mark.asyncio
async def test_forgetting_deletes_the_entry_of_either_mode(everywhere):
    cache = MemoryCache({community_key(HEX): {"text": "x"}, community_key(HEX, deduced=False): {"text": "x"}})
    assert await CitexService(FakeClient(), cache).forget_community(HEX) is True
    assert dict(cache) == {}


@pytest.mark.asyncio
async def test_a_text_forgotten_while_it_is_being_read_is_not_stored(everywhere):
    gate = asyncio.Event()
    cache = MemoryCache()
    service = CitexService(FakeClient(reads_gloss, gate=gate), cache)
    await service.register_community(GLOSS)
    while not service._readings:
        await asyncio.sleep(0)
    await asyncio.sleep(0.01)
    assert await service.forget_community(sha256(GLOSS)) is True
    gate.set()
    await settle(service)
    assert dict(cache) == {}


@pytest.mark.asyncio
async def test_the_same_words_as_an_article_are_forgotten_apart(everywhere):
    service = CitexService(FakeClient(), MemoryCache())
    article = served_article(service, GLOSS)
    await service.register_community(GLOSS)
    await settle(service)
    assert await service.forget_community(article) is True
    assert service._served[article].surface == "article"
    [answer] = await service.answer([{"sha256": article, "context": {**CP, "surface": "article"}}])
    assert answer["status"] == "ready"
    [asked] = await service.answer([{"sha256": article, "context": COMMUNITY}])
    assert asked["status"] == "unknown"


@pytest.mark.asyncio
async def test_after_a_restart_the_stored_text_answers_with_no_new_reading(everywhere):
    cache = MemoryCache()
    first = CitexService(FakeClient(reads_gloss), cache)
    await first.register_community(GLOSS)
    await settle(first)
    client = FakeClient(reads_gloss)
    second = CitexService(client, cache)                                    # a new process, the same disk
    [answer] = await second.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer["status"] == "ready" and client.read == []
    assert second._served[f"community|{sha256(GLOSS)}"].text == GLOSS


@pytest.mark.asyncio
async def test_an_entry_whose_text_is_not_the_fingerprints_is_never_served(everywhere):
    cache = MemoryCache({community_key(HEX): {"engine": ENGINE, "spans": [], "text": "another text"}})
    service = CitexService(FakeClient(), cache)
    [answer] = await service.answer([{"sha256": HEX, "context": COMMUNITY}])
    assert answer["status"] == "unknown" and not service._served


@pytest.mark.asyncio
async def test_an_entry_read_by_another_engine_is_read_again(everywhere):
    cache = MemoryCache()
    first = CitexService(FakeClient(reads_gloss), cache)
    await first.register_community(GLOSS)
    await settle(first)
    cache[community_key(sha256(GLOSS))]["engine"] = {**ENGINE, "id": "citex/1.0.0+old"}
    cache[community_key(sha256(GLOSS))]["spans"] = []
    client = FakeClient(reads_gloss)
    [answer] = await CitexService(client, cache).answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer["status"] == "ready" and client.read == [GLOSS] and len(answer["spans"]) == 2
    assert cache[community_key(sha256(GLOSS))]["engine"] == ENGINE


@pytest.mark.asyncio
async def test_off_registers_nothing_and_says_so(monkeypatch):
    monkeypatch.setattr(config, "CITEX_ENABLED", True)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note", "article", "decision"}))   # community not in it
    client, cache = FakeClient(), MemoryCache()
    service = CitexService(client, cache)
    assert await service.register_community(GLOSS) == {"sha256": sha256(GLOSS), "status": "disabled"}
    assert not service._served and not service._beginnings and client.read == [] and dict(cache) == {}
    monkeypatch.setattr(config, "CITEX_ENABLED", False)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"community"}))
    assert (await service.register_community(GLOSS))["status"] == "disabled"
    [answer] = await service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer["status"] == "disabled"


@pytest.mark.asyncio
async def test_a_text_goes_even_when_the_switch_is_off(monkeypatch):
    monkeypatch.setattr(config, "CITEX_ENABLED", False)
    cache = MemoryCache({community_key(HEX): {"engine": ENGINE, "spans": [], "text": "x"}})
    assert await CitexService(FakeClient(), cache).forget_community(HEX) is True
    assert dict(cache) == {}


@pytest.mark.asyncio
async def test_the_internal_routes_check_what_they_are_sent(everywhere, monkeypatch):
    controller = NormaController()
    controller.citex = CitexService(FakeClient(reads_gloss), MemoryCache())
    post = lambda path, body: controller.app.test_client().post(path, json=body)
    monkeypatch.setattr(config, "CITEX_MAX_TEXT_CHARS", 50)
    for wrong in (None, {}, {"text": 5}, {"text": ""}, {"text": ["segreto"]}, {"text": "segreto" * 20}, {"text": None}):
        refused = await post("/citations_register", wrong)
        assert refused.status_code == 400 and "segreto" not in json.dumps(await refused.get_json())
    answer = await post("/citations_register", {"text": "x" * 50})
    assert answer.status_code == 200 and (await answer.get_json()) == {"sha256": sha256("x" * 50)}
    for wrong in (None, {}, {"sha256": 5}, {"sha256": "a" * 63}, {"sha256": "g" * 64}, {"sha256": "a" * 64 + "\n"}, {"sha256": ["a" * 64]}):
        assert (await post("/citations_forget", wrong)).status_code == 400
    await settle(controller.citex)
    forgotten = await post("/citations_forget", {"sha256": sha256("x" * 50)})
    assert forgotten.status_code == 200 and (await forgotten.get_json()) == {"forgotten": True}
    again = await post("/citations_forget", {"sha256": sha256("x" * 50)})
    assert (await again.get_json()) == {"forgotten": False}


@pytest.mark.asyncio
async def test_the_routes_answer_disabled_when_the_surface_is_off(on):
    controller = NormaController()
    controller.citex = CitexService(FakeClient(), MemoryCache())
    answer = await controller.app.test_client().post("/citations_register", json={"text": GLOSS})
    assert answer.status_code == 200 and (await answer.get_json()) == {"sha256": sha256(GLOSS), "status": "disabled"}


def test_the_ingress_does_not_route_the_internal_routes():
    """The ingress lists the routes it passes on, by prefix: neither is under one of them."""
    caddy = (Path(__file__).resolve().parents[3] / "infra" / "ingress" / "Caddyfile").read_text(encoding="utf-8")
    [listed] = re.findall(r"@legal \{\s*path ([^\n]+)", caddy)
    prefixes = [entry.rstrip("*") for entry in listed.split()]
    for path in ("/citations_register", "/citations_forget"):
        assert not any(path.startswith(prefix) for prefix in prefixes), path


@pytest.mark.asyncio
async def test_no_text_reaches_the_log_at_info(everywhere, caplog):
    import logging
    caplog.set_level(logging.INFO)
    secret = "riservatissimo-zxq"
    # The article is looked for by its suffix: «2043» alone was found in a duration (CI, 29 December 2026: 0.00020432…).
    article = "2409-septiesdecies"
    text = f"Nota {secret}: vedi l'art. {article} c.c."
    controller = NormaController()
    controller.citex = CitexService(FakeClient(error=RuntimeError(text)), MemoryCache())
    post = lambda path, body: controller.app.test_client().post(path, json=body)
    assert (await post("/citations_register", {"text": text})).status_code == 200
    await settle(controller.citex)
    await post("/citations_forget", {"sha256": sha256(text)})
    ok = CitexService(FakeClient(lambda t: [raw(t, f"art. {article} c.c.", articles=[article])]), MemoryCache())
    await ok.register_community(text)
    await settle(ok)
    written = [record.getMessage() + " " + " ".join(map(str, record.args or ())) for record in caplog.records
               if record.levelno >= logging.INFO]
    assert any("Community text" in line for line in written)
    assert not [line for line in written if secret in line or "septiesdecies" in line or "Nota" in line], written


class GatedCache(MemoryCache):
    """A cache whose next `get` has read its value and then waits: a read already under way when a text is forgotten."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.gate = None

    async def get(self, key):
        value = dict.get(self, key)
        gate, self.gate = self.gate, None                                    # only the first read waits
        if gate is not None:
            await gate.wait()
        return value


@pytest.mark.asyncio
async def test_a_read_of_the_cache_under_way_when_a_text_is_forgotten_does_not_bring_it_back(everywhere):
    first_cache = MemoryCache()
    first = CitexService(FakeClient(reads_gloss), first_cache)
    await first.register_community(GLOSS)
    await settle(first)
    cache = GatedCache(first_cache)
    client = FakeClient(reads_gloss)
    service = CitexService(client, cache)                                   # a restarted process: the text is on disk only
    gate = asyncio.Event()
    cache.gate = gate
    asking = asyncio.create_task(service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}]))
    await asyncio.sleep(0.01)                                               # the read of the entry has its value, and waits
    assert await service.forget_community(sha256(GLOSS)) is True
    gate.set()
    [answer] = await asking
    assert answer == {"sha256": sha256(GLOSS), "status": "unknown"}
    assert not service._served and client.read == [] and not service._readings


@pytest.mark.asyncio
async def test_a_forgotten_text_stays_forgotten_until_it_is_registered_again(everywhere):
    cache = MemoryCache()
    service = CitexService(FakeClient(reads_gloss), cache)
    await service.register_community(GLOSS)
    await settle(service)
    await service.forget_community(sha256(GLOSS))
    cache[community_key(sha256(GLOSS))] = {"engine": ENGINE, "spans": [], "text": GLOSS}    # a delete that did not take
    [answer] = await service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert answer["status"] == "unknown" and not service._served
    await service.register_community(GLOSS)                                  # written again (A, B, A)
    await settle(service)
    [again] = await service.answer([{"sha256": sha256(GLOSS), "context": COMMUNITY}])
    assert again["status"] == "ready"


@pytest.mark.asyncio
async def test_the_forgotten_are_bounded_in_number_and_in_time(everywhere, monkeypatch):
    monkeypatch.setattr(service_module, "FORGOTTEN_MAX", 3)
    service = CitexService(FakeClient(), MemoryCache())
    for n in range(5):
        await service.forget_community(f"{n:064x}")
    assert list(service._forgotten) == [f"{n:064x}" for n in (2, 3, 4)]
    monkeypatch.setattr(service_module, "FORGOTTEN_TTL", -1.0)
    assert service._is_forgotten(f"{4:064x}") is False and f"{4:064x}" not in service._forgotten


# ── the nightly comparison with the glosses that still exist ────

@pytest.fixture
def disk(tmp_path, monkeypatch):
    """A real filesystem cache (its files are named by the key's digest), in a folder of the test's."""
    from visualex_api.tools import cache as cache_module
    monkeypatch.setattr(cache_module, "PERSISTENT_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(service_module, "KEEP_GRACE", 0.0)
    return cache_module.PersistentCache("citex")


def shas_of(*texts):
    return {sha256(text) for text in texts}


@pytest.mark.asyncio
async def test_the_nightly_list_deletes_the_entries_of_texts_that_are_gone_in_both_modes(everywhere, disk, monkeypatch):
    service = CitexService(FakeClient(), disk)
    gone, kept = "Una glossa poi cancellata, art. 2043 c.c.", "Una glossa ancora lì, art. 2043 c.c."
    for text in (gone, kept):
        await service.register_community(text)
    await settle(service)
    monkeypatch.setattr(config, "CITEX_DEDUCED", False)                       # the other mode too
    for text in (gone, kept):
        service._served.pop(f"community|{sha256(text)}")
        await service.register_community(text)
    await settle(service)
    assert {await disk.get(community_key(sha256(t), deduced=d)) is not None for t in (gone, kept) for d in (True, False)} == {True}

    assert await service.keep_community(shas_of(kept)) == {"kept": 2, "forgotten": 2}
    for deduced in (True, False):
        assert await disk.get(community_key(sha256(gone), deduced)) is None
        assert (await disk.get(community_key(sha256(kept), deduced)))["text"] == kept
    assert f"community|{sha256(gone)}" not in service._served and f"community|{sha256(kept)}" in service._served
    assert service._is_forgotten(sha256(gone)) and not service._is_forgotten(sha256(kept))
    [answer] = await service.answer([{"sha256": sha256(gone), "context": COMMUNITY}])
    assert answer["status"] == "unknown"


@pytest.mark.asyncio
async def test_the_nightly_list_never_touches_another_surface_nor_anything_that_is_not_a_users_text(everywhere, disk):
    service = CitexService(FakeClient(lambda text: [raw(text, "art. 99", articles=["99"])]), disk)
    note = served(service, NOTE)
    article = served_article(service, ARTICLE)
    block = served_block(service, "Il ricorso è accolto, art. 99.")
    await service.answer([{"sha256": note, "context": CP},
                          {"sha256": article, "context": {**CP, "surface": "article"}},
                          {"sha256": block, "context": {"surface": "decision"}}])
    # What else a namespace may hold: a text whose key is not a community key, and a value that is no text at all.
    await disk.set("another|key", {"engine": ENGINE, "spans": [], "text": "Un testo di un'altra superficie"})
    await disk.set("number", 5)
    before = sorted(path.name for path in disk.directory.glob("*.json"))
    assert len(before) >= 5
    assert await service.keep_community(set()) == {"kept": 0, "forgotten": 0}
    assert sorted(path.name for path in disk.directory.glob("*.json")) == before


@pytest.mark.asyncio
async def test_the_nightly_list_recognises_an_entry_written_before_it_carried_its_surface(everywhere, disk):
    text = "Una glossa del primo giro"
    await disk.set(community_key(sha256(text)), {"engine": ENGINE, "spans": [], "text": text})
    assert "surface" not in await disk.get(community_key(sha256(text)))
    assert await CitexService(FakeClient(), disk).keep_community(set()) == {"kept": 0, "forgotten": 1}
    assert await disk.get(community_key(sha256(text))) is None
    # And a new entry carries it.
    service = CitexService(FakeClient(reads_gloss), disk)
    await service.register_community(GLOSS)
    await settle(service)
    assert (await disk.get(community_key(sha256(GLOSS))))["surface"] == "community"


@pytest.mark.asyncio
async def test_what_is_younger_than_the_grace_is_kept_whatever_the_list_says(everywhere, disk, monkeypatch):
    monkeypatch.setattr(service_module, "KEEP_GRACE", 3600.0)
    service = CitexService(FakeClient(reads_gloss), disk)
    await service.register_community(GLOSS)
    await settle(service)
    assert await service.keep_community(set()) == {"kept": 1, "forgotten": 0}              # written a moment ago
    # An old entry whose text was registered a moment ago (written again after the list was made) stays too.
    path = next(disk.directory.glob("*.json"))
    old = json.loads(path.read_text())
    old["timestamp"] -= 7200
    path.write_text(json.dumps(old))
    assert await service.keep_community(set()) == {"kept": 1, "forgotten": 0}
    service._registered.clear()                                                            # a process that has not seen it lately
    assert await service.keep_community(set()) == {"kept": 0, "forgotten": 1}


@pytest.mark.asyncio
async def test_the_nightly_list_reads_the_namespace_one_entry_at_a_time(everywhere, disk):
    for n in range(30):
        await disk.set(f"engine|{n}", {"engine": ENGINE, "spans": []})
    live = 0
    peak = 0
    original = disk.entries

    def watching():
        nonlocal live, peak
        for item in original():
            live += 1
            peak = max(peak, live)
            yield item
            live -= 1
    disk.entries = watching
    await CitexService(FakeClient(), disk).keep_community(set())
    assert peak == 1


@pytest.mark.asyncio
async def test_the_nightly_list_route_checks_what_it_is_sent(everywhere, disk):
    controller = NormaController()
    controller.citex = CitexService(FakeClient(reads_gloss), disk)
    post = lambda body: controller.app.test_client().post("/citations_community_keep", json=body)
    for wrong in (None, {}, [], {"sha256s": []}, {"sha256s": [], "complete": False}, {"sha256s": [], "complete": "true"},
                  {"complete": True}, {"sha256s": "a" * 64, "complete": True}, {"sha256s": ["segreto"], "complete": True},
                  {"sha256s": ["a" * 63], "complete": True}, {"sha256s": [5], "complete": True},
                  {"sha256s": ["a" * 64] * 200_001, "complete": True}):
        refused = await post(wrong)
        assert refused.status_code == 400 and "segreto" not in json.dumps(await refused.get_json())
    assert (await (await post({"sha256s": [], "complete": True})).get_json()) == {"kept": 0, "forgotten": 0}
    await controller.citex.register_community(GLOSS)
    await settle(controller.citex)
    answer = await post({"sha256s": [sha256(GLOSS).upper()], "complete": True})
    assert answer.status_code == 200 and (await answer.get_json()) == {"kept": 1, "forgotten": 0}


@pytest.mark.asyncio
async def test_a_cache_that_cannot_be_listed_is_a_501(everywhere):
    controller = NormaController()
    controller.citex = CitexService(FakeClient(), MemoryCache())              # no `entries`
    answer = await controller.app.test_client().post("/citations_community_keep", json={"sha256s": [], "complete": True})
    assert answer.status_code == 501


def test_the_ingress_does_not_route_the_nightly_comparison_either():
    caddy = (Path(__file__).resolve().parents[3] / "infra" / "ingress" / "Caddyfile").read_text(encoding="utf-8")
    [listed] = re.findall(r"@legal \{\s*path ([^\n]+)", caddy)
    prefixes = [entry.rstrip("*") for entry in listed.split()]
    assert not any("/citations_community_keep".startswith(prefix) for prefix in prefixes)


@pytest.mark.asyncio
async def test_a_text_registered_while_the_cache_is_being_read_is_not_deleted(everywhere, disk, monkeypatch):
    monkeypatch.setattr(service_module, "KEEP_GRACE", 3600.0)
    service = CitexService(FakeClient(), disk)
    text = "Una glossa scritta di nuovo mentre la notte conta"
    await disk.set(community_key(sha256(text)), {"engine": ENGINE, "spans": [], "text": text, "surface": "community"})
    path = next(disk.directory.glob("*.json"))
    old = json.loads(path.read_text())
    old["timestamp"] -= 7200                                                   # old enough: the list says it is gone
    path.write_text(json.dumps(old))
    original = disk.entries

    def registered_meanwhile():
        yield from original()
        service._registered[sha256(text)] = time.time()                       # registered while the scan was running
    disk.entries = registered_meanwhile
    assert await service.keep_community(set()) == {"kept": 1, "forgotten": 0}
    assert (await disk.get(community_key(sha256(text))))["text"] == text and not service._is_forgotten(sha256(text))
