import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { writeInPlace } from '../../src/work/excel/inPlace';
import { LengthenStop, lengthenWorkbook, targetLastRow, type LengthenRequest } from '../../src/work/excel/lengthen';
import { readWorkbookBytes } from '../../src/work/excel/read';
import { FIRST_ROW, LAST_ROW, SHEET_PART, buildTemplate, buildTemplateWith, bytesOfParts, formulasOf, textOf } from './support.firmTemplate';

/**
 * Lengthening an input sheet (spec 2026-12-17 §6.4, the owner's answer 3). Every case runs on the synthetic template built in code
 * (`support.firmTemplate.ts`): the formulas of the result are compared with the expected text, one by one, and each case in
 * which the template cannot be lengthened with certainty stops, says where, and returns nothing.
 */

const template = buildTemplate();
const base = bytesOfParts(template);
const part = (bytes: Uint8Array, name: string): string => textOf(bytesOfParts(bytes).parts[name]);
const REQUEST: LengthenRequest = { sheet: 'Eventi', firstRow: FIRST_ROW, lastRow: LAST_ROW, dataRows: 250 };
/** 250 data rows and a fifth more: 300 prepared rows, 3 to 302. */
const NEW_LAST = 302;

const lengthen = (bytes: Uint8Array = template, request: LengthenRequest = REQUEST) => lengthenWorkbook(bytes, request);

/** Runs a lengthening that must stop, and returns the stop. */
function stopOf(bytes: Uint8Array, request: LengthenRequest = REQUEST): LengthenStop {
  try {
    lengthenWorkbook(bytes, request);
  } catch (error) {
    expect(error).toBeInstanceOf(LengthenStop);
    return error as LengthenStop;
  }
  throw new Error('expected a stop');
}

/** A template with one formula of `Settimana` replaced (column A, row `row`). */
const withSettimana = (row: number, body: string): Uint8Array =>
  buildTemplateWith((parts) => {
    const xml = parts[SHEET_PART.Settimana];
    const escaped = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const next = xml.replace(new RegExp(`(<c r="A${row}" s="0"><f>)[^<]*(</f>)`), (_all, open: string, close: string) => `${open}${escaped}${close}`);
    if (next === xml) throw new Error('the formula to replace is not there');
    parts[SHEET_PART.Settimana] = next;
  });

/** What `Eventi` holds in each computed column of data row `n` once its last row is `last`. */
const eventiExpected = (n: number, last: number): [string, string][] => [
  ['E', `IF(C${n}<>"",C${n},"")`],
  ['F', `COUNTA($A$3:$A${n})`],
  ['G', `COUNTA($A$3:$A$${last})`],
  ['H', `IF(A${n}="",$B$1,A${n})`],
  ['I', 'Liste!$A$2'],
  ['J', `COUNTIF('Preventivi e parcelle'!$A$3:$A$52,A${n})`],
  ['K', `_xlfn.CONCAT("A3:A102 ",A${n})`],
  ['L', `INDEX($C$3:$C$${last},MATCH(A${n},$A$3:$A$${last},0))`],
  ['M', `COUNTA('Eventi'!$A$3:$A$${last})`],
];
const eventiMap = (last: number): Map<string, string> => {
  const map = new Map<string, string>();
  for (let n = FIRST_ROW; n <= last; n += 1) for (const [column, body] of eventiExpected(n, last)) map.set(`${column}${n}`, body);
  return map;
};
const settimanaMap = (last: number): Map<string, string> =>
  new Map([
    ['A1', `COUNTIF(Eventi!$B$3:$B$${last},"Udienza")`],
    ['A2', `INDEX(Eventi!$A$3:$A$${last},MATCH("Udienza",Eventi!$B$3:$B$${last},0))`],
    ['A3', `SUMPRODUCT((Eventi!$C$3:$C$${last}>=$B$1)*1)`],
    ['A4', "COUNTA('Preventivi e parcelle'!$B$3:$B$52)"],
    ['A5', 'Eventi!$A$2'],
    ['A6', 'COUNTA(Eventi!$A:$A)'],
    ['A7', `COUNTA(Eventi!$A$2:$A$${last})`],
    ['A8', '"Eventi!$A$3:$A$102 "&A1'],
    ['A9', `COUNTA(Eventi!$A$3:$A$${last})`],
    ['A10', 'A9+1'],
  ]);
const preventiviMap = (last: number): Map<string, string> => {
  const map = new Map<string, string>();
  for (let n = 3; n <= 52; n += 1) {
    map.set(`C${n}`, `COUNTIF(Eventi!$A$3:$A$${last},A${n})`);
    map.set(`D${n}`, 'COUNTA($A$3:$A$52)');
  }
  return map;
};

describe('how long', () => {
  it('leaves the data and a fifth more, to the next hundred', () => {
    // The owner's example: 1,240 events give 1,500 rows (a range of 1,500 rows from row 3 ends at 1,502).
    expect(targetLastRow(3, 1002, 1240)).toBe(1502);
    expect(targetLastRow(3, 102, 250)).toBe(302);
    expect(targetLastRow(3, 102, 100)).toBe(202);
    expect(targetLastRow(3, 1002, 1000)).toBe(1202);
  });

  it('does nothing when the margin is there already', () => {
    expect(targetLastRow(3, 102, 80)).toBeNull();
    expect(targetLastRow(3, 102, 83)).toBeNull();
    expect(targetLastRow(3, 102, 0)).toBeNull();
    expect(targetLastRow(3, 1002, 100)).toBeNull();
    const same = lengthen(template, { ...REQUEST, dataRows: 80 });
    expect(same).toMatchObject({ lastRow: LAST_ROW, added: 0 });
    expect(same.bytes).toBe(template);
  });
});

describe('lengthening from 100 to 300 rows', () => {
  const result = lengthen();
  const out = result.bytes;
  const outParts = bytesOfParts(out);

  it('reports the new last row and the rows added', () => {
    expect(result).toMatchObject({ lastRow: NEW_LAST, added: 200 });
  });

  it('gives every formula of the sheet the expected text: the row, the anchored range, the running range, the quoted self reference', () => {
    const formulas = formulasOf(part(out, SHEET_PART.Eventi));
    expect(formulas.size).toBe(300 * 9);
    expect([...formulas]).toEqual([...eventiMap(NEW_LAST)]);
    // The running range of the last row of the template is its own row, as before; the one of the new last row is the new row.
    expect(formulas.get('F102')).toBe('COUNTA($A$3:$A102)');
    expect(formulas.get('F302')).toBe('COUNTA($A$3:$A302)');
    expect(formulas.get('G3')).toBe('COUNTA($A$3:$A$302)');
    expect(formulas.get('M200')).toBe("COUNTA('Eventi'!$A$3:$A$302)");
    // A text that looks like a range is a text.
    expect(formulas.get('K250')).toBe('_xlfn.CONCAT("A3:A102 ",A250)');
  });

  it('moves the ranges the other sheets read, the views included, and nothing else in them', () => {
    expect([...formulasOf(part(out, SHEET_PART.Settimana))]).toEqual([...settimanaMap(NEW_LAST)]);
    expect([...formulasOf(part(out, SHEET_PART['Preventivi e parcelle']))]).toEqual([...preventiviMap(NEW_LAST)]);
  });

  it('moves the validations, the conditional formats, the autofilter and the dimension, and keeps the pieces of a broken range', () => {
    const xml = part(out, SHEET_PART.Eventi);
    expect(xml).toContain('<dimension ref="A1:M302"/>');
    expect(xml).toContain('<autoFilter ref="A2:M302"/>');
    expect(xml).toContain('sqref="B3:B53 B55:B302"');
    expect(xml).toContain('sqref="D3:D302"');
    expect(xml).toContain('<formula1>$A$3:$A$302</formula1>');
    expect(xml).toContain('sqref="N3:N302"');
    expect(xml).toContain('<formula1>Liste!$A$2:$A$10</formula1>');
    expect(xml).toContain('<formula1>0</formula1><formula2>30</formula2>');
    expect(xml).toContain('<conditionalFormatting sqref="A3:M302">');
    expect(xml).toContain('<conditionalFormatting sqref="A3:A302">');
    // The row-relative formula of the first format and the anchored range of the second.
    expect(xml).toContain('<formula>$E3&lt;&gt;""</formula>');
    expect(xml).toContain('<formula>COUNTIF($A$3:$A$302,$A3)&gt;1</formula>');
    const settimana = part(out, SHEET_PART.Settimana);
    expect(settimana).toContain('<formula>COUNTIF(Eventi!$A$3:$A$302,$A1)&gt;0</formula>');
    expect(settimana).toContain('<formula1>Eventi!$A$3:$A$302</formula1>');
    // Another sheet's own validation does not move.
    expect(part(out, SHEET_PART['Preventivi e parcelle'])).toContain('<formula1>$A$3:$A$52</formula1>');
  });

  it('keeps the panes, the merge, the protection and the print setup as they were', () => {
    const xml = part(out, SHEET_PART.Eventi);
    expect(xml).toContain('<pane ySplit="71" topLeftCell="A72" activePane="bottomLeft" state="frozen"/>');
    expect(xml).toContain('<mergeCell ref="K1:L1"/>');
    expect(xml).toContain('<cols><col min="1" max="1" width="12" customWidth="1"/><col min="14" max="14" width="10" style="2" customWidth="1"/></cols>');
    expect(part(out, SHEET_PART.Settimana)).toContain('<sheetProtection sheet="1" objects="1" scenarios="1"/>');
  });

  it('moves the defined names, the print area and the filter database among them, and only the ranges that ended at the last row', () => {
    const workbook = part(out, 'xl/workbook.xml');
    expect(workbook).toContain('<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Eventi!$A$2:$M$302</definedName>');
    expect(workbook).toContain('<definedName name="_xlnm.Print_Area" localSheetId="0">Eventi!$A$1:$M$302</definedName>');
    expect(workbook).toContain('<definedName name="_xlnm.Print_Titles" localSheetId="0">Eventi!$2:$2</definedName>');
    expect(workbook).toContain('<definedName name="Eventi_ID">Eventi!$A$3:$A$302</definedName>');
    expect(workbook).toContain("<definedName name=\"Preventivi_ID\">'Preventivi e parcelle'!$A$3:$A$52</definedName>");
    expect(workbook).toContain('fullCalcOnLoad="1"');
  });

  it('copies row 102 into rows 103 to 302: attributes and styles kept, the input cells empty, the formulas without a cached value', () => {
    const xml = part(out, SHEET_PART.Eventi);
    expect(xml.match(/<row r="(\d+)"/g)).toHaveLength(302);
    expect(xml).not.toContain('<row r="303"');
    const row = /<row r="200"[^>]*>.*?<\/row>/.exec(xml)?.[0] ?? '';
    expect(row.startsWith('<row r="200" spans="1:13" ht="18" customHeight="1">')).toBe(true);
    expect(row).toContain('<c r="A200" s="0"/><c r="B200" s="3"/><c r="C200" s="1"/><c r="D200" s="0"/>');
    expect(row).toContain('<c r="E200" s="1"><f>IF(C200&lt;&gt;"",C200,"")</f></c>');
    expect(row).not.toContain('<v>');
    expect(row).not.toContain('t="inlineStr"');
    // The cached value of a formula of the template stays where it was.
    expect(xml).toContain('<c r="G3" s="0"><f>COUNTA($A$3:$A$302)</f><v>0</v></c>');
  });

  it('copies every part it did not need byte for byte, in order, and sets recalculation', () => {
    expect(outParts.names).toEqual(base.names.filter((name) => name !== 'xl/calcChain.xml'));
    for (const name of outParts.names) {
      const needed = ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', '[Content_Types].xml'].includes(name);
      expect(Buffer.from(outParts.parts[name]).equals(Buffer.from(base.parts[name])), name).toBe(!needed);
    }
    expect(part(out, 'xl/_rels/workbook.xml.rels')).not.toContain('calcChain');
    expect(part(out, '[Content_Types].xml')).not.toContain('calcChain');
  });

  it('is read by the reader, with the 302 rows of the sheet', () => {
    const sheet = readWorkbookBytes(out).sheets.find((entry) => entry.name === 'Eventi')!;
    expect(sheet.rows).toHaveLength(302);
    expect(sheet.rows[sheet.rows.length - 1].line).toBe(302);
    expect(sheet.rows[sheet.rows.length - 1].cells.get(4)?.formula).toBe(true);
    expect(sheet.rows[sheet.rows.length - 1].cells.get(0)?.value).toBeNull();
  });

  it('is deterministic, leaves the template as it was, and is the same in two steps as in one', () => {
    const copy = Uint8Array.from(template);
    expect(Buffer.from(lengthen().bytes).equals(Buffer.from(out))).toBe(true);
    expect(Buffer.from(template).equals(Buffer.from(copy))).toBe(true);
    // 100 → 300 → 600 and 100 → 600 give the same formulas in every sheet.
    const second = lengthen(out, { sheet: 'Eventi', firstRow: 3, lastRow: NEW_LAST, dataRows: 500 });
    const direct = lengthen(template, { ...REQUEST, dataRows: 500 });
    expect(second).toMatchObject({ lastRow: 602, added: 300 });
    expect(direct).toMatchObject({ lastRow: 602, added: 500 });
    for (const name of ['Eventi', 'Settimana', 'Preventivi e parcelle'] as const) {
      expect([...formulasOf(part(second.bytes, SHEET_PART[name]))]).toEqual([...formulasOf(part(direct.bytes, SHEET_PART[name]))]);
    }
    expect([...formulasOf(part(second.bytes, SHEET_PART.Eventi))]).toEqual([...eventiMap(602)]);
    expect(part(second.bytes, SHEET_PART.Eventi)).toContain('<dimension ref="A1:M602"/>');
    // Lengthened already: nothing more to do.
    expect(lengthen(out, { ...REQUEST, lastRow: NEW_LAST }).added).toBe(0);
  });
});

describe('conditional formats and validations that are fragments', () => {
  /** `Eventi` with extra formats and validations before the first validation list, as copy and paste leave them. */
  const fragments = (extraFormats: string, extraValidations: string): Uint8Array =>
    buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi]
        .replace('<dataValidations count="3">', `${extraFormats}<dataValidations count="3">`)
        .replace('</dataValidations>', `${extraValidations}</dataValidations>`);
    });
  const cf = (sqref: string, formula: string, priority: number): string =>
    `<conditionalFormatting sqref="${sqref}"><cfRule type="expression" dxfId="0" priority="${priority}"><formula>${formula.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</formula></cfRule></conditionalFormatting>`;

  it('leaves an orphan fragment as it is, formulas included, and does not stop on what it reads', () => {
    const orphans = [
      cf('B71:B73 A73', 'LEFT($H69,6)="Chiusa"', 10),
      cf('A72:A73', 'LEFT($H72,6)="Chiusa"', 11),
      cf('B69 B74', '$AB69="Chiuso"', 12),
      cf('B58', '$O58="Chiuso"', 13),
    ].join('');
    const validations =
      '<dataValidation type="list" sqref="B94 B96:B98 B100:B101"><formula1>$A$3:$A$90</formula1></dataValidation><dataValidation type="whole" sqref="B100"><formula1>$H69</formula1></dataValidation>';
    const result = lengthen(fragments(orphans, validations));
    expect(result.added).toBe(200);
    const xml = part(result.bytes, SHEET_PART.Eventi);
    for (const kept of ['sqref="B71:B73 A73"', 'sqref="A72:A73"', 'sqref="B69 B74"', 'sqref="B58"', 'LEFT($H69,6)="Chiusa"', '$AB69="Chiuso"', 'sqref="B94 B96:B98 B100:B101"', 'sqref="B100"', '<formula1>$A$3:$A$90</formula1>', '<formula1>$H69</formula1>']) {
      expect(xml, kept).toContain(kept);
    }
    // The main formats and validations of the sheet grow as before.
    expect(xml).toContain('<conditionalFormatting sqref="A3:M302">');
    expect(xml).toContain('sqref="B3:B53 B55:B302"');
  });

  it('grows only the piece that ends at the last row of a fragmented format, and keeps its formula text', () => {
    const fragmented = [cf('B71:B73 A73 A75:V102', 'LEFT($H75,6)="Chiusa"', 10), cf('A3:A50 B3:B102', '$H3="x"', 11)].join('');
    const validation = '<dataValidation type="list" sqref="B94 B96:B98 B100:B102"><formula1>Liste!$A$2:$A$10</formula1></dataValidation>';
    const xml = part(lengthen(fragments(fragmented, validation)).bytes, SHEET_PART.Eventi);
    expect(xml).toContain('sqref="B71:B73 A73 A75:V302"');
    expect(xml).toContain('<formula>LEFT($H75,6)="Chiusa"</formula>');
    expect(xml).toContain('sqref="A3:A50 B3:B302"');
    expect(xml).toContain('<formula>$H3="x"</formula>');
    expect(xml).toContain('sqref="B94 B96:B98 B100:B302"');
    // A relative reference in a format's formula is relative to the format's top-left cell: it is no fixed cell of the data.
    expect(lengthen(fragments(cf('A75:V102', '$H75="x"', 10), '')).added).toBe(200);
  });

  it('still stops on an anchored cell inside the data read by a format that grows', () => {
    const stop = stopOf(fragments(cf('A75:V102', '$H$80="x"', 10), ''));
    expect(stop).toMatchObject({ reason: 'fixed_cell', sheet: 'Eventi' });
  });
});

describe('a format or validation is a fragment only when it lies wholly inside the data', () => {
  const withRules = (formats: string, validations = ''): Uint8Array =>
    buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<dataValidations count="3">', `${formats}<dataValidations count="3">`).replace('</dataValidations>', `${validations}</dataValidations>`);
    });
  const cf = (sqref: string, formula: string, priority = 10): string =>
    `<conditionalFormatting sqref="${sqref}"><cfRule type="expression" dxfId="0" priority="${priority}"><formula>${formula.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</formula></cfRule></conditionalFormatting>`;

  it('lengthens a format on the header and a validation on a cell above the data: they read the data, and the data grow', () => {
    const xml = part(lengthen(withRules(cf('A1', 'COUNTIF($B$3:$B$102,"Udienza")>0'), '<dataValidation type="list" sqref="B1"><formula1>$A$3:$A$102</formula1></dataValidation>')).bytes, SHEET_PART.Eventi);
    expect(xml).toContain('COUNTIF($B$3:$B$302,"Udienza")&gt;0');
    expect(xml).toContain('<dataValidation type="list" sqref="B1"><formula1>$A$3:$A$302</formula1>');
  });

  it('lengthens a format on a whole column, which applies to the new rows, and stops on a fixed cell of the data there', () => {
    const xml = part(lengthen(withRules(cf('A3:A1048576', 'COUNTIF($A$3:$A$102,$A3)>1'))).bytes, SHEET_PART.Eventi);
    expect(xml).toContain('sqref="A3:A1048576"');
    expect(xml).toContain('<formula>COUNTIF($A$3:$A$302,$A3)&gt;1</formula>');
    expect(stopOf(withRules(cf('A3:A1048576', '$C$50="x"')))).toMatchObject({ reason: 'fixed_cell', sheet: 'Eventi' });
    expect(lengthen(withRules(cf('A:A', 'COUNTIF($A$3:$A$102,$A3)>1'))).added).toBe(200);
  });

  it('reads a true fragment tolerantly: an anchored range that ends at the last row moves, INDIRECT or a row past it still stops', () => {
    const xml = part(lengthen(withRules(cf('B58', 'COUNTIF($A$3:$A$102,$A58)>1'))).bytes, SHEET_PART.Eventi);
    expect(xml).toContain('sqref="B58"');
    expect(xml).toContain('<formula>COUNTIF($A$3:$A$302,$A58)&gt;1</formula>');
    expect(stopOf(withRules(cf('B58', 'COUNTA(INDIRECT("A3:A102"))>1'))).reason).toBe('indirect');
    expect(stopOf(withRules(cf('B58', 'COUNTA($A$3:$A$150)>1'))).reason).toBe('beyond_last');
    expect(stopOf(withRules('', '<dataValidation type="list" sqref="B58"><formula1>OFFSET($A$3,0,0)</formula1></dataValidation>')).reason).toBe('indirect');
  });
});

describe('extensions are recognised by their namespace, whatever the prefix', () => {
  const XM = 'http://schemas.microsoft.com/office/excel/2006/main';
  const extension = (prefixed: (name: string) => string, declaration: string, list: string): string =>
    `<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataValidations ${declaration} count="1"><x14:dataValidation type="list"><x14:formula1>${prefixed('f').replace('{LIST}', list)}</x14:formula1>${prefixed('sqref').replace('{LIST}', 'D1')}</x14:dataValidation></x14:dataValidations></ext></extLst>`;

  it('stops on an extension of the lengthened sheet under another prefix', () => {
    const bytes = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('</worksheet>', `${extension((name) => `<m:${name}>{LIST}</m:${name}>`, `xmlns:m="${XM}"`, 'Liste!$A$2:$A$9')}</worksheet>`);
    });
    expect(stopOf(bytes).reason).toBe('extension');
  });

  it('lengthens the formula of an extension on another sheet under another prefix, or under the default namespace', () => {
    const prefixed = buildTemplateWith((parts) => {
      parts[SHEET_PART.Settimana] = parts[SHEET_PART.Settimana].replace('</worksheet>', `${extension((name) => `<m:${name}>{LIST}</m:${name}>`, `xmlns:m="${XM}"`, 'Eventi!$A$3:$A$102')}</worksheet>`);
    });
    expect(part(lengthen(prefixed).bytes, SHEET_PART.Settimana)).toContain('<m:f>Eventi!$A$3:$A$302</m:f>');
    const byDefault = buildTemplateWith((parts) => {
      parts[SHEET_PART.Settimana] = parts[SHEET_PART.Settimana].replace('</worksheet>', `${extension((name) => `<${name} xmlns="${XM}">{LIST}</${name}>`, '', 'Eventi!$A$3:$A$102')}</worksheet>`);
    });
    expect(part(lengthen(byDefault).bytes, SHEET_PART.Settimana)).toContain(`<f xmlns="${XM}">Eventi!$A$3:$A$302</f>`);
  });
});

describe('what else it lengthens', () => {
  it('lengthens a chart series and an extension validation on another sheet, with the same rule', () => {
    const bytes = buildTemplateWith((parts) => {
      parts['xl/charts/chart1.xml'] =
        '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Eventi!$C$3:$C$102</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
      parts[SHEET_PART.Settimana] = parts[SHEET_PART.Settimana].replace(
        '</worksheet>',
        '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataValidations xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main" count="1"><x14:dataValidation type="list"><x14:formula1><xm:f>Eventi!$A$3:$A$102</xm:f></x14:formula1><xm:sqref>D1</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>',
      );
    });
    const out = lengthen(bytes).bytes;
    expect(part(out, 'xl/charts/chart1.xml')).toContain('<c:f>Eventi!$C$3:$C$302</c:f>');
    expect(part(out, SHEET_PART.Settimana)).toContain('<xm:f>Eventi!$A$3:$A$302</xm:f>');
  });

  it('lengthens a shared formula that sits on another sheet and reads the sheet through anchored rows', () => {
    const bytes = buildTemplateWith((parts) => {
      parts[SHEET_PART['Preventivi e parcelle']] = parts[SHEET_PART['Preventivi e parcelle']].replace(
        '<f>COUNTIF(Eventi!$A$3:$A$102,A3)</f>',
        '<f t="shared" ref="C3:C4" si="0">COUNTIF(Eventi!$A$3:$A$102,A3)</f>',
      );
    });
    expect(formulasOf(part(lengthen(bytes).bytes, SHEET_PART['Preventivi e parcelle'])).get('C3')).toBe('COUNTIF(Eventi!$A$3:$A$302,A3)');
  });

  it('lets pass what cannot reach the sheet: INDIRECT on a literal that does not name it, a span of sheets that does not include it', () => {
    expect(lengthen(withSettimana(10, 'INDIRECT("Liste!A1")')).added).toBe(200);
    expect(lengthen(withSettimana(10, 'SUM(Settimana:Liste!A1)')).added).toBe(200);
    expect(lengthen(withSettimana(10, "SUM('Preventivi e parcelle':Liste!A1)")).added).toBe(200);
  });
});

describe('when the template cannot be lengthened with certainty it says what and where, and returns nothing', () => {
  const PREFIX = 'Il modello non si può allungare con certezza: ';

  it('a range that does not reach the last row: the example of the spec', () => {
    const stop = stopOf(withSettimana(1, 'COUNTIF(Eventi!$B$3:$B$80,"Udienza")'));
    expect(stop).toMatchObject({ reason: 'range_short', sheet: 'Settimana', cell: 'A1', reference: 'Eventi!$B$3:$B$80' });
    expect(stop.message).toBe(`${PREFIX}Settimana!A1 legge Eventi!$B$3:$B$80, che non arriva all'ultima riga (102)`);
  });

  it('a range that does not start at the first data row', () => {
    expect(stopOf(withSettimana(1, 'COUNTA(Eventi!$A$10:$A$102)'))).toMatchObject({ reason: 'range_short', cell: 'A1' });
  });

  it('a reference to a row after the last, a range or a cell', () => {
    expect(stopOf(withSettimana(9, 'COUNTA(Eventi!$A$3:$A$150)'))).toMatchObject({ reason: 'beyond_last', cell: 'A9', reference: 'Eventi!$A$3:$A$150' });
    const cell = stopOf(withSettimana(9, 'Eventi!$A$110'));
    expect(cell.reason).toBe('beyond_last');
    expect(cell.message).toContain("oltre l'ultima riga preparata (102)");
  });

  it('a single cell inside the data, from another sheet or from the sheet itself', () => {
    expect(stopOf(withSettimana(5, 'Eventi!$A$7'))).toMatchObject({ reason: 'fixed_cell', sheet: 'Settimana', cell: 'A5', reference: 'Eventi!$A$7' });
    // The previous row of a row of the sheet is not the same row.
    const previous = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<f>IF(A10="",$B$1,A10)</f>', '<f>IF(A9="",$B$1,A9)</f>');
    });
    expect(stopOf(previous)).toMatchObject({ reason: 'fixed_cell', sheet: 'Eventi', cell: 'H10', reference: 'Eventi!A9' });
  });

  it('a relative reference above the data, which the new rows would slide onto the data', () => {
    const above = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<f>IF(A3="",$B$1,A3)</f>', '<f>IF(A3="",B1,A3)</f>');
    });
    expect(stopOf(above)).toMatchObject({ reason: 'relative_above', sheet: 'Eventi', cell: 'H3', reference: 'Eventi!B1' });
  });

  it('a shared or an array formula over the sheet, and a shared one elsewhere with a relative row into it', () => {
    for (const type of ['shared', 'array']) {
      const bytes = buildTemplateWith((parts) => {
        parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<f>IF(C5&lt;&gt;"",C5,"")</f>', `<f t="${type}" ref="E5:E8" si="0">IF(C5&lt;&gt;"",C5,"")</f>`);
      });
      expect(stopOf(bytes), type).toMatchObject({ reason: 'shared_formula', sheet: 'Eventi', cell: 'E5' });
    }
    const elsewhere = buildTemplateWith((parts) => {
      parts[SHEET_PART['Preventivi e parcelle']] = parts[SHEET_PART['Preventivi e parcelle']].replace(
        '<f>COUNTIF(Eventi!$A$3:$A$102,A3)</f>',
        '<f t="shared" ref="C3:C4" si="0">COUNTIF(Eventi!$A3:$A$102,A3)</f>',
      );
    });
    expect(stopOf(elsewhere)).toMatchObject({ reason: 'shared_formula', sheet: 'Preventivi e parcelle', cell: 'C3' });
  });

  it('a table on the sheet', () => {
    const bytes = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('</worksheet>', '<tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>');
    });
    expect(stopOf(bytes)).toMatchObject({ reason: 'table', sheet: 'Eventi' });
  });

  it('R1C1, a structured reference, a reference to another workbook', () => {
    expect(stopOf(withSettimana(10, 'R[-1]C+1'))).toMatchObject({ reason: 'r1c1', sheet: 'Settimana', cell: 'A10' });
    expect(stopOf(withSettimana(10, 'R2C3'))).toMatchObject({ reason: 'r1c1' });
    expect(
      stopOf(
        buildTemplateWith((parts) => {
          parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('<calcPr calcId="191029"/>', '<calcPr calcId="191029" refMode="R1C1"/>');
        }),
      ).reason,
    ).toBe('r1c1');
    expect(stopOf(withSettimana(10, 'SUM(Tabella1[Importo])'))).toMatchObject({ reason: 'structured', reference: '[Importo]' });
    expect(stopOf(withSettimana(10, '[@Importo]*2')).reason).toBe('structured');
    expect(stopOf(withSettimana(10, '[1]Altro!$A$1')).reason).toBe('external');
    expect(stopOf(withSettimana(10, "'[1]Altro foglio'!A1:B2")).reason).toBe('external');
  });

  it('INDIRECT or OFFSET on the sheet', () => {
    expect(stopOf(withSettimana(10, 'INDIRECT("Eventi!A"&A1)'))).toMatchObject({ reason: 'indirect', sheet: 'Settimana', cell: 'A10' });
    expect(stopOf(withSettimana(10, 'OFFSET(Eventi!$A$2,1,0)')).reason).toBe('indirect');
    const onTheSheet = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<f>IF(A4="",$B$1,A4)</f>', '<f>INDIRECT("A"&amp;ROW())</f>');
    });
    expect(stopOf(onTheSheet)).toMatchObject({ reason: 'indirect', sheet: 'Eventi', cell: 'H4' });
  });

  it('a range through the sheets that includes the sheet, and a range made of something that is not a reference', () => {
    expect(stopOf(withSettimana(10, "SUM('Eventi:Settimana'!A1)")).reason).toBe('three_d');
    expect(stopOf(withSettimana(10, 'SUM(Eventi!$A$2:INDEX(Eventi!$A$3:$A$102,5))')).reason).toBe('colon');
  });

  it('something in the rows after the last, a merge over the data, an extension of the sheet with validations of its own, a pivot table that reads it', () => {
    const below = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('</sheetData>', '<row r="110"><c r="A110" t="inlineStr"><is><t>[PROVA] totale</t></is></c></row></sheetData>');
    });
    expect(stopOf(below)).toMatchObject({ reason: 'content_below', sheet: 'Eventi', cell: 'A110' });
    const merged = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace('<mergeCell ref="K1:L1"/>', '<mergeCell ref="K1:L1"/><mergeCell ref="A50:B51"/>');
    });
    expect(stopOf(merged)).toMatchObject({ reason: 'merge', cell: 'A50:B51' });
    const extension = buildTemplateWith((parts) => {
      parts[SHEET_PART.Eventi] = parts[SHEET_PART.Eventi].replace(
        '</worksheet>',
        '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataValidations xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main" count="1"><x14:dataValidation type="list"><x14:formula1><xm:f>Liste!$A$2:$A$9</xm:f></x14:formula1><xm:sqref>C3:C102</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>',
      );
    });
    expect(stopOf(extension).reason).toBe('extension');
    const pivot = buildTemplateWith((parts) => {
      parts['xl/pivotCache/pivotCacheDefinition1.xml'] = '<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cacheSource type="worksheet"><worksheetSource ref="A2:M102" sheet="Eventi"/></cacheSource></pivotCacheDefinition>';
    });
    expect(stopOf(pivot).reason).toBe('pivot');
  });

  it('a defined name that reads a cell of the data', () => {
    const bytes = buildTemplateWith((parts) => {
      parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('<definedName name="Eventi_ID">Eventi!$A$3:$A$102</definedName>', '<definedName name="Eventi_ID">Eventi!$A$3:$A$50</definedName>');
    });
    expect(stopOf(bytes)).toMatchObject({ reason: 'range_short', sheet: '', cell: 'nome definito Eventi_ID' });
  });

  it('a sheet or a row the template does not have, and a sheet that would be too long', () => {
    expect(stopOf(template, { ...REQUEST, sheet: 'Altro' }).reason).toBe('sheet_missing');
    expect(stopOf(template, { ...REQUEST, lastRow: 150 }).reason).toBe('row_missing');
    expect(stopOf(template, { ...REQUEST, dataRows: 2_000_000 }).reason).toBe('too_long');
  });
});

describe('the file it returns is one the reader still reads', () => {
  it('refuses to make a sheet the reader would refuse', () => {
    // A thousand more rows of this sheet's nine computed columns would stay well under the limits: 40,000 rows would not.
    expect(stopOf(template, { ...REQUEST, dataRows: 60_000 }).reason).toBe('too_big');
  });
});

// --- A program that is not ours -----------------------------------------------------------------------------------

const hasSoffice = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['soffice'], { stdio: 'ignore' }).status === 0;

/** RFC 4180 rows from a CSV text (as `excelLibreOffice.test.ts` reads them). */
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let at = 0; at < csv.length; at += 1) {
    const char = csv[at];
    if (quoted) {
      if (char === '"' && csv[at + 1] === '"') {
        field += '"';
        at += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && csv[at + 1] === '\n') at += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * LibreOffice, headless, computes the lengthened template: a value written on the new last data row is seen by the formulas of
 * another sheet that read the sheet through its range, which the lengthening moved to the new last row. The formulas of the template
 * that carry a cached value (a «0») must be computed again, as `fullCalcOnLoad` asks. Skipped unless `soffice` is on the PATH; the
 * profile is a private temporary folder, as in `excelLibreOffice.test.ts`.
 */
describe.skipIf(!hasSoffice)('the lengthened template in LibreOffice', () => {
  it('sees a value written on the new last data row through the ranges that were moved', async () => {
    const lengthened = lengthenWorkbook(template, REQUEST).bytes;
    const filled = writeInPlace(lengthened, [
      { sheet: 'Eventi', row: NEW_LAST, column: 'A', value: '[PROVA] ultimo evento', kind: 'text' },
      { sheet: 'Eventi', row: NEW_LAST, column: 'B', value: 'Udienza', kind: 'text' },
      { sheet: 'Eventi', row: NEW_LAST, column: 'C', value: '2027-03-10', kind: 'day' },
    ]);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-lengthen-'));
    try {
      const file = path.join(work, 'modello.xlsx');
      fs.writeFileSync(file, filled);
      const out = path.join(work, 'out');
      fs.mkdirSync(out);
      await promisify(execFile)(
        'soffice',
        [`-env:UserInstallation=${pathToFileURL(path.join(work, 'profile')).href}`, '--headless', '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1', '--outdir', out, file],
        { timeout: 150_000 },
      );
      const sheet = (name: string) => parseCsv(fs.readFileSync(path.join(out, `modello-${name}.csv`), 'utf8'));
      const settimana = sheet('Settimana');
      // COUNTIF over the type column: the only «Udienza» is on row 302, beyond the template's own last row.
      expect(settimana[0][0]).toBe('1');
      // COUNTA over the ID column (its cached value was 0), the same range with the header, and a lookup of the ID of the first «Udienza».
      expect(settimana[8][0]).toBe('1');
      expect(settimana[6][0]).toBe('2');
      expect(settimana[9][0]).toBe('2');
      expect(settimana[1][0]).toBe('[PROVA] ultimo evento');
      const eventi = sheet('Eventi');
      expect(eventi).toHaveLength(NEW_LAST);
      const last = eventi[NEW_LAST - 1];
      expect(last[0]).toBe('[PROVA] ultimo evento');
      expect(last[4]).toBe('10/03/2027');
      // A running count of the IDs written so far, a lookup over the moved ranges, and the quoted self reference.
      expect(last[5]).toBe('1');
      expect(last[6]).toBe('1');
      expect(last[11]).toBe('10/03/2027');
      expect(last[12]).toBe('1');
      // The preventivi sheet counts the events of each code: none of its rows has one, and the formula is read all the same.
      expect(sheet('Preventivi e parcelle')[2][2]).toBe('0');
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 180_000);
});
