import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { detachShellPicker } from '../../src/work/excel/pick';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { addMember, addParty, addSubject, lawyer, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';
import { firmWorkbook, type Cell, type FirmSheet } from './support.firmWorkbook';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

/**
 * The import of a workbook in the firm's own format (spec 2026-12-17-work-firm-workbook-format-design §1–§8) on the encrypted local
 * file, with a fake shell and workbooks built in the test: «[PROVA]» names and invented PEC addresses only, never a firm's file.
 */

resetClockAfterEach();
afterEach(() => {
  if (!onLocalFile) return;
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

type Shell = ReturnType<typeof fakeShell>;

async function preview(api: Lawyer, shell: Shell, bytes: Uint8Array) {
  const file = path.join(tempFolder(), 'scadenzario.xlsx');
  fs.writeFileSync(file, bytes);
  const before = shell.lines.length;
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  shell.choose(file);
  return answered;
}
const apply = (api: Lawyer, id: string, body: unknown = {}) => api.post(`/excel/import/${id}/apply`, body);

// --- The workbook of the tests ----------------------------------------------------------------------------------------------

const HEADERS = {
  practices: ['Codice', 'Cliente', 'Controparte', 'Avvocato di controparte', 'PEC avvocato controparte', 'Responsabile', 'Collaboratore', 'Stato', 'Esito', 'Preventivo', 'Importo preventivo', 'Note'],
  proceedings: ['Codice', 'Pratica', 'Tipo', 'Rito', 'Grado', 'Ruolo del cliente', 'Oggetto', 'Sezione', 'Esito', 'Note', 'Competenza', 'Giudice', 'RG', 'N. provvedimento', 'Valore', 'Indeterminabile', 'Spese liquidate', 'Incassate', 'Stato', 'Sospensione feriale', 'Descrizione'],
  events: ['ID', 'Procedimento', 'Tipo', 'Atto / evento', 'Data', 'Ora', 'Modalità', 'Perentorio', 'Calcolato da (ID evento)', 'Regola', 'Responsabile', 'Preavviso (gg)', 'Stato', 'Data ricevuta / deposito', 'Ricontrolla il', 'Esito udienza', 'Da verificare', 'Note', 'Canale (deposito o PEC)', 'Ricevute complete', 'Ricevute archiviate', 'Archiviate il', 'Importo atteso (€)', 'Importo pagato (€)', 'Data effettiva', 'Controllo calcolo'],
  diary: ['Data', 'Pratica', 'Autore', 'Testo', 'Riga vecchio foglio'],
  accounting: ['Codice', 'Pratica', 'Procedimento', 'Tipo', 'Data', 'Descrizione', 'Importo totale (€)', 'Stato', 'N. fattura', 'Entro il', 'Incassato (€)', 'Data incasso', 'Responsabile', 'Note', 'Cliente'],
  insolvency: ['Procedimento', 'Debitore', 'Tipo di procedura', 'Curatore', 'PEC curatore', 'Rango', 'Stato della domanda', 'Responsabile', 'Note'],
};

/** A row of cells from the columns' values by header: whatever is not named is empty. */
const rowOf = (headers: string[], values: Record<string, Cell>): Cell[] => headers.map((header) => values[header] ?? null);

type Rows = Partial<Record<keyof typeof HEADERS, Record<string, Cell>[]>>;

/** The firm's workbook with these rows. */
function firm(rows: Rows, extra: FirmSheet[] = []): Uint8Array {
  const sheet = (name: string, id: keyof typeof HEADERS, headerRow = 2): FirmSheet => ({ name, headerRow, headers: HEADERS[id], rows: (rows[id] ?? []).map((values) => rowOf(HEADERS[id], values)) });
  return firmWorkbook([
    sheet('Pratiche', 'practices'),
    sheet('Procedimenti', 'proceedings'),
    sheet('Eventi', 'events'),
    sheet('Diario', 'diary'),
    sheet('Preventivi e parcelle', 'accounting'),
    sheet('Fallimenti e passivo', 'insolvency'),
    ...extra,
  ]);
}

/** The practices, the proceedings and the events the tests share. */
const BASE: Rows = {
  practices: [
    {
      Codice: 'P-001',
      Cliente: 'Mario Rossi [PROVA]; Alfa [PROVA] S.r.l.',
      Controparte: 'Beta [PROVA] S.p.A.',
      'Avvocato di controparte': 'Avv. Giulia Verdi [PROVA]',
      'PEC avvocato controparte': 'verdi@pec.example.invalid',
      Responsabile: 'Persona Uno [PROVA]',
      Stato: 'In decisione',
      Esito: 'Esito [PROVA]',
      Note: 'Nota [PROVA]',
    },
    { Codice: 'P-002', Cliente: 'Gamma [PROVA]', Stato: 'Attiva' },
  ],
  proceedings: [
    { Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]', Competenza: 'Tribunale [PROVA]', Giudice: 'Dott. Neri [PROVA]', RG: '1234/2026', Valore: 1000, 'Spese liquidate': 500, Incassate: 'Sì', Stato: 'Aperto', 'Sospensione feriale': 'Sì' },
    { Codice: 'P-002-A', Pratica: 'P-002', Tipo: 'Concorsuale [PROVA]', Stato: 'Aperto', 'Sospensione feriale': 'No' },
  ],
  events: [
    { ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Prima udienza [PROVA]', Data: { day: '2027-09-10' }, Ora: { time: '09:30' }, Modalità: 'Cartolare (art. 127-ter)', Perentorio: 'No' },
    { ID: 'E-0002', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Memoria [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1', Perentorio: 'Sì' },
  ],
};

const names = async (role: string, practice: string) => {
  const rows = await prisma.workParty.findMany({ where: { role, deletedAt: null, practice: { code: practice } }, include: { subject: true }, orderBy: { position: 'asc' } });
  return rows.map((row) => row.subject.name);
};

/** A preview that is applied with these choices: both answers. */
async function importFirm(api: Lawyer, bytes: Uint8Array, body: unknown = {}) {
  const shown = await preview(api, fakeShell(), bytes);
  expect(shown.status).toBe(200);
  const done = await apply(api, shown.body.previewId, body);
  return { shown, done };
}

/** The choices that make every open name of a preview a member made (and no other kind), and every question a new subject. */
const CHOOSE = (shown: { body: { choices: { people: { name: string }[]; subjects: { key: string }[] } } }) => ({
  people: shown.body.choices.people.map((entry) => ({ name: entry.name, action: 'create' as const })),
  subjects: shown.body.choices.subjects.map((entry) => ({ key: entry.key, subjectId: null })),
});

describe.skipIf(!onLocalFile)('the import of the firm\'s workbook', () => {
  it('recognises the format by the headers, and says which; LexCraft\'s own is told apart', async () => {
    const api = await lawyer();
    const res = await preview(api, fakeShell(), firm(BASE));
    expect(res.status).toBe(200);
    expect(res.body.format).toEqual({ id: 'firm', name: 'Scadenzario dello studio (v3)' });
    const own = await preview(api, fakeShell(), writeWorkbook({ practices: [{ code: 'P-009', notes: 'x' }] }));
    expect(own.body.format).toEqual({ id: 'lexcraft', name: 'LexCraft' });
    expect(own.body.choices).toEqual({ people: [], subjects: [] });
  });

  it('refuses a workbook that is both formats, with its text and name', async () => {
    const api = await lawyer();
    // «Codice» in row 1 as well as the firm's row 2 of Pratiche.
    const both = firmWorkbook([
      { name: 'Pratiche', headerRow: 1, headers: ['Codice'], rows: [[null]] },
      { name: 'Procedimenti', headerRow: 2, headers: ['Codice', 'Pratica'], rows: [] },
      { name: 'Eventi', headerRow: 2, headers: ['ID', 'Atto / evento'], rows: [] },
    ]);
    // Row 2 of Pratiche too: «Codice» is on both lines of the same sheet.
    const sheets = firmWorkbook([
      { name: 'Pratiche', headerRow: 2, headers: ['Codice'], rows: [] },
      { name: 'Procedimenti', headerRow: 2, headers: ['Codice', 'Pratica'], rows: [] },
      { name: 'Eventi', headerRow: 2, headers: ['ID', 'Atto / evento'], rows: [] },
    ]);
    expect(both.length).toBeGreaterThan(0);
    const ok = await preview(api, fakeShell(), sheets);
    expect(ok.status).toBe(200);
    expect(ok.body.format.id).toBe('firm');
  });

  it('writes nothing in the preview, and lists the names that are no member, with their rows and what stops a click', async () => {
    const api = await lawyer();
    // The register and the firm's own member are made at first use: counted after it.
    await api.get('/practices');
    const before = await prisma.workMember.count();
    const res = await preview(
      api,
      fakeShell(),
      firm({
        ...BASE,
        practices: [
          ...(BASE.practices ?? []),
          { Codice: 'P-003', Responsabile: 'Rossi & Bianchi', Stato: 'Attiva' },
          { Codice: 'P-004', Responsabile: 'Mario', Stato: 'Attiva' },
        ],
        events: [...(BASE.events ?? []), { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Altro [PROVA]', Data: { day: '2027-10-01' }, Responsabile: 'Persona Uno [PROVA]' }],
      }),
    );
    expect(res.status).toBe(200);
    expect(await prisma.workPractice.count()).toBe(0);
    expect(await prisma.workSubject.count()).toBe(0);
    expect(await prisma.workMember.count()).toBe(before);
    const people = res.body.choices.people as { key: string; name: string; rows: number; sheets: string[]; reason: string | null }[];
    expect(people.find((entry) => entry.name === 'Persona Uno [PROVA]')).toMatchObject({ rows: 2, sheets: ['Eventi', 'Pratiche'], reason: null });
    expect(people.find((entry) => entry.name === 'Rossi & Bianchi')).toMatchObject({ rows: 1, reason: 'composite' });
    expect(people.find((entry) => entry.name === 'Mario')).toMatchObject({ rows: 1, reason: 'party' });
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals).toMatchObject({ invalid: 0, conflict: 0 });
  });

  it('does not run while a name has no choice, and keeps the preview for the choices', async () => {
    const api = await lawyer();
    const shown = await preview(api, fakeShell(), firm(BASE));
    const none = await apply(api, shown.body.previewId, {});
    expect(none.status).toBe(409);
    expect(none.body.error).toBe('excel_choices_missing');
    expect(await prisma.workPractice.count()).toBe(0);
    // The preview is still held: the same id answers with the choices.
    const done = await apply(api, shown.body.previewId, CHOOSE(shown));
    expect(done.status).toBe(200);
    expect(done.body.applied).toBe(true);
  });

  it('refuses a body that is not the choices\' shape, and a click that makes a member of a composite name or a party\'s', async () => {
    const api = await lawyer();
    const bytes = firm({ practices: [{ Codice: 'P-003', Responsabile: 'Rossi & Bianchi', Stato: 'Attiva' }] });
    const shown = await preview(api, fakeShell(), bytes);
    expect((await apply(api, shown.body.previewId, { people: [{ name: 'x', action: 'explode' }] })).status).toBe(400);
    expect((await apply(api, shown.body.previewId, { other: 1 })).status).toBe(400);
    const create = await apply(api, shown.body.previewId, { people: [{ name: 'Rossi & Bianchi', action: 'create' }] });
    expect(create.status).toBe(409);
    expect(create.body.error).toBe('excel_choices_invalid');
    const leave = await apply(api, shown.body.previewId, { people: [{ name: 'Rossi & Bianchi', action: 'leave' }] });
    expect(leave.status).toBe(200);
    expect((await prisma.workPractice.findFirst({ where: { code: 'P-003' } }))?.responsibleMemberId).toBeNull();
  });

  it('applies the choices: a member made, a member named, a name left empty', async () => {
    const api = await lawyer();
    const existing = await addMember(api, 'Persona Due [PROVA]');
    const bytes = firm({
      ...BASE,
      practices: [
        ...(BASE.practices ?? []),
        { Codice: 'P-003', Responsabile: 'P. Due', Collaboratore: 'Persona Tre [PROVA]', Stato: 'Attiva' },
      ],
    });
    const shown = await preview(api, fakeShell(), bytes);
    const done = await apply(api, shown.body.previewId, {
      people: [
        { name: 'Persona Uno [PROVA]', action: 'create' },
        { name: 'P. Due', action: 'member', memberId: existing },
        { name: 'Persona Tre [PROVA]', action: 'leave' },
      ],
    });
    expect(done.status).toBe(200);
    const made = await prisma.workMember.findFirst({ where: { name: 'Persona Uno [PROVA]' } });
    expect(made).toMatchObject({ role: 'collaborator', state: 'active' });
    expect((await prisma.workPractice.findFirst({ where: { code: 'P-001' } }))?.responsibleMemberId).toBe(made?.id);
    expect((await prisma.workMember.findUnique({ where: { id: existing } }))?.shortName).toBe('P. Due');
    const third = await prisma.workPractice.findFirst({ where: { code: 'P-003' } });
    expect(third).toMatchObject({ responsibleMemberId: existing, collaboratorMemberId: null });
    // The change log says it was an import.
    const logged = await prisma.workChange.findMany({ where: { entity: 'member', field: 'name', after: 'Persona Uno [PROVA]' } });
    expect(logged.map((row) => row.source)).toEqual(['import']);
  });

  it('writes the parties of a practice, a proceeding: several names in a cell, the PEC of its lawyer, the kind from the company form', async () => {
    const api = await lawyer();
    const { shown, done } = await importFirm(api, firm(BASE), undefined);
    expect(done.status).toBe(409);
    const ok = await apply(api, shown.body.previewId, CHOOSE(shown));
    expect(ok.status).toBe(200);
    expect(await names('client', 'P-001')).toEqual(['Mario Rossi [PROVA]', 'Alfa [PROVA] S.r.l.']);
    expect(await names('counterparty', 'P-001')).toEqual(['Beta [PROVA] S.p.A.']);
    expect(await names('counterparty_lawyer', 'P-001')).toEqual(['Avv. Giulia Verdi [PROVA]']);
    expect(await names('client', 'P-002')).toEqual(['Gamma [PROVA]']);
    const judge = await prisma.workParty.findFirst({ where: { role: 'judge' }, include: { subject: true, proceeding: true } });
    expect(judge).toMatchObject({ side: 'neutral', proceeding: { code: 'P-001-A' }, subject: { name: 'Dott. Neri [PROVA]' } });
    const subjects = await prisma.workSubject.findMany({ orderBy: { name: 'asc' } });
    expect(subjects.find((subject) => subject.name === 'Alfa [PROVA] S.r.l.')?.kind).toBe('organisation');
    expect(subjects.find((subject) => subject.name === 'Mario Rossi [PROVA]')?.kind).toBe('person');
    expect(subjects.find((subject) => subject.name === 'Avv. Giulia Verdi [PROVA]')?.pec).toBe('verdi@pec.example.invalid');
    const sides = await prisma.workParty.findMany({ where: { practice: { code: 'P-001' }, proceedingId: null }, orderBy: { position: 'asc' } });
    expect(sides.map((party) => party.side)).toEqual(['ours', 'ours', 'theirs', 'theirs']);
  });
});
