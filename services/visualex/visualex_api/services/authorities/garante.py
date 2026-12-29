"""The documents of the Garante per la protezione dei dati personali, from garanteprivacy.it: the
portal's search and a document's print page (design 2026-12-12 §1, §4).

**Where the code comes from.** The table of kinds, the search's parameters and the reading of a
result card are mcp-legal-it's (v2.17.2, commit 4e529c61, `src/lib/gpdp/client.py`, Copyright
2025-2026 capazme, Apache License 2.0: `LICENSE-mcp-legal-it`, beside this file). Changed here:
the requests go through the readers' gate with VisuaLex's own User-Agent, not a browser's; the
document is read from its own element, not from the whole page minus a list of toolbar words; a
page that is not what the reader knows is an error, never «nothing found»; nothing is formatted
as markdown or cut to a length.

- **A document** is a web document number («doc. web n. 9870832»): its print page holds it in
  `#interna-webcontent`. An unknown number, or one published as a file, is a 200 whose page says
  «Il contenuto o il file richiesto non è disponibile»: the portal does not tell the two apart.
- **A measure** is a document with a register line, a paragraph of its own: «Registro dei
  provvedimenti n. 112 del 30 marzo 2023». Its identity is that number and that date (the owner,
  13 October 2026). The date is read from the page, so that the same measure has the same
  identity however it was reached: the register line's, or the title's when the line's is not a
  day (the source has typing mistakes there: «30 diembre 2011»). With neither, the line is read
  once more with its no-break spaces as plain ones: last, so that a measure the title already
  dated keeps the key it was saved under. Failing that too, the document is read and has no
  identity.
- **A deliberation** names another register («Registro delle deliberazioni»), not known to share the
  measures' numbers: the document stays identified by its web document number, and the line only
  gives the day when the title bears none. Its text begins at that line.
- **The text** (root rule 23) begins, below the page's own «[doc. web n. N]»: at the line of either
  register or at the Garante's heading in capitals («IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI»),
  whichever comes first, when it follows the title at once or no title is found; else at the title, so
  that an index under it stays in; else it is the whole element (an FAQ, a translation). In doubt it
  begins earlier (`_opening`). What is above is the portal's: links to press releases and to other
  documents, which grow over time, the number, the title. It is served apart as `intestazione` and
  takes no mark. `inizio` says which rule spoke. Its characters and where it begins are **frozen**
  (root rule 23, `docs/api/measures.md`): nothing here that decides them may change.
- **The parts** (`parts.py`): where an annexed guideline and a translation begin, as ranges beside
  the text.
- **The search** reads a quoted phrase, bounds the document's date and filters by kind; a parent
  kind does not include its children, so a family is sent whole.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

from bs4 import BeautifulSoup

from ...tools.exceptions import DocumentNotFoundError
from .citation import _DATE, _day
from .html_text import blocks, join
from .http import SiteGate
from .model import GARANTE, NOMI, NUMERO_REGISTRO, Identity, Measure
from .parts import text_parts

_BASE = "https://www.garanteprivacy.it"
SEARCH_URL = _BASE + "/web/guest/home/ricerca"
PRINT_URL = _BASE + "/web/guest/home/docweb/-/docweb-display/print/{docweb}"
PAGE_URL = _BASE + "/web/guest/home/docweb/-/docweb-display/docweb/{docweb}"
_PORTLET = "g_gpdp5_search_GGpdp5SearchPortlet"
RESULTS_PER_PAGE = 10
INTERVAL = 1.0

# The tree of kinds of the portal's search (`jsTreeTipologia`), as mcp-legal-it read it on 29
# September 2026: (id, name, parent id; "" = a root). The portal filters on the exact nodes sent in
# `idsTipologia` and does not include a node's children.
TIPOLOGIE: tuple[tuple[str, str, str], ...] = (
    ("9445099", "Accreditamento degli organismi di certificazione", "10533"),
    ("2005281", "AllegatiCodice", "2034595"),
    ("10481", "Altri atti o documenti", "2036805"),
    ("9567234", "Ammonimento", "10533"),
    ("10170750", "Attività ispettiva", ""),
    ("2010731", "Audizioni e memorie", ""),
    ("10484", "Autorizzazione", "10533"),
    ("10485", "Autorizzazione generale", "10533"),
    ("2034210", "Autorizzazione trasferimento dati estero", "10533"),
    ("2024563", "Autorizzazione trasferimento dati verso Paesi terzi", "2034210"),
    ("9660377", "Avvertimento", "10533"),
    ("2034211", "Bcr", "2034210"),
    ("10488", "Blocco del trattamento", "10533"),
    ("10489", "Bollettino", "9271481"),
    ("9119875", "Codice di condotta", ""),
    ("2017504", "Collana contributi", "9271481"),
    ("10490", "Comunicato stampa", "2040802"),
    ("9150852", "Consultazione preventiva per adozione della DPIA", "10533"),
    ("10492", "Consultazione pubblica", "10533"),
    ("10498", "Decisione su ricorso", "10533"),
    ("10499", "Deliberazione", "10533"),
    ("10500", "Divieto del trattamento", "10533"),
    ("2036805", "Documenti", ""),
    ("10506", "EDPB (ex Gruppo Articolo 29)", "2036805"),
    ("10503", "Esonero informativa", "10533"),
    ("10187303", "FAQ", ""),
    ("10502", "Giurisprudenza", ""),
    ("10509", "Iniziative ed eventi", ""),
    ("2010732", "Interventi saggi contributi", "9271481"),
    ("9150853", "Libri su privacy e giornalismo", "2017504"),
    ("10516", "Linee guida", "10533"),
    ("10518", "Massimario", "9271481"),
    ("10521", "Modulistica", "2036805"),
    ("10523", "News", "2040802"),
    ("10524", "Newsletter", "2040802"),
    ("2034595", "Normativa", ""),
    ("2008296", "Normativa comunitaria e internazionale", "2034595"),
    ("10525", "Normativa italiana", "2034595"),
    ("7447479", "Note istituzionali", "2036805"),
    ("10526", "Ordinanza ingiunzione o revoca", "10533"),
    ("10527", "Parere del Garante", "10533"),
    ("10528", "Particolari accertamenti", "10533"),
    ("10118752", "podcast", ""),
    ("10529", "Prescrizioni del Garante", "10533"),
    ("10530", "Prescrizioni e divieto del Garante", "10533"),
    ("9094461", "Protocolli e convenzioni", "2036805"),
    ("10533", "Provvedimenti", ""),
    ("10532", "Provvedimenti a carattere generale", "10533"),
    ("2010735", "Provvedimenti ex art. 110 del Codice", "10533"),
    ("9271481", "Pubblicazioni", ""),
    ("10535", "Quesiti di soggetti pubblici e privati", "10533"),
    ("2086918", "Rassegna stampa", "2040802"),
    ("2038802", "Regolamento del Garante", "2034595"),
    ("9615872", "Regole deontologiche", ""),
    ("10536", "Relazione annuale", "2036805"),
    ("10515", "Saggi", "9271481"),
    ("2005731", "Scheda di documentazione", "9271481"),
    ("10538", "Scheda informativa", "2036805"),
    ("10540", "Segnalazione al Parlamento e al Governo e note istituzionali", ""),
    ("2040802", "Stampa e comunicazione", ""),
    ("2040803", "Trasparenza", ""),
    ("10522", "Vademecum e campagne informative", "2040802"),
    ("10546", "Verifica preliminare", "10533"),
)
#: the family a search covers when no kind is asked: the measures, opinions and guidelines
PROVVEDIMENTI = "10533"
#: the kinds a search may ask for: the family, each of its kinds, and the other soft law the
#: portal files outside it. Press, news and the site's own pages are not offered.
_OFFERED_ROOTS = (PROVVEDIMENTI, "9615872", "9119875", "10187303", "10506")
_BY_ID = {node_id: (name, parent) for node_id, name, parent in TIPOLOGIE}


def _descendants(node_id: str) -> list[str]:
    out = [node_id]
    for child, _name, parent in TIPOLOGIE:
        if parent == node_id:
            out.extend(_descendants(child))
    return out


def kinds() -> list[dict[str, str]]:
    """The kinds a search may ask for, the family first then its kinds by name, then the others."""
    out = [{"id": PROVVEDIMENTI, "nome": "Provvedimenti (tutti i tipi)"}]
    out += sorted(({"id": node_id, "nome": name, "sotto": PROVVEDIMENTI}
                   for node_id, name, parent in TIPOLOGIE if parent == PROVVEDIMENTI),
                  key=lambda kind: kind["nome"])
    out += [{"id": node_id, "nome": _BY_ID[node_id][0]} for node_id in _OFFERED_ROOTS[1:]]
    return out


OFFERED = frozenset(kind["id"] for kind in kinds())


def kind_ids(kind: str | None) -> list[str]:
    """The nodes sent to the portal for a kind: the node and its descendants (a parent alone gives
    only the cards filed under the parent itself)."""
    return _descendants(kind or PROVVEDIMENTI)


class SourceChanged(ValueError):
    """The page is not what the reader knows: never read as «nothing found»."""


class PageEmptied(SourceChanged):
    """The portal's own page of a document, without the document's text."""


class NotThePortal(SourceChanged):
    """A 200 from something in front of the portal (a check for a robot, a notice of maintenance): the portal
    has not answered, and nothing is said of what was asked."""


#: the frame the portal draws a document in, and the software every page of the portal is made with: both on
#: every page of a document saved on 28 December 2026, neither on the check for a robot
DOCUMENT_FRAME = "p_p_id_GDocwebDisplay_"
_PORTAL = "liferay"


def _not_known(page: str, what: str) -> SourceChanged:
    kind = SourceChanged if _PORTAL in page.lower() else NotThePortal
    return kind(f"garante: {what} non è riconoscibile")


@dataclass(frozen=True)
class Card:
    """One document the search lists."""
    docweb: int
    titolo: str
    data: str | None            # ISO, the portal's date field
    tipologia: str | None
    argomenti: tuple[str, ...] = ()
    estratto: str | None = None

    def to_dict(self) -> dict:
        out: dict = {"docweb": self.docweb, "titolo": self.titolo}
        for name in ("data", "tipologia", "estratto"):
            if getattr(self, name):
                out[name] = getattr(self, name)
        if self.argomenti:
            out["argomenti"] = list(self.argomenti)
        return out


@dataclass(frozen=True)
class SearchPage:
    totale: int
    risultati: list[Card] = field(default_factory=list)


_WS = re.compile(r"\s+")
_ID_SUFFIX = re.compile(r"\s*\[\d+\]\s*$")
_CARD_DATE = re.compile(r"(\d{2})/(\d{2})/(\d{4})")
_TOTAL = re.compile(r"(\d[\d.]*)\s+risultat[oi]\s+di\s+ricerca", re.IGNORECASE)
_NONE = re.compile(r"Nessun\s+risultato\s+trovato", re.IGNORECASE)
_ELLIPSIS = re.compile(r"\[\s*(?:…|\.{3})\s*\]")
_UNAVAILABLE = "Il contenuto o il file richiesto non è disponibile"
#: the register line, a block of its own («Registro dei provvedimenti n. 112 del 30 marzo 2023»)
# and nothing more: a paragraph of prose that opens by quoting another measure's line is not one.
# After «del» come a day and no more than a few words (the source's own typing mistakes included).
_REGISTER = re.compile(r"Registro\s+dei\s+provvedimenti\s*n\.?\s*(\d{1,5})\s+del([^\n]{0,40})", re.IGNORECASE)
_REGISTER_ALONE = re.compile(r"Registro\s+dei\s+provvedimenti", re.IGNORECASE)
_NUMBER_LINE = re.compile(r"n\.?\s*(\d{1,5})\s+del([^\n]{0,40})", re.IGNORECASE)
#: the line of the other register, the deliberations' («Registro delle deliberazioni», then «n. 13 del …»
#: or «Del. n. 13 del …»), in one paragraph or two, and nothing after the day. Only the day is read:
#: see `_deliberation_day`.
_DELIBERATION = re.compile(
    r"Registro\s+delle\s+deliberazioni[\s:]*(?:del(?:ib(?:erazione)?)?\.?\s*)?n[.°]?\s*\d{1,5}\s+del(?:l['’])?([^\n]{0,40})",
    re.IGNORECASE)
_DELIBERATION_ALONE = re.compile(r"Registro\s+delle\s+deliberazioni", re.IGNORECASE)


def search_params(text: str, kinds_ids: list[str], dal: str | None, al: str | None, pagina: int) -> dict[str, str]:
    """The portal's search form as a query. Its date fields are `<input type="date">`: only
    AAAA-MM-GG is read, and anything else answers «nothing found»."""
    prefix = f"_{_PORTLET}_"
    return {
        "p_p_id": _PORTLET, "p_p_lifecycle": "0", "p_p_state": "normal", "p_p_mode": "view",
        f"{prefix}mvcRenderCommandName": "/renderSearch",
        f"{prefix}text": text,
        f"{prefix}dataInizio": dal or "",
        f"{prefix}dataFine": al or "",
        f"{prefix}idsTipologia": ",".join(kinds_ids),
        f"{prefix}idsArgomenti": "",
        f"{prefix}ordinamentoPer": "DESC",
        f"{prefix}ordinamentoTipo": "data",
        f"{prefix}cur": str(pagina),
    }


def _clean(text: str) -> str:
    return _WS.sub(" ", text).strip()


def read_results(page: str) -> SearchPage:
    """The cards of a results page and the total the portal states. A page with neither a total
    nor the portal's «nothing found» is not a results page."""
    soup = BeautifulSoup(page, "lxml")
    for tag in soup(["script", "style"]):
        tag.decompose()
    words = soup.get_text(" ", strip=True)
    total = _TOTAL.search(words)
    if total is None:
        if _NONE.search(words):
            return SearchPage(0)
        raise _not_known(page, "la pagina dei risultati")
    cards: list[Card] = []
    for box in soup.find_all("div", class_="card-risultato"):
        link = box.find("a", class_="titolo-risultato")
        number = re.search(r"/docweb/(\d{1,8})(?:\D|$)", link.get("href", "")) if link else None
        if not number:
            continue
        day_box = box.find("div", class_="data-risultato")
        day = _CARD_DATE.search(day_box.get_text(" ", strip=True)) if day_box else None
        data = None
        if day:
            try:
                data = date(int(day.group(3)), int(day.group(2)), int(day.group(1))).isoformat()
            except ValueError:
                data = None
        abstract = box.find("p", class_="estratto-risultato")
        estratto = _clean(_ELLIPSIS.sub(" ", abstract.get_text(" ", strip=True))) if abstract else ""
        tipologia, argomenti = None, []
        for label in box.find_all("p", class_="ricercaArgomentiPar"):
            column = label.parent.find_next_sibling("div") if label.parent else None
            badges = [_clean(a.get_text(" ", strip=True)) for a in column.find_all("a")] if column else []
            badges = [badge for badge in badges if badge]
            name = label.get_text(" ", strip=True)
            if "Tipologia" in name:
                tipologia = badges[0] if badges else None
            elif "Argoment" in name:
                argomenti = badges
        cards.append(Card(
            docweb=int(number.group(1)),
            titolo=_clean(_ID_SUFFIX.sub("", _clean(link.get_text(" ", strip=True)))),
            data=data, tipologia=tipologia, argomenti=tuple(argomenti), estratto=estratto or None))
    return SearchPage(int(total.group(1).replace(".", "")), cards)


def _line_day(tail: str) -> str | None:
    found = _DATE.search(tail)
    return _day(found) if found else None


def _register(parts: list[str]) -> tuple[int, str, str] | None:
    """Where the measure begins: the index of its register line's block, the number it says and
    the words after «del», where its day is."""
    for index, block in enumerate(parts):
        whole = _REGISTER.fullmatch(block)
        if whole:
            return index, whole.group(1), whole.group(2)
        # «Registro dei provvedimenti» and «n. 112 del …» as two paragraphs
        if _REGISTER_ALONE.fullmatch(block) and index + 1 < len(parts):
            following = _NUMBER_LINE.fullmatch(parts[index + 1])
            if following:
                return index, following.group(1), following.group(2)
    return None


def _deliberation(parts: list[str]) -> tuple[int, str | None] | None:
    """Where a deliberation begins, the index of its register line's block, and the day the line
    states. Its number is not read: taken for one of the register of the measures, it could name
    another measure. After «del» the day must stand alone: words after it make the paragraph prose
    that quotes the line."""
    for index, block in enumerate(parts):
        if _DELIBERATION_ALONE.fullmatch(block) and index + 1 < len(parts):
            block = f"{block}\n{parts[index + 1]}"
        line = _DELIBERATION.fullmatch(block)
        if line:
            day = _DATE.fullmatch(_clean(line.group(1)).rstrip(" ."))
            return index, _day(day) if day else None
    return None


#: how far below the page's own «[doc. web n. N]» its register line or its title may stand: the portal's links come
#: between. Counted from there, not from the top: the links above it grow
_OPENS_WITHIN = 40
#: the same for the Garante's heading alone, when no title is found
_HEADING_WITHIN = 15
#: how far below the title the act still opens at its own line or heading; with more between, that is an index or the
#: document's own words before an act it reproduces, and they stay in
_AFTER_TITLE = 2
#: the act's heading is in capitals; «Il Garante per la protezione dei dati personali» is a signature, or prose.
#: Frozen with the text it opens: `parts.py` has a reading of its own, which may change
_ACT_HEADING = re.compile(r"(?:IL\s+)?GARANTE\s+PER\s+LA\s+PROTEZIONE\s+DEI\s+DATI\s+PERSONALI")


def _title_block(parts: list[str], titolo: str | None, start: int, end: int) -> int | None:
    """The first block between two that opens with the page's title: a later one may be an annex's. The portal cuts a
    long one («… del pubblico minister...»)."""
    wanted = re.sub(r"\s*(?:\.{3}|…)$", "", titolo).casefold() if titolo else ""
    if len(wanted) < 10:
        return None
    return next((index for index in range(start, min(end, len(parts), start + _OPENS_WITHIN))
                 if _clean(parts[index]).casefold().startswith(wanted)), None)


def _title_line_day(block: str) -> str | None:
    """The day the title ends with in the page, where the portal cut it off: «… informazione giuridica - 2
    dicembre 2010», a line of its own under it left aside."""
    tail = re.search(r"\s[-–—]\s*([^\n]{8,20})$", block.split("\n(")[0].strip())
    day = _DATE.fullmatch(_clean(tail.group(1)).rstrip(" .")) if tail else None
    return _day(day) if day else None


def _opening(parts: list[str], docweb: int, titolo: str | None) -> tuple[int, str, int | None]:
    """Where the text begins, by what, and the title's block. Frozen (root rule 23).

    In doubt it begins earlier: a link of the portal's too many can be borne, an act cut short cannot. So a place that
    would leave the document's own words out is not taken: a title below the act, a line or a heading far from the
    title, a number at the foot of the page."""
    def heading_from(start: int) -> int | None:
        return next((index for index in range(start, len(parts)) if _ACT_HEADING.fullmatch(parts[index])), None)

    own = re.compile(rf"\[\s*doc\.?\s*web\s*n\.?\s*{docweb}\s*\]", re.IGNORECASE)
    number = next((index for index, block in enumerate(parts) if own.search(block) and len(block) < 200), None)
    first = heading_from(0)
    top = number + 1 if number is not None and (first is None or number < first) else 0
    heading = heading_from(top)
    lines = [found[0] + top for found in (_register(parts[top:]), _deliberation(parts[top:])) if found is not None]
    line = min(lines, default=None)
    act = min((index for index in (line, heading) if index is not None), default=None)
    titled = _title_block(parts, titolo, top, len(parts) if act is None else act)
    if act is not None and (act - titled <= _AFTER_TITLE if titled is not None
                            else act < top + (_OPENS_WITHIN if act == line else _HEADING_WITHIN)):
        return act, "registro" if act == line else "intestazione", titled
    return (titled, "titolo", titled) if titled is not None else (0, "documento", None)


def read_document(page: str, docweb: int, today: date | None = None) -> Measure | None:
    """The document of a print page; None when the portal says it has none to show."""
    today = today or date.today()
    soup = BeautifulSoup(page, "lxml")
    element = soup.find(id="interna-webcontent")
    if element is None:
        if _UNAVAILABLE in soup.get_text(" ", strip=True):
            return None
        if soup.find(id=DOCUMENT_FRAME) is not None:
            raise PageEmptied("garante: la pagina del documento è senza testo")
        raise _not_known(page, "la pagina del documento")
    parts = blocks(element)
    if not parts:
        return None
    heading = soup.find("h2", class_="interna-titolo")
    titolo = _clean(_ID_SUFFIX.sub("", _clean(heading.get_text(" ", strip=True)))) if heading else None
    title_day = _line_day(titolo) if titolo else None
    measure = Measure(
        autorita=GARANTE, testo=join(parts), titolo=titolo or None, docweb=docweb, data=title_day,
        fonte={"nome": NOMI[GARANTE], "url": PAGE_URL.format(docweb=docweb)})

    index, measure.inizio, titled = _opening(parts, docweb, titolo)
    measure.intestazione = join(parts[:index]) or None
    measure.testo = join(parts[index:])
    measure.parti = text_parts(parts[index:])
    register = _register(parts)
    if register is None:
        # no register number: identified by its web document and the day it bears (G-752), the title's
        # first: a document that has one keeps the identity it was saved with
        deliberation = _deliberation(parts)
        day = title_day or (deliberation[1] if deliberation else None)
        if day is None and titled is not None and titolo.endswith(("...", "…")):
            day = _title_line_day(parts[titled])
        if day is not None and "1997-01-01" <= day <= today.isoformat():
            measure.identita = Identity(GARANTE, None, day, docweb=docweb)
            measure.data = day
        return measure
    _, raw_number, tail = register
    numero = str(int(raw_number))
    # `_DATE` knows ASCII spaces only. The tolerant reading comes last: before the title's day it
    # would change the key of measures already saved. It touches a copy, never the text (rule 23).
    day = _line_day(tail) or title_day or _line_day(_clean(tail))
    if day is not None and NUMERO_REGISTRO.fullmatch(numero) and "1997-01-01" <= day <= today.isoformat():
        measure.identita = Identity(GARANTE, numero, day)
        measure.data = day
    return measure


class GaranteReader:
    def __init__(self, gate: SiteGate | None = None) -> None:
        self.gate = gate or SiteGate("garante_privacy", INTERVAL)

    async def _page(self, url: str, params: dict[str, str] | None = None) -> str | None:
        """The page at an address; None for a file where a page was expected."""
        try:
            return await self.gate.get(url, params)
        except UnicodeDecodeError as exc:
            body = bytes(exc.object).lower()
            if b"<html" in body[:2000] and _PORTAL.encode() not in body:
                raise NotThePortal("garante: una pagina che non è del portale") from None  # the error holds the page
            return None

    async def document(self, docweb: int) -> Measure | None:
        try:
            page = await self._page(PRINT_URL.format(docweb=int(docweb)))
        except DocumentNotFoundError:
            return None  # no such page
        return read_document(page, int(docweb)) if page is not None else None

    async def search(self, text: str, kind: str | None, dal: str | None, al: str | None,
                     pagina: int = 1, every_kind: bool = False) -> SearchPage:
        ids = [] if every_kind else kind_ids(kind)
        page = await self._page(SEARCH_URL, search_params(text, ids, dal, al, pagina))
        if page is None:
            raise SourceChanged("garante: un file al posto dei risultati")
        return read_results(page)

    async def candidates(self, numero: str, dal: str, al: str) -> SearchPage:
        """The documents whose text holds that register number's line, dated between two days: the
        measure, when the portal has it. The phrase is the portal's own search syntax."""
        phrase = f'"Registro dei provvedimenti n. {int(numero)} del"'
        return await self.search(phrase, None, dal, al, every_kind=True)
