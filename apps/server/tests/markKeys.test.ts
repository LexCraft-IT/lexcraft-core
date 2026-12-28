import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inMeasureKeySpace, markContext, readMeasureMarkKey, refuseMeasureGloss } from '../src/norms/markKeys';
import { wireKeyOfEntry } from '../src/assistant/entryText';

interface KeyCase { id: string; key: string; page: Record<string, unknown> | null }
function fixture(): KeyCase[] {
  for (let dir = __dirname; ; dir = dirname(dir)) {
    const file = join(dir, 'conventions', 'sources', 'mark-keys.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).cases;
    if (dirname(dir) === dir) throw new Error('conventions/sources/mark-keys.json not found');
  }
}

describe('readMeasureMarkKey, the shared cases', () => {
  for (const c of fixture()) {
    it(`${c.page ? 'reads' : 'refuses'} ${c.id}`, () => expect(readMeasureMarkKey(c.key)).toEqual(c.page));
  }
  it('refuses CONSOB, whose marks have a step of their own', () => expect(readMeasureMarkKey('consob:pagina:avviso-1')).toBeNull());
});

describe('the measures’ key space', () => {
  it('knows it apart from validity, bare or as stored', () => {
    for (const key of ['garante_privacy:docweb:1', 'garante_privacy:docweb:1::art::', 'garante_privacy:x', 'consob:delibera:2025-07-02:23623']) {
      expect(inMeasureKeySpace(key)).toBe(true);
      expect(() => refuseMeasureGloss(key)).toThrow(/non si possono ancora aprire glosse/);
    }
    for (const key of ['codice-civile--2043::art::2043', 'cassazione:civile:31310:2024::art::', 'consob', '']) {
      expect(inMeasureKeySpace(key)).toBe(false);
      expect(() => refuseMeasureGloss(key)).not.toThrow();
    }
  });
});

interface MarkCase { id: string; mark: { context_before: string | null; context_after: string | null; text_hash: string | null } }
function markCases(): MarkCase[] {
  for (let dir = __dirname; ; dir = dirname(dir)) {
    const file = join(dir, 'conventions', 'contract', 'measure-marks.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).cases;
    if (dirname(dir) === dir) throw new Error('conventions/contract/measure-marks.json not found');
  }
}

describe('markContext: what is stored beside a mark', () => {
  const PAGE = 'garante_privacy:docweb:9990001::art::';
  const whole = { contextBefore: 'prima ', contextAfter: '', textHash: 'a'.repeat(64) };
  const none = { contextBefore: null, contextAfter: null, textHash: null };

  it('takes every whole mark of the contract, and refuses each with a part missing', () => {
    for (const { id, mark } of markCases()) {
      const given = { contextBefore: mark.context_before, contextAfter: mark.context_after, textHash: mark.text_hash };
      const missing = Object.values(given).includes(null);
      expect([id, markContext(PAGE, true, given)]).toEqual([id, missing ? { ok: false, reason: expect.stringMatching(/contesto/) } : { ok: true, context: given }]);
    }
  });
  it('stores nothing beside a mark on an article or a decision, whatever is sent', () => {
    for (const key of ['codice-civile--2043::art::2043', 'cassazione:civile:31310:2024::art::']) {
      expect(markContext(key, true, whole)).toEqual({ ok: true, context: none });
      expect(markContext(key, true, {})).toEqual({ ok: true, context: none });
    }
  });
  it('asks nothing of a free note', () => expect(markContext(PAGE, false, whole)).toEqual({ ok: true, context: none }));
  it.each([
    ['a context too long', { ...whole, contextBefore: 'x'.repeat(33) }], ['half of a surrogate pair', { ...whole, contextAfter: '\ud83d' }],
    ['a NUL', { ...whole, contextAfter: 'a\u0000' }], ['another fingerprint', { ...whole, textHash: 'A'.repeat(64) }], ['nothing', {}],
  ])('refuses %s', (_what, given) => expect(markContext(PAGE, true, given).ok).toBe(false));
  it.each(['consob:pagina:avviso-1::art::', 'garante_privacy:docweb:9990001', 'garante_privacy:docweb:9990001::art::3', 'garante_privacy:2023-03-30:112::art::'])(
    'refuses the key %s, a free note included', (key) => {
      expect(markContext(key, true, whole).ok).toBe(false);
      expect(markContext(key, false, {}).ok).toBe(false);
    });
});

describe('the key of the marks on a dossier entry that is a measure', () => {
  it('is its web document, never its number', () => {
    expect(wireKeyOfEntry('provvedimento', { autorita: 'garante_privacy', numero: '112', data: '2023-03-30', docweb: 9870832, etichetta: 'x' })).toBe('garante_privacy:docweb:9870832::art::');
    expect(wireKeyOfEntry('provvedimento', { autorita: 'garante_privacy', numero: '112', data: '2023-03-30', etichetta: 'x' })).toBeNull();
    expect(wireKeyOfEntry('provvedimento', { autorita: 'consob', pagina: 'avviso-1', data: '2025-05-09', etichetta: 'x' })).toBeNull();
  });
});
