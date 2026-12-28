import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inMeasureKeySpace, readMeasureMarkKey, refuseMeasureMark } from '../src/norms/markKeys';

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
      expect(() => refuseMeasureMark(key)).toThrow(/non si possono ancora salvare/);
    }
    for (const key of ['codice-civile--2043::art::2043', 'cassazione:civile:31310:2024::art::', 'consob', '']) {
      expect(inMeasureKeySpace(key)).toBe(false);
      expect(() => refuseMeasureMark(key)).not.toThrow();
    }
  });
});
