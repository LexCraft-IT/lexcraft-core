import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { InPlaceRefusal, writeInPlace, type CellWrite } from '../../src/work/excel/inPlace';
import { REFUSALS, WorkbookRefusal, readWorkbookBytes } from '../../src/work/excel/read';
import { INPUT, SHEET_PART, buildTemplate, buildTemplateWith, bytesOfParts, formulasOf, textOf } from './support.firmTemplate';

/**
 * The in-place writer (spec 2026-12-17 §6.1): the firm's template is edited where it is, and only the cells the plan names change.
 * Everything runs on a synthetic template built in code (`support.firmTemplate.ts`, «[PROVA]» rows), pure: no file, no database.
 */

const template = buildTemplate();
const base = bytesOfParts(template);
const part = (bytes: Uint8Array, name: string): string => textOf(bytesOfParts(bytes).parts[name]);

const sheetRows = (bytes: Uint8Array, name: string) => readWorkbookBytes(bytes).sheets.find((sheet) => sheet.name === name)!.rows;
const cellOf = (bytes: Uint8Array, sheet: string, line: number, column: number) => sheetRows(bytes, sheet).find((row) => row.line === line)?.cells.get(column);
/** The text of one cell element of a sheet part, from its opening tag to its end. */
const cellXml = (xml: string, ref: string): string => new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`).exec(xml)?.[0] ?? '';

const PLAN: CellWrite[] = [
  { sheet: 'Eventi', row: 3, column: INPUT.id, value: '[PROVA] E-0001', kind: 'text' },
  { sheet: 'Eventi', row: 3, column: 'B', value: 'Udienza', kind: 'text' },
  { sheet: 'Eventi', row: 3, column: INPUT.date, value: '2026-12-31', kind: 'day' },
  { sheet: 'Eventi', row: 3, column: INPUT.origin, value: '=1+1', kind: 'text' },
  { sheet: 'Eventi', row: 4, column: INPUT.extra, value: 12.5, kind: 'number' },
  { sheet: 'Eventi', row: 150, column: INPUT.id, value: '[PROVA] E-0148', kind: 'text' },
];

describe('writing a plan into the template', () => {
  const out = writeInPlace(template, PLAN);
  const outParts = bytesOfParts(out);

  it('copies every part the plan does not need byte for byte, in the same order', () => {
    expect(outParts.names).toEqual(base.names.filter((name) => name !== 'xl/calcChain.xml'));
    const changed = new Set(['xl/worksheets/sheet1.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', '[Content_Types].xml', 'xl/styles.xml']);
    for (const name of outParts.names) {
      if (changed.has(name)) expect(Buffer.from(outParts.parts[name]).equals(Buffer.from(base.parts[name])), name).toBe(false);
      else expect(Buffer.from(outParts.parts[name]).equals(Buffer.from(base.parts[name])), name).toBe(true);
    }
    // The sheets the plan did not name are the template's text to the character, the hidden and the protected ones too.
    for (const sheet of ['Settimana', 'Preventivi e parcelle', 'Liste', 'Leggimi'] as const) expect(part(out, SHEET_PART[sheet])).toBe(part(template, SHEET_PART[sheet]));
  });

  it('keeps the style of each cell it writes, and gives a new cell the style of its column', () => {
    const xml = part(out, SHEET_PART.Eventi);
    expect(cellXml(xml, 'A3')).toContain('s="0"');
    expect(cellXml(xml, 'B3')).toContain('s="3"');
    expect(cellXml(xml, 'C3')).toContain('s="1"');
    expect(cellXml(xml, 'C3')).toContain(`<v>${46_387}</v>`);
    // N4 has no cell in the template: the column says euro (style 2).
    expect(cellXml(xml, 'N4')).toBe('<c r="N4" s="2"><v>12.5</v></c>');
    expect(cellXml(xml, 'A3')).toContain('t="inlineStr"');
  });

  it('changes nothing in the sheet but the cells written, and no formula', () => {
    const before = part(template, SHEET_PART.Eventi);
    const after = part(out, SHEET_PART.Eventi);
    expect(formulasOf(after)).toEqual(formulasOf(before));
    for (const kept of ['<pane ySplit="71" topLeftCell="A72" activePane="bottomLeft" state="frozen"/>', '<autoFilter ref="A2:M102"/>', 'sqref="B3:B53 B55:B102"', '<mergeCell ref="K1:L1"/>']) expect(after).toContain(kept);
    // The cached value of a formula is as the template had it.
    expect(cellXml(after, 'G3')).toBe(cellXml(before, 'G3'));
    // Put the template's cells back where they were written and the text is the template's.
    const restored = after
      .replace(/<c r="(A3|B3|C3|D3)"[^>]*?(?:\/>|>.*?<\/c>)/g, (_all, ref: string) => cellXml(before, ref))
      .replace(/<c r="N4"[^>]*>.*?<\/c>/, '')
      .replace(/<row r="150">.*?<\/row>/, '')
      .replace(/<row r="3" ht="18" customHeight="1">/, '<row r="3" spans="1:13" ht="18" customHeight="1">')
      .replace(/<row r="4" ht="18" customHeight="1">/, '<row r="4" spans="1:13" ht="18" customHeight="1">')
      .replace('<dimension ref="A1:N150"/>', '<dimension ref="A1:M102"/>');
    expect(restored).toBe(before);
  });

  it('is read back by the reader with the values written, the formulas still formulas', () => {
    expect(cellOf(out, 'Eventi', 3, 0)?.value).toBe('[PROVA] E-0001');
    expect(cellOf(out, 'Eventi', 3, 1)?.value).toBe('Udienza');
    const date = cellOf(out, 'Eventi', 3, 2);
    expect(date).toMatchObject({ value: 46_387, isDate: true });
    expect(cellOf(out, 'Eventi', 3, 3)).toMatchObject({ value: '=1+1', formula: false });
    expect(cellOf(out, 'Eventi', 4, 13)?.value).toBe(12.5);
    expect(cellOf(out, 'Eventi', 150, 0)?.value).toBe('[PROVA] E-0148');
    expect(cellOf(out, 'Eventi', 3, 4)?.formula).toBe(true);
    expect(cellOf(out, 'Eventi', 3, 5)?.formula).toBe(true);
  });

  it('puts a row it makes in its place and widens the dimension', () => {
    const xml = part(out, SHEET_PART.Eventi);
    expect(xml.indexOf('<row r="102"')).toBeLessThan(xml.indexOf('<row r="150"'));
    expect(xml.indexOf('<row r="150"')).toBeLessThan(xml.indexOf('</sheetData>'));
    expect(xml).toContain('<dimension ref="A1:N150"/>');
  });

  it('makes the workbook recalculate when it is opened and drops the calculation chain', () => {
    const workbook = part(out, 'xl/workbook.xml');
    expect(workbook).toContain('<calcPr calcId="191029" fullCalcOnLoad="1"/>');
    expect(outParts.names).not.toContain('xl/calcChain.xml');
    expect(part(out, 'xl/_rels/workbook.xml.rels')).not.toContain('calcChain');
    expect(part(out, '[Content_Types].xml')).not.toContain('calcChain');
    // Only that changed in the workbook and its relationships.
    expect(workbook.replace(' fullCalcOnLoad="1"', '')).toBe(part(template, 'xl/workbook.xml'));
  });

  it('is deterministic and leaves the template as it was', () => {
    const copy = Uint8Array.from(template);
    expect(Buffer.from(writeInPlace(template, PLAN)).equals(Buffer.from(out))).toBe(true);
    expect(Buffer.from(template).equals(Buffer.from(copy))).toBe(true);
  });
});

describe('text that could be a formula', () => {
  const out = writeInPlace(template, [
    { sheet: 'Eventi', row: 3, column: 0, value: '=HYPERLINK("http://example.invalid","x")', kind: 'text' },
    { sheet: 'Eventi', row: 3, column: 1, value: '+39 06 000000', kind: 'text' },
    { sheet: 'Eventi', row: 4, column: 0, value: 'una nota', kind: 'text' },
    { sheet: 'Eventi', row: 4, column: 1, value: '@nome', kind: 'text' },
  ]);

  it('is an inline string in a copy of the cell style that has quotePrefix; no existing style changes', () => {
    const styles = part(out, 'xl/styles.xml');
    expect(styles).toContain('<cellXfs count="6">');
    const xfs = [...styles.matchAll(/<xf [^>]*?(?:\/>|>.*?<\/xf>)/gs)].map((found) => found[0]).slice(1);
    expect(xfs.slice(0, 4)).toEqual([...part(template, 'xl/styles.xml').matchAll(/<xf [^>]*?(?:\/>|>.*?<\/xf>)/gs)].map((found) => found[0]).slice(1));
    // A is style 0 (a plain cell); B is style 3, which has a child element that its copy keeps.
    expect(xfs[4]).toBe('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>');
    expect(xfs[5]).toBe('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1" quotePrefix="1"><protection locked="0"/></xf>');
    const xml = part(out, SHEET_PART.Eventi);
    expect(cellXml(xml, 'A3')).toContain('s="4" t="inlineStr"');
    expect(cellXml(xml, 'B3')).toContain('s="5" t="inlineStr"');
    expect(cellXml(xml, 'A4')).toContain('s="0" t="inlineStr"');
    expect(cellXml(xml, 'B4')).toContain('s="5"');
    expect(cellOf(out, 'Eventi', 3, 0)).toMatchObject({ value: '=HYPERLINK("http://example.invalid","x")', formula: false });
  });

  it('leaves styles.xml alone when no text is of that kind', () => {
    const plain = writeInPlace(template, [{ sheet: 'Eventi', row: 3, column: 0, value: 'testo', kind: 'text' }]);
    expect(part(plain, 'xl/styles.xml')).toBe(part(template, 'xl/styles.xml'));
  });
});

describe('the kinds of value', () => {
  it('writes a time as a fraction of a day, a number as it is, a boolean as a boolean and empty as no value with the style kept', () => {
    const out = writeInPlace(template, [
      { sheet: 'Eventi', row: 3, column: 0, value: '09:30', kind: 'time' },
      { sheet: 'Eventi', row: 3, column: 1, value: 7, kind: 'number' },
      { sheet: 'Eventi', row: 3, column: 2, value: true, kind: 'boolean' },
      { sheet: 'Eventi', row: 3, column: 3, value: 'Sì', kind: 'text' },
      { sheet: 'Eventi', row: 4, column: 2, value: 46_000, kind: 'day' },
    ]);
    const xml = part(out, SHEET_PART.Eventi);
    expect(cellXml(xml, 'A3')).toBe(`<c r="A3" s="0"><v>${(9 * 60 + 30) / 1440}</v></c>`);
    expect(cellXml(xml, 'B3')).toBe('<c r="B3" s="3"><v>7</v></c>');
    expect(cellXml(xml, 'C3')).toBe('<c r="C3" s="1" t="b"><v>1</v></c>');
    expect(cellXml(xml, 'D3')).toContain('<t xml:space="preserve">Sì</t>');
    expect(cellXml(xml, 'C4')).toBe('<c r="C4" s="1"><v>46000</v></c>');

    const emptied = writeInPlace(out, [
      { sheet: 'Eventi', row: 3, column: 'B', value: null, kind: 'empty' },
      { sheet: 'Eventi', row: 3, column: 'D', value: '', kind: 'text' },
    ]);
    const after = part(emptied, SHEET_PART.Eventi);
    expect(cellXml(after, 'B3')).toBe('<c r="B3" s="3"/>');
    expect(cellXml(after, 'D3')).toBe('<c r="D3" s="0"/>');
    expect(cellOf(emptied, 'Eventi', 3, 1)?.value).toBeNull();
  });

  it('writes text with characters XML must escape, and an Excel escape sequence, as typed', () => {
    const typed = ['Rossi & Figli <srl> "x"', '_x0041_ e _x005F_ restano come scritti', 'riga uno\nriga due\r\nriga tre', 'à è ì ò ù €'];
    const out = writeInPlace(
      template,
      typed.map((value, at) => ({ sheet: 'Eventi', row: 3, column: at, value, kind: 'text' as const })),
    );
    typed.forEach((value, at) => expect(cellOf(out, 'Eventi', 3, at)?.value).toBe(value));
  });

  it('overwrites a shared string without touching the shared strings', () => {
    const out = writeInPlace(template, [{ sheet: 'Leggimi', row: 1, column: 0, value: 'sostituito', kind: 'text' }]);
    expect(cellOf(out, 'Leggimi', 1, 0)?.value).toBe('sostituito');
    expect(Buffer.from(bytesOfParts(out).parts['xl/sharedStrings.xml']).equals(Buffer.from(base.parts['xl/sharedStrings.xml']))).toBe(true);
  });
});

describe('rows and cells that are made', () => {
  it('keeps rows in order and the cells of a row in column order, whatever the order of the plan', () => {
    const out = writeInPlace(template, [
      { sheet: 'Liste', row: 2, column: 'C', value: 'c', kind: 'text' },
      { sheet: 'Liste', row: 2, column: 'B', value: 'b', kind: 'text' },
      { sheet: 'Preventivi e parcelle', row: 52, column: 'E', value: 'dopo la D', kind: 'text' },
      { sheet: 'Preventivi e parcelle', row: 1, column: 'A', value: 'prima riga', kind: 'text' },
      { sheet: 'Preventivi e parcelle', row: 60, column: 'A', value: 'in fondo', kind: 'text' },
      { sheet: 'Preventivi e parcelle', row: 55, column: 'A', value: 'in mezzo', kind: 'text' },
    ]);
    const liste = part(out, SHEET_PART.Liste);
    expect(liste.indexOf('r="A2"')).toBeLessThan(liste.indexOf('r="B2"'));
    expect(liste.indexOf('r="B2"')).toBeLessThan(liste.indexOf('r="C2"'));
    const preventivi = part(out, SHEET_PART['Preventivi e parcelle']);
    const order = [...preventivi.matchAll(/<row r="(\d+)"/g)].map((found) => Number(found[1]));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.slice(0, 2)).toEqual([1, 2]);
    expect(order.slice(-2)).toEqual([55, 60]);
    // The reader refuses rows or cells out of order: it reads this.
    expect(cellOf(out, 'Preventivi e parcelle', 52, 4)?.value).toBe('dopo la D');
    expect(cellOf(out, 'Liste', 2, 2)?.value).toBe('c');
  });

  it('fills a row the template has as an empty element, and a sheet data element with no rows', () => {
    const odd = buildTemplateWith((parts) => {
      parts[SHEET_PART.Leggimi] = parts[SHEET_PART.Leggimi].replace('</row>', '</row><row r="3" ht="20"/>');
      parts[SHEET_PART.Liste] = parts[SHEET_PART.Liste].replace(/<sheetData>.*<\/sheetData>/s, '<sheetData/>');
    });
    const out = writeInPlace(odd, [
      { sheet: 'Leggimi', row: 3, column: 'B', value: 'x', kind: 'text' },
      { sheet: 'Liste', row: 5, column: 'A', value: 'y', kind: 'text' },
      { sheet: 'Liste', row: 2, column: 'A', value: 'z', kind: 'text' },
    ]);
    expect(part(out, SHEET_PART.Leggimi)).toContain('<row r="3" ht="20"><c r="B3" t="inlineStr">');
    expect(part(out, SHEET_PART.Liste)).toMatch(/<sheetData><row r="2">.*<\/row><row r="5">.*<\/row><\/sheetData>/);
    expect(cellOf(out, 'Liste', 5, 0)?.value).toBe('y');
  });
});

describe('what it refuses', () => {
  const refusal = (writes: CellWrite[], source: Uint8Array = template): InPlaceRefusal => {
    try {
      writeInPlace(source, writes);
    } catch (error) {
      expect(error).toBeInstanceOf(InPlaceRefusal);
      return error as InPlaceRefusal;
    }
    throw new Error('expected a refusal');
  };

  it('never writes a cell that holds a formula: the error names the sheet and the cell, and nothing is returned', () => {
    const error = refusal([
      { sheet: 'Eventi', row: 3, column: 'A', value: 'ok', kind: 'text' },
      { sheet: 'Eventi', row: 7, column: 'E', value: 'sovrascrive', kind: 'text' },
    ]);
    expect(error).toMatchObject({ reason: 'formula_cell', sheet: 'Eventi', cell: 'E7' });
    expect(error.message).toBe('Il modello ha una formula in Eventi!E7: LexCraft non la sovrascrive.');
    // Whatever the kind, an `empty` too.
    expect(refusal([{ sheet: 'Settimana', row: 1, column: 0, value: null, kind: 'empty' }])).toMatchObject({ reason: 'formula_cell', sheet: 'Settimana', cell: 'A1' });
    // A formula in a shared form is a formula all the same.
    const shared = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<c r="E3" s="1"><f>IF(C3&lt;&gt;"",C3,"")</f></c>', '<c r="E3" s="1"><f t="shared" si="0"/></c>');
    });
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 'E', value: 1, kind: 'number' }], shared)).toMatchObject({ reason: 'formula_cell', cell: 'E3' });
  });

  it('refuses a sheet the template does not have, a cell that does not exist, a value of the wrong kind, a cell named twice', () => {
    expect(refusal([{ sheet: 'Altro', row: 1, column: 0, value: 'x', kind: 'text' }]).reason).toBe('sheet_missing');
    expect(refusal([{ sheet: 'Eventi', row: 0, column: 0, value: 'x', kind: 'text' }]).reason).toBe('bad_cell');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 'ABCD', value: 'x', kind: 'text' }]).reason).toBe('bad_cell');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 20_000, value: 'x', kind: 'text' }]).reason).toBe('bad_cell');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 0, value: 'ieri', kind: 'day' }]).reason).toBe('bad_value');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 0, value: '25:00', kind: 'time' }]).reason).toBe('bad_value');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 0, value: Number.NaN, kind: 'number' }]).reason).toBe('bad_value');
    expect(refusal([{ sheet: 'Eventi', row: 3, column: 0, value: 'x', kind: 'boolean' }]).reason).toBe('bad_value');
    expect(
      refusal([
        { sheet: 'Eventi', row: 3, column: 'A', value: 'x', kind: 'text' },
        { sheet: 'eventi', row: 3, column: 0, value: 'y', kind: 'text' },
      ]).reason,
    ).toBe('duplicate');
  });

  it('opens the template under the reader limits: a macro workbook, a non-workbook and an empty file are refused as the reader refuses them', () => {
    const macro = buildTemplateWith((parts) => {
      parts['[Content_Types].xml'] = parts['[Content_Types].xml'].replace('spreadsheetml.sheet.main+xml', 'ms-excel.sheet.macroEnabled.main+xml');
    });
    const refused = (bytes: Uint8Array): string => {
      try {
        writeInPlace(bytes, [{ sheet: 'Eventi', row: 3, column: 0, value: 'x', kind: 'text' }]);
      } catch (error) {
        expect(error).toBeInstanceOf(WorkbookRefusal);
        return (error as WorkbookRefusal).message;
      }
      throw new Error('expected a refusal');
    };
    expect(refused(macro)).toBe(REFUSALS.macro);
    expect(refused(new TextEncoder().encode('non un file zip'))).toBe(REFUSALS.notZip);
    expect(refused(new Uint8Array(0))).toBe(REFUSALS.empty);
    const dtd = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<worksheet', '<!DOCTYPE x [<!ENTITY y "z">]><worksheet');
    });
    expect(refused(dtd)).toBe(REFUSALS.dtd);
  });
});

describe('the calendar of the workbook', () => {
  const in1904 = buildTemplateWith((parts) => {
    parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('<workbookPr/>', '<workbookPr date1904="1"/>');
  });
  const day = (value: string | number, source = in1904) => writeInPlace(source, [{ sheet: 'Eventi', row: 3, column: 2, value, kind: 'day' }]);

  it('counts a day from 1904 when the workbook does, and the reader reads the same day back', () => {
    const out = day('2026-12-31');
    expect(cellXml(part(out, SHEET_PART.Eventi), 'C3')).toBe(`<c r="C3" s="1"><v>${46_387 - 1462}</v></c>`);
    expect(readWorkbookBytes(out).date1904).toBe(true);
    expect(cellOf(out, 'Eventi', 3, 2)?.value).toBe(46_387 - 1462);
    // The 1900 calendar is as before, and a number is a serial of the workbook's own calendar.
    expect(cellXml(part(writeInPlace(template, [{ sheet: 'Eventi', row: 3, column: 2, value: '2026-12-31', kind: 'day' }]), SHEET_PART.Eventi), 'C3')).toContain('<v>46387</v>');
    expect(cellXml(part(day(44_925), SHEET_PART.Eventi), 'C3')).toContain('<v>44925</v>');
  });

  it('refuses a day the 1904 calendar cannot count', () => {
    for (const early of ['1903-12-31', '1900-01-01']) {
      try {
        day(early);
        throw new Error('expected a refusal');
      } catch (error) {
        expect(error).toMatchObject({ name: 'InPlaceRefusal', reason: 'bad_value', sheet: 'Eventi', cell: 'C3' });
      }
    }
  });
});

describe('cells an array formula covers, and templates that are not workbooks', () => {
  it('refuses a write inside an array formula, not only its first cell', () => {
    const array = buildTemplateWith((parts) => {
      parts[SHEET_PART.Leggimi] = parts[SHEET_PART.Leggimi].replace(
        '</row>',
        '<c r="B1"><f t="array" ref="B1:B3">1+1</f><v>2</v></c></row><row r="2"><c r="B2"><v>2</v></c></row><row r="3"><c r="B3"><v>2</v></c></row>',
      );
    });
    for (const [row, cell] of [[1, 'B1'], [2, 'B2'], [3, 'B3']] as const) {
      try {
        writeInPlace(array, [{ sheet: 'Leggimi', row, column: 'B', value: 'x', kind: 'text' }]);
        throw new Error('expected a refusal');
      } catch (error) {
        expect(error).toMatchObject({ name: 'InPlaceRefusal', reason: 'formula_cell', sheet: 'Leggimi', cell });
      }
    }
    expect(cellOf(writeInPlace(array, [{ sheet: 'Leggimi', row: 2, column: 'C', value: 'ok', kind: 'text' }]), 'Leggimi', 2, 2)?.value).toBe('ok');
    expect(cellOf(writeInPlace(array, [{ sheet: 'Leggimi', row: 4, column: 'B', value: 'ok', kind: 'text' }]), 'Leggimi', 4, 1)?.value).toBe('ok');
  });

  it('refuses an Excel template (.xltx) with a clear text', () => {
    const xltx = buildTemplateWith((parts) => {
      parts['[Content_Types].xml'] = parts['[Content_Types].xml'].replace('spreadsheetml.sheet.main+xml', 'spreadsheetml.template.main+xml');
    });
    try {
      writeInPlace(xltx, [{ sheet: 'Eventi', row: 3, column: 0, value: 'x', kind: 'text' }]);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(WorkbookRefusal);
      expect((error as WorkbookRefusal).message).toBe('È un modello di Excel (.xltx): salvarlo come cartella di lavoro .xlsx e sceglierlo di nuovo.');
    }
  });
});
