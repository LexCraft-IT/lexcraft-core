import { describe, expect, it } from 'vitest';
import { origineOf } from '../src/lingo/tracciaOrigine';

// Where a trace comes from, derived from `fonteTraccia`: pure, no database.
describe('origineOf', () => {
  it('names the Ministry and the session, and marks the sessions before 2023 as to be brought up to date', () => {
    expect(origineOf('sessione_2005')).toEqual({ etichetta: 'Ministero della giustizia, sessione 2005', sessione: 2005, daAttualizzare: true });
    expect(origineOf('sessione_2022').daAttualizzare).toBe(true);
    expect(origineOf('sessione_2023').daAttualizzare).toBe(false);
    expect(origineOf('sessione_2025')).toEqual({ etichetta: 'Ministero della giustizia, sessione 2025', sessione: 2025, daAttualizzare: false });
  });

  it('labels a trace that is not of a session, with no session and nothing to bring up to date', () => {
    expect(origineOf('scuola_forense')).toEqual({ etichetta: 'Scuola forense', sessione: null, daAttualizzare: false });
    expect(origineOf('creata_validata')).toEqual({ etichetta: 'Traccia originale di LexCraft', sessione: null, daAttualizzare: false });
  });

  it('still gives a label to a value the import would refuse', () => {
    expect(origineOf('altro')).toEqual({ etichetta: 'Origine non indicata', sessione: null, daAttualizzare: false });
    expect(origineOf('sessione_20x5').sessione).toBeNull();
  });
});
