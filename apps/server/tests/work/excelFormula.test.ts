import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { fillDown, functionName, tokenize, type RefToken, type Token } from '../../src/work/excel/formula';

/** The tokenizer of the formulas of a workbook (`formula.ts`): pure, no workbook needed. */

const refs = (text: string): RefToken[] => tokenize(text).filter((token): token is RefToken => token.type === 'ref');
const texts = (text: string): string[] => refs(text).map((token) => text.slice(token.start, token.end));
const kinds = (text: string): Token['type'][] => tokenize(text).map((token) => token.type);

describe('the tokenizer', () => {
  it('tiles the text: the tokens, joined, give the formula back', () => {
    for (const text of [
      'IF(C3<>"",C3,"")',
      "COUNTA('Preventivi e parcelle'!$B$3:$B$502)+Eventi!$A:$A-3:5",
      '"a ""quoted"" A1:B2 text"&A1',
      "SUM('It''s here'!A1:B2,{1,2;3,4},#REF!,Table1[[#This Row],[Col]])",
      '_xlfn.CONCAT(A1,"x")&LOG10(5)&1.5E3&$',
      'SUM(Sheet1:Sheet3!A1,A1#)',
    ]) {
      expect(tokenize(text).map((token) => text.slice(token.start, token.end)).join(''), text).toBe(text);
    }
  });

  it('reads cells, ranges, whole columns and rows, with sheets quoted or not, and not what only looks like one', () => {
    expect(texts("COUNTA('Preventivi e parcelle'!$B$3:$B$502)")).toEqual(["'Preventivi e parcelle'!$B$3:$B$502"]);
    expect(texts('Eventi!$A$3:$A$1002+Eventi!A:A+$3:$5+B2')).toEqual(['Eventi!$A$3:$A$1002', 'Eventi!A:A', '$3:$5', 'B2']);
    expect(texts("'It''s here'!A1")).toEqual(["'It''s here'!A1"]);
    expect(refs("'It''s here'!A1")[0].sheet).toEqual({ first: "It's here", last: null });
    // A function with a cell-like name, a name, a string, a number.
    expect(texts('LOG10(5)+Q1_total+"A1:B2"+1.5E3+TRUE')).toEqual([]);
    expect(kinds('LOG10(5)')).toEqual(['function', 'other', 'other', 'other']);
    // Past the last column or row it is not a reference.
    expect(texts('XFE1+A1048577+XFD1048576')).toEqual(['XFD1048576']);
  });

  it('keeps the parts of a reference: anchors, rows, columns', () => {
    const [token] = refs('Eventi!$AH$3:$AH3');
    expect(token).toMatchObject({ shape: 'range', sheet: { first: 'Eventi', last: null } });
    expect(token.from).toEqual({ column: 33, columnAbs: true, row: 3, rowAbs: true });
    expect(token.to).toEqual({ column: 33, columnAbs: true, row: 3, rowAbs: false });
    expect(refs('A:C')[0]).toMatchObject({ shape: 'columns' });
    expect(refs('3:5')[0]).toMatchObject({ shape: 'rows' });
  });

  it('reports what it cannot read, and a colon that joins no two references', () => {
    expect(kinds('[1]Altro!$A$1')).toContain('unsupported');
    expect(kinds("'[1]Altro'!A1")).toContain('unsupported');
    expect(kinds('Tabella1[Importo]')).toContain('unsupported');
    expect(kinds('R[-1]C')).toContain('unsupported');
    expect(kinds('RC5')).not.toContain('unsupported');
    expect(kinds('A1:INDEX(B:B,2)')).toContain('colon');
    expect(refs('Sheet1:Sheet3!A1')[0].sheet).toEqual({ first: 'Sheet1', last: 'Sheet3' });
    expect(refs('A1#')[0].spill).toBe(true);
  });

  it('names a function without its prefixes', () => {
    expect(functionName('_xlfn.XLOOKUP')).toBe('XLOOKUP');
    expect(functionName('_xlfn._xlws.FILTER')).toBe('FILTER');
    expect(functionName('indirect')).toBe('INDIRECT');
  });
});

describe('fill-down', () => {
  const down = (text: string, rows: number): string => fillDown(text, tokenize(text), rows);

  it('moves the relative rows and keeps the anchored ones, as Excel does', () => {
    expect(down('IF(C102<>"",C102,$B$1)', 3)).toBe('IF(C105<>"",C105,$B$1)');
    expect(down('COUNTA($A$3:$A102)', 1)).toBe('COUNTA($A$3:$A103)');
    expect(down("COUNTIF('Preventivi e parcelle'!$A$3:$A$52,A102)", 2)).toBe("COUNTIF('Preventivi e parcelle'!$A$3:$A$52,A104)");
    expect(down('A$5+$B6+C:C+7:8', 10)).toBe('A$5+$B16+C:C+17:18');
    expect(down('"A102"&A102', 1)).toBe('"A102"&A103');
  });

  it('leaves a formula with nothing to move as it was', () => {
    expect(down('COUNTA($A$3:$A$302)', 5)).toBe('COUNTA($A$3:$A$302)');
  });

  it('refuses to leave the sheet', () => {
    expect(() => down('A1048570', 20)).toThrow(RangeError);
  });
});
