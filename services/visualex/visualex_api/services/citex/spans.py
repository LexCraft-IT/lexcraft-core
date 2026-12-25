"""citex's answer, turned into the spans the web draws (`conventions/contract/citations.json`).

Five things are the core's and not citex's:

- **the offsets**: citex counts code points of the region it read; the contract counts UTF-16
  units of the whole text as served, with rule 23's projection beside them. A span whose text is
  not the slice is dropped and counted;
- **the second reading**: a norm is `resolved` here only when VisuaLex identifies the act too.
  Otherwise it is `unresolved`, `not_identified_by_visualex`: no link rather than a wrong one;
- **the amending act**: in «La L. … ha disposto (con l'art. N)» citex finds the act and the article and
  does not join them. `_amending_acts` does, when the sentence has that act for its subject;
- **the act being read** (`context_act`): citex does not know it. A bare article goes to it only
  where nothing in the text says another act is speaking (`_speaks_for_another_act`);
- **the threshold**: a reference citex deduced (`status: deduced`, with `deduced: true`) is a link only
  when its model agrees with the rule or the rule's ground is in the text itself (`CERTAIN_RULES`),
  and VisuaLex identifies the act too. Otherwise it is `unresolved, not_certain`: found, no link.
"""
from __future__ import annotations

import re
from bisect import bisect_left, bisect_right
from typing import Any, Optional

from ...tools.act_identity import NUMBERED_ACT_TYPES, identifies_act
from ...tools.map import codice_urn

KINDS = frozenset({"norma", "giurisprudenza", "provvedimento", "rinvio", "generico", "non_fonte"})
CITEX_REASONS = frozenset({"act_named_elsewhere", "generic_reference", "ambiguous_abbreviation", "unknown_act",
                           "incomplete", "not_served", "not_a_source"})
# What the core itself may say beyond citex's reasons: `not_identified_by_visualex` (the second reading
# found no act) and `not_certain` (a deduced reference the threshold held back).
CORE_REASONS = frozenset({"not_identified_by_visualex", "not_certain"})
# The rules citex deduces by (`docs/interface.md`), and the two whose ground is in the text itself: «art. 4 ivi»,
# «the same article» name what they point at in the words around them. The others (`definition`, `same_act`,
# `single_act`) are a link only when citex's model agrees with the rule (`deduced.model_agrees`).
DEDUCED_RULES = frozenset({"definition", "same_article", "same_act", "single_act", "ivi"})
CERTAIN_RULES = frozenset({"same_article", "ivi"})
NORM_FIELDS = ("tipo_atto", "data", "numero_atto", "numero_articolo", "allegato")
DECISION_FIELDS = ("court", "section", "number", "year", "date")
_TREATIES = {"tue": "TUE", "tfue": "TFUE", "cdfue": "CDFUE"}
_ARTICLE = re.compile(r"\d{1,5}(?:\.\d{1,3})?(?:-[a-z]{2,20}){0,2}(?:\.\d{1,3}(?:-[a-z]{2,20})?)?|314/\d{1,2}")

# ── the notes' region ───────────────────────────────────────────

_HWS = r"[ \t\xa0]"
# The web's own pattern (`articleStructure.ts`, TAIL_RE): the two must open the notes at one place.
_NOTES = re.compile(rf"(?:^|\n){_HWS}*(?:-{{3,}}{_HWS}*\n(?:{_HWS}*\n)*{_HWS}*)?"
                    rf"(AGGIORNAMENTO{_HWS}*\({_HWS}*\d{{1,4}}[a-z]?{_HWS}*\))")
# A `testo` has its line breaks collapsed, and may hold two notes on one line, behind their separator.
# The separator is read from its first hyphen only: from each of a long run's, the search was quadratic.
_NOTE_HEAD = re.compile(rf"(?:^|\n|(?<!-)-{{3,}}){_HWS}*AGGIORNAMENTO{_HWS}*\({_HWS}*\d{{1,4}}[a-z]?{_HWS}*\)\s*")


def notes_start(text: str) -> Optional[int]:
    """Where the «AGGIORNAMENTO (N)» notes that close a text begin, or None."""
    found = _NOTES.search(text)
    return found.start(1) if found else None


# ── offsets ─────────────────────────────────────────────────────

# ASCII whitespace only, the set a decision's blocks are stripped by (root rule 23; the web's regex and
# `tests/test_decisions_text_frozen.py` strip the same).
STRIP = " \t\n\r\f\v"


class Offsets:
    """Code points of a text → UTF-16 units, plain and in the projection where `\\n` is invisible.

    `strip_edges` is the projection of a decision's block (`decisionProjection` in the web): the block
    is stripped of ASCII whitespace at its edges before its `\\n` are removed, so a position inside the
    stripped margin is the projection's start or end and every other one moves back by the margin."""

    def __init__(self, text: str, strip_edges: bool = False) -> None:
        self._astral = [i for i, c in enumerate(text) if ord(c) > 0xFFFF]
        self._breaks = [i for i, c in enumerate(text) if c == "\n"]
        self._low, self._high = 0, len(text)
        if strip_edges:
            self._low = len(text) - len(text.lstrip(STRIP))
            self._high = max(self._low, len(text.rstrip(STRIP)))

    def utf16(self, position: int) -> int:
        return position + bisect_left(self._astral, position)

    def projection(self, position: int) -> int:
        position = min(max(position, self._low), self._high)
        return (self.utf16(position) - self.utf16(self._low)
                - (bisect_left(self._breaks, position) - bisect_left(self._breaks, self._low)))


# ── the act being read ──────────────────────────────────────────

# «(con l'art. 5, comma 2)»: the formula of Normattiva's notes, where the article is the amending act's.
# The bracket can be missing or mistyped in the source («ha disposto 8con l'art.97 comma 1)»): the verb is enough.
_FORMULA = re.compile(r"\(\s*con\s|(?<=dispost[oaie])\s{1,3}[^\s\w]?\d?\s?con\s+(?:l['’]|gli\b)", re.I)
# «lett. a)», «lettere a) e b)», «n. 2)»: a bracket that closes an enumerator and not the formula.
_ENUMERATOR = re.compile(r"(?:\blett(?:era|ere|\.)?\s*|[,;e]\s+)[a-z]{1,2}(?:-[a-z]+)?$|(?:\bn(?:umer[oi]|\.)|\bpunt[oi])\s*\d+$", re.I)
# After the article: the rest of its own words, then «del/della …» or «di cui …», which name something else.
# They are followed position by position (`_other_act_after`): as one expression, the many ways of dividing a run of
# numbers among its parts were each tried in turn, and the time doubled with every number.
_GAP = re.compile(r"\s*(?:,\s*)?")
_AND = re.compile(r"e\s+", re.I)
_PART = re.compile(r"(?:comm[ai]|co\.|lett(?:era|ere|\.)|numer[oi]|n\.|punt[oi]|paragraf[oi]|period[oi]|alinea|cpv\.?)", re.I)
_PART_VALUE = re.compile(r"[\da-z]{1,4}", re.I)
_PART_SUFFIX = re.compile(r"-[a-z]+", re.I)
_COUNTED = re.compile(r"(?:prim|second|terz|quart|quint|sest|settim|ottav|ultim)[oaie]\b", re.I)
_COUNT = re.compile(r"\d{1,4}\b")
_BLANKS = re.compile(r"\s*")
_OTHER_ACT = re.compile(r"\(?(?:del(?:l[oae])?\b|dell['’]|degli\b|dei\b|di\s+cui\b|di\s+(?:tale|detta|detto|quest)|ivi\b|cit\b)", re.I)


def _bracketed(text: str, ends: set[int]) -> set[int]:
    """The same ends, and those one closing bracket further on."""
    return ends | {end + 1 for end in ends if text.startswith(")", end)}


def _own_word_ends(text: str, start: int) -> set[int]:
    """Where one more of the article's own words may end, of those that can begin at `start`."""
    ends: set[int] = set()
    if counted := _COUNTED.match(text, start):
        ends.add(counted.end())
    if count := _COUNT.match(text, start):
        ends |= _bracketed(text, {count.end()})
    if part := _PART.match(text, start):
        words = {part.end()}
        if part.group().lower() == "cpv.":
            words.add(part.end() - 1)
        for word in words:
            ends.add(word)
            if value := _PART_VALUE.match(text, _BLANKS.match(text, word).end()):
                values = set(range(value.start() + 1, value.end() + 1))
                for end in list(values):
                    if suffix := _PART_SUFFIX.match(text, end):
                        values |= set(range(end + 2, suffix.end() + 1))
                ends |= _bracketed(text, values)
    return ends


def _other_act_after(text: str) -> bool:
    """Whether the article's own words, if any, are followed by words that name another act. Each position is
    looked at once, whatever the way it was reached."""
    seen, waiting = {0}, [0]
    while waiting:
        after = _GAP.match(text, waiting.pop()).end()
        if _OTHER_ACT.match(text, after):
            return True
        starts = [after]
        if joined := _AND.match(text, after):
            starts.append(joined.end())
        for start in starts:
            fresh = _own_word_ends(text, start) - seen
            seen |= fresh
            waiting.extend(fresh)
    return False


# The same words inside the span («33 del suddetto D.Lgs.»): citex took them with the article.
_OTHER_ACT_INSIDE = re.compile(r"\b(?:del|dello|della|delle|dei|degli|di\s+cui)\b|\bdell['’]", re.I)
# Before it: the act just named («n. 304, art. 5»), or the agent of a change («modificato dall'art. 5»).
_ACT_BEFORE = re.compile(r"(?:\bn\.?\s*\d+|/\s*\d{2,4}|\b(?:19|20)\d{2})\s*[,(]?\s*(?:all['’]\s*)?$", re.I)
_AGENT_BEFORE = re.compile(r"\b(?:modificat|sostituit|introdott|inserit|aggiunt|abrogat|dispost|prorogat|differit|convertit|soppress)[oaie]"
                           r"\s+(?:dall['’]|dagli|dal|dai|con\s+l['’]|con\s+gli)\s*$", re.I)

# citex leaves «art.» outside the span: what comes before the article is read without it.
_ARTICLE_WORD = re.compile(r"\bart(?:icol[oi]|t?\.?)\s*$", re.I)


def _names_another_act(region: str, start: int, end: int) -> bool:
    """Whether the reference itself says whose article it is, in words citex could not resolve."""
    return bool(_OTHER_ACT_INSIDE.search(region, start, end) or _other_act_after(region[end:end + 160]))


def _one_article(locators: dict) -> Optional[str]:
    """The one article a bare reference names, as the convention writes it."""
    articles = locators.get("articles")
    if not isinstance(articles, list) or len(articles) != 1:
        return None
    article = str(articles[0]).strip().lower()
    return article if _ARTICLE.fullmatch(article) else None


def _formulas(text: str) -> list[tuple[int, int]]:
    """The spans of «(con l'art. …)». One whose closing bracket cannot be told runs to the end of
    its note: silence there, never an article given to the wrong act."""
    spans = []
    for opening in _FORMULA.finditer(text):
        if spans and opening.start() < spans[-1][1]:
            continue
        note = _NOTE_HEAD.search(text, opening.end())
        limit = note.start() if note else len(text)
        depth, end = 1, limit
        for bracket in re.finditer(r"[()]", text[opening.end():limit]):
            at = opening.end() + bracket.start()
            if bracket.group() == "(":
                depth += 1
            elif not _ENUMERATOR.search(text[max(opening.end(), at - 30):at]):
                depth -= 1
                if depth == 0:
                    end = at + 1
                    break
        spans.append((opening.start(), end))
    return spans


def _quotes(text: str) -> list[tuple[int, int]]:
    """The quoted passages, note by note: a note quotes the words of the act it is about. An
    opening mark that never closes quotes to the end of its note."""
    spans = []
    starts = [m.start() for m in _NOTE_HEAD.finditer(text)]
    edges = sorted({0, *starts, len(text)})
    for low, high in zip(edges, edges[1:]):
        opened, closing = None, ""
        for mark in re.finditer(r'["«»“”]', text[low:high]):
            at, char = low + mark.start(), mark.group()
            if opened is None:
                if char in '"«“':
                    opened, closing = at, {'"': '"', "«": "»", "“": "”"}[char]
            elif char == closing:
                spans.append((opened, at + 1))
                opened = None
        if opened is not None:
            spans.append((opened, high))
    return spans


# ── the amending act ────────────────────────────────────────────

# A sentence of a note begins after a full stop (or a closing quotation mark) and a capital letter, or on a new line.
_SENTENCE = re.compile(r"""(?:(?<=[.;])["”»]?|(?<=["”»]))\s+(?=[A-ZÀ-Ý])|\n\s*""")
# How the sentence that names the amending act opens: «La », «Successivamente il », nothing else.
_SUBJECT_OPENING = re.compile(r"(?:(?:successivamente|inoltre|infine|poi)\s*(?:,\s*)?)?(?:il|lo|la|l['’])\s*", re.I)
_PROVIDES = re.compile(r"\bha\b[^.;\n]{0,60}?\bdispost[oaie]\b", re.I)
# A sentence that goes on about the same act: «Ha inoltre disposto (con …)», «- (con l'art. 7, comma 3) che …».
_GOES_ON = re.compile(r"(?:ha\b[^.;\n]{0,60}?\bdispost[oaie]\b|-\s*\(\s*con\s|\(\s*con\s)", re.I)


def _amending_acts(region: str, spans: list[dict]) -> list[tuple[int, int, dict]]:
    """`(start, end, norm)` per formula whose amending act the note names: the act that is the grammatical
    subject of «ha disposto (con l'art. N)».

    Read sentence by sentence, outside quotations and outside the words of a citation. A sentence opening
    with an act («La L. … ha disposto») sets it; one that goes on keeps it; any other (the Corte
    costituzionale's, an unread decree's) leaves no act, and the article stays with the reader."""
    quotes = _quotes(region)
    covered = quotes + [(s["start"], s["end"]) for s in spans]
    starts = {0}
    for head in _NOTE_HEAD.finditer(region):
        starts |= {head.start(), head.end()}
    for mark in _SENTENCE.finditer(region):
        if not any(low < mark.end() < high for low, high in covered):
            starts.add(mark.end())
    edges = sorted(starts) + [len(region)]
    formulas = _formulas(region)
    out, act, proven = [], None, False
    for low, high in zip(edges, edges[1:]):
        sentence = region[low:high]
        if not sentence.strip():
            continue
        if _NOTE_HEAD.match(sentence):
            act, proven = None, False
            continue
        if not _GOES_ON.match(sentence):
            act, proven = None, False
            opening = _SUBJECT_OPENING.match(sentence)
            at = low + opening.end() if opening else low
            subject = next((s for s in spans if s["start"] == at), None)
            norm = read_norm(subject.get("norm")) if subject and subject["kind"] == "norma" and subject["status"] == "resolved" else None
            if norm is None or norm["numero_articolo"] or norm["numero_atto"] is None:
                continue
            act = read_lieutenancy(norm, subject["text"])
        if act is None:
            continue
        for start, end in formulas:
            if not low <= start < high or any(a <= start < b for a, b in quotes):
                continue
            # The verb comes before the formula, here or in the sentence this one goes on from.
            proven = proven or bool(_PROVIDES.search(region, low, start))
            if proven:
                out.append((start, end, act))
        proven = proven or bool(_PROVIDES.search(region, low, high))
    return out


class ReadingAct:
    """The rule of the act being read, over one region (spec §3.5)."""

    def __init__(self, region: str, context: dict) -> None:
        self.region = region
        self.norm = _context_norm(context)
        self._taken = sorted(_formulas(region) + _quotes(region)) if self.norm else []
        self._starts = [start for start, _ in self._taken]

    def _speaks_for_another_act(self, start: int, end: int) -> bool:
        if any(low < end and start < high for low, high in self._taken[:bisect_right(self._starts, end)]):
            return True
        before = _ARTICLE_WORD.sub("", self.region[max(0, start - 80):start])
        return bool(_names_another_act(self.region, start, end)
                    or _ACT_BEFORE.search(before) or _AGENT_BEFORE.search(before))

    def article(self, start: int, end: int, locators: dict) -> Optional[dict]:
        """The norm a bare reference names in the act being read, or None: left to the reader."""
        article = _one_article(locators)
        if self.norm is None or article is None or self._speaks_for_another_act(start, end):
            return None
        return {**self.norm, "numero_articolo": article}


def read_lieutenancy(norm: dict, text: str) -> dict:
    """citex's tables read «D.Lgs. Luogotenenziale» as a decreto legislativo: another act, with that number and date."""
    if norm["tipo_atto"] == "decreto legislativo" and re.search(r"luogoten|\blgt\b", text, re.I):
        return {**norm, "tipo_atto": "decreto legislativo luogotenenziale"}
    return norm


def _text_or_none(value: Any, longest: int = 160) -> Optional[str]:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    value = str(value).strip()
    return value if value and len(value) <= longest else None


def read_norm(norm: Any) -> Optional[dict]:
    """A reference read again with VisuaLex's own tables: the five fields of the convention, or
    None when VisuaLex does not identify the act. No network: a year stays a year."""
    if not isinstance(norm, dict):
        return None
    fields = {name: _text_or_none(norm.get(name)) for name in NORM_FIELDS}
    act = (fields["tipo_atto"] or "").lower()
    if fields["numero_articolo"] is not None:
        fields["numero_articolo"] = fields["numero_articolo"].lower()
        if not _ARTICLE.fullmatch(fields["numero_articolo"]):
            return None
    if act in _TREATIES or codice_urn(act):
        # Its name is its whole identity, as the search sends it; the annex is the code itself.
        return {**fields, "tipo_atto": _TREATIES.get(act, act), "data": None, "numero_atto": None, "allegato": None}
    if act not in NUMBERED_ACT_TYPES or not identifies_act(
            {"act_type": act, "act_number": fields["numero_atto"], "date": fields["data"]}):
        return None
    return {**fields, "tipo_atto": act}


def _context_norm(context: dict) -> Optional[dict]:
    """The act being read as the web names it, or None when it names none."""
    fields = {name: _text_or_none(context.get(name)) for name in NORM_FIELDS}
    if not fields["tipo_atto"] or not identifies_act(
            {"act_type": fields["tipo_atto"], "act_number": fields["numero_atto"], "date": fields["data"]}):
        return None
    return {**fields, "numero_articolo": None}


# ── the answer ──────────────────────────────────────────────────

def keep_readable(region: str, spans: list) -> tuple[list[dict], int]:
    """`(spans worth keeping, how many were not)`: the primary spans of a raw answer whose text is
    the slice, in order, none over another. What the cache holds: nothing depends on the context.
    A `deduced` status is kept for a norm or a rinvio, the only kinds citex deduces; `_identity`
    decides what it becomes."""
    kept, dropped = [], 0
    for span in spans:
        if not isinstance(span, dict):
            dropped += 1
            continue
        if span.get("primary") is not True:
            continue  # a second reading of words another span covers
        start, end = span.get("start"), span.get("end")
        sound = (type(start) is int and type(end) is int and 0 <= start < end <= len(region)
                 and region[start:end] == span.get("text") and span.get("kind") in KINDS
                 and (span.get("status") in ("resolved", "identified", "unresolved")
                      or (span.get("status") == "deduced" and span.get("kind") in ("norma", "rinvio"))))
        if sound:
            kept.append(span)
        else:
            dropped += 1
    kept.sort(key=lambda s: s["start"])
    apart, last = [], 0
    for span in kept:
        if span["start"] < last:
            dropped += 1
            continue
        apart.append(span)
        last = span["end"]
    return apart, dropped


def _deduced_by_citex(span: dict, out: dict) -> dict:
    """A reference citex deduced the act of, over the threshold or not. A link (`deduced`) only when the
    model agrees with the rule or the rule is one whose ground is in the text (`CERTAIN_RULES`), and
    VisuaLex identifies the act with its own tables; else `unresolved`, with the reason that says which:
    `not_certain` or `not_identified_by_visualex`. What citex says of where the act came from (`from`) is
    not served."""
    info = span.get("deduced") if isinstance(span.get("deduced"), dict) else {}
    rule, agrees = info.get("rule"), info.get("model_agrees")
    agrees = agrees if isinstance(agrees, bool) else None
    if rule not in DEDUCED_RULES or not (agrees is True or rule in CERTAIN_RULES):
        out.update(status="unresolved", reason="not_certain")
        return out
    norm = read_norm(span.get("norm"))
    if norm is None:
        out.update(status="unresolved", reason="not_identified_by_visualex")
        return out
    out.update(norm=read_lieutenancy(norm, (span.get("citation") or span).get("text") or ""),
               deduced={"rule": rule, "model_agrees": agrees})
    return out


def _identity(span: dict, reading: ReadingAct, amending: list[tuple[int, int, dict]]) -> dict:
    """What a span refers to: `status`, `reason`, `source`, `norm`, `decision`, `deduced`."""
    out = {"status": span["status"], "reason": None, "source": "citex", "norm": None, "decision": None, "deduced": None}
    kind, status = span["kind"], span["status"]
    locators = span.get("locators") if isinstance(span.get("locators"), dict) else {}
    if kind in ("giurisprudenza", "provvedimento"):
        decision = span.get("decision")
        if isinstance(decision, dict):
            out["decision"] = {name: _text_or_none(decision.get(name)) for name in DECISION_FIELDS}
        if status == "resolved":
            # Not read again here: the web's own reader links the decisions it can open.
            out["status"] = "identified"
    elif kind == "norma" and status == "resolved":
        out["norm"] = read_norm(span.get("norm"))
        if out["norm"] is None:
            out.update(status="unresolved", reason="not_identified_by_visualex")
            return out
        out["norm"] = read_lieutenancy(out["norm"], (span.get("citation") or span).get("text") or "")
    elif status == "deduced":
        return _deduced_by_citex(span, out)
    elif kind == "norma" and status == "identified" and isinstance(span.get("norm"), dict):
        out["norm"] = {name: _text_or_none(span["norm"].get(name)) for name in NORM_FIELDS}
    elif kind == "rinvio" and status == "unresolved" and span.get("reason") == "act_named_elsewhere":
        whole = span.get("citation") if isinstance(span.get("citation"), dict) else span
        start, end = whole.get("start"), whole.get("end")
        if type(start) is int and type(end) is int and start <= span["start"] and span["end"] <= end:
            act = next((norm for low, high, norm in amending if low <= start and end <= high), None)
            article = _one_article(locators)
            if act is not None and article is not None and not _names_another_act(reading.region, start, end):
                # The act is written in the sentence: named, not deduced from what is being read.
                out.update(status="resolved", source="context", norm={**act, "numero_articolo": article})
                return out
            norm = reading.article(start, end, locators)
            if norm is not None:
                out.update(status="deduced", source="context", norm=norm,
                           deduced={"rule": "context_act", "model_agrees": None})
                return out
    if out["status"] == "unresolved":
        reason = span.get("reason")
        out["reason"] = reason if reason in CITEX_REASONS else "incomplete"
    return out


def contract_spans(offsets: Offsets, region: str, region_start: int, spans: list[dict], context: dict) -> tuple[list[dict], dict]:
    """`(spans, counts)` of the contract, from what `keep_readable` kept."""
    reading = ReadingAct(region, context)
    amending = _amending_acts(region, spans)
    counts = {"resolved": 0, "identified": 0, "deduced": 0, "unresolved": 0, "generic": 0}
    out = []
    for index, span in enumerate(spans, start=1):
        start, end = region_start + span["start"], region_start + span["end"]
        confidence = span.get("confidence")
        identity = _identity(span, reading, amending)
        out.append({
            "id": f"s{index}",
            "group": str(span.get("group") or f"s{index}"),
            "start": offsets.utf16(start), "end": offsets.utf16(end),
            "projection_start": offsets.projection(start), "projection_end": offsets.projection(end),
            "text": span["text"],
            "kind": span["kind"],
            **identity,
            "locators": span["locators"] if isinstance(span.get("locators"), dict) else {},
            "confidence": confidence if isinstance(confidence, (int, float)) and not isinstance(confidence, bool) else None,
        })
        counts["generic" if span["kind"] == "generico" else identity["status"]] += 1
    return out, counts
