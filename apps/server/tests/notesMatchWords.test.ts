import { describe, expect, it } from 'vitest';
import { MAX_WORDS, ReadText, readQuery } from '../src/notes/matchWords';

const marked = (text: string, typed: string) => {
  const snippet = new ReadText(text).snippet(readQuery(typed));
  return snippet.ranges.map(([from, to]) => snippet.text.slice(from, to));
};
const holds = (text: string, typed: string) => {
  const query = readQuery(typed);
  return new ReadText(text).holds(query).size === new Set(query).size;
};

describe('the words of a search in one\'s own notes', () => {
  it('reads no case and no accent, composed or not', () => {
    expect(holds('Nesso di CAUSALITÀ', 'nesso causalita')).toBe(true);
    expect(holds('nesso di causalita\u0300', 'causalità')).toBe(true);
    expect(holds('perché', 'PERCHE')).toBe(true);
  });

  it('asks for every word, each at the beginning of one', () => {
    expect(holds('il concorso del danneggiato', 'conc dann')).toBe(true);
    expect(holds('il concorso del danneggiato', 'concorso dolo')).toBe(false);
    expect(holds('il concorso', 'corso')).toBe(false);
    expect(holds('l’art. 1227 c.c.', "l'art. 1227")).toBe(true);
  });

  it('takes a sign as a sign, never as a pattern', () => {
    expect(readQuery('.*')).toEqual([]);
    expect(readQuery('(a+)+$')).toEqual(['a']);
    expect(holds('testo qualsiasi', '%_')).toBe(true);
    expect(readQuery(Array.from({ length: 50 }, (_, i) => `p${i}`).join(' '))).toHaveLength(MAX_WORDS);
  });

  it('marks the words together when they are together, else apart and without the small ones', () => {
    expect(marked('Utile sul nesso di causalità e sul caso di specie', 'nesso di causalità')).toEqual(['nesso di causalità']);
    expect(marked('La causalità di fatto, e il nesso', 'nesso di causalità')).toEqual(['causalità', 'nesso']);
  });

  it('marks the right letters after accents that take two units', () => {
    expect(marked('e\u0300 cosi\u0300 il nesso', 'nesso')).toEqual(['nesso']);
    expect(marked('İİİ 😀 il nesso', 'nesso')).toEqual(['nesso']);
  });

  it('shows the piece where the words are, and says that it is cut', () => {
    const text = `${'prima '.repeat(100)}nesso causale ${'dopo '.repeat(100)}`;
    const snippet = new ReadText(text).snippet(['nesso']);
    expect(snippet.text.length).toBeLessThanOrEqual(220);
    expect(snippet).toMatchObject({ cutStart: true, cutEnd: true });
    expect(snippet.ranges.map(([from, to]) => snippet.text.slice(from, to))).toEqual(['nesso']);
    expect(new ReadText('riga\nuna').snippet([])).toEqual({ text: 'riga una', ranges: [], cutStart: false, cutEnd: false });
  });

  it('never cuts a character in half', () => {
    const { text } = new ReadText(`a${'😀'.repeat(400)}`).snippet([]);
    expect(text.isWellFormed()).toBe(true);
  });

  // Celso's rule: the time follows the length, whatever the text holds. Twice as long, twice the time; quadratic is four.
  const hostile: Array<[string, (n: number) => string, string]> = [
    ['one letter without a blank', (n) => 'a'.repeat(n), 'a'.repeat(199)],
    ['words that almost match', (n) => 'aaaaaaaaab '.repeat(n / 11), 'aaaaaaaaaa '.repeat(12)],
    ['a phrase that never ends', (n) => 'a '.repeat(n / 2), `${'a '.repeat(11)}b`],
    ['blanks', (n) => `${' \n\t'.repeat(n / 3)}x`, 'x'],
    ['accents piled on a letter', (n) => `a${'\u0301'.repeat(n)}`, 'a\u0301\u0301b'],
    ['signs', (n) => '.*(+[\\'.repeat(n / 6), '.*(+[\\ x'],
  ];
  it.each(hostile)('reads in a time that follows the length: %s', (_what, make, typed) => {
    const took = (n: number) => {
      const text = make(n);
      const query = readQuery(typed);
      let best = Infinity;
      for (let i = 0; i < 5; i += 1) {
        const from = performance.now();
        const read = new ReadText(text);
        read.holds(query);
        read.snippet(query);
        best = Math.min(best, performance.now() - from);
      }
      return best;
    };
    took(50_000);
    const once = took(100_000);
    // Under this the clock says nothing.
    expect(took(400_000)).toBeLessThan(Math.max(once * 10, 100));
  });
});
