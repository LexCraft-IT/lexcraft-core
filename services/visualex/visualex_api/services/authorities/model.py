"""A measure of an independent authority as VisuaLex reads it (design 2026-12-12 §2-§3).

A *reference* is what a citation says and may lack the day; an *identity* is what VisuaLex
resolved at the source and is unique: the authority, the kind where the authority numbers each
kind apart, the date and the number. The identity and its key are shared by the page's address,
the dossier item and the remote MCP server: their fields must not drift
(`conventions/sources/golden.json`, `measures`).

A document the authority publishes without a number is identified by what opens it, with the day
it bears (the owner, G-752 and G-753, 12 December 2026): a Garante document by its web document
number («Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]»), a CONSOB document by its
page of the Bollettino («Avviso Consob del 9 maggio 2025»). One with no day it bears (an FAQ) has
no identity: it is read, never stored.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any

GARANTE, CONSOB = "garante_privacy", "consob"
AUTORITA: tuple[str, ...] = (GARANTE, CONSOB)
#: the kinds CONSOB numbers apart; the Garante has one register for every kind
TIPI_CONSOB: tuple[str, ...] = ("delibera", "comunicazione", "richiamo_attenzione")
#: what a CONSOB document with no number is, read from the start of its title (a closed list: the
#: label is written from it, never from the title)
GENERI_CONSOB: tuple[str, ...] = ("avviso", "orientamenti", "comunicazione_congiunta", "documento")
#: the Garante began in 1997, CONSOB in 1974
FIRST_YEAR: dict[str, int] = {GARANTE: 1997, CONSOB: 1974}
NOMI: dict[str, str] = {
    GARANTE: "Garante per la protezione dei dati personali",
    CONSOB: "Commissione nazionale per le società e la borsa (Consob)",
}

#: a register number of the Garante, a delibera's number: digits, no leading zero
NUMERO_REGISTRO = re.compile(r"[1-9]\d{0,3}", re.ASCII)
NUMERO_DELIBERA = re.compile(r"[1-9]\d{0,5}", re.ASCII)
#: a communication's or a warning's number, as the source writes it in upper case («13/25»,
#: «0117520», «DEM/6064293»). No «:», which parts the key, and no «_», which writes the «/» in a
#: page's address.
NUMERO_PROTOCOLLO = re.compile(r"[A-Z0-9]{1,12}(?:/[A-Z0-9]{1,12}){0,4}", re.ASCII)
MAX_DOCWEB = 99_999_999
#: a page of the Bollettino, as a search result names it after «/web/area-pubblica/-/»: lower
#: case, digits, «-», «.», and «/» between segments. Never an address: no scheme, no host, no
#: query, no segment made of dots.
_SLUG = re.compile(r"[a-z0-9][a-z0-9.\-]{0,119}(?:/[a-z0-9.\-]{1,120}){0,3}", re.ASCII)
MAX_SLUG = 200
_ISO_DATE = re.compile(r"(\d{4})-(\d{2})-(\d{2})", re.ASCII)


def number_pattern(autorita: str, tipo: str | None) -> re.Pattern[str]:
    if autorita == GARANTE:
        return NUMERO_REGISTRO
    return NUMERO_DELIBERA if tipo == "delibera" else NUMERO_PROTOCOLLO


def is_slug(value: object) -> bool:
    """A page of the Bollettino a request may name."""
    if not isinstance(value, str) or len(value) > MAX_SLUG or not _SLUG.fullmatch(value):
        return False
    return all(set(segment) != {"."} for segment in value.split("/"))


def iso_date(value: object, first_year: int, today: date) -> str | None:
    """`value` as a real day `AAAA-MM-GG` between the authority's first year and today."""
    if not isinstance(value, str):
        return None
    match = _ISO_DATE.fullmatch(value)
    if not match:
        return None
    try:
        day = date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError:
        return None
    return value if date(first_year, 1, 1) <= day <= today else None


@dataclass(frozen=True)
class Identity:
    """A numbered measure: the authority, CONSOB's kind, the date and the number. A document with
    no number: the Garante's web document number, or CONSOB's page with what it is (`genere`), and
    the day it bears; its key holds what opens it alone, the day being an attribute of it."""
    autorita: str
    numero: str | None
    data: str                  # ISO, the source's
    tipo: str | None = None    # set for a numbered CONSOB measure, never for the Garante
    docweb: int | None = None  # a Garante document with no register number
    pagina: str | None = None  # a CONSOB document with no number
    genere: str | None = None  # what that CONSOB document is (GENERI_CONSOB)

    def key(self) -> str:
        if self.numero is None and self.docweb is not None:
            return f"{self.autorita}:docweb:{self.docweb}"
        if self.numero is None and self.pagina is not None:
            return f"{self.autorita}:pagina:{self.pagina}"
        return ":".join(part for part in (self.autorita, self.tipo, self.data, self.numero) if part)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"autorita": self.autorita}
        if self.numero is None:
            if self.docweb is not None:
                out["docweb"] = self.docweb
            if self.pagina is not None:
                out.update(pagina=self.pagina, genere=self.genere)
            out["data"] = self.data
            return out
        if self.tipo:
            out["tipo"] = self.tipo
        out.update(numero=self.numero, data=self.data)
        return out

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Identity:
        numero = data.get("numero")
        return cls(data["autorita"], str(numero) if numero is not None else None, data["data"], data.get("tipo"),
                   data.get("docweb"), data.get("pagina"), data.get("genere"))


@dataclass(frozen=True)
class Reference:
    """What a request asks for: a numbered measure (the day or the year narrow it), or a document
    by what opens it. A web document number beside a Garante number is the page to read first."""
    autorita: str
    numero: str | None = None
    data: str | None = None
    anno: int | None = None
    tipo: str | None = None
    docweb: int | None = None
    pagina: str | None = None

    @property
    def numbered(self) -> bool:
        return self.numero is not None

    def year(self) -> int | None:
        return int(self.data[:4]) if self.data else self.anno


@dataclass
class Measure:
    """A document read at its source. `testo` is the measure's text (root rule 23: the only field
    a mark is anchored to); `intestazione` the page's lines above it, which the portal changes."""
    autorita: str
    testo: str
    fonte: dict[str, str] = field(default_factory=dict)
    identita: Identity | None = None
    intestazione: str | None = None
    titolo: str | None = None
    data: str | None = None                 # ISO; set even when there is no identity
    tipologia: str | None = None            # the Garante's kind, as its portal names it
    docweb: int | None = None               # the Garante's web document number
    pagina: str | None = None               # the Bollettino's page
    data_pubblicazione: str | None = None   # CONSOB
    letto_il: str | None = None             # when the source was read (ISO, UTC): a copy keeps it
    inizio: str | None = None               # what the Garante's text begins at: registro, intestazione, titolo, documento
    parti: list[dict[str, Any]] = field(default_factory=list)  # ranges of the text (parts.py), beside it

    _ATTRIBUTES = ("titolo", "data", "tipologia", "docweb", "pagina", "data_pubblicazione")

    def attributes(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self._ATTRIBUTES if getattr(self, name)}

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "autorita": self.autorita,
            "identita": self.identita.to_dict() if self.identita else None,
            "attributi": self.attributes(),
            "testo": {"testo": self.testo},
            "fonte": dict(self.fonte),
        }
        if self.intestazione:
            out["intestazione"] = self.intestazione
        if self.letto_il:
            out["letto_il"] = self.letto_il
        if self.inizio:
            out["inizio"] = self.inizio
        if self.parti:
            out["parti"] = [dict(part) for part in self.parti]
        return out

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Measure:
        attrs = data.get("attributi", {})
        ident = data.get("identita")
        return cls(
            autorita=data["autorita"],
            testo=data.get("testo", {}).get("testo", ""),
            fonte=dict(data.get("fonte", {})),
            identita=Identity.from_dict(ident) if ident else None,
            intestazione=data.get("intestazione"),
            letto_il=data.get("letto_il"),
            inizio=data.get("inizio"),
            parti=list(data.get("parti", [])),
            **{name: attrs.get(name) for name in cls._ATTRIBUTES},
        )


class InvalidReference(ValueError):
    def __init__(self, errors: dict[str, str]):
        super().__init__("; ".join(f"{k}: {v}" for k, v in errors.items()))
        self.errors = errors


def _whole(value: object, highest: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 1 <= value <= highest else None


def parse_reference(body: object, today: date | None = None) -> Reference:
    """The reference in a request body, or InvalidReference naming every bad field."""
    if not isinstance(body, dict):
        raise InvalidReference({"body": "atteso un oggetto JSON"})
    today = today or date.today()
    autorita = body.get("autorita")
    if autorita not in AUTORITA:
        raise InvalidReference({"autorita": "attesa un'autorità tra " + ", ".join(AUTORITA)})
    known = {"autorita", "numero", "data", "anno", "tipo", "docweb", "pagina"}
    # an unknown key is refused without repeating its name, which is the caller's own words
    errors: dict[str, str] = {"body": "campi non previsti"} if set(body) - known else {}
    first = FIRST_YEAR[autorita]
    numero, tipo = body.get("numero"), body.get("tipo")
    docweb, pagina = body.get("docweb"), body.get("pagina")

    if autorita == GARANTE:
        if tipo is not None:
            errors["tipo"] = "il Garante ha un solo registro: nessun tipo"
        if pagina is not None:
            errors["pagina"] = "la pagina vale solo per la Consob"
        if docweb is not None and _whole(docweb, MAX_DOCWEB) is None:
            errors["docweb"] = f"atteso un numero da 1 a {MAX_DOCWEB}"
        if numero is None and docweb is None:
            errors["numero"] = "serve il numero di registro, o il numero del documento web"
    else:
        if docweb is not None:
            errors["docweb"] = "il documento web vale solo per il Garante"
        if pagina is not None and not is_slug(pagina):
            errors["pagina"] = "pagina del Bollettino non valida"
        if numero is None and pagina is None:
            errors["numero"] = "servono il tipo e il numero, o la pagina del Bollettino"
        if numero is not None and pagina is not None:
            errors["pagina"] = "il numero o la pagina, non entrambi"
        if numero is not None and tipo not in TIPI_CONSOB:
            errors["tipo"] = "atteso un tipo tra " + ", ".join(TIPI_CONSOB)
        if numero is None and tipo is not None:
            errors["tipo"] = "il tipo va con il numero"

    data, anno = body.get("data"), body.get("anno")
    if numero is not None:
        if not isinstance(numero, str) or not number_pattern(autorita, tipo).fullmatch(numero):
            errors["numero"] = "numero non valido"
        if data is not None and iso_date(data, first, today) is None:
            errors["data"] = f"attesa una data AAAA-MM-GG dal {first} a oggi"
        if anno is not None and (isinstance(anno, bool) or not isinstance(anno, int)
                                 or not first <= anno <= today.year):
            errors["anno"] = f"atteso un anno dal {first} al {today.year}"
        if data is not None and anno is not None and "data" not in errors and "anno" not in errors \
                and int(data[:4]) != anno:
            errors["anno"] = "l'anno non è quello della data"
        if autorita == GARANTE and data is None and anno is None:
            errors["data"] = "per il Garante servono la data o l'anno"
    else:
        for name in ("data", "anno"):
            if body.get(name) is not None:
                errors[name] = "vale solo con il numero"
    if errors:
        raise InvalidReference(errors)
    return Reference(autorita, numero=numero, data=data if numero is not None else None,
                     anno=anno if numero is not None and data is None else None,
                     tipo=tipo if autorita == CONSOB else None, docweb=docweb, pagina=pagina)
