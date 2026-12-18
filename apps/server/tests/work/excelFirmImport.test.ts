import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { detachShellPicker } from '../../src/work/excel/pick';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { addMember, addParty, addSubject, lawyer, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';
import { firmTemplate, firmWorkbook, type Cell, type FirmSheet } from './support.firmWorkbook';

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

  it('refuses a workbook that is both formats, and one that is neither, with their texts and names', async () => {
    const api = await lawyer();
    // «Codice» in row 1 of Pratiche (LexCraft's) and in row 2 (the firm's), with the firm's other sheets.
    const both = firmWorkbook([
      { name: 'Pratiche', headerRow: 1, headers: ['Codice'], rows: [['Codice']] },
      { name: 'Procedimenti', headerRow: 2, headers: ['Codice', 'Pratica'], rows: [] },
      { name: 'Eventi', headerRow: 2, headers: ['ID', 'Atto / evento'], rows: [] },
    ]);
    const res = await preview(api, fakeShell(), both);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'excel_unknown_format', detail: 'Il file non è né nel formato di LexCraft né in quello dello scadenzario dello studio.' });
    const neither = await preview(api, fakeShell(), firmWorkbook([{ name: 'Altro', headerRow: 1, headers: ['x'], rows: [] }]));
    expect(neither.status).toBe(409);
    expect(neither.body.error).toBe('excel_no_known_sheet');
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

  // --- The parties' matching (§3) -------------------------------------------------------------------------------------------------

  it('matches a name to the address book by its search name, asks when it could be more than one, and never guesses', async () => {
    const api = await lawyer();
    const first = await addSubject(api, 'Mario Rossi [PROVA]');
    const second = await addSubject(api, 'MARIO ROSSI [PROVA]');
    // One subject answers to «Gamma» only (a title and a case apart): it is that one, and takes the PEC the file gives it.
    const gamma = await addSubject(api, 'avv. gamma [prova]');
    const bytes = firm({
      practices: [
        { Codice: 'P-001', Cliente: 'Mario Rossi [PROVA]', 'Avvocato di controparte': 'Gamma [PROVA]', 'PEC avvocato controparte': 'gamma@pec.example.invalid', Responsabile: null, Stato: 'Attiva' },
        { Codice: 'P-002', Cliente: 'mario rossi [prova]', Stato: 'Attiva' },
      ],
    });
    const shown = await preview(api, fakeShell(), bytes);
    expect(shown.status).toBe(200);
    expect(shown.body.choices.subjects).toHaveLength(1);
    expect(shown.body.choices.subjects[0]).toMatchObject({ name: 'Mario Rossi [PROVA]', rows: 2 });
    expect(shown.body.choices.subjects[0].candidates.map((entry: { id: string }) => entry.id).sort()).toEqual([first, second].sort());
    expect(await prisma.workSubject.count()).toBe(3);
    // Without an answer the apply does not run; an id that is not one of the candidates is no answer.
    expect((await apply(api, shown.body.previewId, {})).body.error).toBe('excel_choices_missing');
    const key = shown.body.choices.subjects[0].key as string;
    expect((await apply(api, shown.body.previewId, { subjects: [{ key, subjectId: gamma }] })).body.error).toBe('excel_choices_invalid');
    const done = await apply(api, shown.body.previewId, { subjects: [{ key, subjectId: second }] });
    expect(done.status).toBe(200);
    const clients = await prisma.workParty.findMany({ where: { role: 'client' }, orderBy: { createdAt: 'asc' } });
    expect(clients.map((party) => party.subjectId)).toEqual([second, second]);
    expect(await prisma.workSubject.count()).toBe(3);
    expect((await prisma.workSubject.findUnique({ where: { id: gamma } }))?.pec).toBe('gamma@pec.example.invalid');
    expect((await prisma.workParty.findFirst({ where: { role: 'counterparty_lawyer' } }))?.subjectId).toBe(gamma);
  });

  it('makes a new subject when the lawyer answers «a new one»', async () => {
    const api = await lawyer();
    await addSubject(api, 'Mario Rossi [PROVA]');
    await addSubject(api, 'Mario Rossi [PROVA]');
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Cliente: 'Mario Rossi [PROVA]', Stato: 'Attiva' }] }));
    const key = shown.body.choices.subjects[0].key as string;
    expect((await apply(api, shown.body.previewId, { subjects: [{ key, subjectId: null }] })).status).toBe(200);
    expect(await prisma.workSubject.count({ where: { name: 'Mario Rossi [PROVA]' } })).toBe(3);
  });

  it('tells two lawyers of one name by the PEC, takes the n-th PEC for the n-th lawyer, and a name written in two rows as one subject', async () => {
    const api = await lawyer();
    const bytes = firm({
      practices: [
        { Codice: 'P-001', 'Avvocato di controparte': 'Avv. Verdi [PROVA]; Avv. Gialli [PROVA]', 'PEC avvocato controparte': 'verdi@pec.example.invalid; gialli@pec.example.invalid', Stato: 'Attiva' },
        { Codice: 'P-002', 'Avvocato di controparte': 'Avv. Verdi [PROVA]', 'PEC avvocato controparte': 'altro@pec.example.invalid', Stato: 'Attiva' },
        { Codice: 'P-003', 'Avvocato di controparte': 'Avv. Verdi [PROVA]', Stato: 'Attiva' },
        { Codice: 'P-004', Controparte: 'Rossi e Bianchi [PROVA] S.r.l.; Delta [PROVA]', 'PEC avvocato controparte': 'solo@pec.example.invalid', Stato: 'Attiva' },
        { Codice: 'P-005', Controparte: 'delta [prova]', Stato: 'Attiva' },
      ],
    });
    const shown = await preview(api, fakeShell(), bytes);
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const lawyers = async (practice: string) => (await prisma.workParty.findMany({ where: { role: 'counterparty_lawyer', practice: { code: practice } }, include: { subject: true }, orderBy: { position: 'asc' } })).map((party) => [party.subject.name, party.subject.pec, party.subjectId] as const);
    const [verdi, gialli] = await lawyers('P-001');
    expect([verdi.slice(0, 2), gialli.slice(0, 2)]).toEqual([['Avv. Verdi [PROVA]', 'verdi@pec.example.invalid'], ['Avv. Gialli [PROVA]', 'gialli@pec.example.invalid']]);
    // The same name with another PEC is another subject; with no PEC it is the first one; a PEC alone is a subject named after it.
    const [other] = await lawyers('P-002');
    expect(other[1]).toBe('altro@pec.example.invalid');
    expect(other[2]).not.toBe(verdi[2]);
    expect((await lawyers('P-003'))[0][2]).toBe(verdi[2]);
    expect(await lawyers('P-004')).toEqual([['solo@pec.example.invalid', 'solo@pec.example.invalid', expect.any(String)]]);
    // Split on «;» only: «e» is in a company's name. A name in two rows is one subject.
    expect(await names('counterparty', 'P-004')).toEqual(['Rossi e Bianchi [PROVA] S.r.l.', 'Delta [PROVA]']);
    const delta = await prisma.workParty.findMany({ where: { role: 'counterparty', practice: { code: { in: ['P-004', 'P-005'] } }, subject: { name: 'Delta [PROVA]' } } });
    expect(new Set(delta.map((party) => party.subjectId)).size).toBe(1);
    expect(await prisma.workSubject.count({ where: { searchName: 'delta [prova]' } })).toBe(1);
  });

  it('on a second import leaves the parties alone, adds a name the practice lacks, and says what the app has that the file does not, deleting nothing', async () => {
    const api = await lawyer();
    const shown1 = await preview(api, fakeShell(), firm(BASE));
    expect((await apply(api, shown1.body.previewId, CHOOSE(shown1))).status).toBe(200);
    // The same file again: nothing to do, nothing to choose (the member exists now), nothing listed.
    const again = await preview(api, fakeShell(), firm(BASE));
    expect(again.body.choices).toEqual({ people: [], subjects: [] });
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0, conflict: 0 });
    const parties = await prisma.workParty.count();
    expect((await apply(api, again.body.previewId, {})).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await prisma.workParty.count()).toBe(parties);
    // A client is dropped from the cell and another is added: the new one comes, the old one stays and is named.
    const changed = firm({ ...BASE, practices: [{ ...(BASE.practices?.[0] as Record<string, Cell>), Cliente: 'Mario Rossi [PROVA]; Nuovo [PROVA]' }, BASE.practices?.[1] as Record<string, Cell>] });
    const next = await preview(api, fakeShell(), changed);
    const row = next.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').rows.find((entry: { code: string }) => entry.code === 'P-001');
    expect(row.outcome).toBe('update');
    expect(row.changes).toContainEqual({ field: 'Cliente', before: null, after: 'Nuovo [PROVA]' });
    expect(row.notes).toContain("Nell'app ma non nel file (Cliente): Alfa [PROVA] S.r.l..");
    expect((await apply(api, next.body.previewId, {})).status).toBe(200);
    expect(await names('client', 'P-001')).toEqual(['Mario Rossi [PROVA]', 'Alfa [PROVA] S.r.l.', 'Nuovo [PROVA]']);
  });

  it('says the same party twice in a cell once, and addresses a name that is a member\'s short name without asking', async () => {
    const api = await lawyer();
    const member = await addMember(api, 'Persona Uno [PROVA]', { shortName: 'P1' });
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Cliente: 'Mario [PROVA]; mario [prova]', Responsabile: 'p1', Stato: 'Attiva' }] }));
    expect(shown.body.choices.people).toEqual([]);
    expect((await apply(api, shown.body.previewId, {})).status).toBe(200);
    expect((await prisma.workPractice.findFirst({ where: { code: 'P-001' } }))?.responsibleMemberId).toBe(member);
    expect(await names('client', 'P-001')).toEqual(['Mario [PROVA]']);
  });

  // --- Dates, costs, the diary ----------------------------------------------------------------------------------------------

  /** The register of BASE, imported with every open name made a member. */
  async function seeded(api: Lawyer, rows: Rows = BASE) {
    const shown = await preview(api, fakeShell(), firm(rows));
    expect(shown.status).toBe(200);
    const done = await apply(api, shown.body.previewId, CHOOSE(shown));
    expect(done.status).toBe(200);
    return done;
  }
  const eventRow = (res: { body: { sheets: { id: string; rows: { code: string; outcome: string; changes: { field: string; before: string | null; after: string | null }[]; notes: string[] }[] }[] } }, code: string) =>
    res.body.sheets.find((sheet) => sheet.id === 'events')?.rows.find((row) => row.code === code);

  it('imports a computed event with an empty «Data» as computed, and its origin as hand-dated', async () => {
    const api = await lawyer();
    await seeded(api);
    const hand = await prisma.workEvent.findFirst({ where: { code: 'E-0001' } });
    const computed = await prisma.workEvent.findFirst({ where: { code: 'E-0002' } });
    expect(hand).toMatchObject({ date: '2027-09-10', time: '09:30', mode: 'written' });
    expect(computed).toMatchObject({ date: null, ruleCode: 'MEM-171TER-1', manualOverride: null });
    expect(computed?.computedDate).not.toBeNull();
  });

  it('takes a «Data» that is the computed date as no override, and another as a day written by hand, both ways', async () => {
    const api = await lawyer();
    await seeded(api);
    const computedDate = (await prisma.workEvent.findFirst({ where: { code: 'E-0002' } }))?.computedDate as string;
    const withDay = (day: string | null): Rows => ({
      ...BASE,
      events: [(BASE.events as Record<string, Cell>[])[0], { ...(BASE.events as Record<string, Cell>[])[1], Data: day === null ? null : { day } }],
    });
    // The date the export wrote, the app's own: not an override, nothing to do.
    const same = await preview(api, fakeShell(), firm(withDay(computedDate)));
    expect(same.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // Another day over it: a day written by hand.
    const other = '2027-07-23';
    expect(other).not.toBe(computedDate);
    const moved = await preview(api, fakeShell(), firm(withDay(other)));
    expect(eventRow(moved, 'E-0002')).toMatchObject({ outcome: 'update', changes: [{ field: 'Data scritta a mano', before: null, after: '23/07/2027' }] });
    expect((await apply(api, moved.body.previewId, {})).status).toBe(200);
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0002' } })).toMatchObject({ manualOverride: other, computedDate });
    // The same file again is unchanged; the file with the computed date takes the override off; an empty cell too.
    expect((await preview(api, fakeShell(), firm(withDay(other)))).body.totals).toMatchObject({ create: 0, update: 0 });
    const back = await preview(api, fakeShell(), firm(withDay(computedDate)));
    expect(eventRow(back, 'E-0002')).toMatchObject({ outcome: 'update', changes: [{ field: 'Data scritta a mano', before: '23/07/2027', after: null }] });
    expect((await apply(api, back.body.previewId, {})).status).toBe(200);
    expect((await prisma.workEvent.findFirst({ where: { code: 'E-0002' } }))?.manualOverride).toBeNull();
  });

  it('writes a new computed event with a day beside it as an override when it is not the computation', async () => {
    const api = await lawyer();
    await seeded(api);
    // The same origin and rule as E-0002 give its computation: a day other than that one is written by hand.
    const computedDate = (await prisma.workEvent.findFirst({ where: { code: 'E-0002' } }))?.computedDate as string;
    const written = computedDate === '2027-07-05' ? '2027-07-06' : '2027-07-05';
    const bytes = firm({
      ...BASE,
      events: [
        ...(BASE.events as Record<string, Cell>[]),
        { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Replica [PROVA]', Data: { day: written }, 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' },
      ],
    });
    const shown = await preview(api, fakeShell(), bytes);
    expect(shown.body.totals).toMatchObject({ create: 1, invalid: 0 });
    expect((await apply(api, shown.body.previewId, {})).status).toBe(200);
    const row = await prisma.workEvent.findFirst({ where: { code: 'E-0003' } });
    expect(row).toMatchObject({ computedDate, manualOverride: written });
  });

  it('refuses a computed event whose rule or origin is not there, as the app does', async () => {
    const api = await lawyer();
    const res = await preview(api, fakeShell(), firm({ ...BASE, events: [...(BASE.events as Record<string, Cell>[]), { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'x', 'Calcolato da (ID evento)': 'E-0001', Regola: 'NON-C-È' }] }));
    expect(eventRow(res, 'E-0003')).toMatchObject({ outcome: 'invalid' });
  });

  it('turns «Incassate» into an amount, keeps a partial one the file cannot say, and clears a whole one the file denies', async () => {
    const api = await lawyer();
    await seeded(api);
    const proceeding = () => prisma.workProceeding.findFirst({ where: { code: 'P-001-A' } });
    expect((await proceeding())).toMatchObject({ costsAwardedCents: 50_000, costsCollectedCents: 50_000 });
    // A part collected in the app: «No» is how the export says it, and it stays.
    await prisma.workProceeding.updateMany({ where: { code: 'P-001-A' }, data: { costsCollectedCents: 20_000 } });
    const no = (value: string | null): Rows => ({ ...BASE, proceedings: [{ ...(BASE.proceedings as Record<string, Cell>[])[0], Incassate: value }, (BASE.proceedings as Record<string, Cell>[])[1]] });
    expect((await preview(api, fakeShell(), firm(no('No')))).body.totals).toMatchObject({ update: 0, create: 0 });
    // The whole amount in the app and «No» in the file: none.
    await prisma.workProceeding.updateMany({ where: { code: 'P-001-A' }, data: { costsCollectedCents: 50_000 } });
    const cleared = await preview(api, fakeShell(), firm(no('No')));
    expect(cleared.body.sheets.find((sheet: { id: string }) => sheet.id === 'proceedings').rows[0]).toMatchObject({ code: 'P-001-A', outcome: 'update' });
    expect((await apply(api, cleared.body.previewId, {})).status).toBe(200);
    expect((await proceeding())?.costsCollectedCents).toBeNull();
    // «Sì» without the amount awarded is a refusal of the row.
    const bad = await preview(api, fakeShell(), firm({ ...BASE, proceedings: [{ ...(BASE.proceedings as Record<string, Cell>[])[0], 'Spese liquidate': null, Incassate: 'Sì' }] }));
    expect(bad.body.sheets.find((sheet: { id: string }) => sheet.id === 'proceedings').rows[0].reasons).toEqual(['Incassate: «Sì» senza le spese liquidate.']);
  });

  it('puts a diary entry without an author when the name is a source, and takes the kind from a mark', async () => {
    const api = await lawyer();
    const rows: Rows = {
      ...BASE,
      diary: [
        { Data: { day: '2027-01-02' }, Pratica: 'P-001', Autore: 'Persona Uno [PROVA]', Testo: 'Una nota [PROVA]', 'Riga vecchio foglio': 12 },
        { Data: { day: '2027-01-03' }, Pratica: 'P-001', Autore: 'Migrazione', Testo: 'Voce vecchia [PROVA]' },
        { Data: { day: '2027-01-04' }, Pratica: 'P-001', Autore: 'Fusione dei file', Testo: '[Esito] Chiusa [PROVA]' },
      ],
    };
    const shown = await preview(api, fakeShell(), firm(rows));
    expect(shown.body.choices.people.map((entry: { name: string }) => entry.name)).toEqual(['Persona Uno [PROVA]']);
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const entries = await prisma.workDiaryEntry.findMany({ orderBy: { date: 'asc' } });
    expect(entries.map((entry) => [entry.text, entry.kind, entry.authorMemberId === null])).toEqual([
      ['Una nota [PROVA]', 'note', false],
      ['Migrazione: Voce vecchia [PROVA]', 'note', true],
      ['Fusione dei file: Chiusa [PROVA]', 'outcome', true],
    ]);
    // Again: the same three entries are the same entries.
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
  });

  it('imports the rules, the holidays and the lists of the firm, a rule never validated', async () => {
    const api = await lawyer();
    const extra: FirmSheet[] = [
      { name: 'Regole', headerRow: 3, headers: ['Codice', 'Descrizione', 'Riferimento', 'Direzione', 'Quantità', 'Unità', 'Sospensione feriale', 'Se cade di festivo', 'Validata', 'Note'], rows: [['STUDIO-1', 'Memoria [PROVA]', 'art. 1', 'indietro', 20, 'giorni', 'Sì', 'Anticipa', 'Sì', null]] },
      { name: 'Festività', headerRow: 3, headers: ['Data', 'Festività'], rows: [[{ day: '2027-04-21' }, 'Festa di prova']] },
      { name: 'Liste', headerRow: 1, headers: ['Persone', 'Competenza', 'Tipo procedimento', 'Ambito del tipo'], rows: [['Persona X', 'Tribunale di Prova', 'Giudizio [PROVA]', 'Giudiziale']] },
    ];
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Stato: 'Attiva' }] }, extra));
    expect(shown.status).toBe(200);
    const rule = shown.body.sheets.find((sheet: { id: string }) => sheet.id === 'rules').rows[0];
    expect(rule).toMatchObject({ code: 'STUDIO-1', outcome: 'create' });
    expect(rule.notes).toEqual(["Nel file è segnata come validata: arriva non validata, la validazione si fa nell'app."]);
    expect((await apply(api, shown.body.previewId, {})).status).toBe(200);
    expect(await prisma.workRule.findFirst({ where: { code: 'STUDIO-1' } })).toMatchObject({ direction: 'backward', unit: 'days', quantity: 20, summerSuspension: true, holidayPolicy: 'anticipate', origin: 'imported', validatedAt: null });
    expect(await prisma.workHoliday.findFirst({ where: { date: '2027-04-21' } })).toMatchObject({ label: 'Festa di prova', court: '' });
    expect(await prisma.workListItem.findFirst({ where: { list: 'courts', value: 'Tribunale di Prova' } })).not.toBeNull();
    expect((await prisma.workListItem.findFirst({ where: { list: 'proceeding_types', value: 'Giudizio [PROVA]' } }))?.extra).toEqual({ area: 'judicial' });
  });

  // --- Quotes, fee notes, collections --------------------------------------------------------------------------------------------

  const ACCOUNTING: Record<string, Cell>[] = [
    { Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Preventivo', Data: { day: '2027-01-10' }, Descrizione: 'Preventivo [PROVA]', 'Importo totale (€)': 2000, Stato: 'Inviato', 'Entro il': { day: '2027-02-10' }, Note: 'Nota preventivo [PROVA]' },
    { Codice: 'PP-002', Pratica: 'P-001', Procedimento: 'P-001-A', Tipo: 'Parcella', Data: { day: '2027-03-01' }, Descrizione: 'Parcella [PROVA]', 'Importo totale (€)': 3000, Stato: 'Pagata', 'N. fattura': '5/2027', 'Entro il': { day: '2027-03-31' }, 'Incassato (€)': 3000, 'Data incasso': { day: '2027-03-20' } },
    { Codice: 'PP-003', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, Descrizione: 'Emessa [PROVA]', 'Importo totale (€)': 100, Stato: 'Emessa' },
    { Codice: 'PP-004', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-03' }, 'Importo totale (€)': 200, Stato: 'Annullata' },
    { Codice: 'PP-005', Pratica: 'P-002', Tipo: 'Parcella', 'Importo totale (€)': 50, Stato: 'Da emettere' },
    { Codice: 'PP-006', Pratica: 'P-002', Tipo: 'Preventivo', Data: { day: '2027-05-01' }, 'Importo totale (€)': 700, Stato: 'Rifiutato' },
  ];
  const rowsOfAccounting = (res: { body: { sheets: { id: string; rows: unknown[] }[] } }) => res.body.sheets.find((sheet) => sheet.id === 'accounting')?.rows as { code: string; outcome: string; reasons: string[]; notes: string[]; changes: { field: string; before: string | null; after: string | null }[] }[];

  it('imports quotes and fee notes: the quote with its states, the practice that follows the latest, the note with its invoice, its state and its collection', async () => {
    const api = await lawyer();
    const rows: Rows = { ...BASE, accounting: ACCOUNTING };
    const shown = await preview(api, fakeShell(), firm(rows));
    expect(shown.status).toBe(200);
    expect(rowsOfAccounting(shown).map((row) => [row.code, row.outcome])).toEqual([['PP-001', 'create'], ['PP-002', 'create'], ['PP-003', 'create'], ['PP-004', 'create'], ['PP-005', 'create'], ['PP-006', 'create']]);
    expect(rowsOfAccounting(shown)[1].changes).toContainEqual({ field: 'Stato', before: null, after: 'Pagata' === 'Pagata' ? 'Emessa' : '' });
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).body).toMatchObject({ applied: true });
    const quote = await prisma.workQuote.findFirst({ where: { number: 'PP-001' }, include: { practice: true } });
    expect(quote).toMatchObject({ date: '2027-01-10', description: 'Preventivo [PROVA]', amountCents: 200_000, status: 'sent', dueOn: '2027-02-10', notes: 'Nota preventivo [PROVA]', practice: { code: 'P-001' } });
    // The practice's quote status and amount are those of its latest quote.
    expect(await prisma.workPractice.findFirst({ where: { code: 'P-001' } })).toMatchObject({ quoteStatus: 'sent', quoteAmountCents: 200_000 });
    expect(await prisma.workPractice.findFirst({ where: { code: 'P-002' } })).toMatchObject({ quoteStatus: 'rejected', quoteAmountCents: 70_000 });
    const invoice = await prisma.workFeeDocument.findFirst({ where: { number: 'PP-002' }, include: { proceeding: true, recipient: true } });
    expect(invoice).toMatchObject({ kind: 'invoice', status: 'issued', invoiceNumber: '5/2027', issuedOn: '2027-03-01', amountCents: 300_000, dueOn: '2027-03-31', reason: 'Parcella [PROVA]', proceeding: { code: 'P-001-A' }, recipient: { name: 'Mario Rossi [PROVA]' } });
    const collections = await prisma.workCollection.findMany({ where: { feeDocumentId: invoice?.id } });
    expect(collections).toMatchObject([{ date: '2027-03-20', amountCents: 300_000 }]);
    expect(await prisma.workFeeDocument.findFirst({ where: { number: 'PP-003' } })).toMatchObject({ kind: 'proforma', status: 'issued', amountCents: 10_000 });
    expect(await prisma.workFeeDocument.findFirst({ where: { number: 'PP-004' } })).toMatchObject({ status: 'cancelled', amountCents: 20_000 });
    expect(await prisma.workFeeDocument.findFirst({ where: { number: 'PP-005' } })).toMatchObject({ status: 'draft', issuedOn: null });
    // Everything an import wrote is logged as one.
    const sources = await prisma.workChange.findMany({ where: { entity: { in: ['quote', 'feeDocument', 'collection'] } } });
    expect(new Set(sources.map((row) => row.source))).toEqual(new Set(['import']));
  });

  it('finds the same quote and fee note by their number: a second import is unchanged, and a change is an update', async () => {
    const api = await lawyer();
    const rows: Rows = { ...BASE, accounting: ACCOUNTING };
    const first = await preview(api, fakeShell(), firm(rows));
    await apply(api, first.body.previewId, CHOOSE(first));
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0, conflict: 0 });
    const changed = (ACCOUNTING as Record<string, Cell>[]).map((row) => {
      if (row.Codice === 'PP-001') return { ...row, Stato: 'Accettato', 'Importo totale (€)': 2500 };
      if (row.Codice === 'PP-005') return { ...row, Stato: 'Emessa', Data: { day: '2027-06-01' }, 'N. fattura': '9/2027' };
      if (row.Codice === 'PP-003') return { ...row, Stato: 'Annullata' };
      if (row.Codice === 'PP-002') return { ...row, 'Incassato (€)': 2500 };
      return row;
    });
    const next = await preview(api, fakeShell(), firm({ ...BASE, accounting: changed }));
    const byCode = Object.fromEntries(rowsOfAccounting(next).map((row) => [row.code, row]));
    expect(byCode['PP-001']).toMatchObject({ outcome: 'update', changes: [{ field: 'Importo totale (€)', before: '2000,00 €', after: '2500,00 €' }, { field: 'Stato', before: 'Inviato', after: 'Accettato' }] });
    expect(byCode['PP-005']).toMatchObject({ outcome: 'update' });
    expect(byCode['PP-003']).toMatchObject({ outcome: 'update', changes: [{ field: 'Stato', before: 'Emessa', after: 'Annullata' }] });
    expect(byCode['PP-002'].outcome).toBe('update');
    expect(byCode['PP-004']).toBeUndefined();
    expect((await apply(api, next.body.previewId, {})).body).toMatchObject({ applied: true });
    expect(await prisma.workQuote.findFirst({ where: { number: 'PP-001' } })).toMatchObject({ status: 'accepted', amountCents: 250_000 });
    expect(await prisma.workPractice.findFirst({ where: { code: 'P-001' } })).toMatchObject({ quoteStatus: 'accepted', quoteAmountCents: 250_000 });
    expect(await prisma.workFeeDocument.findFirst({ where: { number: 'PP-005' } })).toMatchObject({ status: 'issued', issuedOn: '2027-06-01', invoiceNumber: '9/2027' });
    expect(await prisma.workFeeDocument.findFirst({ where: { number: 'PP-003' } })).toMatchObject({ status: 'cancelled' });
    const invoice = await prisma.workFeeDocument.findFirst({ where: { number: 'PP-002' } });
    expect(await prisma.workCollection.findMany({ where: { feeDocumentId: invoice?.id, deletedAt: null } })).toMatchObject([{ amountCents: 250_000 }]);
    expect(await prisma.workCollection.count()).toBe(1);
  });

  it('refuses a document row that cannot be written, and leaves an issued note\'s amount to the app', async () => {
    const api = await lawyer();
    const first = await preview(api, fakeShell(), firm({ ...BASE, accounting: ACCOUNTING }));
    await apply(api, first.body.previewId, CHOOSE(first));
    const bad: Record<string, Cell>[] = [
      { Codice: 'PP-010', Pratica: 'P-009', Tipo: 'Preventivo' },
      { Codice: 'PP-011', Pratica: 'P-001', Tipo: 'Preventivo', Stato: 'Inventato' },
      { Codice: 'PP-012', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Da emettere', 'Incassato (€)': 10, 'Data incasso': { day: '2027-04-01' } },
      { Codice: 'PP-013', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Emessa', 'Incassato (€)': 10 },
      { Codice: 'XX-1', Pratica: 'P-001', Tipo: 'Preventivo' },
      { Codice: 'PP-014', Pratica: 'P-001', Procedimento: 'P-002-A', Tipo: 'Preventivo' },
      { Codice: 'PP-015', Pratica: 'P-001', Tipo: 'Altro' },
      // An issued fee note: its amount changes in the app, and a state moves only the two ways the app lets it.
      { Codice: 'PP-003', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Emessa', 'Importo totale (€)': 999 },
      { Codice: 'PP-004', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Emessa', 'Importo totale (€)': 200 },
      { Codice: 'PP-001', Pratica: 'P-002', Tipo: 'Preventivo' },
    ];
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: bad }));
    const byCode = rowsOfAccounting(res);
    expect(byCode.map((row) => row.outcome)).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'conflict', 'conflict', 'conflict']);
    expect(byCode[0].reasons).toEqual(["La pratica P-009 non esiste (né nell'app né nel file)."]);
    expect(byCode[2].reasons).toEqual(['Incassato: si registra solo su una parcella emessa.']);
    expect(byCode[3].reasons).toEqual(['Data incasso: manca il valore.']);
    expect(byCode[7].reasons).toEqual(["Il documento è emesso: l'importo e la descrizione si cambiano nell'app."]);
    expect(byCode[8].reasons).toEqual(["Nell'app il documento è annullato: lo stato si cambia nell'app."]);
    expect(byCode[9].reasons).toEqual(["Nell'app il preventivo è della pratica P-001: non si sposta."]);
    // The rows that stand are still imported: nothing of what was refused is written.
    expect((await apply(api, res.body.previewId, {})).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await prisma.workQuote.count()).toBe(2);
  });

  it('does not take a fee note\'s state «Pagata» without an amount collected for a payment, and says so', async () => {
    const api = await lawyer();
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: [{ Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, Stato: 'Pagata', 'Importo totale (€)': 10 }] }));
    expect(rowsOfAccounting(res)[0]).toMatchObject({ outcome: 'create', notes: ['La parcella è segnata come pagata, ma il file non dà un importo incassato: nessun incasso viene registrato.'] });
  });

  // --- Insolvency ------------------------------------------------------------------------------------------------------------------

  const INSOLVENCY: Record<string, Cell> = {
    Procedimento: 'P-002-A',
    Debitore: 'Delta [PROVA] S.r.l.',
    'Tipo di procedura': 'Liquidazione giudiziale',
    Curatore: 'Avv. Carlo Gialli [PROVA]',
    'PEC curatore': 'gialli@pec.example.invalid',
    Rango: 'privilegiato art. 2751-bis n. 2',
    'Stato della domanda': 'Depositata',
    Note: 'Nota procedura [PROVA]',
  };

  it('imports an insolvency: its own data, the debtor as the other side, the curator as a trustee with his PEC; again, nothing', async () => {
    const api = await lawyer();
    const rows: Rows = { ...BASE, insolvency: [INSOLVENCY] };
    const shown = await preview(api, fakeShell(), firm(rows));
    expect(shown.status).toBe(200);
    const report = shown.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency');
    expect(report.rows[0]).toMatchObject({ code: null, outcome: 'create' });
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    expect(await prisma.workInsolvency.findFirst({ include: { proceeding: true } })).toMatchObject({ procedureType: 'Liquidazione giudiziale', rank: 'privilegiato art. 2751-bis n. 2', claimStatus: 'filed', notes: 'Nota procedura [PROVA]', proceeding: { code: 'P-002-A' } });
    const debtor = await prisma.workParty.findFirst({ where: { role: 'counterparty', proceeding: { code: 'P-002-A' } }, include: { subject: true } });
    expect(debtor).toMatchObject({ side: 'theirs', subject: { name: 'Delta [PROVA] S.r.l.', kind: 'organisation' } });
    const trustee = await prisma.workParty.findFirst({ where: { role: 'trustee' }, include: { subject: true, proceeding: true } });
    expect(trustee).toMatchObject({ side: 'neutral', proceeding: { code: 'P-002-A' }, subject: { name: 'Avv. Carlo Gialli [PROVA]', pec: 'gialli@pec.example.invalid' } });
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // A change of the claim's state is an update of its own data only.
    const changed = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, 'Stato della domanda': 'Ammessa' }] }));
    expect(changed.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows[0]).toMatchObject({ outcome: 'update', changes: [{ field: 'Stato della domanda', before: 'Depositata', after: 'Ammessa' }] });
  });

  it('reads each of the template\'s eight claim states', async () => {
    const api = await lawyer();
    const states = ['Da depositare', 'Depositata', 'Tardiva da depositare', 'Tardiva depositata', 'Ammessa', 'Ammessa in parte', 'Esclusa', 'Chiuso'];
    const values = ['to_file', 'filed', 'late_to_file', 'late_filed', 'admitted', 'partly_admitted', 'excluded', 'closed'];
    for (const [at, state] of states.entries()) {
      const shown = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, 'Stato della domanda': state }] }));
      const row = shown.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows[0];
      expect(row.outcome, state).toBe(at === 0 ? 'create' : 'update');
      expect((await apply(api, shown.body.previewId, at === 0 ? CHOOSE(shown) : {})).status, state).toBe(200);
      expect((await prisma.workInsolvency.findFirst())?.claimStatus, state).toBe(values[at]);
    }
    const bad = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, 'Stato della domanda': 'Insinuata' }] }));
    expect(bad.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows[0].reasons).toEqual(['Stato della domanda: valore non previsto.']);
  });

  it('asks about a name when two subjects of the address book have the same name and the same PEC', async () => {
    const api = await lawyer();
    const one = await addSubject(api, 'Avv. Verdi [PROVA]', { pec: 'verdi@pec.example.invalid' });
    const two = await addSubject(api, 'Avv. Verdi [PROVA]', { pec: 'VERDI@pec.example.invalid' });
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', 'Avvocato di controparte': 'Avv. Verdi [PROVA]', 'PEC avvocato controparte': 'verdi@pec.example.invalid', Stato: 'Attiva' }] }));
    expect(shown.status).toBe(200);
    expect(shown.body.choices.subjects).toHaveLength(1);
    expect(shown.body.choices.subjects[0].candidates.map((entry: { id: string }) => entry.id).sort()).toEqual([one, two].sort());
    expect((await apply(api, shown.body.previewId, {})).body.error).toBe('excel_choices_missing');
    const key = shown.body.choices.subjects[0].key as string;
    expect((await apply(api, shown.body.previewId, { subjects: [{ key, subjectId: two }] })).status).toBe(200);
    expect((await prisma.workParty.findFirst({ where: { role: 'counterparty_lawyer' } }))?.subjectId).toBe(two);
    expect(await prisma.workSubject.count()).toBe(2);
  });

  it('refuses an insolvency row of a proceeding that is not there or of a state that is not one, and says what the responsible would be', async () => {
    const api = await lawyer();
    const res = await preview(
      api,
      fakeShell(),
      firm({ ...BASE, insolvency: [{ ...INSOLVENCY, Procedimento: 'P-009-A' }, { ...INSOLVENCY, 'Stato della domanda': 'Boh' }] }),
    );
    const rows = res.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows;
    expect(rows[0].reasons).toEqual(["Il procedimento P-009-A non esiste (né nell'app né nel file)."]);
    expect(rows[1].reasons).toEqual(['Stato della domanda: valore non previsto.']);
  });

  // --- The preview, the apply ----------------------------------------------------------------------------------------------

  it('rolls everything back when a choice is refused midway: no practice, no member', async () => {
    const api = await lawyer();
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Responsabile: 'Persona Uno [PROVA]', Collaboratore: 'Persona Due [PROVA]', Stato: 'Attiva' }] }));
    await api.get('/practices');
    const before = await prisma.workMember.count();
    const done = await apply(api, shown.body.previewId, {
      people: [
        { name: 'Persona Uno [PROVA]', action: 'create' },
        { name: 'Persona Due [PROVA]', action: 'member', memberId: '00000000-0000-4000-8000-000000000000' },
      ],
    });
    expect(done.status).toBe(400);
    expect(await prisma.workMember.count()).toBe(before);
    expect(await prisma.workPractice.count()).toBe(0);
  });

  it('is stale when the register changed after the preview, and writes nothing', async () => {
    const api = await lawyer();
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Stato: 'Attiva' }] }));
    await addSubject(api, 'Un altro [PROVA]');
    const done = await apply(api, shown.body.previewId, {});
    expect(done.status).toBe(409);
    expect(done.body.error).toBe('excel_preview_stale');
    expect(await prisma.workPractice.count()).toBe(0);
  });

  it('keeps nothing of the file in the events it records: counts and closed names only', async () => {
    const api = await lawyer();
    await addParty(api, (await api.post('/practices', {})).body.code, await addSubject(api, 'Xx [PROVA]'), 'client');
    const rows: Rows = { ...BASE, accounting: ACCOUNTING, insolvency: [INSOLVENCY] };
    const shown = await preview(api, fakeShell(), firm(rows));
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const events = await prisma.workActivity.findMany({ where: { type: { in: ['excel_import_previewed', 'excel_imported'] } } });
    expect(events.length).toBe(2);
    const text = JSON.stringify(events.map((row) => row.data));
    for (const secret of ['PROVA', 'pec.example', 'Rossi', 'P-001', 'PP-00', 'scadenzario']) expect(text).not.toContain(secret);
    const imported = events.find((row) => row.type === 'excel_imported')?.data as Record<string, unknown>;
    expect(imported).toMatchObject({ result: 'done' });
    const previewed = events.find((row) => row.type === 'excel_import_previewed')?.data as { sheets: Record<string, unknown> };
    expect(Object.keys(previewed.sheets).sort()).toEqual(['accounting', 'diary', 'events', 'insolvency', 'practices', 'proceedings'].filter((key) => key in previewed.sheets).sort());
  });

  it('asks about a new name on rows the register already has: a practice, an event, a quote; «leave» keeps what they have', async () => {
    const api = await lawyer();
    const owner = await addMember(api, 'Persona Uno [PROVA]');
    const rows: Rows = {
      practices: [{ ...(BASE.practices as Record<string, Cell>[])[0], Responsabile: 'Persona Uno [PROVA]' }],
      proceedings: [(BASE.proceedings as Record<string, Cell>[])[0]],
      events: [{ ...(BASE.events as Record<string, Cell>[])[0], Responsabile: 'Persona Uno [PROVA]' }],
      accounting: [{ Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Preventivo', 'Importo totale (€)': 10, Responsabile: 'Persona Uno [PROVA]' }],
    };
    const first = await preview(api, fakeShell(), firm(rows));
    expect(first.body.choices.people).toEqual([]);
    expect((await apply(api, first.body.previewId, CHOOSE(first))).status).toBe(200);
    // The file now names somebody else in each: that name is no member, and each row is an update that waits for the choice.
    const renamed: Rows = {
      practices: [{ ...(rows.practices as Record<string, Cell>[])[0], Responsabile: 'Persona Nuova [PROVA]' }],
      proceedings: rows.proceedings,
      events: [{ ...(rows.events as Record<string, Cell>[])[0], Responsabile: 'Persona Nuova [PROVA]' }],
      accounting: [{ ...(rows.accounting as Record<string, Cell>[])[0], Responsabile: 'Persona Nuova [PROVA]' }],
    };
    const second = await preview(api, fakeShell(), firm(renamed));
    expect(second.body.choices.people).toMatchObject([{ name: 'Persona Nuova [PROVA]', rows: 3, sheets: ['Eventi', 'Pratiche', 'Preventivi e parcelle'] }]);
    const practice = second.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').rows[0];
    expect(practice).toMatchObject({ outcome: 'update', changes: [{ field: 'Responsabile', before: 'Persona Uno [PROVA]', after: 'Persona Nuova [PROVA] (da scegliere)' }] });
    const left = await apply(api, second.body.previewId, { people: [{ name: 'Persona Nuova [PROVA]', action: 'leave' }] });
    expect(left.status).toBe(200);
    expect((await prisma.workPractice.findFirst({ where: { code: 'P-001' } }))?.responsibleMemberId).toBe(owner);
    const third = await preview(api, fakeShell(), firm(renamed));
    expect((await apply(api, third.body.previewId, { people: [{ name: 'Persona Nuova [PROVA]', action: 'create' }] })).status).toBe(200);
    const made = (await prisma.workMember.findFirst({ where: { name: 'Persona Nuova [PROVA]' } }))?.id;
    expect(made).toBeDefined();
    expect((await prisma.workPractice.findFirst({ where: { code: 'P-001' } }))?.responsibleMemberId).toBe(made);
    expect((await prisma.workEvent.findFirst({ where: { code: 'E-0001' } }))?.responsibleMemberId).toBe(made);
    expect((await prisma.workQuote.findFirst({ where: { number: 'PP-001' } }))?.responsibleMemberId).toBe(made);
  });

  it('keeps a name that is a member\'s short name, and a member who left, as the other format does: refused with its reason', async () => {
    const api = await lawyer();
    const gone = await addMember(api, 'Persona Partita [PROVA]');
    await api.patch(`/members/${gone}`, { state: 'left', version: 1 });
    const res = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Responsabile: 'Persona Partita [PROVA]', Stato: 'Attiva' }] }));
    expect(res.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').rows[0]).toMatchObject({ outcome: 'invalid', reasons: ['Responsabile: Persona Partita [PROVA] ha lasciato lo studio.'] });
  });

  // --- What the review of PR D found ----------------------------------------------------------------------------------------------

  /** BASE and the accounting rows, imported, with every open name made a member. */
  async function imported(api: Lawyer, rows: Rows = { ...BASE, accounting: ACCOUNTING }) {
    const shown = await preview(api, fakeShell(), firm(rows));
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    return rows;
  }
  const accountingReport = (res: { body: { sheets: { id: string; rows: unknown[] }[] } }, code: string) => rowsOfAccounting(res).find((row) => row.code === code);

  it('does not issue or cancel a fee note made in the app: its entries, lines, advances and deductions say what it is worth', async () => {
    const api = await lawyer();
    const rows = await imported(api);
    // A draft of the app's own, with an entry on it.
    expect((await api.post('/entries', { kind: 'expense', practice: 'P-001', date: '2027-03-09', amountCents: 43774, description: 'Spesa', expenseKind: 'taxable' })).status).toBe(201);
    const draft = await api.post('/fee-documents', { practice: 'P-001', kind: 'proforma', take: true });
    expect(draft.status).toBe(201);
    const number = draft.body.number as string;
    // A document of the file's kind that the app then gave an advance's deduction, and another made an advance.
    const deducted = await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-003' } });
    await prisma.workFeeDocument.update({ where: { id: deducted.id }, data: { deductionsJson: '[{"documentId":"x","cents":34268}]' } });
    const advance = await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-005' } });
    await prisma.workFeeDocument.update({ where: { id: advance.id }, data: { advance: true } });
    const asked: Record<string, Cell>[] = [
      { Codice: number, Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-15' }, 'Importo totale (€)': 437.74, Stato: 'Emessa' },
      { Codice: 'PP-003', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, Descrizione: 'Emessa [PROVA]', 'Importo totale (€)': 100, Stato: 'Annullata' },
      { Codice: 'PP-005', Pratica: 'P-002', Tipo: 'Parcella', Data: { day: '2027-03-15' }, 'Importo totale (€)': 50, Stato: 'Emessa' },
    ];
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: [...(rows.accounting as Record<string, Cell>[]).filter((row) => !['PP-003', 'PP-005'].includes(String(row.Codice))), ...asked] }));
    const reasons = ["Questo documento è stato fatto nell'app con voci, righe o acconti: si cambia nell'app."];
    for (const code of [number, 'PP-003', 'PP-005']) expect(accountingReport(res, code), code).toMatchObject({ outcome: 'conflict', reasons });
    expect((await apply(api, res.body.previewId, {})).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await prisma.workFeeDocument.findFirstOrThrow({ where: { number } })).toMatchObject({ status: 'draft', issuedOn: null });
    expect(await prisma.workEntry.count({ where: { feeDocumentId: draft.body.id } })).toBe(1);
    expect(await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-003' } })).toMatchObject({ status: 'issued' });
    expect(await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-005' } })).toMatchObject({ status: 'draft' });
  });

  it('is stale when an entry joins a note after the preview: the fingerprint reads the entries', async () => {
    const api = await lawyer();
    await imported(api);
    const next = await preview(api, fakeShell(), firm({ ...BASE, accounting: ACCOUNTING.map((row) => (row.Codice === 'PP-005' ? { ...row, Stato: 'Emessa', Data: { day: '2027-06-01' } } : row)) }));
    expect(accountingReport(next, 'PP-005')?.outcome).toBe('update');
    const doc = await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-005' } });
    // An entry joins the draft without the document's version moving.
    await prisma.workEntry.create({ data: { registerId: doc.registerId, practiceId: doc.practiceId, kind: 'expense', date: '2027-03-09', amountCents: 100, description: 'Spesa', feeDocumentId: doc.id } });
    const done = await apply(api, next.body.previewId, {});
    expect(done.status).toBe(409);
    expect(done.body.error).toBe('excel_preview_stale');
    expect((await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-005' } })).status).toBe('draft');
  });

  it('refuses a note issued, paid or cancelled without an amount or without a day, a new one and a draft that is issued', async () => {
    const api = await lawyer();
    await imported(api, { ...BASE, accounting: [{ Codice: 'PP-030', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Da emettere' }] });
    const rows: Record<string, Cell>[] = [
      { Codice: 'PP-020', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, Stato: 'Emessa' },
      { Codice: 'PP-021', Pratica: 'P-001', Tipo: 'Parcella', 'Importo totale (€)': 10, Stato: 'Pagata' },
      { Codice: 'PP-022', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, 'Importo totale (€)': 0, Stato: 'Pagata in parte' },
      { Codice: 'PP-023', Pratica: 'P-001', Tipo: 'Parcella', 'Importo totale (€)': 5, Stato: 'Annullata' },
      { Codice: 'PP-024', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Da emettere' },
      { Codice: 'PP-030', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-03-02' }, Stato: 'Emessa' },
    ];
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: rows }));
    const by = (code: string) => accountingReport(res, code);
    expect(by('PP-020')).toMatchObject({ outcome: 'invalid', reasons: ['Importo totale (€): una parcella emessa o annullata ha un importo.'] });
    expect(by('PP-021')).toMatchObject({ outcome: 'invalid', reasons: ['Data: una parcella emessa o annullata ha la sua data.'] });
    expect(by('PP-022')).toMatchObject({ outcome: 'invalid', reasons: ['Importo totale (€): una parcella emessa o annullata ha un importo.'] });
    expect(by('PP-023')).toMatchObject({ outcome: 'invalid', reasons: ['Data: una parcella emessa o annullata ha la sua data.'] });
    expect(by('PP-024')).toMatchObject({ outcome: 'create' });
    // A draft with no amount is not issued by the file.
    expect(by('PP-030')).toMatchObject({ outcome: 'invalid', reasons: ['Importo totale (€): una parcella emessa o annullata ha un importo.'] });
    expect((await apply(api, res.body.previewId, {})).body).toMatchObject({ applied: true, created: 1, updated: 0 });
    expect(await prisma.workFeeDocument.count({ where: { number: { in: ['PP-020', 'PP-021', 'PP-022', 'PP-023'] } } })).toBe(0);
    expect((await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-030' } })).status).toBe('draft');
  });

  it('changes no field of a cancelled note, and does not empty the number of an issued invoice', async () => {
    const api = await lawyer();
    const rows = await imported(api);
    const changed = (rows.accounting as Record<string, Cell>[]).map((row) => {
      if (row.Codice === 'PP-004') return { ...row, Note: 'Un altro testo [PROVA]', Responsabile: 'Persona Uno [PROVA]' };
      if (row.Codice === 'PP-002') return { ...row, 'N. fattura': null };
      return row;
    });
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: changed }));
    expect(accountingReport(res, 'PP-004')).toMatchObject({ outcome: 'conflict', reasons: ["Il documento è annullato: non si cambia da qui, si riapre nell'app."] });
    expect(accountingReport(res, 'PP-002')).toMatchObject({ outcome: 'conflict', reasons: ["Una parcella emessa ha il suo numero: si cambia nell'app."] });
    expect((await apply(api, res.body.previewId, {})).body).toMatchObject({ applied: true, updated: 0 });
    expect(await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-004' } })).toMatchObject({ notes: null, responsibleMemberId: null, status: 'cancelled' });
    expect((await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-002' } })).invoiceNumber).toBe('5/2027');
  });

  it('writes the number of an issued note as the invoice it becomes, with its day', async () => {
    const api = await lawyer();
    await imported(api);
    const res = await preview(api, fakeShell(), firm({ ...BASE, accounting: ACCOUNTING.map((row) => (row.Codice === 'PP-003' ? { ...row, 'N. fattura': '7/2027' } : row)) }));
    expect((await apply(api, res.body.previewId, {})).status).toBe(200);
    expect(await prisma.workFeeDocument.findFirstOrThrow({ where: { number: 'PP-003' } })).toMatchObject({ kind: 'invoice', invoiceNumber: '7/2027', invoicedOn: '2027-03-02', status: 'issued' });
  });

  it('registers no subject for a row that is refused: a later row with the same name still finds it made', async () => {
    const api = await lawyer();
    await imported(api, BASE);
    const long = 'y'.repeat(10_001);
    const res = await preview(
      api,
      fakeShell(),
      firm({
        ...BASE,
        practices: [
          { ...(BASE.practices as Record<string, Cell>[])[0], Cliente: 'Zeta [PROVA]', Note: long },
          { Codice: 'P-002', Cliente: 'Zeta [PROVA]', Stato: 'Attiva' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const report = res.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').rows;
    expect(report.map((row: { code: string; outcome: string }) => [row.code, row.outcome])).toEqual([['P-001', 'invalid'], ['P-002', 'update']]);
    expect(res.body.blocking).toEqual([]);
    expect(res.body.canApply).toBe(true);
    expect((await apply(api, res.body.previewId, CHOOSE(res))).status).toBe(200);
    expect(await names('client', 'P-002')).toEqual(['Gamma [PROVA]', 'Zeta [PROVA]']);
    expect(await names('client', 'P-001')).toEqual(['Mario Rossi [PROVA]', 'Alfa [PROVA] S.r.l.']);
  });

  it('registers no subject for a proceeding row that is refused either', async () => {
    const api = await lawyer();
    await imported(api, BASE);
    const res = await preview(
      api,
      fakeShell(),
      firm({
        practices: [{ Codice: 'P-002', Stato: 'Attiva' }],
        proceedings: [
          { ...(BASE.proceedings as Record<string, Cell>[])[0], Giudice: 'Dott. Zeta [PROVA]', Note: 'y'.repeat(10_001) },
          { ...(BASE.proceedings as Record<string, Cell>[])[1], Giudice: 'Dott. Zeta [PROVA]' },
        ],
      }),
    );
    const report = res.body.sheets.find((sheet: { id: string }) => sheet.id === 'proceedings').rows;
    expect(report.map((row: { code: string; outcome: string }) => [row.code, row.outcome])).toEqual([['P-001-A', 'invalid'], ['P-002-A', 'update']]);
    expect(res.body.canApply).toBe(true);
    expect((await apply(api, res.body.previewId, CHOOSE(res))).status).toBe(200);
    expect((await prisma.workParty.findFirst({ where: { role: 'judge', proceeding: { code: 'P-002-A' } }, include: { subject: true } }))?.subject.name).toBe('Dott. Zeta [PROVA]');
  });

  it('takes a placeholder as the person of a cell as an empty cell: no choice to ask, no member made, no short name', async () => {
    const api = await lawyer();
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Responsabile: '-', Collaboratore: ' / ', Stato: 'Attiva' }, { Codice: 'P-002', Responsabile: '​', Stato: 'Attiva' }] }));
    expect(shown.status).toBe(200);
    expect(shown.body.choices.people).toEqual([]);
    expect(shown.body.totals).toMatchObject({ create: 2, invalid: 0 });
    await api.get('/practices');
    const before = await prisma.workMember.count();
    expect((await apply(api, shown.body.previewId, {})).status).toBe(200);
    expect(await prisma.workMember.count()).toBe(before);
    expect(await prisma.workPractice.findMany({ where: { responsibleMemberId: { not: null } } })).toEqual([]);
  });

  it('gives a composite name to a member without making it his short name', async () => {
    const api = await lawyer();
    const member = await addMember(api, 'Persona Due [PROVA]');
    const shown = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Responsabile: 'Rossi & Bianchi', Stato: 'Attiva' }] }));
    expect((await apply(api, shown.body.previewId, { people: [{ name: 'Rossi & Bianchi', action: 'member', memberId: member }] })).status).toBe(200);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).responsibleMemberId).toBe(member);
    expect((await prisma.workMember.findUniqueOrThrow({ where: { id: member } })).shortName).toBeNull();
  });

  it('refuses before the preview is spent a choice the apply could only refuse midway: the preview stays for the next answer', async () => {
    const api = await lawyer();
    const member = await addMember(api, 'Persona Due [PROVA]');
    const named = await addMember(api, 'Persona Tre [PROVA]', { shortName: 'P3' });
    const shown = await preview(
      api,
      fakeShell(),
      firm({ practices: [{ Codice: 'P-001', Responsabile: 'P. Due', Collaboratore: 'Pdue', Stato: 'Attiva' }, { Codice: 'P-002', Responsabile: 'Terzo', Stato: 'Attiva' }] }),
    );
    // Two spellings to one member: it has room for one short name.
    const twice = await apply(api, shown.body.previewId, {
      people: [{ name: 'P. Due', action: 'member', memberId: member }, { name: 'Pdue', action: 'member', memberId: member }, { name: 'Terzo', action: 'leave' }],
    });
    expect(twice.status).toBe(409);
    expect(twice.body.error).toBe('excel_choices_invalid');
    // A member who has a short name already, given another.
    const second = await apply(api, shown.body.previewId, {
      people: [{ name: 'P. Due', action: 'leave' }, { name: 'Pdue', action: 'leave' }, { name: 'Terzo', action: 'member', memberId: named }],
    });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('excel_choices_invalid');
    expect(await prisma.workPractice.count()).toBe(0);
    // The preview is still there: one spelling a member, the other empty.
    const done = await apply(api, shown.body.previewId, {
      people: [{ name: 'P. Due', action: 'member', memberId: member }, { name: 'Pdue', action: 'leave' }, { name: 'Terzo', action: 'leave' }],
    });
    expect(done.status).toBe(200);
    expect((await prisma.workMember.findUniqueOrThrow({ where: { id: member } })).shortName).toBe('P. Due');
    expect((await prisma.workMember.findUniqueOrThrow({ where: { id: named } })).shortName).toBe('P3');
  });

  it('keeps a lawyer written twice in a cell with two PECs as two lawyers, and an empty piece does not move the next PEC', async () => {
    const api = await lawyer();
    const shown = await preview(
      api,
      fakeShell(),
      firm({
        practices: [
          { Codice: 'P-001', 'Avvocato di controparte': 'Avv. Rossi [PROVA]; Avv. Rossi [PROVA]', 'PEC avvocato controparte': 'a@pec.example.invalid; b@pec.example.invalid', Stato: 'Attiva' },
          { Codice: 'P-002', 'Avvocato di controparte': 'Avv. Verdi [PROVA]; ; Avv. Gialli [PROVA]', 'PEC avvocato controparte': 'v@pec.example.invalid; ; g@pec.example.invalid', Stato: 'Attiva' },
          { Codice: 'P-003', 'Avvocato di controparte': 'Avv. Neri [PROVA]; Avv. Neri [PROVA]', 'PEC avvocato controparte': 'n@pec.example.invalid; n@pec.example.invalid', Stato: 'Attiva' },
        ],
      }),
    );
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const lawyers = async (practice: string) => (await prisma.workParty.findMany({ where: { role: 'counterparty_lawyer', practice: { code: practice } }, include: { subject: true }, orderBy: { position: 'asc' } })).map((party) => [party.subject.name, party.subject.pec]);
    expect(await lawyers('P-001')).toEqual([['Avv. Rossi [PROVA]', 'a@pec.example.invalid'], ['Avv. Rossi [PROVA]', 'b@pec.example.invalid']]);
    expect(await lawyers('P-002')).toEqual([['Avv. Verdi [PROVA]', 'v@pec.example.invalid'], ['Avv. Gialli [PROVA]', 'g@pec.example.invalid']]);
    expect(await lawyers('P-003')).toEqual([['Avv. Neri [PROVA]', 'n@pec.example.invalid']]);
    expect(await prisma.workSubject.count({ where: { name: { contains: '@' } } })).toBe(0);
  });

  it('holds the firm\'s own writes to the schemas of the app: a name, a PEC, a number, a reason, a note, a procedure too long', async () => {
    const api = await lawyer();
    await imported(api, BASE);
    const text = (length: number) => 'x'.repeat(length);
    const res = await preview(
      api,
      fakeShell(),
      firm({
        ...BASE,
        practices: [
          { Codice: 'P-001', Cliente: `Nome ${text(300)}`, Stato: 'Attiva' },
          { Codice: 'P-002', 'Avvocato di controparte': 'Avv. Lungo [PROVA]', 'PEC avvocato controparte': `${text(321)}@pec.example.invalid`, Stato: 'Attiva' },
        ],
        accounting: [
          { Codice: 'PP-040', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Da emettere', 'N. fattura': text(51), Descrizione: text(301), Note: text(2001) },
          { Codice: 'PP-041', Pratica: 'P-001', Tipo: 'Preventivo', Descrizione: text(301) },
        ],
        insolvency: [{ Procedimento: 'P-002-A', 'Tipo di procedura': text(121), Rango: text(301), Note: text(2001), Debitore: 'Delta [PROVA]' }],
      }),
    );
    const rows = (id: string) => res.body.sheets.find((sheet: { id: string }) => sheet.id === id).rows as { code: string | null; outcome: string; reasons: string[] }[];
    expect(rows('practices')[0]).toMatchObject({ outcome: 'invalid', reasons: ['Cliente: Il nome è troppo lungo.'] });
    expect(rows('practices')[1]).toMatchObject({ outcome: 'invalid', reasons: ['PEC avvocato controparte: Il testo è troppo lungo.'] });
    expect(rows('accounting')[0]).toMatchObject({ outcome: 'invalid' });
    expect(rows('accounting')[0].reasons.sort()).toEqual(['Descrizione: Il testo è troppo lungo.', 'N. fattura: Il testo è troppo lungo.', 'Note: Il testo è troppo lungo.']);
    expect(rows('accounting')[1]).toMatchObject({ outcome: 'invalid', reasons: ['Descrizione: Il testo è troppo lungo.'] });
    expect(rows('insolvency')[0]).toMatchObject({ outcome: 'invalid' });
    expect(rows('insolvency')[0].reasons.sort()).toEqual(['Note: Il testo è troppo lungo.', 'Rango: Il testo è troppo lungo.', 'Tipo di procedura: Il testo è troppo lungo.']);
    expect(res.body.canApply).toBe(true);
    expect((await apply(api, res.body.previewId, CHOOSE(res))).body).toMatchObject({ applied: true, created: 0, updated: 0 });
  });

  it('puts the practice of an insolvency row in an insolvency, logged as an import, once', async () => {
    const api = await lawyer();
    const rows: Rows = { ...BASE, insolvency: [INSOLVENCY] };
    const shown = await preview(api, fakeShell(), firm(rows));
    const row = shown.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows[0];
    expect(row.changes).toContainEqual({ field: 'Procedura concorsuale', before: 'No', after: 'Sì' });
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).body).toMatchObject({ applied: true });
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).insolvencyProcedure).toBe(true);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).insolvencyProcedure).toBe(false);
    const logged = await prisma.workChange.findMany({ where: { entity: 'practice', code: 'P-002', field: 'insolvencyProcedure' } });
    expect(logged.map((change) => [change.after, change.source])).toEqual([['true', 'import']]);
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // A practice already in an insolvency is left, with nothing to change in the row.
    const flagged = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, Rango: 'chirografario' }] }));
    expect(flagged.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows[0].changes).toEqual([{ field: 'Rango', before: 'privilegiato art. 2751-bis n. 2', after: 'chirografario' }]);
  });

  it('writes the insolvency sheet\'s responsible on a practice that has none, asks about a name that is no member, and only says a different one', async () => {
    const api = await lawyer();
    const other = await addMember(api, 'Persona Due [PROVA]');
    const shown = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, Responsabile: 'Persona Nuova [PROVA]' }, { Procedimento: 'P-001-A', Responsabile: 'Persona Due [PROVA]', Rango: 'x' }] }));
    expect(shown.body.choices.people).toMatchObject([{ name: 'Persona Nuova [PROVA]', rows: 1, sheets: ['Fallimenti e passivo'] }, { name: 'Persona Uno [PROVA]', rows: 1, sheets: ['Pratiche'] }].sort((a, b) => (a.name < b.name ? -1 : 1)));
    const rowsOf = shown.body.sheets.find((sheet: { id: string }) => sheet.id === 'insolvency').rows;
    expect(rowsOf[0].changes).toContainEqual({ field: 'Responsabile della pratica', before: null, after: 'Persona Nuova [PROVA] (da scegliere)' });
    // P-001's responsible is the name its own row gives (a member to be made): the sheet's different name is only said.
    expect(rowsOf[1].notes).toEqual(["Il responsabile è diverso da quello della pratica: l'importazione non lo scrive."]);
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const made = await prisma.workMember.findFirstOrThrow({ where: { name: 'Persona Nuova [PROVA]' } });
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).responsibleMemberId).toBe(made.id);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).responsibleMemberId).not.toBe(other);
    // A member who is one: written without asking, once the practice has none.
    await prisma.workPractice.update({ where: { id: (await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).id }, data: { responsibleMemberId: null } });
    const known = await preview(api, fakeShell(), firm({ ...BASE, insolvency: [{ ...INSOLVENCY, Responsabile: 'Persona Due [PROVA]' }] }));
    expect(known.body.choices.people).toEqual([]);
    expect((await apply(api, known.body.previewId, {})).status).toBe(200);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).responsibleMemberId).toBe(other);
  });

  it('is idempotent when «Pratiche» has no responsible and «Fallimenti e passivo» names one: no update, no change-log row on a re-import', async () => {
    const api = await lawyer();
    const rows: Rows = {
      practices: [{ Codice: 'P-002', Cliente: 'Gamma [PROVA]', Stato: 'Attiva' }],
      proceedings: [(BASE.proceedings as Record<string, Cell>[])[1]],
      insolvency: [{ ...INSOLVENCY, Responsabile: 'Persona Uno [PROVA]' }],
    };
    const first = await preview(api, fakeShell(), firm(rows));
    expect((await apply(api, first.body.previewId, CHOOSE(first))).status).toBe(200);
    const made = await prisma.workMember.findFirstOrThrow({ where: { name: 'Persona Uno [PROVA]' } });
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).responsibleMemberId).toBe(made.id);
    const logged = await prisma.workChange.count();
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.choices).toEqual({ people: [], subjects: [] });
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0, conflict: 0 });
    expect((await apply(api, again.body.previewId, {})).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await prisma.workChange.count()).toBe(logged);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-002' } })).responsibleMemberId).toBe(made.id);
  });

  it('does not give a new quote the number of a fee note the file brought', async () => {
    const api = await lawyer();
    await imported(api, { ...BASE, accounting: [{ Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Parcella', Stato: 'Da emettere', 'Importo totale (€)': 10 }] });
    const quote = await api.post('/quotes', { practice: 'P-001' });
    expect(quote.status).toBe(201);
    expect(quote.body.number).toBe('PP-002');
    expect((await api.post('/quotes', { practice: 'P-001' })).body.number).toBe('PP-003');
    // The file's own quote under the code of a fee note is a conflict, and so is a fee note under a quote's.
    const res = await preview(
      api,
      fakeShell(),
      firm({ ...BASE, accounting: [{ Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Preventivo' }, { Codice: 'PP-002', Pratica: 'P-001', Tipo: 'Parcella', 'Importo totale (€)': 10, Stato: 'Da emettere' }] }),
    );
    expect(rowsOfAccounting(res).map((row) => [row.code, row.outcome])).toEqual([['PP-001', 'conflict'], ['PP-002', 'conflict']]);
  });

  it('reads the «Importo totale» of a fee note made in the app as its total, not its fee: the same total is unchanged, another a conflict', async () => {
    const api = await lawyer();
    await seeded(api, { practices: [{ Codice: 'P-001', Stato: 'Attiva' }] });
    const practice = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    await prisma.workFeeDocument.create({
      data: { registerId: practice.registerId, practiceId: practice.id, kind: 'proforma', status: 'issued', number: 'P-001/09', seq: 9, issuedOn: '2027-04-01', amountCents: 100_000, totalCents: 122_000, netCents: 122_000, linesJson: '{"feeCents":100000}', taxRegime: 'ordinary' },
    });
    const row = (total: number): Record<string, Cell> => ({ Codice: 'P-001/09', Pratica: 'P-001', Tipo: 'Parcella', Data: { day: '2027-04-01' }, 'Importo totale (€)': total, Stato: 'Emessa' });
    const same = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Stato: 'Attiva' }], accounting: [row(1220)] }));
    expect(same.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    const other = await preview(api, fakeShell(), firm({ practices: [{ Codice: 'P-001', Stato: 'Attiva' }], accounting: [row(1000)] }));
    expect(other.body.totals).toMatchObject({ conflict: 1 });
  });

  // --- The firm's own file, as the owner's test showed it (T199) -----------------------------------------------------------------

  const sheetReport = (res: { body: { sheets: { id: string; counts: Record<string, number>; rows: { line: number; code: string | null; outcome: string; reasons: string[]; changes: { field: string; after: string | null }[] }[]; refusedBy: { reason: string; rows: number }[] }[] } }, id: string) =>
    res.body.sheets.find((sheet) => sheet.id === id) as NonNullable<(typeof res.body.sheets)[number]>;

  it('does not count, list or refuse the prepared empty rows of the template, whatever their formulas hold; a row with something typed and no code is refused', async () => {
    const api = await lawyer();
    // Thirty prepared rows to a sheet, each with its formulas and their values; the data is the first rows.
    const bytes = firmTemplate({
      prepared: 30,
      cachedFormulas: true,
      filled: {
        practices: [{ Codice: 'P-001', Stato: 'Attiva' }, { Note: 'Una nota senza codice [PROVA]' }],
        proceedings: [{ Codice: 'P-001-A', Pratica: 'P-001', Tipo: 'Giudizio [PROVA]' }],
        events: [{ ID: 'E-0001', Procedimento: 'P-001-A', Tipo: 'Udienza', 'Atto / evento': 'Udienza [PROVA]', Data: { day: '2027-09-10' } }],
        accounting: [{ Codice: 'PP-001', Pratica: 'P-001', Tipo: 'Preventivo', Descrizione: 'Preventivo [PROVA]' }],
      },
    });
    const res = await preview(api, fakeShell(), bytes);
    expect(res.status).toBe(200);
    expect(sheetReport(res, 'practices').counts).toMatchObject({ create: 1, invalid: 1, unchanged: 0, conflict: 0 });
    expect(sheetReport(res, 'practices').rows.map((row) => [row.code, row.outcome, row.reasons])).toEqual([
      ['P-001', 'create', []],
      [null, 'invalid', ['Riga senza codice: non viene importata.']],
    ]);
    for (const id of ['proceedings', 'events', 'accounting']) expect(sheetReport(res, id).counts).toMatchObject({ create: 1, invalid: 0 });
    // The rules, the holidays and the diary: all prepared, nothing typed: no row at all.
    for (const id of ['rules', 'holidays', 'diary', 'insolvency']) expect(Object.values(sheetReport(res, id).counts).reduce((sum, n) => sum + n, 0)).toBe(0);
    expect(res.body.totals.invalid).toBe(1);
    expect(sheetReport(res, 'practices').refusedBy).toEqual([{ reason: 'Riga senza codice: non viene importata.', rows: 1 }]);
  });

  it('takes a text in «Da verificare» as yes, keeps it in the notes as a paragraph once, and a second import changes nothing', async () => {
    const api = await lawyer();
    const note = "Controllare l'esito [PROVA]";
    const events = (extra: Record<string, Cell>): Rows => ({
      ...BASE,
      events: [(BASE.events as Record<string, Cell>[])[0], { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Memoria [PROVA]', Data: { day: '2027-10-01' }, ...extra }],
    });
    // A new event: no notes of its own (the paragraph alone), then one with notes (the paragraph after them).
    const first = await preview(api, fakeShell(), firm(events({ 'Da verificare': note })));
    expect(first.body.totals).toMatchObject({ invalid: 0 });
    expect(eventRow(first, 'E-0003')?.changes).toEqual(expect.arrayContaining([{ field: 'Note', before: null, after: `Da verificare: ${note}` }]));
    expect((await apply(api, first.body.previewId, CHOOSE(first))).status).toBe(200);
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0003' } })).toMatchObject({ toVerify: true, notes: `Da verificare: ${note}` });
    // The same file again: nothing to do (the paragraph is there).
    expect((await preview(api, fakeShell(), firm(events({ 'Da verificare': note })))).body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // With a note of its own in the file the paragraph follows it, an update once, and then again nothing.
    const withNote = events({ 'Da verificare': note, Note: 'Nota [PROVA]' });
    const second = await preview(api, fakeShell(), firm(withNote));
    expect(second.body.totals).toMatchObject({ update: 1, invalid: 0 });
    expect((await apply(api, second.body.previewId, CHOOSE(second))).status).toBe(200);
    expect((await prisma.workEvent.findFirst({ where: { code: 'E-0003' } }))?.notes).toBe(`Nota [PROVA]\n\nDa verificare: ${note}`);
    expect((await preview(api, fakeShell(), firm(withNote))).body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // The notes as the app exports them (the paragraph in them) with a plain «Sì»: still nothing to do.
    const exported = events({ 'Da verificare': 'Sì', Note: `Nota [PROVA]\n\nDa verificare: ${note}` });
    expect((await preview(api, fakeShell(), firm(exported))).body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // «Sì» and «No» are as they were.
    const no = events({ 'Da verificare': 'No', Note: `Nota [PROVA]\n\nDa verificare: ${note}` });
    expect(eventRow(await preview(api, fakeShell(), firm(no)), 'E-0003')).toMatchObject({ outcome: 'update', changes: [{ field: 'Da verificare', before: 'Sì', after: 'No' }] });
  });

  it('does not refuse an event with a day, an origin and a rule: it is computed, and the day is its override unless it is the computation', async () => {
    const api = await lawyer();
    await seeded(api);
    const computedDate = (await prisma.workEvent.findFirst({ where: { code: 'E-0002' } }))?.computedDate as string;
    const other = computedDate === '2027-07-05' ? '2027-07-06' : '2027-07-05';
    const make = (day: Cell, origin = 'E-0001'): Rows => ({
      ...BASE,
      events: [
        (BASE.events as Record<string, Cell>[])[0],
        (BASE.events as Record<string, Cell>[])[1],
        { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Replica [PROVA]', Data: day, 'Calcolato da (ID evento)': origin, Regola: 'MEM-171TER-1' },
        { ID: 'E-0004', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Controreplica [PROVA]', Data: { day: computedDate }, 'Calcolato da (ID evento)': ' e-0001 ', Regola: 'mem-171ter-1' },
      ],
    });
    const res = await preview(api, fakeShell(), firm(make({ day: other })));
    expect(res.body.totals).toMatchObject({ create: 2, invalid: 0 });
    expect(sheetReport(res, 'events').refusedBy).toEqual([]);
    expect((await apply(api, res.body.previewId, {})).status).toBe(200);
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0003' } })).toMatchObject({ computedDate, manualOverride: other });
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0004' } })).toMatchObject({ computedDate, manualOverride: null });
    // A day written as text, in the Italian way, is the same.
    const again = await preview(api, fakeShell(), firm(make(other.split('-').reverse().join('/'))));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
  });

  it('creates the events with no day and no computation; refuses a computation from an origin that is nowhere, and the cascade with its own reason', async () => {
    const api = await lawyer();
    const hand = (code: string, extra: Record<string, Cell>): Record<string, Cell> => ({ ID: code, Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': `${code} [PROVA]`, ...extra });
    const rows: Rows = {
      ...BASE,
      events: [
        hand('E-0001', { Data: { day: '2027-09-10' } }),
        // Computed from E-0001: fine.
        hand('E-0002', { 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' }),
        // Neither a day nor a computation: an undated event, which the app raises as «Senza data» (#994).
        hand('E-0004', {}),
        // An origin that is nowhere: refused, nothing to make it of.
        hand('E-0006', { 'Calcolato da (ID evento)': 'E-0777', Regola: 'MEM-171TER-1' }),
        // The cascade: its origin has a day but is a refused row (its proceeding is nowhere).
        hand('E-0009', { Procedimento: 'P-777-A', Data: { day: '2027-09-11' } }),
        hand('E-0007', { 'Calcolato da (ID evento)': 'E-0009', Regola: 'MEM-171TER-1' }),
        // Its origin has a day, but the rule is nowhere: refused too.
        hand('E-0008', { 'Calcolato da (ID evento)': 'E-0001', Regola: 'REGOLA-INVENTATA' }),
      ],
    };
    const res = await preview(api, fakeShell(), firm(rows));
    const events = sheetReport(res, 'events');
    const reasonOf = (code: string) => events.rows.find((row) => row.code === code)?.reasons[0];
    expect(events.counts).toMatchObject({ create: 3, invalid: 4 });
    expect(events.rows.find((row) => row.code === 'E-0004')).toMatchObject({ outcome: 'create', reasons: [] });
    expect(reasonOf('E-0006')).toBe("L'evento di partenza E-0777 non esiste.");
    // Its origin is a row of the file that is refused: not missing, not imported.
    expect(reasonOf('E-0007')).toBe("L'evento di partenza è tra le righe non importate.");
    expect(reasonOf('E-0008')).toBe('La regola REGOLA-INVENTATA non esiste.');
    const made = await apply(api, res.body.previewId, CHOOSE(res));
    expect(made.status).toBe(200);
    expect(await prisma.workEvent.findFirst({ where: { code: 'E-0004' } })).toMatchObject({ date: null, originEventId: null, ruleCode: null });
    // The same file again: the undated event is unchanged.
    expect(eventRow(await preview(api, fakeShell(), firm(rows)), 'E-0004')).toBeUndefined();
    // The groups of the refusals have no code.
    const refusedBy = sheetReport(res, 'events').refusedBy;
    expect(JSON.stringify(refusedBy)).not.toMatch(/E-0|INVENTATA/);
    expect(refusedBy.reduce((sum, entry) => sum + entry.rows, 0)).toBe(events.counts.invalid + events.counts.conflict);
  });

  it('makes a computed event whose origin has no day, or is computed itself, an undated one to verify, with the computation in its notes; computed again once the origin has a day', async () => {
    const api = await lawyer();
    const { ADJUSTED_COMPUTED_ORIGIN, ADJUSTED_UNDATED_ORIGIN } = await import('../../src/work/excel/plan');
    const ev = (code: string, extra: Record<string, Cell>): Record<string, Cell> => ({ ID: code, Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': `${code} [PROVA]`, ...extra });
    const events = (undatedOrigin: Record<string, Cell>): Rows => ({
      ...BASE,
      events: [
        ev('E-0001', { Data: { day: '2027-09-10' } }),
        ev('E-0002', { 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM-171TER-1' }),
        // The origin is undated (its row has no day and no computation).
        ev('E-0003', undatedOrigin),
        ev('E-0004', { 'Calcolato da (ID evento)': 'E-0003', Regola: 'MEM-171TER-1', Note: 'Nota [PROVA]' }),
        // The origin is computed itself, and a chain of such rows reads the same whatever the order.
        ev('E-0006', { 'Calcolato da (ID evento)': 'E-0004', Regola: 'MEM-171TER-1' }),
        ev('E-0005', { 'Calcolato da (ID evento)': 'E-0002', Regola: 'MEM-171TER-1' }),
        // An origin that is nowhere is still a refusal.
        ev('E-0007', { 'Calcolato da (ID evento)': 'E-0777', Regola: 'MEM-171TER-1' }),
      ],
    });
    const rows = events({});
    const shown = await preview(api, fakeShell(), firm(rows));
    const sheet = sheetReport(shown, 'events');
    expect(sheet.counts).toMatchObject({ create: 6, invalid: 1 });
    expect(sheet.adjustedBy).toEqual([
      { reason: ADJUSTED_COMPUTED_ORIGIN, rows: 2 },
      { reason: ADJUSTED_UNDATED_ORIGIN, rows: 1 },
    ]);
    expect(sheet.refusedBy).toEqual([{ reason: "L'evento di partenza non esiste.", rows: 1 }]);
    const row = (code: string) => (sheet.rows as unknown as { code: string; outcome: string; notes: string[] }[]).find((entry) => entry.code === code);
    expect(row('E-0004')).toMatchObject({ outcome: 'create', notes: [ADJUSTED_UNDATED_ORIGIN] });
    expect(row('E-0006')?.notes).toEqual([ADJUSTED_COMPUTED_ORIGIN]);
    // Nothing of the file is lost: the note says what the computation was, and the sums hold.
    expect(sheet.refusedBy.reduce((sum, entry) => sum + entry.rows, 0)).toBe(sheet.counts.invalid + sheet.counts.conflict);
    expect((await apply(api, shown.body.previewId, CHOOSE(shown))).status).toBe(200);
    const made = await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0004' } });
    expect(made).toMatchObject({ date: null, originEventId: null, ruleCode: null, toVerify: true, notes: "Nota [PROVA]\n\nCalcolo da ripristinare: dall'evento E-0003 con la regola MEM-171TER-1." });
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0005' } })).notes).toBe("Calcolo da ripristinare: dall'evento E-0002 con la regola MEM-171TER-1.");
    // The same file again: nothing to do, nothing adjusted to say.
    const again = await preview(api, fakeShell(), firm(rows));
    expect(again.body.totals).toMatchObject({ create: 0, update: 0 });
    expect(sheetReport(again, 'events').adjustedBy).toEqual([]);
    // The origin now has a day: E-0004 is computed as any other, the one behind a computed origin stays as it is.
    const dated = await preview(api, fakeShell(), firm(events({ Data: { day: '2027-09-12' } })));
    expect(sheetReport(dated, 'events').rows.find((entry) => entry.code === 'E-0004')?.outcome).toBe('update');
    expect((await apply(api, dated.body.previewId, CHOOSE(dated))).status).toBe(200);
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0004' } })).toMatchObject({ ruleCode: 'MEM-171TER-1', notes: 'Nota [PROVA]' });
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0004' } })).originEventId).not.toBeNull();
  });

  it('keeps a title longer than the app\'s limit: cut with «…» at the limit, the whole text in the notes once, a second import unchanged', async () => {
    const api = await lawyer();
    const long = `${'Atto molto lungo [PROVA] '.repeat(20)}fine`;
    expect(long.length).toBeGreaterThan(300);
    const events = (extra: Record<string, Cell> = {}): Rows => ({
      ...BASE,
      events: [...(BASE.events as Record<string, Cell>[]), { ID: 'E-0003', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': long, Data: { day: '2027-10-01' }, ...extra }],
    });
    const first = await preview(api, fakeShell(), firm(events()));
    expect(first.body.totals).toMatchObject({ create: 7, invalid: 0 });
    expect((await apply(api, first.body.previewId, CHOOSE(first))).status).toBe(200);
    const row = await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0003' } });
    expect(row.title.length).toBe(300);
    expect(row.title.endsWith('…')).toBe(true);
    expect(long.startsWith(row.title.slice(0, -1).trimEnd())).toBe(true);
    expect(row.notes).toBe(`Atto / evento (testo intero): ${long}`);
    // Its task says the same title.
    expect((await prisma.task.findFirst({ where: { workEventId: row.id, isEventTask: true } }))?.title).toBe(row.title);
    // The same file: nothing to do. With a note of the file's own, and «Da verificare» too: both paragraphs follow it, once.
    expect((await preview(api, fakeShell(), firm(events()))).body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    const both = events({ Note: 'Nota [PROVA]', 'Da verificare': 'Controllare [PROVA]' });
    const second = await preview(api, fakeShell(), firm(both));
    expect(second.body.totals).toMatchObject({ update: 1, invalid: 0 });
    expect((await apply(api, second.body.previewId, CHOOSE(second))).status).toBe(200);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0003' } })).notes).toBe(`Nota [PROVA]\n\nAtto / evento (testo intero): ${long}\n\nDa verificare: Controllare [PROVA]`);
    expect((await preview(api, fakeShell(), firm(both))).body.totals).toMatchObject({ create: 0, update: 0, invalid: 0 });
    // A title at the limit is not touched.
    const exact = 'x'.repeat(300);
    const same = await preview(api, fakeShell(), firm(events({ 'Atto / evento': exact })));
    expect(eventRow(same, 'E-0003')?.notes).toEqual([]);
  });

  it('counts every refused row by its reason, listed or not, with no code or name of the file in the reason', async () => {
    const api = await lawyer();
    const refused = Array.from({ length: 520 }, (_, at): Record<string, Cell> => ({ ID: `E-${String(at + 10).padStart(4, '0')}`, Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': `Con un\'ora e senza data ${at} [PROVA]`, Ora: { time: '09:30' } }));
    const rows: Rows = {
      ...BASE,
      proceedings: [...(BASE.proceedings as Record<string, Cell>[]), { Codice: 'P-001-B', Pratica: 'ROSSI C. BIANCHI' }, { Codice: 'P-001-C', Pratica: 'P-001/2024' }],
      events: [
        ...(BASE.events as Record<string, Cell>[]),
        ...refused,
        { ID: 'E-0900', Procedimento: 'P-777-A', Tipo: 'Scadenza', 'Atto / evento': 'Di un procedimento che non c\'è [PROVA]', Data: { day: '2027-09-10' } },
        { ID: 'E-0901', Procedimento: 'P-778-A', Tipo: 'Scadenza', 'Atto / evento': 'Di un altro [PROVA]', Data: { day: '2027-09-10' } },
        { ID: 'E-0902', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Regola [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'REGOLA-DEL-TUTTO-INVENTATA' },
        { ID: 'E-0903', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Ancora regola [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'ALTRA-REGOLA-INVENTATA' },
        // Codes and names of any shape: a space, a dot, a slash, a word, a name of a person. None may reach the groups, none may split one.
        { ID: 'E-0904', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Regola con lo spazio [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'MEM 171' },
        { ID: 'E-0905', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Regola con il punto [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'ART. 163-BIS' },
        { ID: 'E-0906', Procedimento: 'P-001-A', Tipo: 'Scadenza', 'Atto / evento': 'Regola di una parola [PROVA]', 'Calcolato da (ID evento)': 'E-0001', Regola: 'TERMINE' },
        { ID: 'E-0907', Procedimento: 'ROSSI C. BIANCHI', Tipo: 'Scadenza', 'Atto / evento': 'Procedimento con un nome [PROVA]', Data: { day: '2027-09-10' } },
        { ID: 'E-0908', Procedimento: 'P-001/2024', Tipo: 'Scadenza', 'Atto / evento': 'Procedimento con la barra [PROVA]', Data: { day: '2027-09-10' } },
      ],
    };
    const res = await preview(api, fakeShell(), firm(rows));
    expect(res.status).toBe(200);
    const events = sheetReport(res, 'events');
    expect(events.rows.length).toBe(500);
    expect(events.counts.invalid).toBe(529);
    expect(events.refusedBy).toEqual([
      { reason: 'Ora: si indica solo con una data scritta a mano.', rows: 520 },
      { reason: 'La regola non esiste.', rows: 3 },
      { reason: "Il procedimento non esiste (né nell'app né nel file).", rows: 2 },
      { reason: 'Procedimento: Codice procedimento non valido (esempio: P-001-A).', rows: 2 },
      { reason: 'Regola: Codice regola non valido (lettere maiuscole, cifre e trattini).', rows: 2 },
    ]);
    const text = JSON.stringify(events.refusedBy);
    for (const value of ['P-777', 'P-778', 'INVENTATA', 'E-09', 'PROVA', 'MEM 171', 'ART.', 'TERMINE', 'ROSSI', 'BIANCHI', '2024']) expect(text).not.toContain(value);
    // Every refused row is in a group: the sum of the counts is the rows that are refused.
    expect(events.refusedBy.reduce((sum, entry) => sum + entry.rows, 0)).toBe(events.counts.invalid + events.counts.conflict);
    // A practice that is no code at all is the same group, and nothing of it is in it.
    expect(sheetReport(res, 'proceedings').refusedBy).toEqual([{ reason: "La pratica non esiste (né nell'app né nel file).", rows: 2 }]);
    // The reasons of a row with two reasons count under each; a sheet with no refusal has none.
    expect(sheetReport(res, 'practices').refusedBy).toEqual([]);
  });

  it('suggests what to do with each name: create one who answers for something, leave one who only wrote the diary, nothing when the lawyer must decide', async () => {
    const api = await lawyer();
    const res = await preview(
      api,
      fakeShell(),
      firm({
        ...BASE,
        practices: [...(BASE.practices ?? []), { Codice: 'P-003', Responsabile: 'Rossi & Bianchi', Stato: 'Attiva' }, { Codice: 'P-004', Collaboratore: 'Mario', Stato: 'Attiva' }, { Codice: 'P-005', Collaboratore: 'Terza Persona [PROVA]', Stato: 'Attiva' }],
        diary: [
          { Data: { day: '2027-01-02' }, Pratica: 'P-001', Autore: 'Persona Uno [PROVA]', Testo: 'Una nota [PROVA]' },
          { Data: { day: '2027-01-03' }, Pratica: 'P-001', Autore: 'Solo Diario [PROVA]', Testo: 'Un\'altra [PROVA]' },
          { Data: { day: '2027-01-04' }, Pratica: 'P-001', Autore: 'Rossi & Bianchi', Testo: 'Una terza [PROVA]' },
          { Data: { day: '2027-01-05' }, Pratica: 'P-001', Autore: 'Gamma [PROVA]', Testo: 'Una quarta [PROVA]' },
        ],
      }),
    );
    const suggested = Object.fromEntries((res.body.choices.people as { name: string; suggested: string | null }[]).map((entry) => [entry.name, entry.suggested]));
    expect(suggested).toEqual({
      'Persona Uno [PROVA]': 'create',
      'Terza Persona [PROVA]': 'create',
      'Solo Diario [PROVA]': 'leave',
      // A composite name and a party's: no suggestion, the lawyer decides (Mario is a client's word, Gamma a client).
      'Rossi & Bianchi': null,
      Mario: null,
      'Gamma [PROVA]': null,
    });
  });
});
