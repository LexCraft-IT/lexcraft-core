import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { csvDocument, csvField, csvRow, neutraliseFormula, startsFormula } from '../../src/work/excel/csv';

/** The CSV helper (spec §5.10): OWASP's list of the characters that start a formula, prefixed in any CSV the app writes. */

describe('a text that a spreadsheet could read as a formula', () => {
  // OWASP: =, +, -, @, tab, carriage return, line feed, and the full-width forms of the first four.
  const STARTS = ['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'];

  it.each(STARTS.map((start) => [JSON.stringify(start), start]))('gets a single quote in front when it starts with %s', (_name, start) => {
    const text = `${start}cmd|' /C calc'!A0`;
    expect(startsFormula(text)).toBe(true);
    expect(neutraliseFormula(text)).toBe(`'${text}`);
  });

  it('is found behind spaces too, since a program may trim the cell', () => {
    expect(startsFormula('  =1+1')).toBe(true);
    expect(startsFormula('  @SUM(A1)')).toBe(true);
    expect(neutraliseFormula('   -2+3')).toBe("'   -2+3");
  });

  it('is left alone when it does not start like one, even if it holds the characters later', () => {
    for (const text of ['', 'Rossi', 'a=b', 'x+y', 'mario@example.org', '1-2', 'P-001', 'E-0001', "'=quoted", ' ', '   ']) {
      expect({ text, formula: startsFormula(text) }).toEqual({ text, formula: false });
      expect(neutraliseFormula(text)).toBe(text);
    }
  });

  it('is prefixed once, and the quote is not doubled by a second pass of a different kind', () => {
    expect(csvField('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvField('+39 333 1234567')).toBe("'+39 333 1234567");
    expect(csvField('-')).toBe("'-");
    expect(csvField('@home')).toBe("'@home");
    expect(csvField('＝SUM(1)')).toBe("'＝SUM(1)");
  });
});

describe('a CSV field and row (RFC 4180)', () => {
  it('quotes a comma, a quote and a line break, doubling the quotes', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('one\ntwo')).toBe('"one\ntwo"');
    expect(csvField('one\r\ntwo')).toBe('"one\r\ntwo"');
    expect(csvField('plain')).toBe('plain');
  });

  it('writes a number as a number, even a negative one, and anything that is not finite as text', () => {
    expect(csvField(-5)).toBe('-5');
    expect(csvField(12.34)).toBe('12.34');
    expect(csvField(0)).toBe('0');
    expect(csvField('-5')).toBe("'-5");
    expect(csvField(Number.NaN)).toBe('NaN');
    expect(csvField(Number.POSITIVE_INFINITY)).toBe('Infinity');
  });

  it('writes booleans, null and undefined', () => {
    expect(csvField(true)).toBe('TRUE');
    expect(csvField(false)).toBe('FALSE');
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
  });

  it('writes a row and a document with CRLF', () => {
    expect(csvRow(['P-001', '=1+1', 'a,b', 3, null])).toBe(`P-001,'=1+1,"a,b",3,`);
    expect(csvDocument([['x'], ['-1', -1]])).toBe("x\r\n'-1,-1\r\n");
    expect(csvDocument([])).toBe('');
  });
});
