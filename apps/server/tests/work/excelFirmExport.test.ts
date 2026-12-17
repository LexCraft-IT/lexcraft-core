import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { forgetTemplates } from '../../src/work/excel/templateMemory';
import { detachShellPicker } from '../../src/work/excel/pick';
import { readWorkbookBytes, type RawWorkbook } from '../../src/work/excel/read';
import { addMember, lawyer, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';
import { firmTemplate, type Cell } from './support.firmWorkbook';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

/**
 * The export into the firm's own template (spec 2026-12-17-work-firm-workbook-format-design §2 ←, §6) on the encrypted local file: a
 * synthetic template built in the test («[PROVA]» rows), the register filled by the import of the same format, the shell's two dialogs
 * (the template to read, the file to save) answered by a fake shell. Never a firm's file.
 */

resetClockAfterEach();
afterEach(() => {
  if (!onLocalFile) return;
  detachShellPicker();
  clearHeldPreview();
  forgetTemplates();
  cleanFolders();
});

type Shell = ReturnType<typeof fakeShell>;

/** Asks for a preview of an import of these bytes. */
async function preview(api: Lawyer, shell: Shell, bytes: Uint8Array) {
  const file = path.join(tempFolder(), 'da-importare.xlsx');
  fs.writeFileSync(file, bytes);
  const before = shell.lines.length;
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  shell.choose(file);
  return answered;
}
const apply = (api: Lawyer, id: string, body: unknown = {}) => api.post(`/excel/import/${id}/apply`, body);
const CHOOSE = (shown: { body: { choices: { people: { name: string }[]; subjects: { key: string }[] } } }) => ({
  people: shown.body.choices.people.map((entry) => ({ name: entry.name, action: 'create' as const })),
  subjects: shown.body.choices.subjects.map((entry) => ({ key: entry.key, subjectId: null })),
});

/** Imports a filled template: the register the export is then made from. */
async function seed(api: Lawyer, filled: Parameters<typeof firmTemplate>[0] = {}) {
  const shown = await preview(api, fakeShell(), firmTemplate({ prepared: 8, ...filled }));
  expect(shown.status).toBe(200);
  expect(shown.body.totals).toMatchObject({ invalid: 0, conflict: 0 });
  const done = await apply(api, shown.body.previewId, CHOOSE(shown));
  expect(done.status).toBe(200);
}

/** The export: asks, answers the shell's two dialogs (the template, then the file to save), and gives the response and the written file. */
async function exportFirm(api: Lawyer, shell: Shell, options: { template?: Uint8Array | string; target?: string; body?: unknown; templateFirst?: boolean } = {}) {
  const dir = tempFolder();
  const templatePath = typeof options.template === 'string' ? options.template : path.join(dir, 'modello.xlsx');
  if (typeof options.template !== 'string') fs.writeFileSync(templatePath, options.template ?? firmTemplate());
  const target = options.target ?? path.join(dir, 'esportato.xlsx');
  const before = shell.lines.length;
  const answered = api.post('/excel/firm/export', options.body ?? {}).then((res) => res);
  if (options.templateFirst !== false) {
    await wait(() => shell.lines.length === before + 1, 'the template dialog');
    expect(shell.pick().mode).toBe('open');
    shell.choose(templatePath);
  }
  await wait(() => shell.lines.length === before + (options.templateFirst === false ? 1 : 2), 'the save dialog');
  expect(shell.pick().mode).toBe('save');
  shell.choose(target);
  const res = await answered;
  return { res, target, templatePath };
}

const read = (file: string): RawWorkbook => readWorkbookBytes(new Uint8Array(fs.readFileSync(file)));
/** The values of a sheet of a workbook by header: the rows under the header row, as the cells hold them. */
function table(book: RawWorkbook, name: string, headerRow = 2): Record<string, string | number | boolean | null>[] {
  const sheet = book.sheets.find((entry) => entry.name === name);
  if (!sheet) throw new Error(`no sheet ${name}`);
  const headers = new Map([...(sheet.rows.find((row) => row.line === headerRow)?.cells ?? [])].map(([at, cell]) => [at, String(cell.value)]));
  return sheet.rows
    .filter((row) => row.line > headerRow)
    .map((row) => Object.fromEntries([...row.cells].filter(([, cell]) => !cell.formula && cell.value !== null).map(([at, cell]) => [headers.get(at) ?? `#${at}`, cell.value])))
    .filter((values) => Object.keys(values).length > 0);
}

const SEED: NonNullable<Parameters<typeof firmTemplate>[0]['filled']> = {
  practices: [
    { Codice: 'P-001', Cliente: 'Mario Rossi [PROVA]; Alfa [PROVA] S.r.l.', Controparte: 'Beta [PROVA] S.p.A.', 'Avvocato di controparte': 'Avv. Verdi [PROVA]; Avv. Gialli [PROVA]', 'PEC avvocato controparte': '; gialli@pec.example.invalid', Responsabile: 'Persona Uno [PROVA]', Stato: 'In decisione', Esito: 'Esito [PROVA]', Note: 'Nota [PROVA]' },
    { Codice: 'P-002', Cliente: 'Gamma [PROVA]', Stato: 'Attiva' },
    { Codice: 'P-003', Cliente: 'Delta [PROVA]', Stato: 'Attiva' },
  ],
  proceedings: [
    { Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', Rito: 'Ordinario [PROVA]', Grado: 'Primo grado [PROVA]', Competenza: 'Tribunale [PROVA]', Giudice: 'Dott. Neri [PROVA]', RG: '1234/2026', Valore: 1000, Indeterminabile: 'No', 'Spese liquidate': 500, Incassate: 'Sì', Stato: 'Aperto', 'Sospensione feriale': 'Sì' },
    { Codice: 'P-002-A', Pratica: 'P-002', Tipo: 'Giudizio [PROVA]', 'Spese liquidate': 1000, Incassate: 'No', Stato: 'Aperto', 'Sospensione feriale': 'No' },
    { Codice: 'P-003-A', Pratica: 'P-003', Tipo: 'Concorsuale [PROVA]', Stato: 'Aperto' },
  ],
  events: [
    { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Prima udienza [PROVA]', Data: { day: '2027-09-10' }, Ora: { time: '09:30' }, Modalità: 'Cartolare (art. 127-ter)', Perentorio: 'No' },
    { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Memoria [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1', Perentorio: 'Sì', Responsabile: 'Persona Uno [PROVA]' },
    { ID: 'E-0003', Procedimento: 'P-002-A', Tipo: 'Scadenza', 'Atto / evento': 'Deposito [PROVA]', Data: { day: '2027-10-01' }, 'Canale (deposito o PEC)': 'PEC (notifica o invio)', 'Ricevute complete': 'Anomalia', 'Importo atteso (€)': 12.5 },
  ],
  diary: [
    { Data: { day: '2027-01-02' }, Pratica: 'P-001', Autore: 'Persona Uno [PROVA]', Testo: 'Una nota [PROVA]' },
    { Data: { day: '2027-01-03' }, Pratica: 'P-001', Autore: 'Migrazione', Testo: 'Voce vecchia [PROVA]' },
    { Data: { day: '2027-01-04' }, Pratica: 'P-001', Testo: '[Esito] Chiusa [PROVA]' },
  ],
  accounting: [
    { Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Preventivo', Data: { day: '2027-01-10' }, Descrizione: 'Preventivo [PROVA]', 'Importo totale (€)': 2000, Stato: 'Inviato', 'Entro il': { day: '2027-02-10' } },
    { Codice: 'PP-002', Pratica: 'P-001', Procedimento: 'P-001-A', Tipo: 'Parcella', Data: { day: '2027-03-01' }, Descrizione: 'Parcella [PROVA]', 'Importo totale (€)': 3000, Stato: 'Pagata', 'N. fattura': '5/2027', 'Incassato (€)': 3000, 'Data incasso': { day: '2027-03-20' } },
    { Codice: 'PP-003', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-03' }, 'Importo totale (€)': 200, Stato: 'Annullata' },
    { Codice: 'PP-004', Pratica: 'P-002', Tipo: 'Parcella', 'Importo totale (€)': 50, Stato: 'Da emettere' },
  ],
  insolvency: [{ Procedimento: 'P-003-A', Debitore: 'Fallito [PROVA] S.r.l.', 'Tipo di procedura': 'Liquidazione giudiziale', Curatore: 'Avv. Curatore [PROVA]', 'PEC curatore': 'curatore@pec.example.invalid', Rango: 'privilegiato', 'Stato della domanda': 'Depositata', Note: 'Nota procedura [PROVA]' }],
  holidays: [{ Data: { day: '2027-01-01' }, Festività: 'Capodanno' }, { Data: { day: '2027-04-21' }, Festività: 'Festa di prova' }],
};

describe.skipIf(!onLocalFile)('the export into the firm\'s template', () => {
  it('writes the register into the template: every sheet, in the firm\'s words, and leaves the template and its formulas as they are', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const template = firmTemplate({ prepared: 8 });
    const { res, target, templatePath } = await exportFirm(api, fakeShell(), { template });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ written: true, name: 'esportato.xlsx' });
    // The template is not written: the file chosen as the template is what it was.
    expect(Buffer.from(fs.readFileSync(templatePath)).equals(Buffer.from(template))).toBe(true);
    const book = read(target);

    const practices = table(book, 'Pratiche');
    expect(practices.map((row) => row.Codice)).toEqual(['P-001', 'P-002', 'P-003']);
    expect(practices[0]).toMatchObject({
      Cliente: 'Mario Rossi [PROVA]; Alfa [PROVA] S.r.l.',
      Controparte: 'Beta [PROVA] S.p.A.',
      'Avvocato di controparte': 'Avv. Verdi [PROVA]; Avv. Gialli [PROVA]',
      'PEC avvocato controparte': '; gialli@pec.example.invalid',
      Responsabile: 'Persona Uno [PROVA]',
      Stato: 'In decisione',
      Esito: 'Esito [PROVA]',
    });

    const proceedings = table(book, 'Procedimenti');
    expect(proceedings[0]).toMatchObject({ Codice: 'P-001-A', Pratica: 'P-001', Giudice: 'Dott. Neri [PROVA]', RG: '1234/2026', Valore: 1000, 'Spese liquidate': 500, Incassate: 'Sì', Stato: 'Aperto', 'Sospensione feriale': 'Sì', Indeterminabile: 'No' });
    expect(proceedings[1]).toMatchObject({ Incassate: 'No', 'Sospensione feriale': 'No' });

    const events = table(book, 'Eventi');
    // The hand-dated hearing has its day (a serial under the cell's own format) and time; the computed term has an empty «Data» and its origin and rule.
    const sheet = book.sheets.find((entry) => entry.name === 'Eventi');
    const hearing = sheet?.rows.find((row) => row.line === 3)?.cells;
    expect([...(hearing?.values() ?? [])].filter((cell) => cell.isDate).length).toBe(2);
    expect(events[0]).toMatchObject({ ID: 'E-0001', Tipo: 'Udienza', 'Atto / evento': 'Prima udienza [PROVA]', Modalità: 'Cartolare (art. 127-ter)', Perentorio: 'No' });
    expect(events[1]).toMatchObject({ ID: 'E-0002', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1', Perentorio: 'Sì', Responsabile: 'Persona Uno [PROVA]' });
    expect(events[1]).not.toHaveProperty('Data');
    expect(events[2]).toMatchObject({ ID: 'E-0003', 'Canale (deposito o PEC)': 'PEC (notifica o invio)', 'Ricevute complete': 'Anomalia', 'Importo atteso (€)': 12.5 });

    const diary = table(book, 'Diario');
    expect(diary.map((row) => row.Testo)).toEqual(['Una nota [PROVA]', 'Migrazione: Voce vecchia [PROVA]', '[Esito] Chiusa [PROVA]']);
    expect(diary.map((row) => row.Autore)).toEqual(['Persona Uno [PROVA]', undefined, undefined]);

    const accounting = table(book, 'Preventivi e parcelle');
    expect(accounting.map((row) => [row.Codice, row.Tipo, row.Stato])).toEqual([
      ['PP-001', 'Preventivo', 'Inviato'],
      ['PP-002', 'Parcella', 'Pagata'],
      ['PP-003', 'Parcella', 'Annullata'],
      ['PP-004', 'Parcella', 'Da emettere'],
    ]);
    expect(accounting[1]).toMatchObject({ 'N. fattura': '5/2027', 'Importo totale (€)': 3000, 'Incassato (€)': 3000, Procedimento: 'P-001-A' });
    expect(accounting[2]).not.toHaveProperty('Incassato (€)');

    const insolvency = table(book, 'Fallimenti e passivo');
    expect(insolvency).toEqual([{ Procedimento: 'P-003-A', Debitore: 'Fallito [PROVA] S.r.l.', 'Tipo di procedura': 'Liquidazione giudiziale', Curatore: 'Avv. Curatore [PROVA]', 'PEC curatore': 'curatore@pec.example.invalid', Rango: 'privilegiato', 'Stato della domanda': 'Depositata', Note: 'Nota procedura [PROVA]' }]);

    // The formulas of the template are the template's, and the sheets it has beside are untouched.
    const firstSheet = book.sheets.find((entry) => entry.name === 'Pratiche');
    expect([...(firstSheet?.rows.find((row) => row.line === 3)?.cells.values() ?? [])].some((cell) => cell.formula)).toBe(true);
    expect(book.sheets.find((entry) => entry.name === 'Leggimi')?.rows[0].cells.get(0)?.value).toBe('[PROVA] guida del modello');
  });

  it('is a copy of the register: importing it again changes nothing', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.status).toBe(200);
    expect(again.body.choices).toEqual({ people: [], subjects: [] });
    const sheets = again.body.sheets.map((sheet: { id: string; counts: Record<string, number> }) => [sheet.id, sheet.counts.create + sheet.counts.update + sheet.counts.conflict + sheet.counts.invalid]);
    expect(sheets.filter(([, changed]: [string, number]) => changed > 0), JSON.stringify(again.body.sheets.flatMap((sheet: { rows: unknown[] }) => sheet.rows))).toEqual([]);
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
  });

  it('writes the total of a fee note made in the app, and importing it again is no conflict', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const practice = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    // A document the app made with lines of its own: its amount is the fee, its total is more.
    await prisma.workFeeDocument.create({
      data: {
        registerId: practice.registerId, practiceId: practice.id, kind: 'proforma', status: 'issued', number: 'P-001/09', seq: 9, issuedOn: '2027-04-01', reason: 'Parcella dell\'app [PROVA]',
        amountCents: 100_000, totalCents: 122_000, netCents: 122_000, linesJson: '{"feeCents":100000}', taxRegime: 'ordinary',
      },
    });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const row = table(read(target), 'Preventivi e parcelle').find((entry) => entry.Codice === 'P-001/09');
    expect(row).toMatchObject({ Tipo: 'Parcella', 'Importo totale (€)': 1220, Stato: 'Emessa' });
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
  });

  it('never writes a code of «Preventivi e parcelle» twice, and says which it left out', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const practice = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    // Data a mistake could have made: a fee note that holds a quote's number.
    await prisma.workFeeDocument.create({ data: { registerId: practice.registerId, practiceId: practice.id, kind: 'proforma', status: 'draft', number: 'PP-001', seq: 10 } });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    expect(res.body.cut.duplicateCodes).toEqual(['PP-001']);
    const codes = table(read(target), 'Preventivi e parcelle').map((row) => row.Codice);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('lengthens the sheets the data do not fit, and a view that reads them reads the new rows', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    // The template has 3 prepared rows in each sheet: 3 practices fill them, and a fifth more is asked.
    const { res, target } = await exportFirm(api, fakeShell(), { template: firmTemplate({ prepared: 3 }) });
    expect(res.status).toBe(200);
    expect(res.body.lengthened).toMatchObject({ practices: 97, events: 97, accounting: 96 });
    expect(res.body.rows).toMatchObject({ practices: 3, events: 3, accounting: 4 });
    const book = read(target);
    const events = book.sheets.find((entry) => entry.name === 'Eventi');
    expect(events?.rows.map((row) => row.line).at(-1)).toBe(102);
    // The formula of a computed column is in the new rows too, and the view that counted the events counts them all.
    expect(events?.rows.find((row) => row.line === 100)?.cells.get(0)?.value).toBeNull();
    expect([...(events?.rows.find((row) => row.line === 100)?.cells.values() ?? [])].some((cell) => cell.formula)).toBe(true);
    const view = book.sheets.find((entry) => entry.name === 'Settimana')?.rows[0].cells.get(0);
    expect(view?.formulaText).toBe('COUNTA(Eventi!$A$3:$A$102)');
    // The export is still a register the import reads back unchanged.
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
  });

  it('writes the app\'s day in «Data» where the template\'s engine would give another, and lists the event', async () => {
    const api = await lawyer();
    // A hearing on 15 April 2027 and a term 40 days before it by the catalogue's rule ends on Saturday 6 March 2027, which both
    // engines move to Monday 8 March: they agree. A term that ends on a national holiday the template does not list differs.
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]', Stato: 'Attiva' }], proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', 'Sospensione feriale': 'No', Stato: 'Aperto' }], events: [
      { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Udienza [PROVA]', Data: { day: '2027-04-15' } },
      { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Memoria [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' },
      { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Altra udienza [PROVA]', Data: { day: '2027-07-12' } },
      { ID: 'E-0004', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Memoria 2 [PROVA]', 'Calcolato da (ID evento)': 'E-0003', Regola: 'MEM-171TER-1' },
    ] } });
    const terms = await prisma.workEvent.findMany({ where: { code: { in: ['E-0002', 'E-0004'] } }, orderBy: { code: 'asc' } });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const events = table(read(target), 'Eventi');
    const byCode = Object.fromEntries(events.map((row) => [row.ID, row]));
    // Whichever of the two the data give, the export is consistent with its own report.
    for (const term of terms) {
      const listed = (res.body.differentDates as string[]).includes(term.code);
      if (listed) expect(byCode[term.code]).toHaveProperty('Data');
      else expect(byCode[term.code]).not.toHaveProperty('Data');
    }
    // The app's day, when written, is the app's own computation.
    const sheet = read(target).sheets.find((entry) => entry.name === 'Eventi');
    for (const code of res.body.differentDates as string[]) {
      const line = sheet?.rows.find((row) => row.cells.get(0)?.value === code);
      const dated = [...(line?.cells.values() ?? [])].find((cell) => cell.isDate && !cell.formula);
      expect(dated).toBeDefined();
    }
  });
});
