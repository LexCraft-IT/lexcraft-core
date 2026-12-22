import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { detachShellPicker } from '../../src/work/excel/pick';
import { readWorkbookBytes, type RawWorkbook } from '../../src/work/excel/read';
import { addMember, lawyer, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';
import { cleanFolders, fakeShell, rewrite, tempFolder, wait } from './support.excel';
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
async function exportFirm(api: Lawyer, shell: Shell, options: { template?: Uint8Array | string; target?: string; body?: unknown; templateFirst?: boolean; /** The template is refused at once: no second dialog. */ refusedAtTemplate?: boolean } = {}) {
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
  if (options.refusedAtTemplate) return { res: await answered, target, templatePath };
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

  it('writes an event with no date as a row with an empty «Data», «Ora», origin and rule, and the row of every other event as it was', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    // An event the app made with no date (T199); the template's own «SENZA DATA» alarm reads its empty cell.
    const made_ = await api.post('/events', { proceeding: 'P-002-A', type: 'deadline', title: 'Da datare [PROVA]', peremptory: true, noticeDays: 5 });
    expect(made_.status).toBe(201);
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const book = read(target);
    const events = table(book, 'Eventi');
    expect(events.map((row) => row.ID)).toEqual(['E-0001', 'E-0002', 'E-0003', made_.body.code]);
    const row = events[3];
    expect(row).toMatchObject({ ID: made_.body.code, Procedimento: 'P-002-A', Tipo: 'Scadenza', 'Atto / evento': 'Da datare [PROVA]', Perentorio: 'Sì' });
    for (const empty of ['Data', 'Ora', 'Calcolato da (ID evento)', 'Regola']) expect(row).not.toHaveProperty(empty);
    // The rows around it are what they were: a hand date still has its day, a computed term its origin and rule.
    expect(events[0]).toMatchObject({ ID: 'E-0001', Tipo: 'Udienza' });
    expect(events[1]).toMatchObject({ ID: 'E-0002', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' });
    const sheet = book.sheets.find((entry) => entry.name === 'Eventi');
    const cells = sheet?.rows.find((entry) => entry.line === 6)?.cells;
    expect([...(cells?.values() ?? [])].filter((cell) => cell.isDate)).toEqual([]);
    // The round trip: the exported file is read back as the register it was made from, the undated event unchanged.
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.status).toBe(200);
    expect(again.body.choices).toEqual({ people: [], subjects: [] });
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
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

  it('exports «Da verificare» as «Sì» or «No» and the notes as they are, the firm\'s own text among them: the round trip changes nothing', async () => {
    const api = await lawyer();
    const note = "Controllare l'esito [PROVA]";
    await seed(api, {
      filled: {
        practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]', Stato: 'Attiva' }],
        proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', Stato: 'Aperto' }],
        events: [
          { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Con un testo [PROVA]', Data: { day: '2027-09-10' }, 'Da verificare': note, Note: 'Nota [PROVA]' },
          { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Con un sì [PROVA]', Data: { day: '2027-09-11' }, 'Da verificare': 'Sì' },
          { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Con un no [PROVA]', Data: { day: '2027-09-12' }, 'Da verificare': 'No' },
        ],
      },
    });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const events = table(read(target), 'Eventi');
    const byId = (id: string) => events.find((row) => row.ID === id);
    expect(byId('E-0001')).toMatchObject({ 'Da verificare': 'Sì', Note: `Nota [PROVA]\n\nDa verificare: ${note}` });
    expect(byId('E-0002')).toMatchObject({ 'Da verificare': 'Sì' });
    expect(byId('E-0003')).toMatchObject({ 'Da verificare': 'No' });
    expect(byId('E-0002')?.Note ?? null).toBeNull();
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
  });

  it('exports an undated event with no day and no computation, and importing it again changes nothing', async () => {
    const api = await lawyer();
    await seed(api, {
      filled: {
        practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]', Stato: 'Attiva' }],
        proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', Stato: 'Aperto' }],
        events: [
          { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Senza data [PROVA]' },
          { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Con una data [PROVA]', Data: { day: '2027-09-10' } },
        ],
      },
    });
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0001' } })).toMatchObject({ date: null, originEventId: null });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const undated = table(read(target), 'Eventi').find((row) => row.ID === 'E-0001');
    expect(undated).toBeDefined();
    expect(undated?.Data ?? null).toBeNull();
    expect(undated?.['Calcolato da (ID evento)'] ?? null).toBeNull();
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
  });

  it('exports an event made undated for a computation it could not make, to verify with its note, and importing it again changes nothing', async () => {
    const api = await lawyer();
    await seed(api, {
      filled: {
        practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]', Stato: 'Attiva' }],
        proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', Stato: 'Aperto' }],
        events: [
          { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Senza data [PROVA]' },
          { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Calcolato [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' },
        ],
      },
    });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const exported = table(read(target), 'Eventi').find((row) => row.ID === 'E-0002');
    expect(exported).toMatchObject({ 'Da verificare': 'Sì', Note: "Calcolo da ripristinare: dall'evento E-0001 con la regola MEM-171TER-1." });
    expect(exported?.['Calcolato da (ID evento)'] ?? null).toBeNull();
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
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
    const { res, target } = await exportFirm(api, fakeShell(), { template: firmTemplate({ prepared: 3, supportRows: 200 }) });
    expect(res.status).toBe(200);
    // Three practices, proceedings, events and diary entries and four documents in three prepared rows: each is given a hundred (from row 3 to 102);
    // the insolvency sheet holds its one row and a fifth more, and the support sheets have the margin: none of them is touched.
    expect(res.body.lengthened).toEqual({ practices: 97, proceedings: 97, events: 97, diary: 97, accounting: 97 });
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

  it('leaves a sheet that has its margin as it is: an empty register lengthens nothing, the support sheets included', async () => {
    const api = await lawyer();
    await api.get('/practices');
    const { res } = await exportFirm(api, fakeShell(), { template: firmTemplate({ prepared: 20, supportRows: 300, tester: true }) });
    expect(res.status).toBe(200);
    expect(res.body.lengthened).toEqual({});
  });

  it('does not take a tester beside the rules for the rules: the firm\'s rules below it stay, and the app\'s go in free places', async () => {
    const api = await lawyer();
    await api.get('/practices');
    const own = (code: string, description: string): Record<string, Cell> => ({ Codice: code, Descrizione: description, Direzione: 'avanti', Quantità: 7, Unità: 'giorni' });
    // Rows 4 and 5 hold the tester's formulas (columns K and L, outside the table); the firm's rules start well below, at rows 9 and 10.
    const filled = [{}, {}, {}, {}, {}, own('STUDIO-1', 'Regola dello studio [PROVA]'), own('STUDIO-2', 'Altra regola dello studio [PROVA]')];
    const { res, target } = await exportFirm(api, fakeShell(), { template: firmTemplate({ prepared: 4, supportRows: 8, tester: true, filled: { rules: filled } }) });
    expect(res.status).toBe(200);
    const book = read(target);
    const rules = table(book, 'Regole', 3);
    expect(rules.find((row) => row.Codice === 'STUDIO-1')).toMatchObject({ Descrizione: 'Regola dello studio [PROVA]', Quantità: 7 });
    expect(rules.find((row) => row.Codice === 'STUDIO-2')).toMatchObject({ Descrizione: 'Altra regola dello studio [PROVA]' });
    // Every rule of the app is there too, once, and no code is written over another.
    const codes = rules.map((row) => row.Codice);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain('MEM-171TER-1');
    // The tester is where it was.
    const sheet = book.sheets.find((entry) => entry.name === 'Regole');
    expect([...(sheet?.rows.find((row) => row.line === 4)?.cells.values() ?? [])].filter((cell) => cell.formula)).toHaveLength(2);
    expect([...(sheet?.rows.find((row) => row.line === 5)?.cells.values() ?? [])].filter((cell) => cell.formula)).toHaveLength(2);
    // It was lengthened (the rules of the app are more than the template holds), from its last row of the table, without a stop on the tester.
    expect(res.body.lengthened.rules).toBeGreaterThan(0);
  });

  it('says when the events open are more than a view can show, by view and count', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    // Three events, E-0001 and E-0002 and E-0003, are open. A view that lists two rows shows fewer; the one that lists ten does not.
    const { res } = await exportFirm(api, fakeShell(), { template: firmTemplate({ prepared: 8, supportRows: 200, views: { 'Scadenzario atti': 10, Settimana: 2 } }) });
    expect(res.status).toBe(200);
    expect(res.body.cut.views).toEqual([{ view: 'Settimana', open: 3, shown: 2 }]);
    // An event that is closed, and one of a closed practice, are not open.
    await prisma.workEvent.updateMany({ where: { code: 'E-0001' }, data: { status: 'done' } });
    await prisma.workPractice.updateMany({ where: { code: 'P-002' }, data: { status: 'closed' } });
    const again = await exportFirm(api, fakeShell(), { templateFirst: false, template: undefined, target: path.join(tempFolder(), 'secondo.xlsx') });
    expect(again.res.status).toBe(200);
    expect(again.res.body.cut.views).toEqual([]);
  });

  it('never replaces the template through another spelling of its folder: a link to it is the same file', async () => {
    const api = await lawyer();
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] } });
    const dir = tempFolder();
    fs.mkdirSync(path.join(dir, 'vera'));
    fs.symlinkSync(path.join(dir, 'vera'), path.join(dir, 'collegamento'));
    const template = path.join(dir, 'vera', 'modello.xlsx');
    fs.writeFileSync(template, firmTemplate());
    const before = Buffer.from(fs.readFileSync(template));
    const { res } = await exportFirm(api, fakeShell(), { template, target: path.join(dir, 'collegamento', 'modello.xlsx') });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('excel_template_target');
    expect(Buffer.from(fs.readFileSync(template)).equals(before)).toBe(true);
  });

  it('refuses a template whose sheet has its header and no prepared row, naming the sheet', async () => {
    const api = await lawyer();
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] } });
    const { res, target } = await exportFirm(api, fakeShell(), { template: firmTemplate({ headerOnly: ['diary'] }) });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('excel_template');
    expect(res.body.detail).toBe('Nel modello il foglio Diario non ha righe preparate: ripristinare il modello dello studio.');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('writes the app\'s day in «Data» where the template\'s engine gives another, lists the event, and leaves the others empty to be computed', async () => {
    const api = await lawyer();
    const rule = { Codice: 'PROVA-10', Descrizione: 'Dieci giorni [PROVA]', Direzione: 'avanti', Quantità: 10, Unità: 'giorni', 'Sospensione feriale': 'No', 'Se cade di festivo': 'Proroga' };
    await seed(api, {
      filled: {
        practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]', Stato: 'Attiva' }],
        proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', 'Sospensione feriale': 'No', Stato: 'Aperto' }],
        rules: [rule],
        events: [
          // 23 May 2027 plus 10 days is Wednesday 2 June, the Republic's day: the app moves it to Thursday 3, the template (whose «Festività»
          // does not list it) keeps 2 June.
          { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Udienza [PROVA]', Data: { day: '2027-05-23' } },
          { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Termine [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'PROVA-10' },
          // 8 March 2027 plus 10 days is Thursday 18 March: both engines agree.
          { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Altra udienza [PROVA]', Data: { day: '2027-03-08' } },
          { ID: 'E-0004', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Altro termine [PROVA]', 'Calcolato da (ID evento)': 'E-0003', Regola: 'PROVA-10' },
          // 10 March 2027 plus 10 days is Saturday 20 March: the app takes the Saturday of a civil term as a working day, the template
          // counts every Saturday as a holiday and goes to Monday 22.
          { ID: 'E-0005', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Terza udienza [PROVA]', Data: { day: '2027-03-10' } },
          { ID: 'E-0006', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Terzo termine [PROVA]', 'Calcolato da (ID evento)': 'E-0005', Regola: 'PROVA-10' },
        ],
      },
    });
    const app = Object.fromEntries((await prisma.workEvent.findMany({ where: { code: { in: ['E-0002', 'E-0004', 'E-0006'] } } })).map((row) => [row.code, row.computedDate]));
    expect(app).toEqual({ 'E-0002': '2027-06-03', 'E-0004': '2027-03-18', 'E-0006': '2027-03-20' });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    expect(res.body.differentDates).toEqual(['E-0002', 'E-0006']);
    const book = read(target);
    const events = table(book, 'Eventi');
    const line = (code: string) => book.sheets.find((entry) => entry.name === 'Eventi')?.rows.find((row) => row.cells.get(0)?.value === code);
    const dated = (code: string) => [...(line(code)?.cells.values() ?? [])].find((cell) => cell.isDate && !cell.formula)?.value;
    // 3 June and 20 March 2027 as serials: the app's days. The term the engines agree on has no day, for the template to compute.
    expect(dated('E-0002')).toBe(46_541);
    expect(dated('E-0006')).toBe(46_466);
    expect(dated('E-0004')).toBeUndefined();
    expect(events.find((row) => row.ID === 'E-0004')).toMatchObject({ 'Calcolato da (ID evento)': 'E-0003', Regola: 'PROVA-10' });
    // Read back, the day beside the origin and the rule is the app's own computation: no day written by hand.
    const again = await preview(api, fakeShell(), new Uint8Array(fs.readFileSync(target)));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    expect(await prisma.workEvent.count({ where: { manualOverride: { not: null } } })).toBe(0);
  });

  // --- What the template cannot say, and what it already has ---------------------------------------------------------------------------

  it('counts what the template cannot say: partial costs, several collections, a court\'s holidays, a list past its 39 values, parties with no column', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const practice = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    // A part of the costs collected; a holiday of one court; 45 courts (the template holds 39); a second collection on the fee note.
    await prisma.workProceeding.updateMany({ where: { code: 'P-002-A' }, data: { costsCollectedCents: 40_000 } });
    await prisma.workHoliday.create({ data: { date: '2027-05-05', label: 'Festa del foro [PROVA]', court: 'Tribunale [PROVA]' } });
    for (let at = 0; at < 45; at += 1) await prisma.workListItem.create({ data: { list: 'courts', value: `Foro ${String(at).padStart(2, '0')} [PROVA]`, position: at + 1 } });
    const invoice = await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-002' } });
    await prisma.workCollection.create({ data: { registerId: practice.registerId, practiceId: practice.id, feeDocumentId: invoice.id, date: '2027-04-10', amountCents: 1000 } });
    const subject = await prisma.workSubject.findFirstOrThrow({ where: { name: 'Gamma [PROVA]' } });
    await prisma.workParty.create({ data: { registerId: practice.registerId, practiceId: practice.id, subjectId: subject.id, role: 'expert', side: 'neutral', position: 99 } });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    expect(res.body.cut).toMatchObject({ partialCosts: ['P-002-A'], severalCollections: ['PP-002'], courtHolidays: 1, partiesWithoutColumn: 1, duplicateCodes: [] });
    // The template holds rows 2 to 40 of «Liste»: its own court stays, 38 of ours come, 7 do not.
    expect(res.body.cut.lists).toContainEqual({ list: 'courts', cut: 7 });
    const accounting = table(read(target), 'Preventivi e parcelle').find((row) => row.Codice === 'PP-002');
    // 3,000 € and 10 € collected: the sum, and the day of the last.
    expect(accounting).toMatchObject({ 'Incassato (€)': 3010, 'Data incasso': expect.any(Number) });
    const lists = read(target).sheets.find((entry) => entry.name === 'Liste');
    const courts = [...(lists?.rows ?? [])].filter((row) => row.line >= 2).map((row) => row.cells.get(1)?.value).filter((value) => typeof value === 'string');
    expect(courts).toHaveLength(39);
    expect(courts[0]).toBe('Tribunale [PROVA]');
    expect((lists?.rows ?? []).at(-1)?.line).toBeLessThanOrEqual(40);
  });

  it('keeps what a filled template has in its support sheets, takes the app\'s entries beside them, and empties the prepared rows of the register\'s sheets', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    // The firm\'s own template: its national holidays and a rule of its own, and rows of practices that the register does not have.
    const template = firmTemplate({
      prepared: 8,
      filled: {
        holidays: [{ Data: { day: '2027-12-25' }, Festività: 'Natale' }, { Data: { day: '2027-01-01' }, Festività: 'Capodanno' }, { Data: { day: '2027-08-15' }, Festività: 'Ferragosto' }],
        rules: [{ Codice: 'STUDIO-1', Descrizione: 'Regola dello studio [PROVA]', Direzione: 'avanti', Quantità: 10, Unità: 'giorni' }],
        practices: [{ Codice: 'P-900', Cliente: 'Avanzo [PROVA]' }, { Codice: 'P-901' }, { Codice: 'P-902' }, { Codice: 'P-903' }, { Codice: 'P-904' }],
      },
    });
    const { res, target } = await exportFirm(api, fakeShell(), { template });
    expect(res.status).toBe(200);
    const book = read(target);
    // The register's rows replace the template's: three practices, and the leftovers are emptied, not deleted.
    expect(table(book, 'Pratiche').map((row) => row.Codice)).toEqual(['P-001', 'P-002', 'P-003']);
    expect(table(book, 'Pratiche').some((row) => row.Cliente === 'Avanzo [PROVA]')).toBe(false);
    // The holidays of the template stay; the app's own (21 April) is written into a free place; the one the app has too is not doubled.
    const holidays = table(book, 'Festività', 3).map((row) => row.Festività);
    expect(holidays.sort()).toEqual(['Capodanno', 'Ferragosto', 'Festa di prova', 'Natale'].sort());
    // The rule of the firm stays among the app's.
    const rules = table(book, 'Regole', 3).map((row) => row.Codice);
    expect(rules).toContain('STUDIO-1');
    expect(rules).toContain('MEM-171TER-1');
  });

  it('puts the members in «Persone», the degrees the data use with the template\'s, and the area of a type in its column', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    await addMember(api, 'Persona Due [PROVA]');
    await prisma.workListItem.create({ data: { list: 'proceeding_types', value: 'Tipo nuovo [PROVA]', position: 5, extra: { area: 'enforcement' } } });
    const { res, target } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const lists = read(target).sheets.find((entry) => entry.name === 'Liste');
    const column = (at: number) => (lists?.rows ?? []).filter((row) => row.line >= 2).flatMap((row) => (typeof row.cells.get(at)?.value === 'string' ? [[row.line, row.cells.get(at)?.value as string] as const] : []));
    const members = (await prisma.workMember.findMany({ where: { deletedAt: null } })).map((row) => row.name).sort();
    expect(members).toContain('Persona Due [PROVA]');
    expect(column(0).map(([, value]) => value).sort()).toEqual(members);
    expect(column(6).map(([, value]) => value)).toEqual(['Primo grado [PROVA]']);
    const types = column(2);
    const area = (value: string) => lists?.rows.find((row) => row.line === types.find(([, text]) => text === value)?.[0])?.cells.get(3)?.value;
    expect(area('Tipo nuovo [PROVA]')).toBe('Esecuzioni');
    expect(area('Giudizio [PROVA]')).toBe('Giudiziale');
  });

  // --- The template, the dialogs, the refusals -----------------------------------------------------------------------------------------

  it('refuses a template that is not the firm\'s, one whose input cell holds a formula, and the template as the target; nothing is written', async () => {
    const api = await lawyer();
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] } });
    const dir = tempFolder();
    // A workbook of LexCraft's own: not the firm's.
    const { writeWorkbook } = await import('../../src/work/excel/xlsx');
    const own = await exportFirm(api, fakeShell(), { template: writeWorkbook({ practices: [{ code: 'P-009' }] }), target: path.join(dir, 'x.xlsx'), refusedAtTemplate: true });
    expect(own.res.status).toBe(409);
    expect(own.res.body.error).toBe('excel_template');
    expect(fs.existsSync(own.target)).toBe(false);
    // The target is the template itself.
    const shell = fakeShell();
    const templatePath = path.join(dir, 'modello.xlsx');
    // Made once: a zip carries the time it was made at, so a second one, two seconds later, has other bytes.
    const templateBytes = firmTemplate();
    fs.writeFileSync(templatePath, templateBytes);
    const same = await exportFirm(api, shell, { template: templatePath, target: templatePath });
    expect(same.res.status).toBe(409);
    expect(same.res.body.error).toBe('excel_template_target');
    expect(Buffer.from(fs.readFileSync(templatePath)).equals(Buffer.from(templateBytes))).toBe(true);
    // An input cell that holds a formula is never written over.
    const formula = firmTemplate({ prepared: 6, filled: { practices: [{ Codice: { formula: '"P-X"' } }] } });
    const refused = await exportFirm(api, fakeShell(), { template: formula, target: path.join(dir, 'y.xlsx'), body: { changeTemplate: true } });
    expect(refused.res.status).toBe(409);
    expect(refused.res.body.error).toBe('excel_template');
    expect(fs.existsSync(refused.target)).toBe(false);
  });

  it('stops, saying what, when a sheet must be lengthened and a view reads it by a range that does not reach its last row; nothing is written', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    // The view counts the events of rows 3 to 4 of a sheet of three prepared rows (3 to 5): the export would have to lengthen it, and cannot say what the view means.
    const template = rewrite(firmTemplate({ prepared: 3 }), (parts) => {
      const name = Object.keys(parts).find((entry) => /worksheets\/sheet\d+\.xml$/.test(entry) && new TextDecoder().decode(parts[entry]).includes('COUNTA(Eventi'));
      if (!name) throw new Error('no view');
      parts[name] = new TextEncoder().encode(new TextDecoder().decode(parts[name]).replace('$A$3:$A$5', '$A$3:$A$4'));
    });
    const { res, target } = await exportFirm(api, fakeShell(), { template });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('excel_template_lengthen');
    expect(res.body.detail).toBe("Il modello non si può allungare con certezza: Settimana!A1 legge Eventi!$A$3:$A$4, che non arriva all'ultima riga (5)");
    expect(fs.existsSync(target)).toBe(false);
  });

  const savedPath = async () => (await prisma.workOrganisation.findFirst())?.firmTemplatePath ?? null;

  it('remembers the template once chosen, in the encrypted file: the next export asks only where to save, and «changeTemplate» forgets it and asks again', async () => {
    const api = await lawyer();
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] } });
    const dir = tempFolder();
    const template = path.join(dir, 'modello.xlsx');
    fs.writeFileSync(template, firmTemplate());
    expect(await savedPath()).toBeNull();
    const first = await exportFirm(api, fakeShell(), { template, target: path.join(dir, 'uno.xlsx') });
    expect(first.res.status).toBe(200);
    expect(await savedPath()).toBe(template);
    const shell = fakeShell();
    const second = await exportFirm(api, shell, { templateFirst: false, target: path.join(dir, 'due.xlsx') });
    expect(second.res.status).toBe(200);
    expect(shell.lines).toHaveLength(1);
    // Asked to change: the old one is forgotten at once, and the new one remembered.
    const other = path.join(dir, 'altro-modello.xlsx');
    fs.writeFileSync(other, firmTemplate());
    const third = await exportFirm(api, fakeShell(), { template: other, target: path.join(dir, 'tre.xlsx'), body: { changeTemplate: true } });
    expect(third.res.status).toBe(200);
    expect(await savedPath()).toBe(other);
    // A change asked and a dialog cancelled leaves none.
    const cancelled = fakeShell();
    const asked = api.post('/excel/firm/export', { changeTemplate: true }).then((res) => res);
    await wait(() => cancelled.lines.length === 1, 'the template dialog');
    cancelled.cancel();
    expect((await asked).status).toBe(409);
    expect(await savedPath()).toBeNull();
  });

  it('asks again when the remembered file is gone or is no longer the firm\'s, and remembers no file that is not', async () => {
    const api = await lawyer();
    await seed(api, { filled: { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] } });
    const dir = tempFolder();
    const template = path.join(dir, 'modello.xlsx');
    fs.writeFileSync(template, firmTemplate());
    await exportFirm(api, fakeShell(), { template, target: path.join(dir, 'uno.xlsx') });
    // The file went: the dialog is asked again, and the new one is remembered.
    fs.rmSync(template);
    const other = path.join(dir, 'altro-modello.xlsx');
    fs.writeFileSync(other, firmTemplate());
    const gone = await exportFirm(api, fakeShell(), { template: other, target: path.join(dir, 'due.xlsx') });
    expect(gone.res.status).toBe(200);
    expect(await savedPath()).toBe(other);
    // The file is another workbook now: asked again.
    const { writeWorkbook } = await import('../../src/work/excel/xlsx');
    fs.writeFileSync(other, writeWorkbook({ practices: [{ code: 'P-009' }] }));
    const third = path.join(dir, 'terzo-modello.xlsx');
    fs.writeFileSync(third, firmTemplate());
    const changed = await exportFirm(api, fakeShell(), { template: third, target: path.join(dir, 'tre.xlsx') });
    expect(changed.res.status).toBe(200);
    expect(await savedPath()).toBe(third);
    // A file that is not the firm's is refused and not kept.
    const bad = path.join(dir, 'non-e-un-modello.xlsx');
    fs.writeFileSync(bad, writeWorkbook({ practices: [{ code: 'P-009' }] }));
    const refused = await exportFirm(api, fakeShell(), { template: bad, target: path.join(dir, 'quattro.xlsx'), body: { changeTemplate: true }, refusedAtTemplate: true });
    expect(refused.res.status).toBe(409);
    expect(await savedPath()).toBeNull();
  });

  it('never repeats the path of the template: not to the page, not in the change log, not in the events', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const dir = tempFolder();
    const template = path.join(dir, 'modello-riservato-CANARIO.xlsx');
    fs.writeFileSync(template, firmTemplate());
    const { res } = await exportFirm(api, fakeShell(), { template, target: path.join(dir, 'uscita.xlsx') });
    expect(res.status).toBe(200);
    expect(await savedPath()).toBe(template);
    expect(JSON.stringify(res.body)).not.toContain('CANARIO');
    expect(JSON.stringify((await api.get('/org')).body)).not.toContain('CANARIO');
    expect(JSON.stringify((await api.get('/org')).body)).not.toContain('firmTemplatePath');
    const log = await prisma.workChange.findMany({ where: { OR: [{ after: { contains: 'CANARIO' } }, { before: { contains: 'CANARIO' } }] } });
    expect(log).toEqual([]);
    const events = JSON.stringify((await prisma.workActivity.findMany()).map((row) => row.data));
    expect(events).not.toContain('CANARIO');
    // The firm's own card is not made stale by it: the version the page read is still the version.
    expect((await api.get('/org')).body.version).toBe(1);
  });

  it('takes a body of no path, and a cancelled dialog writes nothing', async () => {
    const api = await lawyer();
    expect((await api.post('/excel/firm/export', { path: '/tmp/x.xlsx' })).status).toBe(400);
    expect((await api.post('/excel/firm/export', { changeTemplate: 'si' })).status).toBe(400);
    const shell = fakeShell();
    const before = shell.lines.length;
    const answered = api.post('/excel/firm/export', {}).then((res) => res);
    await wait(() => shell.lines.length === before + 1, 'the template dialog');
    shell.cancel();
    const res = await answered;
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('excel_cancelled');
  });

  it('records counts and closed names only: nothing of the register, the template or the file', async () => {
    const api = await lawyer();
    await seed(api, { filled: SEED });
    const { res } = await exportFirm(api, fakeShell());
    expect(res.status).toBe(200);
    const events = await prisma.workActivity.findMany({ where: { type: 'excel_exported' } });
    expect(events).toHaveLength(1);
    const data = events[0].data as Record<string, unknown>;
    expect(data).toMatchObject({ result: 'done', format: 'firm', includeLog: false });
    expect(data.rows).toMatchObject({ practices: 3, accounting: 4 });
    const text = JSON.stringify(data);
    for (const secret of ['PROVA', 'P-001', 'PP-00', 'modello', 'esportato', 'pec.example']) expect(text).not.toContain(secret);
  });
});
