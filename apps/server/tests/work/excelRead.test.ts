import { describe, expect, it } from 'vitest';
import '../noDatabase';
import ExcelJS from 'exceljs';
import { zipSync } from 'fflate';
import { sheetOf } from '../../src/work/excel/layout';
import { MAX_ENTRIES, MAX_FILE_BYTES, MAX_INFLATED_BYTES, REFUSALS, WorkbookRefusal, extensionRefusal, isDateFormatCode, readWorkbookBytes, unescapeExcel } from '../../src/work/excel/read';
import { interpretWorkbook } from '../../src/work/excel/rows';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { craft, parts as textParts, rewrite, textRow, xmlRow } from './support.excel';

/**
 * The reader of a workbook (spec §5.2): limits enforced while inflating, no document type definition, values only. Built on
 * workbooks the tests make (the writer of the export, `exceljs`, bytes written by hand), never a firm's file. Pure: runs in
 * the server job too.
 */

const refused = (bytes: Uint8Array): string => {
  try {
    readWorkbookBytes(bytes);
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbookRefusal);
    return (error as WorkbookRefusal).message;
  }
  throw new Error('expected a refusal');
};

const PRACTICE = { code: 'P-001', outcome: 'Alfa esito', status: 'in_decision', quoteAmountCents: 123_456, insolvencyProcedure: true, notes: 'a\nb', nextDate: '2027-03-10', daysLeft: 5 };
const READ = (bytes: Uint8Array) => interpretWorkbook(readWorkbookBytes(bytes));

describe('a workbook written by the export', () => {
  const sheets = READ(
    writeWorkbook({
      practices: [PRACTICE],
      proceedings: [{ code: 'P-001-A', practice: 'P-001', type: 'Giudizio', area: 'judicial', valueCents: 5_000_000, summerSuspension: 'yes', status: 'open' }],
      events: [{ code: 'E-0001', proceeding: 'P-001-A', type: 'hearing', title: 'Prima udienza', date: '2026-12-31', time: '09:30', status: 'filed', peremptory: true, noticeDays: 7, expectedAmountCents: 1_000, effectiveDate: '2026-12-31', daysLeft: 3 }],
      rules: [{ code: 'MEM-171TER-1', description: 'Prima memoria', direction: 'backward', quantity: 40, unit: 'days', holidayPolicy: 'anticipate', validated: true, origin: 'lexcraft' }],
      holidays: [{ date: '2026-12-08', label: 'Immacolata' }],
      lists: [{ list: 'proceeding_types', value: 'Giudizio', position: 2, area: 'judicial' }],
      diary: [{ practice: 'P-001', date: '2026-12-01', text: 'Nota', kind: 'outcome' }],
    }),
  );

  it('reads every sheet of the layout by its name and ignores none', () => {
    expect(Object.keys(sheets.sheets).sort()).toEqual(['diary', 'events', 'holidays', 'lists', 'practices', 'proceedings', 'rules']);
    expect(sheets.ignored).toEqual([]);
    for (const sheet of Object.values(sheets.sheets)) expect(sheet.error).toBeNull();
  });

  it('turns the cells back into the typed values, the Italian texts into their values', () => {
    const practice = sheets.sheets.practices!.rows[0];
    expect(practice.code).toBe('P-001');
    expect(practice.values).toMatchObject({ code: 'P-001', outcome: 'Alfa esito', status: 'in_decision', quoteAmountCents: 123_456, insolvencyProcedure: true, notes: 'a\nb', responsible: null, quoteStatus: null });
    expect(practice.problems).toEqual([]);
    const event = sheets.sheets.events!.rows[0];
    expect(event.values).toMatchObject({ proceeding: 'P-001-A', type: 'hearing', title: 'Prima udienza', date: '2026-12-31', time: '09:30', status: 'filed', peremptory: true, noticeDays: 7, expectedAmountCents: 1_000, origin: null, rule: null });
    expect(sheets.sheets.proceedings!.rows[0].values).toMatchObject({ summerSuspension: 'yes', valueCents: 5_000_000, status: 'open', practice: 'P-001' });
    expect(sheets.sheets.rules!.rows[0].values).toMatchObject({ direction: 'backward', unit: 'days', holidayPolicy: 'anticipate', quantity: 40 });
    expect(sheets.sheets.lists!.rows[0].values).toMatchObject({ list: 'proceeding_types', value: 'Giudizio', position: 2, area: 'judicial' });
    expect(sheets.sheets.diary!.rows[0].values).toMatchObject({ practice: 'P-001', date: '2026-12-01', text: 'Nota', kind: 'outcome' });
    expect(sheets.sheets.holidays!.rows[0].values).toMatchObject({ date: '2026-12-08', label: 'Immacolata', court: null });
  });

  it('keeps the computed columns apart, as cached values, and never among the input values', () => {
    const event = sheets.sheets.events!.rows[0];
    expect(event.cached.effectiveDate).toMatchObject({ value: expect.any(Number), isDate: true });
    expect(event.cached.daysLeft.value).toBe(3);
    expect(event.values).not.toHaveProperty('effectiveDate');
    expect(event.values).not.toHaveProperty('daysLeft');
    expect(sheets.sheets.rules!.rows[0].cached.validated.value).toBe(true);
    expect(sheets.sheets.rules!.rows[0].values).not.toHaveProperty('validated');
    expect(sheets.sheets.rules!.rows[0].values).not.toHaveProperty('origin');
  });

  it('does not make a row of a sheet with only headers, and ignores the log sheet and any other', () => {
    const withLog = READ(writeWorkbook({ log: [{ at: new Date(), entity: 'Pratiche', code: 'P-001', field: 'Stato', source: 'app' }] }));
    expect(withLog.ignored).toEqual(['Registro']);
    expect(withLog.sheets.practices!.rows).toEqual([]);
    const extra = READ(
      rewrite(writeWorkbook({}), (parts) => {
        parts['xl/workbook.xml'] = new TextEncoder().encode(new TextDecoder().decode(parts['xl/workbook.xml']).replace('name="Festivi"', 'name="Scheda1"'));
      }),
    );
    expect(extra.ignored).toEqual(['Scheda1']);
    expect(extra.sheets.holidays).toBeUndefined();
  });
});

describe('a workbook written by another program', () => {
  it('is read from `exceljs`: shared strings, numbers, booleans, a formula with its cached value', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Pratiche');
    sheet.addRow(['Codice', 'Esito', 'Procedura concorsuale', 'Importo del preventivo']);
    sheet.addRow(['p-001', 'Rossi & Figli', true, 1234.56]);
    sheet.addRow(['P-002', { formula: '1+1', result: 2 } as ExcelJS.CellFormulaValue, false, '1.234,56 €']);
    const bytes = new Uint8Array(Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer));
    const read = READ(bytes).sheets.practices!;
    expect(read.error).toBeNull();
    expect(read.rows[0].values).toMatchObject({ code: 'P-001', outcome: 'Rossi & Figli', insolvencyProcedure: true, quoteAmountCents: 123_456 });
    // A formula in an input column is not evaluated and not taken: the row says so.
    expect(read.rows[1].problems).toEqual(['Esito: la cella contiene una formula: scrivere il valore.']);
    expect(read.rows[1].values).toMatchObject({ quoteAmountCents: 123_456, insolvencyProcedure: false });
  });

  it('is read with shared strings, rich text, phonetic runs, booleans, errors, dates and times by their number formats', () => {
    const header = ['Codice', 'Esito', 'Procedura concorsuale', 'Prossima data (calcolato)'];
    const strings = ['Codice', 'Esito', 'Procedura concorsuale', 'P-001', '<r><t>Ross</t></r><r><rPr><b/></rPr><t>i</t></r>', '<t>Bianchi</t><rPh sb="0" eb="1"><t>FONETICA</t></rPh>', '_x0041_ _x005F_x0042_ _x000D_', 'Prossima data (calcolato)'];
    const bytes = craft({
      sharedStrings: strings.map((s) => `<si>${s.startsWith('<') ? s : `<t>${s}</t>`}</si>`).join(''),
      styles: '<numFmts count="1"><numFmt numFmtId="170" formatCode="[$-410]dd/mm/yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs>',
      sheets: [
        [
          'Pratiche',
          xmlRow(1, [['A', 't="s"', '<v>0</v>'], ['B', 't="s"', '<v>1</v>'], ['C', 't="s"', '<v>2</v>'], ['D', 't="s"', '<v>7</v>']]) +
            xmlRow(2, [['A', 't="s"', '<v>3</v>'], ['B', 't="s"', '<v>4</v>'], ['C', 't="b"', '<v>1</v>'], ['D', 's="1"', '<v>46387</v>']]) +
            xmlRow(3, [['A', 't="inlineStr"', '<is><t>P-002</t></is>'], ['B', 't="s"', '<v>5</v>'], ['C', 't="b"', '<v>0</v>'], ['D', 's="2"', '<v>46388</v>']]) +
            xmlRow(4, [['A', 't="inlineStr"', '<is><t>P-003</t></is>'], ['B', 't="s"', '<v>6</v>'], ['C', 't="e"', '<v>#N/A</v>'], ['D', 's="0"', '<v>46389</v>']]),
        ],
      ],
    });
    const sheet = READ(bytes).sheets.practices!;
    expect(sheet.error).toBeNull();
    expect(header.every((text) => [...sheet.found.index.keys()].length >= 3 && text)).toBe(true);
    expect(sheet.rows[0].values).toMatchObject({ code: 'P-001', outcome: 'Rossi', insolvencyProcedure: true });
    // Rich text is the runs joined; the phonetic run is not part of the string.
    expect(sheet.rows[1].values.outcome).toBe('Bianchi');
    // Excel's escape: `_x0041_` is «A», `_x005F_x0042_` is the text `_x0042_`, `_x000D_` a carriage return.
    expect(sheet.rows[2].values.outcome).toBe('A _x0042_ \r');
    expect(sheet.rows[2].problems).toEqual(['Procedura concorsuale: la cella contiene un errore.']);
    // The number formats say which numbers are dates: 14 (built in), a custom one, and the General one that is not.
    expect(sheet.rows[0].cached.nextDate).toMatchObject({ isDate: true, value: 46387 });
    expect(sheet.rows[1].cached.nextDate).toMatchObject({ isDate: true, value: 46388 });
    expect(sheet.rows[2].cached.nextDate).toMatchObject({ isDate: false, value: 46389 });
  });

  it('knows a date format from the others', () => {
    for (const code of ['dd/mm/yyyy', 'yyyy-mm-dd', 'hh:mm', 'dd/mm/yyyy\\ hh:mm:ss', '[$-410]dd mmmm yyyy', '[h]:mm', 'd-mmm-yy', 'mm/dd/yy;@']) expect({ code, date: isDateFormatCode(code) }).toEqual({ code, date: true });
    for (const code of ['General', 'general', '0', '0.00', '#,##0.00\\ "€"', '#,##0.00 "dmyhs"', '0.00%', '[Red]0.00', '@', '"day"0']) expect({ code, date: isDateFormatCode(code) }).toEqual({ code, date: false });
  });

  it('reads a workbook on the 1904 calendar as such', () => {
    const bytes = craft({
      workbookPr: '<workbookPr date1904="1"/>',
      styles: '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>',
      sheets: [['Festivi', textRow(1, ['Data', 'Descrizione']) + xmlRow(2, [['A', 's="1"', '<v>44925</v>'], ['B', 't="inlineStr"', '<is><t>Festa</t></is>']])]],
    });
    // 44925 + 1462 = 46387, 31 December 2026.
    expect(READ(bytes).sheets.holidays!.rows[0].values.date).toBe('2026-12-31');
  });

  it('reads the elements when the producer prefixes them with a namespace', () => {
    const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const prefixed =
      `<?xml version="1.0" encoding="UTF-8"?>\n<x:worksheet xmlns:x="${main}"><x:sheetData>` +
      '<x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>Data</x:t></x:is></x:c><x:c r="B1" t="inlineStr"><x:is><x:t>Descrizione</x:t></x:is></x:c></x:row>' +
      '<x:row r="2"><x:c r="A2" t="inlineStr"><x:is><x:t>2026-12-08</x:t></x:is></x:c><x:c r="B2" t="inlineStr"><x:is><x:t>Immacolata</x:t></x:is></x:c></x:row>' +
      '</x:sheetData></x:worksheet>';
    const bytes = craft({ sheets: [['Festivi', '']], extraParts: { 'xl/worksheets/sheet1.xml': prefixed } });
    expect(READ(bytes).sheets.holidays!.rows[0].values).toMatchObject({ date: '2026-12-08', label: 'Immacolata' });
  });
});

describe('what a cell may say', () => {
  const read = (rows: string, header = ['Codice', 'Procedimento', 'Tipo', 'Titolo', 'Data', 'Ora', 'Importo atteso', 'Perentorio', 'Giorni di preavviso', 'Stato']) =>
    READ(
      craft({
        styles: '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="20"/></cellXfs>',
        sheets: [['Eventi', textRow(1, header) + rows]],
      }),
    ).sheets.events!;
  const cell = (column: string, type: string, inner: string, style = 0) => [column, `${type}${style ? ` s="${style}"` : ''}`.trim(), inner] as [string, string, string];
  const text = (column: string, value: string) => cell(column, 't="inlineStr"', `<is><t>${value}</t></is>`);

  it('does not take for a row one that has nothing typed: formulas and their cached values in the computed columns are not content', () => {
    const header = ['Codice', 'Procedimento', 'Tipo', 'Titolo', 'Data', 'Giorni residui', 'Colonna dello studio'];
    const sheet = read(
      // A prepared row: a computed column's cached value and a formula of a column the layout does not know, nothing typed.
      xmlRow(2, [text('A', ''), cell('F', '', '<f>IF(A2&lt;&gt;"",1,"")</f><v>5</v>'), cell('G', 't="str"', '<f>A2&amp;"x"</f><v>x</v>')]) +
        // The same with a computed column holding a plain value: still nothing typed.
        xmlRow(3, [cell('F', '', '<v>7</v>')]) +
        // Something typed and no code is a row, refused later as without a code; a typed value of an unknown column is typed too.
        xmlRow(4, [text('D', 'Un titolo'), cell('F', '', '<f>1</f><v>5</v>')]) +
        xmlRow(5, [text('G', 'scritto a mano')]) +
        xmlRow(6, [text('A', 'E-0001'), cell('F', '', '<f>1</f><v>5</v>')]),
      header,
    );
    expect(sheet.rows.map((row) => row.line)).toEqual([4, 5, 6]);
    expect(sheet.rows.map((row) => row.code)).toEqual([null, null, 'E-0001']);
  });

  it('is a day written as a date number, as ISO text or as Italian text; any other number or text is a problem', () => {
    const sheet = read(
      xmlRow(2, [text('A', 'E-0001'), text('B', 'P-001-A'), text('C', 'Udienza'), text('D', 'x'), cell('E', '', '<v>46387</v>', 1)]) +
        xmlRow(3, [text('A', 'E-0002'), text('E', '2026-12-31')]) +
        xmlRow(4, [text('A', 'E-0003'), text('E', '31/12/2026')]) +
        xmlRow(5, [text('A', 'E-0004'), text('E', '1/2/2027')]) +
        xmlRow(6, [text('A', 'E-0005'), cell('E', '', '<v>46387</v>')]) +
        xmlRow(7, [text('A', 'E-0006'), text('E', 'domani')]) +
        xmlRow(8, [text('A', 'E-0007'), text('E', '2027-02-30')]) +
        xmlRow(9, [text('A', 'E-0008'), cell('E', 't="b"', '<v>1</v>')]),
    );
    expect(sheet.rows.map((row) => row.values.date ?? null)).toEqual(['2026-12-31', '2026-12-31', '2026-12-31', '2027-02-01', null, null, null, null]);
    expect(sheet.rows[4].problems).toEqual(['Data: è un numero senza formato data.']);
    expect(sheet.rows[5].problems).toEqual(['Data: non è una data (si scrive AAAA-MM-GG o GG/MM/AAAA).']);
    expect(sheet.rows[6].problems).toHaveLength(1);
    expect(sheet.rows[7].problems).toHaveLength(1);
  });

  it('is a time as a number under a time format or as text', () => {
    const sheet = read(
      xmlRow(2, [text('A', 'E-0001'), cell('F', '', '<v>0.375</v>', 2)]) + xmlRow(3, [text('A', 'E-0002'), text('F', '9:05')]) + xmlRow(4, [text('A', 'E-0003'), text('F', '25:00')]) + xmlRow(5, [text('A', 'E-0004'), cell('F', '', '<v>0.375</v>')]),
    );
    expect(sheet.rows.map((row) => row.values.time ?? null)).toEqual(['09:00', '09:05', null, null]);
    expect(sheet.rows[2].problems).toEqual(['Ora: non è un orario (si scrive HH:MM).']);
    expect(sheet.rows[3].problems).toEqual(['Ora: è un numero senza formato orario.']);
  });

  it('is money in euro, to the cent: numbers, Italian or plain text, never a third decimal', () => {
    const rows = ['1234.56', '12', '0.1', '19.99', '33.33', '1234.567', '-5'];
    const sheet = read(
      rows.map((value, at) => xmlRow(at + 2, [text('A', `E-000${at + 1}`), cell('G', '', `<v>${value}</v>`)])).join('') +
        xmlRow(9, [text('A', 'E-0008'), text('G', '1.234,56 €')]) +
        xmlRow(10, [text('A', 'E-0009'), text('G', '12,5')]) +
        xmlRow(11, [text('A', 'E-0010'), text('G', 'molto')]),
    );
    expect(sheet.rows.map((row) => row.values.expectedAmountCents ?? null)).toEqual([123_456, 1_200, 10, 1_999, 3_333, null, -500, 123_456, 1_250, null]);
    expect(sheet.rows[5].problems).toEqual(['Importo atteso: ha più di due decimali.']);
    expect(sheet.rows[9].problems).toEqual(['Importo atteso: non è un importo.']);
  });

  it('is a boolean as a boolean, 0 or 1, or the words sì, no, vero, falso; anything else is a problem', () => {
    const words = ['Sì', 'no', 'VERO', 'falso', 'x', 'forse'];
    const sheet = read(words.map((word, at) => xmlRow(at + 2, [text('A', `E-000${at + 1}`), text('H', word)])).join('') + xmlRow(8, [text('A', 'E-0007'), cell('H', '', '<v>1</v>')]) + xmlRow(9, [text('A', 'E-0008'), cell('H', 't="b"', '<v>0</v>')]));
    expect(sheet.rows.map((row) => row.values.peremptory ?? null)).toEqual([true, false, true, false, true, null, true, false]);
    expect(sheet.rows[5].problems).toEqual(['Perentorio: non è sì o no.']);
  });

  it('is a LibreOffice boolean, a `TRUE()` formula with its cached value, and no other formula', () => {
    const sheet = read(
      xmlRow(2, [text('A', 'E-0001'), cell('H', 't="b"', '<f>TRUE()</f><v>1</v>')]) + xmlRow(3, [text('A', 'E-0002'), cell('H', 't="b"', '<f>1=1</f><v>1</v>')]) + xmlRow(4, [text('A', 'E-0003'), cell('I', '', '<f>2+5</f><v>7</v>')]),
    );
    expect(sheet.rows[0].values.peremptory).toBe(true);
    expect(sheet.rows[0].problems).toEqual([]);
    expect(sheet.rows[1].problems).toEqual(['Perentorio: la cella contiene una formula: scrivere il valore.']);
    expect(sheet.rows[2].problems).toEqual(['Giorni di preavviso: la cella contiene una formula: scrivere il valore.']);
  });

  it('is an integer, a number written without decimals, or a problem', () => {
    const sheet = read(xmlRow(2, [text('A', 'E-0001'), cell('I', '', '<v>7</v>')]) + xmlRow(3, [text('A', 'E-0002'), cell('I', '', '<v>7.5</v>')]) + xmlRow(4, [text('A', 'E-0003'), text('I', ' 12 ')]));
    expect(sheet.rows.map((row) => row.values.noticeDays ?? null)).toEqual([7, null, 12]);
    expect(sheet.rows[1].problems).toEqual(['Giorni di preavviso: non è un numero intero.']);
  });

  it('is a list value by its Italian text, in any case, or a problem; the stored value is accepted too', () => {
    const sheet = read(xmlRow(2, [text('A', 'E-0001'), text('C', 'udienza'), text('J', 'Da fare')]) + xmlRow(3, [text('A', 'E-0002'), text('C', 'hearing'), text('J', 'done')]) + xmlRow(4, [text('A', 'E-0003'), text('C', 'Seduta'), text('J', 'Boh')]));
    expect(sheet.rows[0].values).toMatchObject({ type: 'hearing', status: 'to_do' });
    expect(sheet.rows[1].values).toMatchObject({ type: 'hearing', status: 'done' });
    expect(sheet.rows[2].problems).toEqual(['Tipo: valore non previsto.', 'Stato: valore non previsto.']);
  });

  it('upper-cases and trims a code, and a row without one has code null; a blank row is no row', () => {
    const sheet = read(xmlRow(2, [text('A', ' e-0001 '), text('B', 'p-001-a')]) + xmlRow(3, [text('B', 'P-001-A'), text('D', 'senza codice')]) + xmlRow(4, [text('A', ''), text('D', '')]) + xmlRow(5, [text('A', '   ')]));
    expect(sheet.rows.map((row) => row.line)).toEqual([2, 3]);
    expect(sheet.rows[0].code).toBe('E-0001');
    expect(sheet.rows[0].values.proceeding).toBe('P-001-A');
    expect(sheet.rows[1].code).toBeNull();
  });

  it('leaves what the app has when a cell is empty and the field cannot be cleared, clears what can be, and touches no field of a column the sheet lacks', () => {
    const sheet = read(xmlRow(2, [text('A', 'E-0001'), text('B', 'P-001-A'), text('C', ''), text('D', ''), text('H', ''), text('J', '')]));
    const values = sheet.rows[0].values;
    // Type, title, status and the boolean cannot be cleared: absent. A date, a time, a notice, an amount can: null.
    for (const key of ['type', 'title', 'status', 'peremptory']) expect(values).not.toHaveProperty(key);
    for (const key of ['date', 'time', 'noticeDays', 'expectedAmountCents']) expect({ key, value: values[key] }).toEqual({ key, value: null });
    expect(sheet.rows[0].present.has('type')).toBe(false);
    expect(sheet.rows[0].present.has('code')).toBe(true);
    // A column the sheet does not have is not in the values at all: that field is never touched.
    expect(read(xmlRow(2, [text('A', 'E-0001'), text('B', 'P-001-A'), text('C', 'Udienza'), text('D', 'x')]), ['Codice', 'Procedimento', 'Tipo', 'Titolo']).rows[0].values).toEqual({ code: 'E-0001', proceeding: 'P-001-A', type: 'hearing', title: 'x' });
  });

  it('reads a text field as it is, edges and inner spaces kept, and a number as its text', () => {
    const sheet = read(xmlRow(2, [text('A', 'E-0001'), text('B', 'P-001-A'), text('C', 'Udienza'), text('D', '  due  spazi  ')]), ['Codice', 'Procedimento', 'Tipo', 'Titolo']);
    expect(sheet.rows[0].values.title).toBe('  due  spazi  ');
    const docket = READ(craft({ sheets: [['Procedimenti', textRow(1, ['Codice', 'Pratica', 'Numero di ruolo']) + xmlRow(2, [['A', 't="inlineStr"', '<is><t>P-001-A</t></is>'], ['B', 't="inlineStr"', '<is><t>P-001</t></is>'], ['C', '', '<v>123</v>']])]] })).sheets.proceedings!;
    expect(docket.rows[0].values.docketNumber).toBe('123');
  });
});

describe('a shared-string cell that points nowhere', () => {
  it('is an error of its cell, never an empty one that would clear a field', () => {
    const sheet = READ(
      craft({
        sharedStrings: '<si><t>Codice</t></si><si><t>Esito</t></si><si><t>Note</t></si><si><t>P-001</t></si>',
        sheets: [['Pratiche', xmlRow(1, [['A', 't="s"', '<v>0</v>'], ['B', 't="s"', '<v>1</v>'], ['C', 't="s"', '<v>2</v>']]) + xmlRow(2, [['A', 't="s"', '<v>3</v>'], ['B', 't="s"', ''], ['C', 't="s"', '<v>99</v>']]) + xmlRow(3, [['A', 't="s"', '<v>3</v>'], ['B', 't="s"', '<v></v>'], ['C', 't="s"', '<v>-1</v>']]) + xmlRow(4, [['A', 't="s"', '<v>3</v>'], ['B', 't="s"', '<v>1</v>']])]],
      }),
    ).sheets.practices!;
    expect(sheet.rows[0].problems).toEqual(['Esito: la cella contiene un errore.', 'Note: la cella contiene un errore.']);
    expect(sheet.rows[1].problems).toEqual(['Esito: la cella contiene un errore.', 'Note: la cella contiene un errore.']);
    // The fields of those cells are not in the values: nothing is cleared.
    expect(sheet.rows[0].values).toEqual({ code: 'P-001' });
    expect(sheet.rows[2].problems).toEqual([]);
    expect(sheet.rows[2].values).toMatchObject({ outcome: 'Esito' });
  });
});

describe('the sheets that cannot be read', () => {
  it('lists the required headers a sheet lacks', () => {
    const sheet = READ(craft({ sheets: [['Eventi', textRow(1, ['Codice', 'Data']) + textRow(2, ['E-0001', '2026-12-31'])]] })).sheets.events!;
    expect(sheet.error).toBe('Mancano le colonne obbligatorie: Procedimento, Tipo, Titolo.');
    expect(sheet.rows).toEqual([]);
  });

  it('refuses a header row that names a column twice, and a sheet with no header row at all', () => {
    expect(READ(craft({ sheets: [['Pratiche', textRow(1, ['Codice', 'Esito', 'Esito'])]] })).sheets.practices!.error).toBe('Intestazioni ripetute: Esito.');
    expect(READ(craft({ sheets: [['Pratiche', textRow(2, ['P-001'])]] })).sheets.practices!.error).toBe('Manca la riga delle intestazioni.');
  });

  it('finds the columns wherever they are, with the firm\'s own columns around them, and ignores the case and the suffix of a computed header', () => {
    const sheet = READ(craft({ sheets: [['Pratiche', textRow(1, ['Colonna dello studio', 'ESITO', 'codice', 'Allarme (CALCOLATO)']) + textRow(2, ['x', 'Rossi', 'p-007', 'Scaduto'])]] })).sheets.practices!;
    expect(sheet.error).toBeNull();
    expect(sheet.rows[0].values).toEqual({ code: 'P-007', outcome: 'Rossi' });
    expect(sheet.rows[0].cached.alarm.value).toBe('Scaduto');
    expect(sheet.found.unknown).toEqual(['Colonna dello studio']);
  });
});

describe('the files that are refused, with their reason', () => {
  it('names the reason for each extension, and none for .xlsx', () => {
    expect(extensionRefusal('registro.xlsm')).toBe(REFUSALS.macro);
    expect(extensionRefusal('REGISTRO.XLSM')).toBe(REFUSALS.macro);
    expect(extensionRefusal('registro.xlsb')).toBe(REFUSALS.binary);
    expect(extensionRefusal('registro.xls')).toBe(REFUSALS.binary);
    expect(extensionRefusal('registro.xlsx')).toBeNull();
    expect(REFUSALS.macro).toContain('.xlsm');
    expect(REFUSALS.binary).toContain('.xlsb');
  });

  it('refuses a file of no bytes as not available, never as an empty workbook', () => {
    expect(refused(new Uint8Array(0))).toBe(REFUSALS.empty);
    expect(REFUSALS.empty).toContain('non è disponibile');
  });

  it('refuses a file over 20 MB without opening it', () => {
    expect(refused(new Uint8Array(MAX_FILE_BYTES + 1))).toBe(REFUSALS.tooBig);
  });

  it('refuses what is not a zip, an old .xls (an OLE file), and a macro workbook by its content', () => {
    expect(refused(new TextEncoder().encode('Codice;Esito\nP-001;Rossi'))).toBe(REFUSALS.notZip);
    expect(refused(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]))).toBe(REFUSALS.binary);
    const base = { sheets: [['Festivi', textRow(1, ['Data', 'Descrizione'])]] as [string, string][] };
    expect(refused(craft({ ...base, contentTypeExtra: '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>' }))).toBe(REFUSALS.macro);
    expect(refused(craft({ ...base, extraParts: { 'xl/vbaProject.bin': new Uint8Array([1, 2, 3]) } }))).toBe(REFUSALS.macro);
    expect(refused(craft({ ...base, extraParts: { 'xl/workbook.bin': new Uint8Array([1, 2, 3]) } }))).toBe(REFUSALS.binary);
  });

  it('refuses a zip that is not a workbook, a truncated one, and a sheet with a broken XML', () => {
    expect(refused(zipSync({ 'readme.txt': new TextEncoder().encode('hello') }))).toBe(REFUSALS.unreadable);
    const good = writeWorkbook({});
    expect(() => readWorkbookBytes(good.subarray(0, Math.floor(good.length / 2)))).toThrow(WorkbookRefusal);
    expect(refused(craft({ sheets: [['Festivi', '<row r="1"><c r="A1"']] }))).toBe(REFUSALS.xml);
    expect(refused(craft({ sheets: [['Festivi', '<row r="1"></cell></row>']] }))).toBe(REFUSALS.xml);
  });
});

describe('a zip bomb', () => {
  const enc = (text: string) => new TextEncoder().encode(text);

  it('is refused for too many entries, from the moment the limit is crossed', () => {
    const files: Record<string, Uint8Array> = {};
    for (let at = 0; at <= MAX_ENTRIES; at += 1) files[`bomb/${at}.txt`] = enc('x');
    expect(refused(zipSync(files, { level: 0 }))).toBe(REFUSALS.entries);
    // Exactly at the limit is not too many (the entries are not a workbook, so it fails later, and differently).
    const atLimit: Record<string, Uint8Array> = {};
    for (let at = 0; at < MAX_ENTRIES; at += 1) atLimit[`bomb/${at}.txt`] = enc('x');
    expect(refused(zipSync(atLimit, { level: 0 }))).toBe(REFUSALS.unreadable);
  });

  it('is refused for more than 200 MB inflated, counted while inflating and not from the headers', () => {
    const zeros = new Uint8Array(MAX_INFLATED_BYTES + 1024);
    const bomb = zipSync({ 'xl/worksheets/sheet1.xml': zeros }, { level: 1 });
    // A few hundred kilobytes that become more than 200 MB.
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    expect(refused(bomb)).toBe(REFUSALS.inflated);
  }, 60_000);

  it('is refused when the headers lie about the size: the count is of what comes out', () => {
    const zeros = new Uint8Array(MAX_INFLATED_BYTES + 1024);
    const bomb = zipSync({ 'bomb.bin': zeros }, { level: 1 });
    const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
    // Local file header: uncompressed size at 22; the central directory repeats it at 24 from its own signature.
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    view.setUint32(22, 100, true);
    for (let at = 0; at < bomb.length - 28; at += 1) {
      if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 100, true);
    }
    expect(refused(bomb)).toBe(REFUSALS.inflated);
  }, 60_000);

  it('is refused when many entries add up to more than 200 MB', () => {
    const files: Record<string, Uint8Array> = {};
    for (let at = 0; at < 30; at += 1) files[`part${at}.bin`] = new Uint8Array(8 * 1024 * 1024);
    expect(refused(zipSync(files, { level: 1 }))).toBe(REFUSALS.inflated);
  }, 60_000);

  it('does not refuse a workbook just under the limits', () => {
    const rows = Array.from({ length: 2000 }, (_, at) => ({ code: `P-${String(at + 1).padStart(3, '0')}`, outcome: `Esito ${at}` }));
    const sheet = READ(writeWorkbook({ practices: rows })).sheets.practices!;
    expect(sheet.rows).toHaveLength(2000);
  });
});

describe('a document type definition', () => {
  const XXE = '<!DOCTYPE sst [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>';
  const LAUGHS = '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]>';
  const withDtd = (part: string, dtd: string, reference = '') =>
    rewrite(writeWorkbook({ holidays: [{ date: '2026-12-08', label: 'Immacolata' }] }), (all) => {
      const xml = new TextDecoder().decode(all[part]);
      const at = xml.indexOf('?>') + 2;
      let changed = `${xml.slice(0, at)}\n${dtd}${xml.slice(at)}`;
      if (reference) changed = changed.replace('Immacolata', reference);
      all[part] = new TextEncoder().encode(changed);
    });
  const PARTS = ['[Content_Types].xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet6.xml'];

  it.each(PARTS.map((part) => [part]))('is refused in %s, with the reason', (part) => {
    expect(refused(withDtd(part, XXE))).toBe(REFUSALS.dtd);
    expect(refused(withDtd(part, '<!DOCTYPE x>'))).toBe(REFUSALS.dtd);
  });

  it('is refused in the shared strings, where an entity would be expanded into the text', () => {
    const bytes = craft({ sharedStrings: '<si><t>a</t></si>', sheets: [['Festivi', textRow(1, ['Data'])]] });
    const changed = rewrite(bytes, (all) => {
      const xml = new TextDecoder().decode(all['xl/sharedStrings.xml']);
      all['xl/sharedStrings.xml'] = new TextEncoder().encode(xml.replace('<sst', `${XXE}<sst`).replace('<t>a</t>', '<t>&xxe;</t>'));
    });
    expect(refused(changed)).toBe(REFUSALS.dtd);
  });

  it('is refused for an XXE attempt on a sheet, and the file it names is never read', () => {
    const sheet = 'xl/worksheets/sheet6.xml';
    const bytes = withDtd(sheet, XXE, '&xxe;');
    expect(refused(bytes)).toBe(REFUSALS.dtd);
    // The refusal is fixed text: nothing of what an entity would have read can be in it.
    expect(refused(bytes)).not.toMatch(/root:|\/etc|passwd/);
  });

  it('is refused for an entity bomb (the billion laughs), before anything expands', () => {
    expect(refused(withDtd('xl/worksheets/sheet6.xml', LAUGHS, '&lol3;'))).toBe(REFUSALS.dtd);
  });

  it('is refused in any case of the keyword, and for a bare ENTITY declaration', () => {
    expect(refused(withDtd('xl/workbook.xml', '<!doctype x>'))).toBe(REFUSALS.dtd);
    expect(refused(withDtd('xl/workbook.xml', '<!DocType x>'))).toBe(REFUSALS.dtd);
    expect(refused(withDtd('xl/workbook.xml', '<!ENTITY a "b">'))).toBe(REFUSALS.dtd);
    expect(refused(withDtd('xl/workbook.xml', '<! DOCTYPE x>'))).toBe(REFUSALS.dtd);
  });

  it('is not mistaken for text that merely says so: the words inside a cell are only text', () => {
    // Written escaped (`&lt;!DOCTYPE`), the words are text: no `<!DOCTYPE` is in the part.
    const label = 'DOCTYPE ENTITY <!DOCTYPE x> & <!ENTITY y "z">';
    const sheet = READ(writeWorkbook({ holidays: [{ date: '2026-12-08', label }] })).sheets.holidays!;
    expect(sheet.rows[0].values.label).toBe(label);
  });
});

describe('the encoding of a part', () => {
  it('is UTF-8, with or without its byte order mark; UTF-16 and any other declared encoding are refused', () => {
    const base = writeWorkbook({ holidays: [{ date: '2026-12-08', label: 'Immacolata' }] });
    const withBom = rewrite(base, (all) => {
      all['xl/worksheets/sheet6.xml'] = new Uint8Array([0xef, 0xbb, 0xbf, ...all['xl/worksheets/sheet6.xml']]);
    });
    expect(READ(withBom).sheets.holidays!.rows).toHaveLength(1);
    const utf16 = rewrite(base, (all) => {
      const text = new TextDecoder().decode(all['xl/worksheets/sheet6.xml']);
      const out = new Uint8Array(2 + text.length * 2);
      out[0] = 0xff;
      out[1] = 0xfe;
      for (let at = 0; at < text.length; at += 1) {
        out[2 + at * 2] = text.charCodeAt(at) & 255;
        out[3 + at * 2] = text.charCodeAt(at) >> 8;
      }
      all['xl/worksheets/sheet6.xml'] = out;
    });
    expect(refused(utf16)).toBe(REFUSALS.encoding);
    const latin = rewrite(base, (all) => {
      all['xl/worksheets/sheet6.xml'] = new TextEncoder().encode(new TextDecoder().decode(all['xl/worksheets/sheet6.xml']).replace('encoding="UTF-8"', 'encoding="ISO-8859-1"'));
    });
    expect(refused(latin)).toBe(REFUSALS.encoding);
    const broken = rewrite(base, (all) => {
      all['xl/worksheets/sheet6.xml'] = new Uint8Array([...all['xl/worksheets/sheet6.xml'], 0xff, 0xfe, 0xfd]);
    });
    expect(refused(broken)).toBe(REFUSALS.encoding);
  });

  it('turns `_xHHHH_` into the character it names, once, left to right', () => {
    expect(unescapeExcel('_x0041_')).toBe('A');
    expect(unescapeExcel('_x005F_x0041_')).toBe('_x0041_');
    expect(unescapeExcel('_x005F_x0041_x005F_x0042_')).toBe('_x0041_x0042_');
    expect(unescapeExcel('_x0041__x0042_')).toBe('AB');
    expect(unescapeExcel('a_b_x_ _xZZZZ_ _x41_')).toBe('a_b_x_ _xZZZZ_ _x41_');
    expect(unescapeExcel('_xD83D__xDE00_')).toBe('😀');
  });
});

// --- The work is bounded, not only the bytes (attack review of the import) ------------------------------------------------------

const MS = 1000;
const timed = <T>(run: () => T): { out: T; ms: number } => {
  const t0 = performance.now();
  const out = run();
  return { out, ms: performance.now() - t0 };
};
/** A workbook whose one sheet holds `data` as its `<sheetData>`. */
const withData = (data: string, name = 'Pratiche') => craft({ sheets: [[name, data]] });

describe('rows and cells out of order', () => {
  it('refuses two rows on one line: a preview and an apply could not agree on which one counts', () => {
    expect(refused(withData(xmlRow(2, [['A', 't="inlineStr"', '<is><t>P-001</t></is>']]) + xmlRow(2, [['A', 't="inlineStr"', '<is><t>P-002</t></is>']])))).toBe(REFUSALS.disorder);
  });

  it('refuses a row that goes back, a cell that goes back or repeats, and a cell that sits in another row than its own', () => {
    const cell = (column: string, line: number) => `<c r="${column}${line}" t="inlineStr"><is><t>x</t></is></c>`;
    expect(refused(withData(`<row r="5">${cell('A', 5)}</row><row r="3">${cell('A', 3)}</row>`))).toBe(REFUSALS.disorder);
    expect(refused(withData(`<row r="2">${cell('B', 2)}${cell('A', 2)}</row>`))).toBe(REFUSALS.disorder);
    expect(refused(withData(`<row r="2">${cell('A', 2)}${cell('A', 2)}</row>`))).toBe(REFUSALS.disorder);
    expect(refused(withData(`<row r="2">${cell('A', 9)}</row>`))).toBe(REFUSALS.disorder);
    expect(refused(withData('<row r="0"><c r="A0"/></row>'))).toBe(REFUSALS.disorder);
    expect(refused(withData('<row r="x"><c r="A1"/></row>'))).toBe(REFUSALS.disorder);
  });

  it('reads rows and cells in order, with gaps, and with no r at all', () => {
    const cell = (column: string, line: number) => `<c r="${column}${line}" t="inlineStr"><is><t>${column}${line}</t></is></c>`;
    const sheet = readWorkbookBytes(withData(`<row r="1">${cell('A', 1)}${cell('C', 1)}</row><row r="7">${cell('B', 7)}</row><row><c t="inlineStr"><is><t>no r</t></is></c></row>`)).sheets[0];
    expect(sheet.rows.map((row) => [row.line, [...row.cells.keys()]])).toEqual([[1, [0, 2]], [7, [1]], [8, [0]]]);
  });
});

describe('a workbook made to cost the server time', () => {
  it('refuses elements nested deeper than a workbook is, at once: the parser costs the square of the depth', () => {
    const deep = `<row r="1"><c r="A1">${'<x>'.repeat(200_000)}</c></row>`;
    const { out, ms } = timed(() => refused(withData(deep)));
    expect(out).toBe(REFUSALS.xml);
    expect(ms).toBeLessThan(MS);
    // A depth the parser handles well is still read: the limit is above the deepest real part.
    const ok = `<row r="1"><c r="A1" t="inlineStr"><is><r><t>fine</t></r></is></c></row>`;
    expect(readWorkbookBytes(withData(ok)).sheets[0].rows).toHaveLength(1);
  });

  it('refuses a workbook with more than 32 sheets, or with sheets that share one part, without reading the part again', () => {
    const many = (count: number, same: boolean) => {
      const rels = Array.from({ length: count }, (_, at) => `<Relationship Id="rId${at + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${same ? 1 : at + 1}.xml"/>`).join('');
      const bytes = craft({
        sheets: [['Pratiche', xmlRow(1, [['A', 't="inlineStr"', '<is><t>Codice</t></is>']])]],
        extraParts: {
          'xl/workbook.xml': `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${Array.from({ length: count }, (_, at) => `<sheet name="S${at}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`).join('')}</sheets></workbook>`,
          'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
        },
      });
      return bytes;
    };
    const a = timed(() => refused(many(5_000, true)));
    expect(a.out).toBe(REFUSALS.tooManySheets);
    expect(a.ms).toBeLessThan(MS);
    expect(refused(many(3, true))).toBe(REFUSALS.tooManySheets);
    expect(refused(many(33, false))).toBe(REFUSALS.tooManySheets);
  });

  it('does not take a long or hostile number format for a date, and looks at each format once', () => {
    for (const code of ['[' .repeat(100_000), '"'.repeat(100_000), `${'['.repeat(250)}d`, `${'[a'.repeat(120)}]`, '['.repeat(255)]) {
      const { ms } = timed(() => isDateFormatCode(code));
      expect(ms).toBeLessThan(50);
    }
    expect(isDateFormatCode(`d${'x'.repeat(300)}`)).toBe(false);
    expect([['dd/mm/yyyy', true], ['hh:mm;@', true], ['[h]:mm', true], ['[mm]:ss', true], ['0.00', false], ['General', false], ['"d"0', false], ['\\d0', false], ['[Red]0.00', false], ['[$-409]mmm', true], ['0"d', true], ['0[', false], ['_dd0', true]].map(([code]) => isDateFormatCode(code as string))).toEqual([true, true, true, true, false, false, false, false, false, true, true, false, true]);
    // Twenty thousand cell formats on one custom format: the format is worked out once.
    const xfs = '<xf numFmtId="164"/>'.repeat(20_000);
    const styles = `<numFmts count="1"><numFmt numFmtId="164" formatCode="${'['.repeat(250)}0"/></numFmts><cellXfs count="20000">${xfs}</cellXfs>`;
    const { ms } = timed(() => readWorkbookBytes(craft({ sheets: [['Pratiche', textRow(1, ['Codice'])]], styles })));
    expect(ms).toBeLessThan(MS);
  });

  it('counts an empty row: millions of them are refused fast, and few of them cost nothing', () => {
    const many = withData('<row/>'.repeat(3_000_000));
    const { out, ms } = timed(() => refused(many));
    expect(out).toBe(REFUSALS.tooManyCells);
    expect(ms).toBeLessThan(5 * MS);
    const some = readWorkbookBytes(withData(`${'<row/>'.repeat(40_000)}<row><c t="inlineStr"><is><t>x</t></is></c></row>${'<row r="50000"/>'.slice(0, 0)}`)).sheets[0];
    // The empty rows are not rows: only the one with a cell is kept, and its line counts the empty ones before it.
    expect(some.rows.map((row) => row.line)).toEqual([40_001]);
  });

  it('refuses an archive that names an entry twice', () => {
    const bytes = craft({ sheets: [['Pratiche', textRow(1, ['Codice'])], ['Eventi', textRow(1, ['Codice'])]] });
    const text = Buffer.from(bytes).toString('latin1').split('sheet2.xml').join('sheet1.xml');
    expect(refused(new Uint8Array(Buffer.from(text, 'latin1')))).toBe(REFUSALS.duplicateEntry);
  });

  it('says that a sheet is hidden, read all the same', () => {
    const hidden = (state: string) =>
      craft({
        sheets: [['Pratiche', textRow(1, ['Codice']) + textRow(2, ['P-001'])]],
        extraParts: { 'xl/workbook.xml': `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Pratiche" sheetId="1" ${state} r:id="rId1"/></sheets></workbook>` },
      });
    for (const state of ['state="hidden"', 'state="veryHidden"']) expect(readWorkbookBytes(hidden(state)).sheets[0]).toMatchObject({ hidden: true });
    expect(readWorkbookBytes(hidden('state="visible"')).sheets[0].hidden).toBe(false);
    expect(READ(hidden('state="hidden"')).sheets.practices).toMatchObject({ hidden: true, error: null });
  });
});
