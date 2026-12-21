import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { SHEETS, headerText, sheetOf } from '../../src/work/excel/layout';
import { MAX_CELL_CHARS, MAX_DATA_ROWS, WorkbookTooLargeError, columnLetters, instantToSerial, writeWorkbook, xmlText, type Row } from '../../src/work/excel/xlsx';
import { cellOf, headers, parts, readWorkbook } from './support.excel';

/** The writer of a new workbook (spec §5.10), checked with an independent reader and on the raw parts. Pure: runs in the server job too. */

// Invented data: nothing here is a real client.
const PRACTICE: Row = {
  code: 'P-001', parties: 'Cliente: Cliente Alfa; Controparte: Controparte Beta & Figli <srl>', responsible: 'Avv. Gamma', status: 'in_decision', quoteStatus: 'sent',
  quoteAmountCents: 123_456, insolvencyProcedure: true, notes: 'Prima riga\nseconda riga', nextDate: '2027-03-10', daysLeft: -5, alarm: 'Scaduto',
};
const PROCEEDING: Row = { code: 'P-001-A', practice: 'P-001', type: 'Giudizio ordinario', area: 'judicial', court: 'Tribunale di Prova', valueCents: 5_000_000, valueIndeterminable: false, status: 'open', summerSuspension: 'yes', docketNumber: '123/2026' };
const EVENT: Row = {
  code: 'E-0001', proceeding: 'P-001-A', practice: 'P-001', type: 'hearing', title: 'Prima udienza', date: '2026-12-31', time: '09:30', status: 'to_do', mode: 'remote',
  peremptory: true, noticeDays: 7, expectedAmountCents: 1_000, computedDate: '2027-01-15', effectiveDate: '2027-01-15', daysLeft: 43, alarm: null,
};
const DATA = {
  practices: [PRACTICE],
  proceedings: [PROCEEDING],
  events: [EVENT, { code: 'E-0002', proceeding: 'P-001-A', type: 'deadline', title: 'Memoria', origin: 'E-0001', rule: 'MEM-171TER-1', computedDate: '2026-11-21', effectiveDate: '2026-11-21', status: 'filed', doneDate: '2026-11-20' }],
  diary: [{ practice: 'P-001', date: '2026-12-01', author: 'Avv. Gamma', text: 'Telefonata con il cliente', kind: 'note' }],
  rules: [{ code: 'MEM-171TER-1', description: 'Prima memoria', reference: 'art. 171-ter c.p.c.', direction: 'backward', quantity: 40, unit: 'days', summerSuspension: true, holidayPolicy: 'anticipate', saturdayIsHoliday: true, followsPostponement: true, origin: 'lexcraft', validated: true, validatedAt: new Date('2026-11-28T10:00:00Z'), validatedBy: 'Avv. Gamma' }],
  holidays: [{ date: '2026-12-08', label: 'Immacolata', court: null }, { date: '2027-01-20', label: 'Patrono', court: 'Tribunale di Prova' }],
  lists: [{ list: 'proceeding_types', value: 'Giudizio ordinario', position: 0, area: 'judicial' }, { list: 'courts', value: 'Tribunale di Prova', position: 0 }],
} satisfies Partial<Record<(typeof SHEETS)[number]['id'], Row[]>>;

describe('a new workbook', () => {
  it('is a zip that opens, with the package parts a reader needs', async () => {
    const bytes = writeWorkbook(DATA);
    expect(Buffer.from(bytes.subarray(0, 2)).toString()).toBe('PK');
    const files = parts(bytes);
    expect(Object.keys(files)).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
      ...Array.from({ length: 7 }, (_, at) => `xl/worksheets/sheet${at + 1}.xml`),
    ]);
    for (const [name, xml] of Object.entries(files)) expect({ name, declaration: xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>') }).toEqual({ name, declaration: true });
    expect(files['docProps/core.xml']).toContain('LexCraft layout 1');
    const workbook = await readWorkbook(bytes);
    expect(workbook.worksheets).toHaveLength(7);
  });

  it('has every sheet of the layout, in order, with its Italian headers (the computed ones marked) in the first row', async () => {
    const workbook = await readWorkbook(writeWorkbook(DATA));
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Pratiche', 'Procedimenti', 'Eventi', 'Diario', 'Regole', 'Festivi', 'Elenchi']);
    for (const sheet of SHEETS.filter((candidate) => !candidate.onRequest)) {
      expect(headers(workbook.getWorksheet(sheet.name)!)).toEqual(sheet.columns.map((column) => headerText(sheet, column)));
    }
    const events = headers(workbook.getWorksheet('Eventi')!);
    expect(events).toContain('Data effettiva (calcolato)');
    expect(events).toContain('Titolo');
    expect(events).not.toContain('Titolo (calcolato)');
  });

  it('writes an empty workbook with its headers only', async () => {
    const workbook = await readWorkbook(writeWorkbook({}));
    expect(workbook.worksheets).toHaveLength(7);
    for (const sheet of workbook.worksheets) expect(sheet.rowCount).toBe(1);
  });

  it('round-trips the values: text, labels, booleans, integers, money, days, times and instants', async () => {
    const workbook = await readWorkbook(writeWorkbook(DATA));
    const practices = workbook.getWorksheet('Pratiche')!;
    const cell = (header: string) => cellOf(practices, header, 2).value;
    expect(cell('Codice')).toBe('P-001');
    expect(cell('Parti (calcolato)')).toBe('Cliente: Cliente Alfa; Controparte: Controparte Beta & Figli <srl>');
    expect(cell('Responsabile')).toBe('Avv. Gamma');
    expect(cell('Collaboratore')).toBeNull();
    expect(cell('Note')).toBe('Prima riga\nseconda riga');
    expect(cell('Stato')).toBe('In decisione');
    expect(cell('Stato del preventivo')).toBe('Inviato');
    expect(cell('Importo del preventivo')).toBe(1234.56);
    expect(cell('Procedura concorsuale')).toBe(true);
    expect(cell('Giorni alla prossima data (calcolato)')).toBe(-5);
    expect(cell('Allarme (calcolato)')).toBe('Scaduto');
    expect((cell('Prossima data (calcolato)') as Date).toISOString().slice(0, 10)).toBe('2027-03-10');

    const events = workbook.getWorksheet('Eventi')!;
    const event = (header: string, row = 2) => cellOf(events, header, row).value;
    expect(event('Tipo')).toBe('Udienza');
    expect(event('Stato')).toBe('Da fare');
    expect(event('Modalità')).toBe('Da remoto');
    expect(event('Perentorio')).toBe(true);
    expect(event('Giorni di preavviso')).toBe(7);
    expect(event('Importo atteso')).toBe(10);
    expect((event('Data') as Date).toISOString().slice(0, 10)).toBe('2026-12-31');
    // A time of day: the fraction of the day, read as the 1899 date Excel gives it.
    const time = event('Ora') as Date;
    expect([time.getUTCHours(), time.getUTCMinutes()]).toEqual([9, 30]);
    expect((event('Data calcolata (calcolato)') as Date).toISOString().slice(0, 10)).toBe('2027-01-15');
    expect(event('Evento di partenza', 3)).toBe('E-0001');
    expect(event('Regola', 3)).toBe('MEM-171TER-1');
    expect(event('Allarme (calcolato)')).toBeNull();

    const rules = workbook.getWorksheet('Regole')!;
    expect(cellOf(rules, 'Direzione', 2).value).toBe('Indietro');
    expect(cellOf(rules, 'Unità', 2).value).toBe('Giorni');
    expect(cellOf(rules, 'Origine (calcolato)', 2).value).toBe('Catalogo LexCraft');
    expect(cellOf(rules, 'Validata (calcolato)', 2).value).toBe(true);
    // 2026-11-28 10:00 UTC is 11:00 in Rome: the instant is written on Rome's clock.
    const validated = cellOf(rules, 'Validata il (calcolato)', 2).value as Date;
    expect(validated.toISOString().slice(0, 16)).toBe('2026-11-28T11:00');

    const lists = workbook.getWorksheet('Elenchi')!;
    expect(cellOf(lists, 'Elenco', 2).value).toBe('Tipi di procedimento');
    expect(cellOf(lists, 'Area', 2).value).toBe('Giudiziale');
    expect(cellOf(lists, 'Posizione', 3).value).toBe(0);
    expect(cellOf(workbook.getWorksheet('Festivi')!, 'Ufficio giudiziario', 2).value).toBeNull();
    expect(cellOf(workbook.getWorksheet('Festivi')!, 'Ufficio giudiziario', 3).value).toBe('Tribunale di Prova');
    expect(cellOf(workbook.getWorksheet('Diario')!, 'Testo', 2).value).toBe('Telefonata con il cliente');
  });

  it('writes a day as a date serial under a date format, a time as a fraction, money as euro under a money format', () => {
    const files = parts(writeWorkbook(DATA));
    const events = files['xl/worksheets/sheet3.xml'];
    // Eventi: A code, B proceeding, C practice, D type, E title, F date, G time … 2026-12-31 is serial 46387, 09:30 is 9.5/24.
    expect(events).toMatch(/<c r="F2" s="\d+"><v>46387<\/v><\/c>/);
    expect(events).toMatch(/<c r="G2" s="\d+"><v>0\.3958333333333333<\/v><\/c>/);
    expect(events).not.toMatch(/<c r="F2"[^>]*t="inlineStr"/);
    const practices = files['xl/worksheets/sheet1.xml'];
    expect(practices).toMatch(/<c r="H2" s="\d+"><v>1234\.56<\/v><\/c>/);
    const styles = files['xl/styles.xml'];
    expect(styles).toContain('formatCode="dd/mm/yyyy"');
    expect(styles).toContain('formatCode="hh:mm"');
    // The cell F2's style is a date format: its xf names numFmtId 164.
    const xfs = [...styles.matchAll(/<xf numFmtId="(\d+)"[^>]*\/>/g)].map((match) => Number(match[1]));
    const style = Number(/<c r="F2" s="(\d+)"/.exec(events)![1]);
    expect(xfs[style + 1]).toBe(164); // xfs[0] is the cellStyleXfs entry
  });

  it('writes no formula anywhere and no shared string: values only', () => {
    const files = parts(writeWorkbook({ ...DATA, log: [{ at: new Date('2027-03-10T09:15:30Z'), entity: 'Pratiche', code: 'P-001', field: 'Stato', before: null, after: 'Attiva', source: 'app' }] }));
    for (const [name, xml] of Object.entries(files)) {
      expect({ name, formula: /<f[ >\/]/.test(xml) }).toEqual({ name, formula: false });
      expect({ name, shared: xml.includes('sharedStrings') }).toEqual({ name, shared: false });
    }
  });
});

describe('a text a spreadsheet could read as a formula', () => {
  const TEXTS = ['=1+1', '+1+1', '-1+1', '@SUM(A1:A2)', '\t=1+1', '\r=1+1', '\n=1+1', '＝1+1', '＋1', '－1', '＠SUM(1)', "=HYPERLINK(\"http://example.invalid\",\"x\")", "=cmd|' /C calc'!A0", '  =1+1'];

  it('is stored as a string in every cell kind, and read back as that text', async () => {
    const bytes = writeWorkbook({ practices: TEXTS.map((text, at) => ({ code: `P-${String(at + 1).padStart(3, '0')}`, parties: text, responsible: text, notes: text, alarm: text })) });
    const files = parts(bytes);
    const xml = files['xl/worksheets/sheet1.xml'];
    expect(xml).not.toMatch(/<f[ >\/]/);
    const workbook = await readWorkbook(bytes);
    const sheet = workbook.getWorksheet('Pratiche')!;
    TEXTS.forEach((text, at) => {
      for (const header of ['Parti (calcolato)', 'Responsabile', 'Note', 'Allarme (calcolato)']) {
        const cell = cellOf(sheet, header, at + 2);
        expect({ header, text, type: cell.type }).toEqual({ header, text, type: ExcelJS.ValueType.String });
        expect(cell.value).toBe(text.replace(/\r/g, '\r'));
      }
    });
    // Each of those cells is an inline string, and its style says «quote prefix», so retyping it in Excel does not make a formula.
    const cells = [...xml.matchAll(/<c r="([BCIM])(\d+)" s="(\d+)" t="inlineStr">/g)].filter((match) => Number(match[2]) >= 2);
    expect(cells.length).toBe(TEXTS.length * 4);
    const styles = parts(bytes)['xl/styles.xml'];
    const xfs = [...styles.matchAll(/<xf numFmtId="\d+"[^>]*\/>/g)].map((match) => match[0]).slice(1);
    for (const cell of cells) expect({ cell: cell[0], quoted: xfs[Number(cell[3])].includes('quotePrefix="1"') }).toEqual({ cell: cell[0], quoted: true });
  });

  it('does not flag an ordinary text with the quote prefix', () => {
    const files = parts(writeWorkbook({ practices: [{ code: 'P-001', responsible: 'Rossi' }] }));
    const style = Number(/<c r="C2" s="(\d+)"/.exec(files['xl/worksheets/sheet1.xml'])![1]);
    const xfs = [...files['xl/styles.xml'].matchAll(/<xf numFmtId="\d+"[^>]*\/>/g)].map((match) => match[0]).slice(1);
    expect(xfs[style]).not.toContain('quotePrefix');
  });
});

describe('characters', () => {
  it('keeps what XML can carry: markup characters, accents, emoji, tabs, line breaks, edges of spaces', async () => {
    const text = '  <b>"A" & \'B\'</b> àèìòù €  😀\ttab\nnew\r\nline  ';
    const workbook = await readWorkbook(writeWorkbook({ practices: [{ code: 'P-001', notes: text }] }));
    expect(cellOf(workbook.getWorksheet('Pratiche')!, 'Note', 2).value).toBe(text.replace(/\r\n/g, '\r\n'));
  });

  it('replaces what XML 1.0 cannot carry, with U+FFFD, and keeps the rest of the text', async () => {
    expect(xmlText('a\u0000b\u0001c\u001Fd￾e￿f')).toBe('a�b�c�d�e�f');
    expect(xmlText('lone\uD800high')).toBe('lone�high');
    expect(xmlText('lone\uDC00low')).toBe('lone�low');
    expect(xmlText('pair😀ok')).toBe('pair😀ok');
    const workbook = await readWorkbook(writeWorkbook({ practices: [{ code: 'P-001', notes: 'x\u0001y\uD800z' }] }));
    expect(cellOf(workbook.getWorksheet('Pratiche')!, 'Note', 2).value).toBe('x�y�z');
  });

  it('writes Excel\'s own escape `_x0041_` so that it stays the text it is, not the letter A', async () => {
    expect(xmlText('_x0041_')).toBe('_x005F_x0041_');
    expect(xmlText('_x005F_')).toBe('_x005F_x005F_');
    expect(xmlText('a_b_x_')).toBe('a_b_x_');
    // Sequences that touch each other share an underscore: each one is escaped, or Excel reads the second as an escape.
    expect(xmlText('_x0041_x0042_')).toBe('_x005F_x0041_x005F_x0042_');
    expect(xmlText('_x0041__x0042_')).toBe('_x005F_x0041__x005F_x0042_');
    expect(xmlText('_x0041_x0042_x0043_')).toBe('_x005F_x0041_x005F_x0042_x005F_x0043_');
    // The writer's output holds the escaped form; Excel and LibreOffice read it back as the text (the LibreOffice test checks
    // that). `exceljs` does not decode the escape, so what it shows here is the stored form.
    const bytes = writeWorkbook({ practices: [{ code: 'P-001', notes: 'letter _x0041_ and _x005F_ and _x000D_' }] });
    expect(parts(bytes)['xl/worksheets/sheet1.xml']).toContain('letter _x005F_x0041_ and _x005F_x005F_ and _x005F_x000D_');
  });

  it('cuts a text at the 32,767 characters a cell holds', async () => {
    const workbook = await readWorkbook(writeWorkbook({ practices: [{ code: 'P-001', notes: 'x'.repeat(MAX_CELL_CHARS + 500) }] }));
    expect(String(cellOf(workbook.getWorksheet('Pratiche')!, 'Note', 2).value)).toHaveLength(MAX_CELL_CHARS);
  });

  it('names columns as a spreadsheet does', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetters)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});

describe('a value of the wrong shape', () => {
  it('is written as text, never dropped and never as a wrong number', async () => {
    const workbook = await readWorkbook(
      writeWorkbook({
        events: [{ code: 'E-0001', proceeding: 'P-001-A', type: 'hearing', title: 'x', date: 'domani', time: '25:99', noticeDays: 1.5, paidAmountCents: Number.NaN, peremptory: 'sì' as unknown as boolean, status: 'not_a_state' }],
      }),
    );
    const events = workbook.getWorksheet('Eventi')!;
    expect(cellOf(events, 'Data', 2).value).toBe('domani');
    expect(cellOf(events, 'Ora', 2).value).toBe('25:99');
    expect(cellOf(events, 'Giorni di preavviso', 2).value).toBe('1.5');
    expect(cellOf(events, 'Perentorio', 2).value).toBe('sì');
    // A value the list does not know is shown as it is.
    expect(cellOf(events, 'Stato', 2).value).toBe('not_a_state');
    expect(cellOf(events, 'Importo pagato', 2).value).toBe('NaN');
  });

  it('refuses a sheet with more rows than a workbook holds', () => {
    expect(() => writeWorkbook({ practices: new Array(MAX_DATA_ROWS + 1).fill({}) })).toThrow(WorkbookTooLargeError);
  });
});

describe('the log sheet (spec §5.4)', () => {
  const LOG: Row = { at: new Date('2027-03-10T09:15:30Z'), author: 'Avv. Gamma', entity: 'Pratiche', code: 'P-001', field: 'Stato', before: 'Attiva', after: 'Chiusa', source: 'app' };

  it('is written only when asked', async () => {
    const without = await readWorkbook(writeWorkbook(DATA));
    expect(without.getWorksheet('Registro')).toBeUndefined();
    const withLog = await readWorkbook(writeWorkbook({ ...DATA, log: [LOG] }));
    expect(withLog.worksheets.map((sheet) => sheet.name).at(-1)).toBe('Registro');
    expect(withLog.worksheets).toHaveLength(8);
    // Asked and empty: the sheet is there, with its headers.
    const empty = await readWorkbook(writeWorkbook({ log: [] }));
    expect(headers(empty.getWorksheet('Registro')!)).toEqual(sheetOf('log').columns.map((column) => column.header));
  });

  it('holds date and time, author, sheet, code, field, before, after and source, on Rome\'s clock', async () => {
    const sheet = (await readWorkbook(writeWorkbook({ log: [LOG] }))).getWorksheet('Registro')!;
    expect(headers(sheet)).toEqual(['Data e ora (Roma)', 'Autore', 'Foglio', 'Codice', 'Campo', 'Valore prima', 'Valore dopo', 'Origine']);
    // 09:15:30 UTC on 10 March 2027 is 10:15:30 in Rome (winter time).
    expect((cellOf(sheet, 'Data e ora (Roma)', 2).value as Date).toISOString()).toBe('2027-03-10T10:15:30.000Z');
    expect([cellOf(sheet, 'Autore', 2).value, cellOf(sheet, 'Foglio', 2).value, cellOf(sheet, 'Codice', 2).value, cellOf(sheet, 'Campo', 2).value]).toEqual(['Avv. Gamma', 'Pratiche', 'P-001', 'Stato']);
    expect([cellOf(sheet, 'Valore prima', 2).value, cellOf(sheet, 'Valore dopo', 2).value, cellOf(sheet, 'Origine', 2).value]).toEqual(['Attiva', 'Chiusa', 'App']);
  });

  it('turns an instant into Rome\'s wall clock in summer and winter, and refuses a date that is not one', () => {
    const at = (iso: string) => instantToSerial(new Date(iso));
    // 1 January 2027 is serial 46388.
    expect(at('2027-03-10T09:15:30Z')).toBeCloseTo(46_456 + (10 * 3600 + 15 * 60 + 30) / 86_400, 9);
    expect(at('2027-07-10T09:15:30Z')).toBeCloseTo(46_578 + (11 * 3600 + 15 * 60 + 30) / 86_400, 9);
    // 23:30 UTC on New Year's Eve is already the next day in Rome.
    expect(at('2027-12-31T23:30:00Z')).toBeCloseTo(46_753 + (30 * 60) / 86_400, 9);
    expect(instantToSerial(new Date('nope'))).toBeNull();
  });
});

describe('determinism', () => {
  const log: Row[] = [{ at: new Date('2027-03-10T09:15:30Z'), entity: 'Pratiche', code: 'P-001', field: 'Stato', after: 'Attiva', source: 'app' }];

  it('gives the same bytes for the same rows, at another time', async () => {
    const first = writeWorkbook({ ...DATA, log });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = writeWorkbook({ ...DATA, log });
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
  });

  it('gives the same bytes in another time zone of the machine, with a fixed timestamp inside the zip', () => {
    const previous = process.env.TZ;
    try {
      const made: string[] = [];
      for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Europe/Rome', 'Pacific/Auckland']) {
        process.env.TZ = zone;
        made.push(Buffer.from(writeWorkbook({ ...DATA, log })).toString('base64'));
      }
      expect(new Set(made).size).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
    const bytes = writeWorkbook(DATA);
    // The local file headers' DOS date and time: 1980-01-01 00:00:00, every entry.
    let count = 0;
    for (let at = 0; at + 12 < bytes.length; at += 1) {
      if (bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 3 && bytes[at + 3] === 4) {
        const time = bytes[at + 10] | (bytes[at + 11] << 8);
        const date = bytes[at + 12] | (bytes[at + 13] << 8);
        expect([time, date]).toEqual([0, (0 << 9) | (1 << 5) | 1]);
        count += 1;
      }
    }
    expect(count).toBe(14);
  });

  it('keeps the rows in the order they are given', async () => {
    const rows = ['P-003', 'P-001', 'P-002'].map((code) => ({ code }));
    const sheet = (await readWorkbook(writeWorkbook({ practices: rows }))).getWorksheet('Pratiche')!;
    expect([2, 3, 4].map((row) => cellOf(sheet, 'Codice', row).value)).toEqual(['P-003', 'P-001', 'P-002']);
  });
});
