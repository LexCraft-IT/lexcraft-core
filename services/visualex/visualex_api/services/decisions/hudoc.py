"""Judgments of the European Court of Human Rights (design 2026-12-12-ecthr-reader).

The source is HUDOC, the Court's own database. It has no official API: the reader asks the two
addresses the site's page asks, one request at a time, under the readers' own User-Agent, and
stops asking for half an hour when the site refuses it (403 or 429).

A lookup is two requests:

1. One search for the application number among the judgments in the Court's two official
   languages. The search is not exact («814/06» also answers «30814/06»): the code keeps only the
   rows that hold the exact number, of the two kinds of document it reads (`HEJUD`, `HFJUD`).
   One application can have several judgments (Chamber and Grand Chamber, merits and just
   satisfaction): the day tells them apart, and with the first application's number it is the
   identity. A judgment on joined applications is found by any of them.
2. The judgment's text, HTML converted from the Court's Word file, in the version first published
   (the lowest `itemid`): the language the judgment was delivered in, never a later translation.
   Only if that text says it was done in the other language is the other one read instead.

**No translation is read.** HUDOC also holds translations into other languages (`HJUDITA`, …),
which the Court says are copyright-protected: this reader's queries never ask for them and `_KINDS`
refuses any row that is not one of the two official kinds. The search by words (`ecthr_search.py`,
G-807) looks in the Italian translations' index to find which judgment matches, and reads of such a
row its ECLI alone, to open the original: their text, title and `itemid` never leave that module.

The text keeps the source's characters (root rule 23): each block-level element that holds words
(a paragraph, a list item, a table cell) is a paragraph, a `<br>` breaks it into lines, runs of
ASCII whitespace become one space and each line is stripped at its edges (no-break spaces too);
nothing else is dropped or changed. The one thing written here and not in the bytes is the number
of an ordered list's item («3.»), as a browser draws it, which a separate opinion is cited by. No
stylesheet is applied: a heading typed in mixed case and shown in capitals keeps its letters. The
`<script>` the site's delivery network appends to every body is not text.
`tests/test_decisions_text_frozen.py` pins the projection of synthetic bodies.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import urlencode

import structlog
from bs4 import BeautifulSoup, NavigableString, Tag

from ...tools.exceptions import NetworkError
from .edu_states import STATES
from .http import decisions_http_client, http_headers
from .model import EDU_COURT, Decision, Identity

log = structlog.get_logger()

QUERY_URL = "https://hudoc.echr.coe.int/app/query/results"
BODY_URL = "https://hudoc.echr.coe.int/app/conversion/docx/html/body"
# opened by the reader's browser: the document's own page, where the other language is one click away
PAGE_URL = "https://hudoc.echr.coe.int/"
SOURCE = {
    "nome": "Corte europea dei diritti dell'uomo — HUDOC",
    "licenza": "© ECHR-CEDH — riproduzione consentita citando la fonte, a titolo gratuito, per informazione e formazione",
}

_TIMEOUT = 25
_ROWS = 50
#: the search is loose («5/19» also answers «15/19»): a short number may need more than one page
_PAGES = 5
_MIN_INTERVAL = 1.0
#: after a 403 or a 429 no request leaves for this long
REFUSAL_PAUSE = 30 * 60.0
_COLUMNS = "itemid,docname,doctype,appno,kpdate,doctypebranch,respondent,ecli,isplaceholder"
#: the two kinds of document the reader reads, and the language of each; anything else is refused
_KINDS = {"HEJUD": "en", "HFJUD": "fr"}
_PAGE_LANGUAGE = {"en": "eng", "fr": "fre"}
_ITEMID = re.compile(r"001-(\d{1,8})", re.ASCII)
_APPLICATION = re.compile(r"(\d{1,6})/(\d{2})", re.ASCII)
_ECLI = re.compile(r"ECLI:CE:ECHR:\d{4}:\d{4}JUD(\d{5,7})(\d{2})", re.ASCII)
_DAY = re.compile(r"(\d{4}-\d{2}-\d{2})(?:T|$)", re.ASCII)


class SourceRefused(NetworkError):
    """HUDOC refused a request (403, 429), or did so less than `REFUSAL_PAUSE` ago."""


def expand_application_year(yy: int) -> int:
    """«09» → 2009, «76» → 1976: the first applications are of 1955."""
    return 1900 + yy if yy >= 55 else 2000 + yy


def application_label(numero: int, anno: int) -> str:
    """«43517/09»: an application as the Court and the convention write it."""
    return f"{numero}/{anno % 100:02d}"


@dataclass(frozen=True)
class Version:
    """One language version of a judgment on HUDOC."""
    itemid: str
    lingua: str          # en | fr
    placeholder: bool    # the version does not exist: HUDOC answers 204 for its text
    docname: str

    @property
    def order(self) -> int:
        match = _ITEMID.fullmatch(self.itemid)
        return int(match.group(1)) if match else 10**9


@dataclass(frozen=True)
class Judgment:
    """A judgment the search found: its identity, what the row says of it, its versions."""
    numero: int                    # the first application
    anno: int
    data: str                      # the day of the judgment, ISO
    ecli: str | None
    formazione: str                # GRANDCHAMBER | CHAMBER | COMMITTEE | …, as HUDOC writes it
    stati: tuple[str, ...]         # the respondent States' codes (ITA)
    ricorsi: tuple[str, ...]       # every application, «43517/09», the first one first
    versioni: tuple[Version, ...]

    def identity(self) -> Identity:
        return Identity(EDU_COURT, self.numero, self.anno, data=self.data)

    def readable(self) -> list[Version]:
        """The versions that exist, the first published first."""
        return sorted((v for v in self.versioni if not v.placeholder), key=lambda v: v.order)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Judgment:
        return cls(int(data["numero"]), int(data["anno"]), data["data"], data.get("ecli"),
                   data.get("formazione") or "", tuple(data.get("stati") or ()),
                   tuple(data.get("ricorsi") or ()),
                   tuple(Version(**v) for v in data.get("versioni") or ()))


def find_query(numero: int, anno: int) -> str:
    """The search: integers and fixed words only, nothing a caller wrote."""
    return ('contentsitename:ECHR AND (appno:"' + application_label(int(numero), int(anno)) + '") '
            'AND (documentcollectionid2:"JUDGMENTS") '
            'AND ((languageisocode:"ENG") OR (languageisocode:"FRE"))')


def _applications(raw: object) -> list[tuple[int, int]]:
    """The applications of a row's `appno` («43517/09;35315/10»), as (number, year)."""
    if not isinstance(raw, str):
        return []
    found = []
    for token in raw.split(";"):
        match = _APPLICATION.fullmatch(token.strip())
        if match:
            found.append((int(match.group(1)), expand_application_year(int(match.group(2)))))
    return found


def first_application(applications: list[tuple[int, int]], ecli: object) -> tuple[int, int]:
    """The application a judgment is identified by: the one its ECLI names when the row lists it,
    else the first `appno` lists. The reader and the search by words (`ecthr_search.py`) both use it,
    so a judgment has one identity whichever way it was found."""
    named = _ECLI.fullmatch(ecli) if isinstance(ecli, str) and ecli else None
    if named:
        in_ecli = (int(named.group(1)), expand_application_year(int(named.group(2))))
        if in_ecli in applications:
            return in_ecli
    return applications[0]


def judgments_from_results(payload: Any, numero: int, anno: int) -> list[Judgment]:
    """The judgments of this application among the search's rows, oldest first: only rows that hold
    the exact number, only the two official kinds of document, one judgment per day."""
    rows = payload.get("results") if isinstance(payload, dict) else None
    count = payload.get("resultcount") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or isinstance(count, bool) or not isinstance(count, int):
        raise ValueError("HUDOC: risposta non leggibile")
    if count > len(rows):
        # more rows than the page holds: never read as the whole answer
        raise ValueError("HUDOC: risposta troncata")
    grouped: dict[str, dict[str, Any]] = {}
    for row in rows:
        columns = row.get("columns") if isinstance(row, dict) else None
        if not isinstance(columns, dict):
            raise ValueError("HUDOC: risposta non leggibile")
        lingua = _KINDS.get(columns.get("doctype"))
        applications = _applications(columns.get("appno"))
        if lingua is None or (numero, anno) not in applications:
            continue  # a translation, another kind of document, or the search's loose match
        itemid, day = columns.get("itemid"), _DAY.match(str(columns.get("kpdate") or ""))
        if not isinstance(itemid, str) or not _ITEMID.fullmatch(itemid) or day is None:
            # a judgment of this application the reader cannot identify could be the one asked for
            raise ValueError("HUDOC: una sentenza senza identificativo o data leggibile")
        group = grouped.setdefault(day.group(1), {"columns": columns, "applications": applications, "versions": {}})
        group["versions"].setdefault(itemid, Version(
            itemid, lingua, str(columns.get("isplaceholder")).strip().lower() == "true",
            str(columns.get("docname") or "").strip()))
    judgments = []
    for day, group in sorted(grouped.items()):
        columns, applications = group["columns"], group["applications"]
        ecli = columns.get("ecli") if isinstance(columns.get("ecli"), str) and columns.get("ecli") else None
        # the ECLI names the first application; trusted when the row lists it
        first = first_application(applications, ecli)
        ordered = [first] + [a for a in applications if a != first]
        judgments.append(Judgment(
            numero=first[0], anno=first[1], data=day, ecli=ecli,
            formazione=str(columns.get("doctypebranch") or ""),
            stati=tuple(s for s in str(columns.get("respondent") or "").split(";") if s),
            ricorsi=tuple(application_label(n, y) for n, y in ordered),
            versioni=tuple(group["versions"].values())))
    return judgments


# --- the text ---------------------------------------------------------------------------------
#
# Everything from here to `paragraphs_of` decides which characters a judgment's text holds, and so
# does the list of elements that start a paragraph: a line is stripped at its edges, so an element
# that starts breaking a line would drop the space beside it. All of it is frozen with the text.

_WS = re.compile(r"[ \t\r\n\f\v]+")
#: never text: what a browser does not draw as words
_NOT_TEXT = frozenset({"style", "script", "head", "title", "meta", "link", "noscript", "template", "iframe",
                       "object", "svg", "col", "colgroup", "img"})
#: HTML's block-level elements and a table's parts: each is a paragraph of its own, or holds some
_BLOCK = frozenset({
    "address", "article", "aside", "blockquote", "body", "caption", "center", "dd", "details", "dialog", "dir",
    "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hgroup", "html", "li", "main", "menu", "nav", "ol", "p", "pre", "section", "summary", "table",
    "tbody", "td", "tfoot", "th", "thead", "tr", "ul"})
#: never a paragraph themselves: their text is their children's
_STRUCTURE = frozenset({"table", "thead", "tbody", "tfoot", "tr", "dl", "body", "html"})
_LISTS = frozenset({"ol", "ul", "menu", "dir"})
#: what `find` looks for to know that an element holds a paragraph: a rule (`hr`) ends one too
_BREAKERS = sorted(_BLOCK | {"hr"})
#: the kinds of numbering `<ol type>` and `<li type>` know; any other `<ol type>` is decimal, as in a browser
_LIST_KINDS = ("1", "a", "A", "i", "I")
_BULLETS = ("disc", "circle", "square", "none")
_HTML_INTEGER = re.compile(r"[\t\n\f\r ]*([+-]?[0-9]+)", re.ASCII)


def _html_int(raw: object) -> int | None:
    """An integer attribute as HTML reads it («3», « +3», «3abc» are 3); None when it holds none."""
    match = _HTML_INTEGER.match(raw) if isinstance(raw, str) else None
    return int(match.group(1)) if match else None


def _roman(n: int) -> str:
    out = ""
    for value, sign in ((1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"),
                        (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while n >= value:
            out, n = out + sign, n - value
    return out


def _letters(n: int) -> str:
    out = ""
    while n > 0:
        n, rest = divmod(n - 1, 26)
        out = chr(ord("a") + rest) + out
    return out


def _list_label(kind: str, n: int) -> str:
    """The number a browser draws before an item numbered `n` of a list of that kind: «3.», «c.»,
    «iii.». A number its kind cannot write (zero or less in letters, outside 1–3999 in roman
    numerals) is written in figures, as a browser does."""
    if kind in ("a", "A") and n >= 1:
        letters = _letters(n)
        return (letters if kind == "a" else letters.upper()) + "."
    if kind in ("i", "I") and 1 <= n <= 3999:
        roman = _roman(n)
        return (roman if kind == "i" else roman.upper()) + "."
    return f"{n}."


#: where the source breaks a line (`<br>`): a character no parsed document holds. A line feed of
#: the markup itself is layout, read as a space like any other ASCII whitespace.
_BREAK = "\x00"


def _lines(text: str) -> list[str]:
    """A paragraph's lines: ASCII whitespace runs as one space, the edges stripped, no empty line."""
    return [line for raw in text.split(_BREAK) if (line := _WS.sub(" ", raw).strip())]


def _unhidden(raw: object) -> str:
    """The e-mail address the site's delivery network replaces with «[email protected]», read
    back from the element's `data-cfemail` (hexadecimal: the first byte is the key of the others).
    The rewrite was not met on 12 December 2026; it is that network's known one, and the words it
    writes are not the Court's. An attribute that cannot be read refuses the document."""
    try:
        data = bytes.fromhex(raw if isinstance(raw, str) else "")
        address = bytes(byte ^ data[0] for byte in data[1:]).decode("utf-8")
    except (ValueError, IndexError) as exc:
        raise ValueError("HUDOC: indirizzo offuscato non leggibile") from exc
    if not address or _BREAK in address:
        raise ValueError("HUDOC: indirizzo offuscato non leggibile")
    return address


def _inline_text(node: Tag | NavigableString, pre: bool = False) -> str:
    """The text of an inline run, with `_BREAK` where the source breaks the line (a `<br>`; inside
    a `<pre>`, a line feed too); never the text of an element that is not text (a script, a style)."""
    if isinstance(node, NavigableString):
        if type(node) is not NavigableString:
            return ""  # a comment, a CDATA section, a declaration
        text = str(node).replace(_BREAK, "")
        return text.replace("\r\n", "\n").replace("\r", "\n").replace("\n", _BREAK) if pre else text
    if node.name == "br":
        return _BREAK
    if node.name in _NOT_TEXT or node.name == "hr":
        return ""
    if node.has_attr("data-cfemail"):
        return _unhidden(node["data-cfemail"])
    return "".join(_inline_text(child, pre or node.name == "pre") for child in node.children)


def _list_owner(item: Tag) -> Tag | None:
    """The list an item belongs to: its nearest ancestor that is one."""
    return next((parent for parent in item.parents if isinstance(parent, Tag) and parent.name in _LISTS), None)


class _Walker:
    """The body's paragraphs in document order, each a list of lines.

    The one thing written here and not in the bytes is the number of an ordered list's item, as a
    browser draws it from `type`, `start`, `reversed` and an item's own `value` and `type`: before
    the item's first words, or alone when the item has none of its own (an empty item, one that
    opens with a nested list). A bullet is a sign, not a character: none is written."""

    def __init__(self) -> None:
        self.paragraphs: list[list[str]] = []
        self.stray = 0
        self._label: str | None = None
        # the lists being read, the innermost last: the kind of numbering (None: bullets), the next number, the step
        self._lists: list[dict[str, Any]] = []

    def _emit(self, text: str) -> None:
        lines = _lines(text)
        if not lines:
            return
        if self._label is not None:
            lines[0] = f"{self._label} {lines[0]}"
            self._label = None
        self.paragraphs.append(lines)

    def _flush_label(self) -> None:
        if self._label is not None:
            self.paragraphs.append([self._label])
            self._label = None

    @staticmethod
    def _has_blocks(node: Tag) -> bool:
        return node.find(_BREAKERS) is not None

    def walk(self, node: Tag, own_words: bool = False) -> None:
        """A container's children in order. Words beside its paragraphs are a paragraph of their
        own, never dropped: an item's own words before its nested list (`own_words`), or text the
        reader did not expect, which it counts."""
        run = ""

        def flush() -> None:
            nonlocal run
            if _lines(run):
                self.stray += 0 if own_words else 1
                self._emit(run)
            run = ""

        for child in node.children:
            if isinstance(child, Tag) and child.name == "hr":
                flush()
            elif isinstance(child, Tag) and child.name not in _NOT_TEXT and child.name != "br" and (
                    child.name in _BLOCK or self._has_blocks(child)):
                flush()
                self._block(child)
            else:
                run += _inline_text(child)
        flush()

    def _block(self, node: Tag) -> None:
        if node.name == "li":
            self._item(node)
        elif node.name in _LISTS:
            self._list(node)
        elif node.name in _STRUCTURE or self._has_blocks(node):
            self.walk(node)
        else:
            # a paragraph, or a cell or a division that holds words and no paragraph
            self._emit(_inline_text(node, pre=node.name == "pre"))

    def _list(self, node: Tag) -> None:
        if node.name == "ol":
            kind = node.get("type") if node.get("type") in _LIST_KINDS else "1"
            backwards = node.has_attr("reversed")
            start = _html_int(node.get("start"))
            if start is None:
                # a reversed list counts down to one: it starts at the number of its items
                start = sum(1 for item in node.find_all("li") if _list_owner(item) is node) if backwards else 1
            counter: dict[str, Any] = {"kind": kind, "n": start, "step": -1 if backwards else 1}
        else:
            counter = {"kind": None, "n": 1, "step": 1}
        self._lists.append(counter)
        self.walk(node)
        self._lists.pop()

    def _item(self, node: Tag) -> None:
        self._flush_label()  # the number of the item this one is nested in, which had no words before it
        if self._lists:
            counter = self._lists[-1]
            value = _html_int(node.get("value"))
            if value is not None:
                counter["n"] = value
            own = node.get("type")
            kind = own if own in _LIST_KINDS else None if isinstance(own, str) and own.lower() in _BULLETS else counter["kind"]
            if kind is not None:
                self._label = _list_label(kind, counter["n"])
            counter["n"] += counter["step"]
        if self._has_blocks(node):
            self.walk(node, own_words=True)
        else:
            self._emit(_inline_text(node))
        self._flush_label()  # an item with no words of its own: its number alone, as the browser draws it


def paragraphs_of(markup: str) -> list[list[str]]:
    """The body's paragraphs, each a list of lines, in document order."""
    soup = BeautifulSoup(markup, "lxml")
    walker = _Walker()
    walker.walk(soup.body or soup)
    if walker.stray:
        log.warning("ECtHR text outside a paragraph, kept as paragraphs of its own", count=walker.stray)
    if soup.find("img") is not None:
        log.warning("ECtHR judgment with an image the reader does not read")
    return walker.paragraphs


# the cover's word, in any case: a stylesheet may be what shows it in capitals
_COVER = re.compile(r"(?:JUDGMENT|ARR[ÊE]T)(?:\s*\(.{1,60}\))?", re.IGNORECASE)
_FIRST_HEADING = re.compile(
    r"(?:PROCEDURE|PROCÉDURE|INTRODUCTION|SUBJECT MATTER OF THE CASE|OBJET DE L[’']AFFAIRE"
    r"|(?:AS TO )?THE FACTS|EN FAIT|(?:AS TO )?THE LAW|EN DROIT)")
_OPERATIVE = re.compile(r"(?:FOR THESE REASONS|PAR CES MOTIFS)\b")


def _operative_at(paragraphs: list[list[str]], start: int = 0) -> int | None:
    """Where the operative part opens: the first paragraph, from `start`, whose first line is its heading."""
    return next((i for i in range(start, len(paragraphs)) if _OPERATIVE.match(paragraphs[i][0])), None)


def blocks_from_paragraphs(paragraphs: list[list[str]]) -> dict[str, str]:
    """The cover and the composition, the reasons, the operative part with all that follows it
    (signatures, separate opinions, annexes, footnotes). A boundary is a place between two
    paragraphs, never a character."""
    start = next((i for i, p in enumerate(paragraphs) if len(p) == 1 and _FIRST_HEADING.fullmatch(p[0])), None)
    body_from = start if start is not None else 0
    end = _operative_at(paragraphs, body_from)
    parts = (("epigrafe", paragraphs[:body_from]),
             ("motivazione", paragraphs[body_from:end] if end is not None else paragraphs[body_from:]),
             ("dispositivo", paragraphs[end:] if end is not None else []))
    return {key: "\n\n".join("\n".join(lines) for lines in value) for key, value in parts if value}


def text_from_body(markup: str) -> tuple[dict[str, str], list[list[str]]]:
    """A judgment's body → (blocks, paragraphs). A page that is not a judgment (an error page, a
    challenge) is refused, never read as the Court's reasons."""
    paragraphs = paragraphs_of(markup)
    cover = [line for paragraph in paragraphs[:80] for line in paragraph]
    if not any(_COVER.fullmatch(line) for line in cover):
        raise ValueError("HUDOC: documento non riconosciuto")
    return blocks_from_paragraphs(paragraphs), paragraphs


_DONE = (
    (re.compile(r"Done in (English|French)(?:,? and (?:in )?(English|French))?\b(.*)", re.DOTALL), {"english": "en", "french": "fr"},
     re.compile(r"\bthe (English|French) text being authentic", re.IGNORECASE)),
    (re.compile(r"Fait en (français|anglais)(?:,? et (?:en )?(français|anglais))?\b(.*)", re.DOTALL), {"anglais": "en", "français": "fr"},
     re.compile(r"\ble texte (français|anglais) faisant foi", re.IGNORECASE)),
)


def delivered_in(paragraphs: list[list[str]]) -> set[str] | None:
    """The languages the judgment's closing formula says it was done in («Done in English and in
    French», «Fait en français»), or the one it says is authentic; None when it has no formula."""
    # the formula closes the operative part; a judgment with no operative heading is read whole
    for paragraph in paragraphs[_operative_at(paragraphs) or 0:]:
        for line in paragraph:
            for formula, names, authentic in _DONE:
                match = formula.match(line)
                if not match:
                    continue
                only = authentic.search(match.group(3) or "")
                if only:
                    return {names[only.group(1).lower()]}
                return {names[g.lower()] for g in match.groups()[:2] if g}
    return None


_ORDINALS = {"FIRST": "I", "SECOND": "II", "THIRD": "III", "FOURTH": "IV", "FIFTH": "V",
             "PREMIÈRE": "I", "PREMIERE": "I", "DEUXIÈME": "II", "DEUXIEME": "II", "TROISIÈME": "III",
             "TROISIEME": "III", "QUATRIÈME": "IV", "QUATRIEME": "IV", "CINQUIÈME": "V", "CINQUIEME": "V"}


def formation(paragraphs: list[list[str]], branch: str) -> str | None:
    """`grande`, `I`…`V` or `plenaria`, from HUDOC's own word for the Grand Chamber or from the
    first lines of the cover («SECOND SECTION», «ANCIENNE DEUXIÈME SECTION», «COURT (PLENARY)»);
    None when it names none the reader knows."""
    if branch == "GRANDCHAMBER":
        return "grande"
    for paragraph in paragraphs[:6]:
        for line in paragraph:
            words = line.upper().replace("(", " ").replace(")", " ").split()
            if "PLENARY" in words or "PLÉNIÈRE" in words or "PLENIERE" in words:
                return "plenaria"
            if "SECTION" in words:
                found = [_ORDINALS[w] for w in words if w in _ORDINALS]
                if len(found) == 1:
                    return found[0]
    return None


_CASE_LINE = re.compile(r"(?:In the case of|En l[’']affaire)\s+(.+?),?")
_TITLE = re.compile(r"(?:CASE OF|AFFAIRE)\s+(.+)", re.IGNORECASE)
_VERSUS = re.compile(r"\s(?:v|c)\.\s")
_OTHERS = re.compile(r"\s(?:and\s+(others|another)|et\s+(autres|autre))$", re.IGNORECASE)
_AND = re.compile(r"\s(?:and|et)\s", re.IGNORECASE)
_SEQUEL = re.compile(r"\(\s*n(?:o\.?|[o°º]\.?)\s*(\d{1,2})\s*\)", re.IGNORECASE)
_MAX_NAME = 200


def _join(names: list[str]) -> str:
    return names[0] if len(names) < 2 else f"{', '.join(names[:-1])} e {names[-1]}"


def _capitalised(name: str) -> str:
    """«TORREGGIANI AND OTHERS» → «Torreggiani And Others»: a title written in capitals, word by
    word; a word that is not all capitals («McCALL») and initials («G.I.E.M.») stay as written."""
    def word(match: re.Match[str]) -> str:
        w = match.group(0)
        return w if not w.isupper() or "." in w or len(w) == 1 else w[0] + w[1:].lower()
    return re.sub(r"[^\s'’\-]+", word, name)


def italian_name(name: str, stati: tuple[str, ...]) -> str | None:
    """A case's name as Italian lawyers cite it: «Torreggiani e altri c. Italia», «Scoppola c.
    Italia (n. 2)». Only the fixed words change («v.», «and Others», «and», «(no. 2)») and the
    respondent State takes its Italian name from HUDOC's code; the applicant's name is never
    translated. None when the name has no «v.» or «c.» to read."""
    name = _WS.sub(" ", name).strip()[:_MAX_NAME]
    versus = _VERSUS.search(name)
    if not versus:
        return None
    applicant, rest = name[:versus.start()].strip(), name[versus.end():].strip()
    if not applicant or not rest:
        return None
    others = _OTHERS.search(applicant)
    if others:
        applicant = applicant[:others.start()]
    several = others and (others.group(1) or others.group(2)).lower() in ("others", "autres")
    applicant = _AND.sub(" e ", applicant) + ((" e altri" if several else " e altro") if others else "")
    sequel = _SEQUEL.search(rest)
    state = rest[:sequel.start()].strip() if sequel else rest
    if stati and all(code in STATES for code in stati):
        state = _join([STATES[code] for code in stati])  # else the State as the Court writes it: never guessed
    return f"{applicant} c. {state}" + (f" (n. {int(sequel.group(1))})" if sequel else "")


def case_name(paragraphs: list[list[str]], docname: str, stati: tuple[str, ...]) -> str | None:
    """The name from the judgment's own line («In the case of de Tommaso v. Italy,»), which has the
    capitals right; else from HUDOC's title in capitals."""
    for paragraph in paragraphs[:80]:
        for line in paragraph:
            match = _CASE_LINE.fullmatch(line)
            if match and (name := italian_name(match.group(1), stati)):
                return name
    title = _TITLE.fullmatch(docname.strip())
    return italian_name(_capitalised(title.group(1)), stati) if title else None


def to_decision(judgment: Judgment, version: Version | None = None, testo: dict[str, str] | None = None,
                paragraphs: list[list[str]] | None = None) -> Decision:
    """The judgment as a decision: with its text when a version was read, with what the search's
    row says when not (a candidate, or a judgment whose text could not be read)."""
    paragraphs = paragraphs or []
    shown = version or next(iter(judgment.readable()), None) or next(iter(judgment.versioni), None)
    return Decision(
        identita=judgment.identity(),
        sezione=formation(paragraphs, judgment.formazione),
        tipo="sentenza",
        data_decisione=judgment.data,
        ecli=judgment.ecli,
        parti=case_name(paragraphs, shown.docname if shown else "", judgment.stati),
        cause_riunite=list(judgment.ricorsi) if len(judgment.ricorsi) > 1 else None,
        lingua_testo=version.lingua if version and testo else None,
        testo=testo or {},
        fonte={**SOURCE, **({"url": f"{PAGE_URL}{_PAGE_LANGUAGE[shown.lingua]}?i={shown.itemid}"} if shown else {})},
    )


# --- the reader --------------------------------------------------------------------------------

class HudocReader:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._last = 0.0
        self._refused_until = 0.0

    async def _get(self, url: str, accept: str):
        """One request at a time, at least `_MIN_INTERVAL` after the one before, one attempt. A 403
        or a 429 stops every request for `REFUSAL_PAUSE`."""
        async with self._lock:
            if time.monotonic() < self._refused_until:
                raise SourceRefused("HUDOC ha rifiutato una richiesta: in pausa", status_code=429)
            wait = _MIN_INTERVAL - (time.monotonic() - self._last)
            if wait > 0:
                await asyncio.sleep(wait)
            try:
                # the site answers UTF-8: never left to a guess when it declares no charset
                return await decisions_http_client.request(
                    "GET", url, source="hudoc", timeout=_TIMEOUT, max_retries=0, text_encoding="utf-8",
                    headers=http_headers({"Accept": accept}))
            except NetworkError as exc:
                if exc.status_code in (403, 429):
                    self._refused_until = time.monotonic() + REFUSAL_PAUSE
                    log.warning("HUDOC refused a request: paused", status=exc.status_code,
                                duration=int(REFUSAL_PAUSE))
                    raise SourceRefused("HUDOC ha rifiutato la richiesta", status_code=exc.status_code) from exc
                raise
            finally:
                self._last = time.monotonic()

    async def find(self, numero: int, anno: int) -> list[Judgment]:
        """The application's judgments in the Court's two official languages, oldest first."""
        rows: list[Any] = []
        count: Any = None
        for page in range(_PAGES):
            url = QUERY_URL + "?" + urlencode({
                "query": find_query(numero, anno), "select": _COLUMNS, "sort": "kpdate Descending",
                "start": page * _ROWS, "length": _ROWS})
            result = await self._get(url, "application/json")
            if result.status != 200:
                raise ValueError(f"HUDOC: risposta inattesa ({result.status})")
            payload = json.loads(result.text)
            listed = payload.get("results") if isinstance(payload, dict) else None
            count = payload.get("resultcount") if isinstance(payload, dict) else None
            if not isinstance(listed, list) or isinstance(count, bool) or not isinstance(count, int):
                raise ValueError("HUDOC: risposta non leggibile")
            rows += listed
            if len(rows) >= count or not listed:
                break
        # more rows than `_PAGES` pages hold is refused there: never read as the whole answer
        return judgments_from_results({"resultcount": count, "results": rows}, numero, anno)

    async def search_page(self, query: str, start: int, length: int) -> Any:
        """One page of a search by words (`ecthr_search.py`), newest first, under the same pace and pause
        as the lookups. The query is built there from words only."""
        url = QUERY_URL + "?" + urlencode({"query": query, "select": _COLUMNS, "sort": "kpdate Descending",
                                           "start": start, "length": length})
        result = await self._get(url, "application/json")
        if result.status != 200:
            raise ValueError(f"HUDOC: risposta inattesa ({result.status})")
        return json.loads(result.text)

    async def _body(self, version: Version) -> str | None:
        result = await self._get(BODY_URL + "?" + urlencode({"library": "ECHR", "id": version.itemid}), "text/html")
        if result.status == 204 or not result.text.strip():
            return None  # no such text: what HUDOC answers for a placeholder
        content_type = next((v for k, v in result.headers.items() if k.lower() == "content-type"), "")
        if result.status != 200 or "html" not in content_type.lower():
            raise ValueError(f"HUDOC: risposta inattesa ({result.status}, {content_type[:40]})")
        return result.text

    async def read(self, judgment: Judgment) -> Decision:
        """The judgment with its text: the version first published, or the other one when that
        text says the judgment was done in the other language."""
        # the first published version of each language, the earlier of the two first
        firsts: dict[str, Version] = {}
        for version in judgment.readable():
            firsts.setdefault(version.lingua, version)
        chosen: tuple[Version, dict[str, str], list[list[str]]] | None = None
        for version in firsts.values():
            markup = await self._body(version)
            if markup is None:
                continue
            testo, paragraphs = text_from_body(markup)
            if chosen is None:
                chosen = (version, testo, paragraphs)
            languages = delivered_in(paragraphs)
            if languages is None or version.lingua in languages:
                chosen = (version, testo, paragraphs)
                break
            # the text says it was done in the other language: the other version, if it exists
        if chosen is None:
            log.warning("ECtHR judgment found without a readable text")
            return to_decision(judgment)
        version, testo, paragraphs = chosen
        return to_decision(judgment, version, testo, paragraphs)
