"""citex behind the API: the contract's examples, the act being read, the offsets, and what a
reader gets when citex is off, slow, full or down (conventions/contract/citations.json).

No test runs the model: a fake container answers `citex-service/1`."""
import asyncio
import json
import time
from pathlib import Path

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from app import NormaController
from visualex_api.services.citex import service as service_module
from visualex_api.services.citex.client import CitexBusy, CitexClient, CitexTooLong, CitexUnavailable
from visualex_api.services.citex.service import CitexService, sha256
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
        self.read, self.asked = [], 0

    async def health(self):
        self.asked += 1
        if isinstance(self.error, CitexUnavailable) and not isinstance(self.error, (CitexBusy, CitexTooLong)):
            raise self.error
        return ENGINE

    async def extract(self, text):
        self.read.append(text)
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


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setattr(config, "CITEX_ENABLED", True)
    monkeypatch.setattr(config, "CITEX_SURFACES", frozenset({"note"}))


def served(service, text):
    answer = {"article_text": text, "note_nel_testo": True}
    service.mark(answer)
    return answer["article_text_sha256"]


# ── the contract ────────────────────────────────────────────────

def as_citex_wrote_it(example):
    """The container's answer behind a contract example: code points of the region, no act being read."""
    text, answer = example["text"], example["answer"]
    units = text.encode("utf-16-le")
    point = lambda unit: len(units[:unit * 2].decode("utf-16-le"))
    base = point(answer["region"]["start"])
    spans = []
    for span in answer["spans"]:
        by_core = span["source"] == "context"
        spans.append({**span, "primary": True, "start": point(span["start"]) - base, "end": point(span["end"]) - base,
                      "status": "unresolved" if by_core else span["status"], "norm": None if by_core else span["norm"],
                      "reason": "act_named_elsewhere" if by_core else span["reason"], "deduced": None})
    return spans


@pytest.mark.asyncio
@pytest.mark.parametrize("example", CONTRACT["examples"], ids=lambda e: e["id"])
async def test_the_contracts_examples_come_out_of_the_service(on, example):
    service = CitexService(FakeClient(lambda text: as_citex_wrote_it(example)), MemoryCache())
    key = served(service, example["text"])
    [answer] = await service.answer([{"sha256": key, "context": example["context"]}])
    assert answer.pop("engine") == ENGINE
    assert answer == example["answer"]


def test_the_codes_words_are_the_contracts():
    from visualex_api.services.citex import spans
    assert set(spans.KINDS) == set(CONTRACT["kinds"])
    assert spans.CITEX_REASONS | {"not_identified_by_visualex"} == set(CONTRACT["reasons"])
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
    assert code == {"article_text": NOTE, "article_text_sha256": sha256(NOTE),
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
    assert await status(FakeClient(), text=NOTE + " e" * config.CITEX_MAX_CHARS) == "too_long"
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
