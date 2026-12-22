/**
 * Where a trace of the bank comes from: the session from `LingoTraccia.fonteTraccia` (spec
 * 2026-12-03-learn-exam-traces-design, part 1a), who published the text from `testoFonte`, `raccoltaNome` and
 * `raccoltaUrl` (T210). `fonteTraccia` is `sessione_<year>`, `scuola_forense` or `creata_validata`
 * (`schemas/lingo/traccia.ts`); any other value, which the import refuses, still gets a label.
 */
import { LingoTestoFonte } from '../lib/db';

export interface TracciaOrigine {
  etichetta: string;
  /** The exam session's year, null when the trace is not one of a session. */
  sessione: number | null;
  /** True for a session before `FIRST_CURRENT_SESSION`: the law the trace is about may have changed since. */
  daAttualizzare: boolean;
  /** The collection the text was taken from, when the bank knows it. */
  raccolta: { nome: string | null; url: string } | null;
  /** What the reader must be told about the text, or null when there is nothing to tell. */
  avviso: string | null;
}

/** What a trace's text is: who published it and the collection it was taken from. */
export interface TracciaTesto {
  testoFonte: LingoTestoFonte;
  raccoltaNome: string | null;
  raccoltaUrl: string | null;
}

/** Sessions from this year on are corrected as they stand; earlier ones say which rules changed (spec, «The guide»). */
export const FIRST_CURRENT_SESSION = 2023;

/** The reader's warning on a text from a third-party collection (Alfred, T210, 19 Dec 2026). */
export const AVVISO_TERZI = 'Testo da una raccolta di terzi, non verificato sul testo ufficiale';

/**
 * Sessions with no written test, hence no trace: the 2020, 2021 and 2022 sessions were held with two oral tests
 * (the «orale rafforzato»). Shown with the list, so that the gap reads as the exam's, not the bank's.
 */
export const SESSIONI_SENZA_SCRITTO: ReadonlyArray<{ sessione: number; nota: string }> = [2022, 2021, 2020].map((sessione) => ({
  sessione,
  nota: 'Nessuna prova scritta (orale rafforzato)',
}));

const SESSION = /^sessione_(\d{4})$/;

const OFFICIAL: TracciaTesto = { testoFonte: LingoTestoFonte.MINISTERO_GIUSTIZIA, raccoltaNome: null, raccoltaUrl: null };

export function origineOf(fonteTraccia: string, testo: TracciaTesto = OFFICIAL): TracciaOrigine {
  const raccolta = testo.raccoltaUrl ? { nome: testo.raccoltaNome, url: testo.raccoltaUrl } : null;
  const terzi = testo.testoFonte === LingoTestoFonte.TERZI;
  const avviso = terzi ? AVVISO_TERZI : null;
  const session = SESSION.exec(fonteTraccia);
  if (session) {
    const sessione = Number(session[1]);
    // The Ministry is named only for a text it published.
    const etichetta = terzi ? `Esame di avvocato, sessione ${sessione}` : `Ministero della giustizia, sessione ${sessione}`;
    return { etichetta, sessione, daAttualizzare: sessione < FIRST_CURRENT_SESSION, raccolta, avviso };
  }
  const rest = { sessione: null, daAttualizzare: false, raccolta, avviso };
  if (fonteTraccia === 'scuola_forense') return { etichetta: 'Scuola forense', ...rest };
  if (fonteTraccia === 'creata_validata') return { etichetta: 'Traccia originale di LexCraft', ...rest };
  return { etichetta: 'Origine non indicata', ...rest };
}
