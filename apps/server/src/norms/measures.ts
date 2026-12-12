/**
 * A measure of an independent authority (the Garante privacy, CONSOB) as the server names it:
 * its identity, its key and its two labels (design
 * docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md §3). A measure is its
 * authority, its kind where the authority numbers each kind apart, its date and its number. A
 * document with no number is what opens it and the day it bears (the owner, G-752 and G-753): a
 * Garante document by its web document number, a CONSOB document by its page and what it is.
 *
 * The values and the wording are the convention's (`conventions/sources/golden.json`, `measures`),
 * which `tests/norms/measures.test.ts` asserts: the Python API holds the same identity
 * (`services/visualex/visualex_api/services/authorities/model.py`), the web the same labels.
 * Change the golden file and every copy together.
 */
import { citationDate } from './citation';

export const AUTHORITIES = ['garante_privacy', 'consob'] as const;
export type Authority = (typeof AUTHORITIES)[number];
/** The kinds CONSOB numbers apart; the Garante has one register for every kind. */
export const CONSOB_KINDS = ['delibera', 'comunicazione', 'richiamo_attenzione'] as const;
export type ConsobKind = (typeof CONSOB_KINDS)[number];
/** What a CONSOB document with no number is, read by the API from the start of its title. */
export const CONSOB_GENRES = ['avviso', 'orientamenti', 'comunicazione_congiunta', 'documento'] as const;
export type ConsobGenre = (typeof CONSOB_GENRES)[number];
const GENRE_WORDS: Record<ConsobGenre, string> = {
  avviso: 'avviso', orientamenti: 'orientamenti', comunicazione_congiunta: 'comunicazione congiunta', documento: 'documento',
};
export const isConsobGenre = (value: unknown): value is ConsobGenre => (CONSOB_GENRES as readonly unknown[]).includes(value);

/** The Garante began in 1997, CONSOB in 1974. */
export const FIRST_YEAR: Record<Authority, number> = { garante_privacy: 1997, consob: 1974 };
/** A register number of the Garante, a delibera's number: digits, no leading zero. */
export const REGISTER_NUMBER = /^[1-9]\d{0,3}$/;
export const DELIBERA_NUMBER = /^[1-9]\d{0,5}$/;
/** A communication's or a warning's number, as the source writes it in upper case («13/25»,
 *  «0117520», «DEM/6064293»): no «:», which parts the key, and no «_», which writes the «/» in a
 *  page's address. */
export const PROTOCOL_NUMBER = /^[A-Z0-9]{1,12}(?:\/[A-Z0-9]{1,12}){0,4}$/;
export const MAX_DOCWEB = 99_999_999;
/** A page of the Bollettino, as the API names it: never an address. */
export const BOLLETTINO_PAGE = /^[a-z0-9][a-z0-9.-]{0,119}(?:\/[a-z0-9.-]{1,120}){0,3}$/;

export const isAuthority = (value: unknown): value is Authority => (AUTHORITIES as readonly unknown[]).includes(value);
export const isConsobKind = (value: unknown): value is ConsobKind => (CONSOB_KINDS as readonly unknown[]).includes(value);

/** The pattern a number must hold to, for its authority and kind. */
export function numberPattern(autorita: Authority, tipo?: string | null): RegExp {
  if (autorita === 'garante_privacy') return REGISTER_NUMBER;
  return tipo === 'delibera' ? DELIBERA_NUMBER : PROTOCOL_NUMBER;
}

export interface CitableMeasure {
  autorita: string;
  tipo?: string | null;
  /** Absent for a document with no number. */
  numero?: string | null;
  /** A CONSOB document with no number: its page and what it is. */
  pagina?: string | null;
  genere?: string | null;
  /** ISO day, the source's. */
  data: string;
  /** The Garante's web document number, when the source gave it. */
  docweb?: number | null;
}

/** `garante_privacy:2023-03-30:112`, `consob:delibera:2025-07-02:23623`; a document with no number
 *  by what opens it, its day an attribute: `garante_privacy:docweb:1712680`, `consob:pagina:<page>`. */
export function measureKeyOf(measure: Pick<CitableMeasure, 'autorita' | 'tipo' | 'numero' | 'data' | 'docweb' | 'pagina'>): string {
  if (!measure.numero && typeof measure.docweb === 'number') return `${measure.autorita}:docweb:${measure.docweb}`;
  if (!measure.numero && measure.pagina) return `${measure.autorita}:pagina:${measure.pagina}`;
  return [measure.autorita, measure.tipo, measure.data, measure.numero].filter(Boolean).join(':');
}

const KIND_WORDS: Record<ConsobKind, string> = {
  delibera: 'delibera',
  comunicazione: 'comunicazione',
  richiamo_attenzione: 'richiamo di attenzione',
};

/** «Garante privacy, provv.» for every kind of the Garante's register; «Consob, delibera». */
function head(measure: CitableMeasure): string {
  if (measure.autorita === 'garante_privacy') return 'Garante privacy, provv.';
  return `Consob, ${isConsobKind(measure.tipo) ? KIND_WORDS[measure.tipo] : 'provv.'}`;
}

/** «Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]», «Consob, delibera 2
 *  luglio 2025, n. 23623». The bracket is written only when the web document number is known. */
export function citeMeasure(measure: CitableMeasure): string {
  const date = citationDate(measure.data);
  if (!measure.numero) {
    // G-752: «Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]»; a CONSOB document by what it is and its day
    if (measure.autorita === 'consob') return `Consob, ${isConsobGenre(measure.genere) ? GENRE_WORDS[measure.genere] : 'documento'}${date ? ` ${date}` : ''}`;
    return `Garante privacy, provv.${date ? ` ${date}` : ''}${typeof measure.docweb === 'number' ? ` [doc. web n. ${measure.docweb}]` : ''}`;
  }
  const docweb = measure.autorita === 'garante_privacy' && typeof measure.docweb === 'number'
    ? ` [doc. web n. ${measure.docweb}]` : '';
  return `${head(measure)}${date ? ` ${date}` : ''}, n. ${measure.numero}${docweb}`;
}

/** «Garante privacy, provv. n. 112/2023», «Consob, delibera n. 23623/2025», «Consob,
 *  comunicazione n. 13/25»: the year is added unless the number already ends with it. */
export function shortMeasure(measure: CitableMeasure): string {
  if (!measure.numero) {
    if (measure.autorita === 'garante_privacy' && typeof measure.docweb === 'number') return `Garante privacy, doc. web n. ${measure.docweb}`;
    return citeMeasure(measure);
  }
  const year = measure.data.slice(0, 4);
  const ending = /\/(\d{4}|\d{2})$/.exec(measure.numero)?.[1];
  const saysItsYear = measure.autorita === 'consob' && measure.tipo !== 'delibera'
    && ending !== undefined && (ending === year || ending === year.slice(2));
  return `${head(measure)} n. ${measure.numero}${saysItsYear ? '' : `/${year}`}`;
}
