"""Decisions of the Consiglio di Stato, the C.G.A.R.S. and the TAR from giustizia-amministrativa.it:
the search and the text only (design note of 12 October 2026, waiting for the owner's D1–D5).

The identity of a measure is its court, its kind (the ECLI's suffix), number and year, and a
TAR's seat (design 2026-10-12-administrative-courts §2, D1); the resolver chooses among what a
search lists (§5) and reads the text of the one it chose.

- **The search** is the portal's «Decisioni e pareri» form (a Liferay portlet). A server can post
  it: one `GET` of the page gives the session cookie and the form, with its action and its fields
  named after a portlet instance. Both are read from the page every time, never written here: the
  site can change them (the upgrade of December 2026 moved the page, dropped the anti-forgery token
  from the action, renamed a field and redrew the results), and a page where the form is not found
  is an error (`fonte_non_raggiungibile` for a route), never «not found».
- **The answer** lists every measure with that number and year at that seat: the Consiglio di
  Stato numbers each kind in its own series (n. 2270/2019 is a sentenza, an ordinanza cautelare
  and a parere), so a row carries its kind, section, case number (NRG), ECLI and document link.
- **The document** is, since November 2026, a page the portal renders from the court's XML with
  the court's stylesheet (`Sentenze.xsl`, one per kind of measure): `<body class="corpo">`, opening
  with the measure's register number, then paragraphs and a table of signatures. Its text is not
  the XML's: the stylesheet replaces the heading's word («DECISIONE» becomes «SENTENZA»), moves the
  panel of judges after the dispositivo and the object after the parties, drops the secretary's
  name and adds words of its own («REPUBBLICA ITALIANA», «contro»); measured on four decisions
  against archived copies of their XML. The owner chose the page as the text (G-650, 28 November
  2026): the notes stored on the XML's projection are listed apart as not found.
- **The court's former XML** (`GA` schema: `epigrafe`, `premessa`, `motivazione`, `dispositivo`,
  `sottoscrizioni` of `h:div` lines), if the link serves it again, gives the day of publication
  only: its projection is not the page's. Read with the network off and no DTD: the document names
  one on a private address.

Text contract (root rule 23): the page's body in reading order, one line per paragraph, cell or
`<br>`-separated run; runs of ASCII whitespace become one space, each line is stripped at its edges
(non-breaking spaces too, as `str.strip` does), a line of blanks only is left out; nothing else
changes, the stylesheet's own words included. The head is not
text, nor are comments. The blocks' boundaries (the first «Visto…», the P.Q.M.) move no anchor.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass
from datetime import date
from urllib.parse import parse_qs, urlparse

from bs4 import BeautifulSoup, NavigableString, Tag
from bs4.element import PreformattedString
from lxml import etree

from .http import decisions_http_client, http_headers
from .model import Decision, FAMIGLIE, Identity
from .tar_seats import BY_SLUG

SEARCH_PAGE = "https://www.giustizia-amministrativa.it/it/web/guest/decisione-e-pareri"
_SEARCH_HOST = "www.giustizia-amministrativa.it"
_DOCUMENT_HOST = "mdp.giustizia-amministrativa.it"
_TIMEOUT = 20

_FIELD = re.compile(r'name="(_decisioni_pareri_web_DecisioniPareriWebPortlet_INSTANCE_[A-Za-z0-9]{1,40}_)numeroProvvedimenti"')
_NUMBER = re.compile(r"^(\d{4})(\d{5})$")
_PAGE_SIZE = 60  # the rows asked for; the portal's own default is 20
_NO_RESULT = re.compile(r"0 risultati trovati!?")
_WS = re.compile(r"[ \t\r\n\f\v]+")


class SourceChanged(ValueError):
    """The page is not what the reader knows: never read as «nothing found»."""


@dataclass(frozen=True)
class SearchForm:
    action: str
    prefix: str
    seats: frozenset[str] = frozenset()  # the seats the form offers, as it names them


@dataclass(frozen=True)
class Result:
    """One measure the search lists."""
    kind: str            # as the portal writes it: «SENTENZA», «ORDINANZA CAUTELARE», …
    sede: str            # «CONSIGLIO DI STATO», a TAR's seat
    sezione: str | None  # «SEZIONE 6»
    anno: int
    numero: int
    nrg: str | None      # the case's general register number
    ecli: str | None
    url: str             # the document, on mdp.giustizia-amministrativa.it


def read_search_form(page: str) -> SearchForm:
    """The form's action and its fields' prefix, from the search page."""
    soup = BeautifulSoup(page, "lxml")
    form = soup.find("form", class_="form-provvedimenti")
    field = _FIELD.search(page)
    if form is None or not form.get("action") or field is None:
        raise SourceChanged("giustizia-amministrativa: modulo di ricerca non trovato")
    action = html.unescape(form["action"])
    parsed = urlparse(action)
    # the action posts to the portal itself, and it is the portlet's search
    if (parsed.scheme != "https" or parsed.hostname != _SEARCH_HOST
            or parse_qs(parsed.query).get(f"{field.group(1)}jakarta.portlet.action") != ["search"]):
        raise SourceChanged("giustizia-amministrativa: azione del modulo inattesa")
    select = soup.find("select", attrs={"name": f"{field.group(1)}sedeProvvedimenti"})
    seats = frozenset(o.get("value", "").strip() for o in select.find_all("option")) if select else frozenset()
    return SearchForm(action, field.group(1), seats - {""})


def search_fields(form: SearchForm, sede: str, numero: int, anno: int) -> dict[str, str]:
    """The fields of a search by seat, number and year (the mode «provv»: without it the year is
    ignored and every year's measure with that number comes back). A seat the form does not offer
    is a changed source: the portal would ignore it and answer for every seat."""
    if sede not in form.seats:
        raise SourceChanged(f"giustizia-amministrativa: la sede «{sede[:40]}» non è tra quelle del modulo")
    p = form.prefix
    return {
        f"{p}sedeProvvedimenti": sede,
        f"{p}numeroProvvedimenti": str(int(numero)),
        f"{p}DataYearItem": str(int(anno)),
        f"{p}isAdvancedSearch": "false",
        f"{p}asSearchMode": "provv",
        f"{p}searchMode": "provv",
        f"{p}pageSize": str(_PAGE_SIZE),
        f"{p}findBtn": "true",
    }


def _bold(text: str, label: str) -> str | None:
    m = re.search(re.escape(label) + r"\s*<b>([^<]{1,80})</b>", text)
    return html.unescape(m.group(1)).strip() if m else None


def _line(node: Tag | None) -> str:
    return " ".join(node.get_text(" ").split()) if node is not None else ""


def _count(soup: BeautifulSoup) -> int:
    """How many measures the answer says it found: «3 risultati trovati», or the banner «0 risultati
    trovati!». With neither it is not the page the reader knows, and never «nothing found»: the
    search page itself, served again, has no count."""
    # under the results' heading: the form has an empty banner of the same class, for its own messages
    count = _line(soup.select_one(".results__heading .summary__count"))
    # the search by words counts thousands («11576» measured on 12 December 2026); a separator is read too
    if re.fullmatch(r"[1-9][0-9]{0,8}|[1-9][0-9]{0,2}(?:[.\u00a0 ][0-9]{3}){1,2}", count):
        return int(re.sub(r"\D", "", count))
    if not count and _NO_RESULT.fullmatch(_line(soup.select_one(".results__heading .banner__noresult"))):
        return 0
    raise SourceChanged("giustizia-amministrativa: pagina dei risultati non riconosciuta")


def read_row(reference: Tag, *, link_required: bool = True) -> Result:
    """One row of a results page, from its reference line and the card around it. A row the reader
    cannot read is a changed source, never dropped in silence. The search by words (`ga_search`) draws
    its rows another way, the document's link on the print button and «#» on the title; it opens a
    measure by its number afterwards, so it reads a row without the link (`link_required=False`:
    any link of the card on the document host, else "")."""
    # «<b>SENTENZA</b> sede di <b>CONSIGLIO DI STATO</b>, sezione <b>SEZIONE 6</b>, numero provv.: <b>201902270</b>»
    markup = str(reference)
    first = reference.find("b")
    m = _NUMBER.match(_bold(markup, "numero provv.:") or "")
    card = reference.find_parent(class_="service-card")
    links = card.select("a.visited-provvedimenti[href]" if link_required else "a[href]")
    link = next((a["href"] for a in links
                 if urlparse(a["href"]).scheme == "https" and urlparse(a["href"]).hostname == _DOCUMENT_HOST), None)
    if (link is None and link_required) or first is None or m is None:
        # never dropped in silence: a row the reader cannot read could be the one asked for
        raise SourceChanged("giustizia-amministrativa: una riga dei risultati non è leggibile")
    metas = [_line(meta) for meta in card.select(".service-card__meta")]
    return Result(
        kind=first.get_text(" ", strip=True),
        sede=_bold(markup, "sede di") or "",
        sezione=_bold(markup, "sezione"),
        anno=int(m.group(1)), numero=int(m.group(2)),
        # the portal writes «NGR» for the general register number (NRG)
        nrg=next((t[4:].strip() for t in metas if t.startswith(("NGR:", "NRG:"))), None) or None,
        ecli=next((t for t in metas if t.startswith("ECLI:")), None),
        url=link or "",
    )


def read_results(page: str) -> list[Result]:
    """Every measure the answer lists. A page with no result list at all is a changed source."""
    soup = BeautifulSoup(page, "lxml")
    announced = _count(soup)
    references = soup.select(".service-card .mdp-provvedimento-card__reference")
    # a page lists at most _PAGE_SIZE rows: any other number than the announced one, under that, is
    # a page the reader does not read whole (or one that says «0» above a list)
    if len(references) != min(announced, _PAGE_SIZE):
        raise SourceChanged("giustizia-amministrativa: risultati diversi da quelli annunciati")
    return [read_row(reference) for reference in references]


def document_format(url: str) -> str | None:
    """«html» or «pdf», from the document link's file name."""
    name = parse_qs(urlparse(url).query).get("nomeFile", [""])[0]
    return name.rsplit(".", 1)[-1].lower() if "." in name else None


def _court_xml(data: bytes) -> etree._Element:
    """The `Provvedimento` of the court's XML, read with the network off and no DTD (the document
    names one on a private address); anything else is a changed source."""
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, recover=True, huge_tree=False)
    try:
        root = etree.fromstring(data, parser)
    except etree.XMLSyntaxError as exc:  # an empty or binary body
        raise SourceChanged("giustizia-amministrativa: documento non leggibile") from exc
    provvedimento = root.find("Provvedimento") if root is not None else None
    if provvedimento is None:
        raise SourceChanged("giustizia-amministrativa: documento senza provvedimento")
    return provvedimento


_RENDERED_BODY = re.compile(r'<body class="corpo">')
# every branch of the stylesheet opens the body with the measure's register number («N. 02270/2019»):
# a page of the same style without it (an error, an empty document) is not a decision
_RENDERED_REGISTER = re.compile(r'<p class="registri">[ \t\r\n]*N\. \d{1,6}/\d{4}')
# where a block element opens or closes, a line ends; inline ones (i, b, span, a) do not end it
_LINE_ELEMENTS = frozenset({"p", "div", "td", "th", "tr", "table", "tbody", "thead", "li", "ul", "ol",
                            "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "center", "body"})
_NOT_TEXT = frozenset({"head", "title", "style", "script", "noscript", "template"})
# the heading of the dispositivo, a line of its own («P.Q.M.», «PER QUESTI MOTIVI»; in the Bolzano
# section's German decisions «A.D.G.», «AUS DIESEN GRÜNDEN»), or the start of one
_PQM_HEADING = re.compile(r"P\.[ ]?Q\.[ ]?M\.?|PER QUESTI MOTIVI|A\.[ ]?D\.[ ]?G\.?|AUS DIESEN GRÜNDEN", re.IGNORECASE)
_PQM_START = re.compile(r"P\.[ ]?Q\.[ ]?M\.")
# the end of the epigrafe: the first «Visto…»/«Visti…» («Nach Einsicht…») after the heading, or
# else the facts' heading
_VISTO = re.compile(r"Vist[aeio]\b|Nach Einsicht\b")
_FACTS_HEADING = re.compile(r"(?:FATTO|DIRITTO|FATTO E DIRITTO|SVOLGIMENTO DEL PROCESSO)\.?", re.IGNORECASE)


def _page_lines(body: Tag) -> list[str]:
    """The page's text in reading order, one line per paragraph, cell or `<br>`-separated run:
    runs of ASCII whitespace become one space, each line is stripped, an empty line (blanks or
    non-breaking spaces only) is left out, nothing else changes. Walked without recursion."""
    lines: list[str] = []
    run: list[str] = []

    def end_line() -> None:
        line = _WS.sub(" ", "".join(run)).strip()
        run.clear()
        if line:
            lines.append(line)

    stack: list[object] = [body]
    while stack:
        node = stack.pop()
        if node is end_line:
            end_line()
        elif isinstance(node, Tag):
            if node.name in _NOT_TEXT:
                continue
            if node.name == "br":
                end_line()
                continue
            block = node.name in _LINE_ELEMENTS
            if block:
                end_line()
                stack.append(end_line)
            stack.extend(reversed(node.contents))
        elif isinstance(node, NavigableString) and not isinstance(node, PreformattedString):
            run.append(str(node))  # a comment, a CDATA or a declaration is not text
    end_line()
    return lines


def _blocks(lines: list[str]) -> dict[str, str]:
    """Epigrafe, motivazione and dispositivo from the page's lines. Where the boundaries fall moves
    no anchor (the projection drops every `\\n` and strips the blocks): the dispositivo opens at the
    P.Q.M., the motivazione at the first «Visto…» or the facts' heading before it."""
    pqm = next((i for i, line in enumerate(lines) if _PQM_HEADING.fullmatch(line)), None)
    if pqm is None:
        pqm = next((i for i, line in enumerate(lines) if _PQM_START.match(line)), len(lines))
    head = next((i for i, line in enumerate(lines[:pqm]) if _VISTO.match(line)), None)
    if head is None:
        head = next((i for i, line in enumerate(lines[:pqm]) if _FACTS_HEADING.fullmatch(line)), 0)
    parts = (("epigrafe", lines[:head]), ("motivazione", lines[head:pqm]), ("dispositivo", lines[pqm:]))
    return {name: "\n\n".join(part) for name, part in parts if part}


def _body_lines(page: str) -> list[str]:
    """The lines of the body that opens with `<body class="corpo">` and the register number: the
    head and its loose note are left out, and so is anything after `</body>`."""
    m = _RENDERED_BODY.search(page)
    if m is None or not _RENDERED_REGISTER.search(page, m.end()):
        raise SourceChanged("giustizia-amministrativa: pagina del provvedimento non riconosciuta")
    soup = BeautifulSoup(page[m.start():], "html.parser")
    return _page_lines(soup.body or soup)


def text_from_page(page: str) -> dict[str, str]:
    """The decision's blocks from the page the portal renders (module note)."""
    return _blocks(_body_lines(page))


# «Pubblicato il 08/04/2019», in the rendered page's head (documents with a PDF version)
_PUBLISHED_NOTE = re.compile(r"Pubblicato il[ \t\r\n]+(\d{2})/(\d{2})/(\d{4})")
_DEPOSITED = re.compile(r"DEPOSITAT[AO] IN SEGRETERIA")
_DEPOSIT_DAY = re.compile(r"Il (\d{2})/(\d{2})/(\d{4})")


def _day(d: str, m: str, y: str) -> str | None:
    """«08», «04», «2019» → «2019-04-08»; None for a day that does not exist."""
    try:
        return date(int(y), int(m), int(d)).isoformat()
    except ValueError:
        return None


def _published_on_page(page: str, lines: list[str]) -> str | None:
    """The day of publication the rendered page gives: the head's note, or else the line under
    «DEPOSITATA IN SEGRETERIA» (both are the XML's `dataPubblicazione`)."""
    m = _PUBLISHED_NOTE.search(page.split("<body", 1)[0])
    if m is None:
        for line, after in zip(lines, lines[1:]):
            if _DEPOSITED.fullmatch(line) and (m := _DEPOSIT_DAY.fullmatch(after)):
                break
    return _day(*m.groups()) if m else None


def read_document(document: bytes | str) -> tuple[dict[str, str], str | None]:
    """The decision's text and day of publication from what the document link serves. The page
    the portal renders gives both. The court's former XML gives the day only: its projection is not
    the page's (module note), and the notes are anchored to the page's (G-650). Anything else is a
    changed source."""
    data = document.encode("utf-8") if isinstance(document, str) else document
    # found in the markup, not in a parsed tree: the head's loose note («Pubblicato il …») makes an
    # HTML parser open the body before the page's own <body class="corpo">
    if _RENDERED_BODY.search(data.decode("utf-8", errors="replace")):
        try:
            page = data.decode("utf-8")  # strictly: a replaced character would be frozen wrong
        except UnicodeDecodeError as exc:
            raise SourceChanged("giustizia-amministrativa: pagina non in UTF-8") from exc
        lines = _body_lines(page)
        return _blocks(lines), _published_on_page(page, lines)
    _court_xml(data)
    return {}, published_on(data)


class GiustiziaAmministrativaReader:
    """Three requests a lookup: the search page, the search, the document."""

    async def search(self, sede: str, numero: int, anno: int) -> list[Result]:
        """Every measure the portal lists for that seat (as it names it), number and year."""
        page = await decisions_http_client.request(
            "GET", SEARCH_PAGE, source="giustizia_amministrativa", timeout=_TIMEOUT, max_retries=1,
            headers=http_headers())
        form = read_search_form(page.text)
        answer = await decisions_http_client.request(
            "POST", form.action, source="giustizia_amministrativa", timeout=_TIMEOUT, max_retries=1,
            data=search_fields(form, sede, numero, anno), headers=http_headers())
        results = read_results(answer.text)
        if any((r.numero, r.anno) != (numero, anno) for r in results):
            # the portal ignored a field it no longer knows: its list is not the answer asked for
            raise SourceChanged("giustizia-amministrativa: la risposta è di un'altra ricerca")
        return results

    async def text(self, result: Result) -> tuple[dict[str, str], str | None]:
        """The decision's text and its day of publication (`read_document`); ({}, None) for a
        document that is not HTML (the newest are PDFs, not read yet)."""
        if urlparse(result.url).hostname != _DOCUMENT_HOST or document_format(result.url) != "html":
            return {}, None
        answer = await decisions_http_client.request(
            "GET", result.url, source="giustizia_amministrativa", timeout=_TIMEOUT, max_retries=1,
            text_encoding="latin-1", headers=http_headers({"Accept": "text/html"}))
        # latin-1 maps the bytes one to one: the reader decodes them itself (the page is UTF-8, the
        # former XML declares its encoding), whatever the HTTP header said
        return read_document(answer.text.encode("latin-1"))


# --- from a result to a decision ---------------------------------------------------------------

_PORTAL_COURT = {"consiglio_di_stato": "Consiglio di Stato", "cgars": "C.G.A.R.S"}
_ECLI_KIND = re.compile(r":\d+([A-Z]{3,6})$")
_SECTION = re.compile(r"^SEZIONE\s+(\d{1,2})([A-Z]{0,2})$")
_ROMAN = ("", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X")
_SUFFIX = {"B": "bis", "T": "ter", "Q": "quater"}
_SOURCE_NAME = {"consiglio_di_stato": "Consiglio di Stato", "cgars": "Consiglio di giustizia amministrativa per la Regione siciliana",
                "tar": "Tribunale amministrativo regionale"}


def portal_seat(corte: str, sede: str | None) -> str:
    """The seat as the portal's search names it."""
    return BY_SLUG[sede].sede if corte == "tar" and sede else _PORTAL_COURT[corte]


def kind_of(result: Result) -> str | None:
    """«ECLI:IT:CDS:2019:2270SENT» → «sent»; None without an ECLI the reader can read."""
    m = _ECLI_KIND.search(result.ecli or "")
    return m.group(1).lower() if m else None


def named_section(raw: str | None) -> str | None:
    """The section a reference names, as `section_of` writes one («vi» → «VI», «Ad. plen.» → «plenaria»); None when it
    names none the reader can read."""
    text = re.sub(r"[\s.]", "", raw or "").upper()
    if "PLEN" in text:
        return "plenaria"
    m = re.fullmatch(r"([IVX]{1,4})(?:-?(BIS|TER|QUATER))?", text)
    if not m or m.group(1) not in _ROMAN[1:]:
        return None
    return m.group(1) + (f"-{m.group(2).lower()}" if m.group(2) else "")


def is_parere(kind: str) -> bool:
    """The Consiglio di Stato's advisory measures (PINTE, PARE, …): left out (D5)."""
    return kind.startswith("p")


def family_of(kind: str) -> str | None:
    return next((family for family, kinds in FAMIGLIE.items() if kind in kinds), None)


def section_of(raw: str | None) -> str | None:
    """«SEZIONE 6» → «VI», «SEZIONE 2Q» → «II-quater», «SEZIONE P» → «plenaria»; None otherwise."""
    text = (raw or "").strip().upper()
    if "PLENARIA" in text or text == "SEZIONE P":  # «SEZIONE P» is how the portal writes it
        return "plenaria"
    m = _SECTION.match(text)
    if not m or not 1 <= int(m.group(1)) <= 10:
        return None
    suffix = m.group(2)
    if suffix and suffix not in _SUFFIX:
        return None
    return _ROMAN[int(m.group(1))] + (f"-{_SUFFIX[suffix]}" if suffix else "")


#: The ECLI's suffix of the Adunanza plenaria («ECLI:IT:CDS:2018:5APLE»). The plenary numbers its decisions apart, from
#: 1 each year, so a section's sentenza and a plenary one share a number.
PLENARY_KIND = "aple"


def published_on(document: bytes | str) -> str | None:
    """The day of publication the document's metadata gives («08/04/2019» → «2019-04-08»)."""
    data = document.encode("utf-8") if isinstance(document, str) else document
    try:
        root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, recover=True))
    except etree.XMLSyntaxError as exc:
        raise SourceChanged("giustizia-amministrativa: documento non leggibile") from exc
    found = root.find(".//dataPubblicazione") if root is not None else None
    m = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", (found.text or "").strip()) if found is not None else None
    return _day(*m.groups()) if m else None


def to_decision(result: Result, corte: str, sede: str | None, testo: dict[str, str] | None = None,
                published: str | None = None) -> Decision | None:
    """The measure a result lists, as a decision; None for one the reader cannot identify (no ECLI
    it reads) or a parere."""
    kind = kind_of(result)
    if kind is None or is_parere(kind):
        return None
    return Decision(
        identita=Identity(corte, result.numero, result.anno, sede=sede if corte == "tar" else None, provvedimento=kind),
        # the kind names the plenary too, should the portal write its section another way
        sezione=section_of(result.sezione) or ("plenaria" if kind == PLENARY_KIND else None),
        tipo=family_of(kind),
        data_deposito=published,
        ecli=result.ecli,
        testo=dict(testo or {}),
        fonte={"nome": f"{_SOURCE_NAME[corte]} — giustizia-amministrativa.it", "url": result.url},
    )
