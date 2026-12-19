import { describe, expect, it } from 'vitest';
import { checkCloze, fillCloze, normaliseAnswer, parseCloze, type Cloze } from '../src/lingo/cloze';

const parsed = (text: string): Cloze => {
  const result = parseCloze(text);
  if (!result.ok) throw new Error(result.error);
  return result.cloze;
};

describe('parseCloze', () => {
  it('reads gaps and their alternatives, trimmed', () => {
    const cloze = parsed('Un inadempimento di non scarsa [[importanza | rilevanza]] (art. [[1455]] c.c.).');
    expect(cloze.gaps).toEqual([['importanza', 'rilevanza'], ['1455']]);
    expect(cloze.parts[0]).toEqual({ text: 'Un inadempimento di non scarsa ' });
  });

  it.each([
    ['nessuna lacuna', 'almeno una lacuna'],
    ['[[a]] [[b]] [[c]] [[d]] [[e]] [[f]]', 'Al massimo 5'],
    ['testo [[aperta', 'senza la sua «]]»'],
    ['testo ]] chiusa', 'senza la sua «[['],
    ['[[]]', 'almeno una parola'],
    ['[[a||b]]', 'almeno una parola'],
    ['[[a|b|c|d|e]]', 'al massimo 4 alternative'],
    [`[[${'x'.repeat(81)}]]`, 'al massimo 80 caratteri'],
    ['[[a [[b]]', 'non può contenerne'],
  ])('refuses %j', (text, message) => {
    const result = parseCloze(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(message);
  });

  it('stays linear on a long hostile text', () => {
    const text = '['.repeat(50_000) + 'x';
    const started = performance.now();
    parseCloze(text);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('fillCloze', () => {
  it('fills each gap with its first alternative', () => {
    expect(fillCloze(parsed('Il termine è di [[dieci|10]] anni.'))).toBe('Il termine è di dieci anni.');
  });
});

describe('normaliseAnswer and checkCloze', () => {
  it('ignores case, spaces and final punctuation, never accents', () => {
    expect(normaliseAnswer('  Non   Scarsa Importanza. ')).toBe('non scarsa importanza');
    expect(normaliseAnswer('perché')).not.toBe(normaliseAnswer('perche'));
    expect(normaliseAnswer('é')).toBe(normaliseAnswer('é'));
  });

  it('marks each gap and the whole', () => {
    const cloze = parsed('[[dieci|10]] anni, [[cinque]] anni');
    expect(checkCloze(cloze, ['10', 'Cinque.'])).toEqual({ esatta: true, lacune: [true, true] });
    expect(checkCloze(cloze, ['dieci', 'sei'])).toEqual({ esatta: false, lacune: [true, false] });
    expect(checkCloze(cloze, ['dieci', '   '])).toEqual({ esatta: false, lacune: [true, false] });
    expect(checkCloze(cloze, ['dieci'])).toBeNull();
  });
});
