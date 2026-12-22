import { describe, expect, it } from 'vitest';
import { LingoTestoFonte } from '../src/lib/db';
import { AVVISO_TERZI, SESSIONI_SENZA_SCRITTO, origineOf } from '../src/lingo/tracciaOrigine';

// Where a trace comes from, derived from `fonteTraccia` and from who published its text: pure, no database.
describe('origineOf', () => {
  it('names the Ministry and the session, and marks the sessions before 2023 as to be brought up to date', () => {
    expect(origineOf('sessione_2005')).toEqual({ etichetta: 'Ministero della giustizia, sessione 2005', sessione: 2005, daAttualizzare: true, raccolta: null, avviso: null });
    expect(origineOf('sessione_2022').daAttualizzare).toBe(true);
    expect(origineOf('sessione_2023').daAttualizzare).toBe(false);
    expect(origineOf('sessione_2025')).toEqual({ etichetta: 'Ministero della giustizia, sessione 2025', sessione: 2025, daAttualizzare: false, raccolta: null, avviso: null });
  });

  it('labels a trace that is not of a session, with no session and nothing to bring up to date', () => {
    expect(origineOf('scuola_forense')).toEqual({ etichetta: 'Scuola forense', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
    expect(origineOf('creata_validata')).toEqual({ etichetta: 'Traccia originale di LexCraft', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
  });

  it('still gives a label to a value the import would refuse', () => {
    expect(origineOf('altro')).toEqual({ etichetta: 'Origine non indicata', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
    expect(origineOf('sessione_20x5').sessione).toBeNull();
  });

  it('says a text from a third-party collection is not checked against the official one, and names the collection', () => {
    const terzi = { testoFonte: LingoTestoFonte.TERZI, raccoltaNome: '[PROVA] Raccolta', raccoltaUrl: 'https://example.test/raccolta' };
    expect(origineOf('sessione_2015', terzi)).toEqual({
      etichetta: 'Esame di avvocato, sessione 2015',
      sessione: 2015,
      daAttualizzare: true,
      raccolta: { nome: '[PROVA] Raccolta', url: 'https://example.test/raccolta' },
      avviso: AVVISO_TERZI,
    });
    expect(AVVISO_TERZI).toBe('Testo da una raccolta di terzi, non verificato sul testo ufficiale');
    expect(origineOf('sessione_2026', terzi)).toMatchObject({ daAttualizzare: false, avviso: AVVISO_TERZI });
  });

  it('names the Ministry and its collection, with no warning, for an official text', () => {
    const ufficiale = { testoFonte: LingoTestoFonte.MINISTERO_GIUSTIZIA, raccoltaNome: null, raccoltaUrl: 'https://example.test/ministero' };
    expect(origineOf('sessione_2005', ufficiale)).toMatchObject({
      etichetta: 'Ministero della giustizia, sessione 2005',
      raccolta: { nome: null, url: 'https://example.test/ministero' },
      avviso: null,
    });
  });

  it('lists the sessions held with no written test, newest first', () => {
    expect(SESSIONI_SENZA_SCRITTO).toEqual([2022, 2021, 2020].map((sessione) => ({ sessione, nota: 'Nessuna prova scritta (orale rafforzato)' })));
  });
});
