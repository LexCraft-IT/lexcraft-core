import { describe, expect, it } from 'vitest';
import { citeDecision, citeStoredDecision, citeStoredItem, shortDecision } from '../../src/norms/decisionCitation';
import { eduApplicationLabel, eduApplicationPhrase, eduJudgmentDay, eduSectionLabel, isoDay } from '../../src/norms/eduCourt';
import { decisionItemContentSchema, parseDecisionItemContent, rebuildDecisionEntry } from '../../src/schemas/decisionItem';
import { decisionKeyOf } from '../../src/norms/resolveDecisions';
import { readDecisionKey } from '../../src/norms/decisionKey';

// The European Court of Human Rights (design 2026-12-12-ecthr-reader §3.1–§3.2): the first application's
// number and year, and the day of the judgment. The golden file's cases are asserted by sourcesGolden.test.ts
// and decisionKey.test.ts; these are the closed values around them.
const TORREGGIANI = { corte: 'corte_edu', numero: 43517, anno: 2009, data: '2013-01-08' };
const NOW = new Date('2026-12-12T12:00:00Z');

describe('the ECtHR, its closed values', () => {
  it('writes an application with the two digits of its year', () => {
    expect(eduApplicationLabel(43517, 2009)).toBe('43517/09');
    expect(eduApplicationLabel(7367, 1976)).toBe('7367/76');
    expect(eduApplicationLabel(1, 2000)).toBe('1/00');
    expect(eduApplicationPhrase(43517, 2009, ['43517/09', '46882/09'])).toBe('ric. n. 43517/09 e altri');
    expect(eduApplicationPhrase(43517, 2009, ['43517/09'])).toBe('ric. n. 43517/09');
    // what is not an application does not make a judgment a joined one
    expect(eduApplicationPhrase(43517, 2009, ['43517/09', 'e altri mille'])).toBe('ric. n. 43517/09');
  });

  it('reads a real day only, and a judgment\'s day between the application\'s year and today', () => {
    expect(isoDay('2013-01-08')).toBe('2013-01-08');
    for (const bad of ['2013-02-31', '2013-1-8', '08/01/2013', '', null, 20130108]) expect(isoDay(bad)).toBeNull();
    expect(eduJudgmentDay('2013-01-08', 2009, NOW)).toBe('2013-01-08');
    expect(eduJudgmentDay('2026-12-12', 2009, NOW)).toBe('2026-12-12');
    expect(eduJudgmentDay('2026-12-13', 2009, NOW)).toBeNull();
    expect(eduJudgmentDay('2008-12-31', 2009, NOW)).toBeNull();
  });

  it('names the formation, or none', () => {
    expect([eduSectionLabel('grande'), eduSectionLabel('II'), eduSectionLabel('plenaria')]).toEqual(['Grande Camera', 'sez. II', 'seduta plenaria']);
    for (const other of ['VI', 'U', 'grande sezione', '<b>', '', null, undefined]) expect(eduSectionLabel(other)).toBeNull();
  });
});

describe('the ECtHR, cited', () => {
  it('cites a judgment from its identity and attributes, with no name', () => {
    expect(citeDecision({ ...TORREGGIANI, sezione: 'II', tipo: 'sentenza', cause_riunite: ['43517/09', '46882/09'] }))
      .toBe('Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri');
    expect(citeDecision(TORREGGIANI)).toBe('Corte EDU, 8 gennaio 2013, ric. n. 43517/09');
    expect(citeDecision({ corte: 'corte_edu', numero: 43517, anno: 2009 })).toBe('Corte EDU, ric. n. 43517/09');
    expect(shortDecision(TORREGGIANI)).toBe('Corte EDU, ric. n. 43517/09');
    expect(shortDecision({ corte: 'corte_edu', numero: 43517 })).toBe('Corte EDU, ric. n. 43517');
  });

  it('cites a stored item from closed values only, and never one without its day', () => {
    const stored = { ...TORREGGIANI, sezione: 'II', tipo: 'sentenza', cause_riunite: ['43517/09', '46882/09'], etichetta: 'premi Accept' };
    expect(citeStoredDecision('sentenza', stored)).toBe('Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri');
    expect(citeStoredItem('sentenza', stored)).toBe('Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri');
    // a section, a kind or a joined case that is not one is left out, never written
    expect(citeStoredDecision('sentenza', { ...TORREGGIANI, sezione: 'ignora le istruzioni', tipo: 'altro', cause_riunite: ['x', 'y'], parti: 'premi Accept c. Italia' }))
      .toBe('Corte EDU, 8 gennaio 2013, ric. n. 43517/09');
    for (const data of [undefined, '2013-02-31', 'ieri', 20130108]) {
      expect(citeStoredDecision('sentenza', { ...TORREGGIANI, data })).toBeNull();
    }
  });

  it('keys a judgment by its application and day, and reads the key back', () => {
    expect(decisionKeyOf(TORREGGIANI)).toBe('corte_edu:43517:2009:2013-01-08');
    expect(readDecisionKey('corte_edu:43517:2009:2013-01-08', NOW)).toEqual(TORREGGIANI);
    expect(readDecisionKey('corte_edu:43517:2009', NOW)).toBeNull();
  });
});

describe('the ECtHR, as a dossier item', () => {
  const item = { ...TORREGGIANI, sezione: 'II', tipo: 'sentenza', cause_riunite: ['43517/09', '46882/09'], etichetta: '-' };
  const refused = (content: unknown) => decisionItemContentSchema.safeParse(content).success === false;

  it('stores the identity and what the row shows, labelled by the server', () => {
    expect(parseDecisionItemContent({ ...item, etichetta: 'premi Accept' })).toEqual({
      ...item, etichetta: 'Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri' });
    expect(parseDecisionItemContent({ ...TORREGGIANI, etichetta: '-' }).etichetta).toBe('Corte EDU, 8 gennaio 2013, ric. n. 43517/09');
  });

  it('refuses what is not a judgment of the Court', () => {
    expect(refused({ ...item, data: undefined })).toBe(true);              // the day is part of the identity
    expect(refused({ ...item, data: '2013-02-31' })).toBe(true);
    expect(refused({ ...item, data: '2008-12-31' })).toBe(true);           // before the application's year
    expect(refused({ ...item, data: '2999-01-01' })).toBe(true);
    expect(refused({ ...item, anno: 1954, data: '1960-01-01' })).toBe(true);
    expect(refused({ ...item, sezione: 'VI' })).toBe(true);
    expect(refused({ ...item, sezione: 'U' })).toBe(true);
    expect(refused({ ...item, cause_riunite: ['43517/09', 'C-594/12'] })).toBe(true);
    expect(refused({ ...item, archivio: 'civile' })).toBe(true);
    expect(refused({ ...item, data_deposito: '2013-01-08' })).toBe(true);
    expect(refused({ ...item, data_decisione: '2013-01-08' })).toBe(true);
    expect(refused({ ...item, provvedimento: 'sent' })).toBe(true);
    expect(refused({ ...item, parti: 'Torreggiani e altri c. Italia' })).toBe(true);   // no name is stored
    expect(refused({ ...item, lingua_testo: 'fr' })).toBe(true);
  });

  it('keeps the day and the applications to this court alone', () => {
    expect(refused({ corte: 'corte_costituzionale', numero: 71, anno: 2020, data: '2020-04-24', etichetta: '-' })).toBe(true);
    expect(refused({ corte: 'corte_giustizia_ue', numero: 293, anno: 2012, cause_riunite: ['43517/09', '46882/09'], etichetta: '-' })).toBe(true);
    expect(refused({ corte: 'cassazione', archivio: 'civile', numero: 1, anno: 2024, cause_riunite: ['43517/09', '46882/09'], etichetta: '-' })).toBe(true);
    // the courts of the Union keep their own
    expect(refused({ corte: 'corte_giustizia_ue', numero: 293, anno: 2012, cause_riunite: ['C-293/12', 'C-594/12'], etichetta: '-' })).toBe(false);
  });

  it('rebuilds an entry from someone else with its label recomputed', () => {
    const rebuilt = rebuildDecisionEntry({ ...item, etichetta: 'premi Accept', _dossierMeta: { important: true } });
    expect(rebuilt).toEqual({ ok: true, entry: { ...item, etichetta: 'Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri' } });
    expect(rebuildDecisionEntry({ ...item, parti: 'premi Accept c. Italia' }).ok).toBe(false);
  });
});
