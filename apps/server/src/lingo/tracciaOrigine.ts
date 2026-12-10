/**
 * Where a trace of the bank comes from, derived from `LingoTraccia.fonteTraccia` with no column of its own
 * (spec 2026-12-03-learn-exam-traces-design, part 1a). `fonteTraccia` is `sessione_<year>`, `scuola_forense` or
 * `creata_validata` (`schemas/lingo/traccia.ts`); any other value, which the import refuses, still gets a label.
 */
export interface TracciaOrigine {
  etichetta: string;
  /** The exam session's year, null when the trace is not one of a session. */
  sessione: number | null;
  /** True for a session before `FIRST_CURRENT_SESSION`: the law the trace is about may have changed since. */
  daAttualizzare: boolean;
}

/** Sessions from this year on are corrected as they stand; earlier ones say which rules changed (spec, «The guide»). */
export const FIRST_CURRENT_SESSION = 2023;

const SESSION = /^sessione_(\d{4})$/;

export function origineOf(fonteTraccia: string): TracciaOrigine {
  const session = SESSION.exec(fonteTraccia);
  if (session) {
    const sessione = Number(session[1]);
    return { etichetta: `Ministero della giustizia, sessione ${sessione}`, sessione, daAttualizzare: sessione < FIRST_CURRENT_SESSION };
  }
  if (fonteTraccia === 'scuola_forense') return { etichetta: 'Scuola forense', sessione: null, daAttualizzare: false };
  if (fonteTraccia === 'creata_validata') return { etichetta: 'Traccia originale di LexCraft', sessione: null, daAttualizzare: false };
  return { etichetta: 'Origine non indicata', sessione: null, daAttualizzare: false };
}
