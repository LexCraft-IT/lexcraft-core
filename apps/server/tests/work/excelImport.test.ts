import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { sheetOf, type SheetId } from '../../src/work/excel/layout';
import { detachShellPicker } from '../../src/work/excel/pick';
import { REFUSALS, readWorkbookBytes } from '../../src/work/excel/read';
import { interpretWorkbook } from '../../src/work/excel/rows';
import { writeWorkbook, type Row } from '../../src/work/excel/xlsx';
import { addMember, addParty, addSubject, app, authHeader, computedEvent, createTestUser, fixClock, handEvent, lawyer, made, onLocalFile, prisma, request, resetClockAfterEach, type Lawyer } from './support';
import { b64, cleanFolders, craft, fakeShell, readWorkbook, rewrite, tempFolder, textRow, wait } from './support.excel';
import { firmTemplate } from './support.firmWorkbook';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview, PREVIEW_TTL_MS } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));
const { buildPlan, MAX_OPS, MAX_POSITION, MAX_REPORTED, tooManyOps } = onLocalFile ? await import('../../src/work/excel/plan') : ({} as typeof import('../../src/work/excel/plan'));
const { inWork } = onLocalFile ? await import('../../src/work/service/common') : ({} as typeof import('../../src/work/service/common'));

/**
 * The import with its preview (spec §5.10, §7.2) on the encrypted local file, with a fake shell and workbooks built in the
 * test: the export's own writer, rows copied from the app's answers, and bytes written by hand. Never a firm's file.
 */

resetClockAfterEach();
afterEach(() => {
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

type Shell = ReturnType<typeof fakeShell>;
type Api = Lawyer;

/** Asks for a preview of `source` (the bytes of a workbook, or a path), answering the shell's «Open» dialog with it. */
async function preview(api: Api, shell: Shell, source: Uint8Array | string) {
  let file = source;
  if (typeof source !== 'string') {
    file = path.join(tempFolder(), 'da-importare.xlsx');
    fs.writeFileSync(file, source);
  }
  const before = shell.lines.length;
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  expect(shell.pick().mode).toBe('open');
  shell.choose(file as string);
  return answered;
}

async function exportBytes(api: Api, shell: Shell): Promise<Uint8Array> {
  const target = path.join(tempFolder(), 'esportato.xlsx');
  const before = shell.lines.length;
  const answered = api.post('/excel/export', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  shell.choose(target);
  expect((await answered).status).toBe(200);
  return new Uint8Array(fs.readFileSync(target));
}

const sheetOfReport = (res: { body: { sheets: { id: string; rows: { code: string | null; line: number }[]; counts: Record<string, number> }[] } }, id: SheetId) => res.body.sheets.find((sheet) => sheet.id === id)!;
type RowReport = { code: string | null; line: number; outcome: string; reasons: string[]; notes: string[]; changes: { field: string; before: string | null; after: string | null }[] };
const rowOf = (res: Parameters<typeof sheetOfReport>[0], id: SheetId, code: string): RowReport => {
  const found = (sheetOfReport(res, id).rows as RowReport[]).find((row) => row.code === code);
  if (!found) throw new Error(`no report for ${code} in ${id}: ${JSON.stringify(sheetOfReport(res, id).rows)}`);
  return found;
};

/** A row of a sheet from what the app answers: the input columns of the layout, by key; a member is the member's name. */
const rowFrom = (id: SheetId, view: Record<string, unknown>, changes: Row = {}): Row => ({
  ...Object.fromEntries(
    sheetOf(id)
      .columns.filter((column) => column.kind === 'input')
      .map((column) => [column.key, (column.member ? ((view[column.key] as { name: string } | null)?.name ?? null) : view[column.key]) as never]),
  ),
  ...changes,
});

/** Every row's version in the register, and the change log's size: what an import that changes nothing must leave alone. */
async function snapshot() {
  const pick = { id: true, version: true } as const;
  return JSON.stringify([
    await prisma.workPractice.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workProceeding.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workEvent.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workDiaryEntry.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workRule.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workHoliday.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workListItem.findMany({ select: pick, orderBy: { id: 'asc' } }),
    await prisma.workChange.count(),
    await prisma.dossier.count(),
  ]);
}

const apply = (api: Api, id: string) => api.post(`/excel/import/${id}/apply`, {});

/** A practice with a proceeding, a hearing, a term computed from it, a diary entry, a holiday, a list value and a firm rule. */
async function rich(api: Api) {
  const responsible = await addMember(api, 'Avv. Prova');
  const { practice, proceeding } = await made(api, { responsibleMemberId: responsible, status: 'in_decision', quoteStatus: 'sent', quoteAmountCents: 123_456, notes: 'riga uno\nriga due', outcome: 'Esito Beta' }, { court: 'Tribunale di Prova', docketNumber: '123/2026', valueCents: 5_000_000, subject: 'Oggetto' });
  // The parties are the address book's: the import neither reads nor writes them.
  await addParty(api, practice.code, await addSubject(api, 'Cliente Alfa'), 'client');
  await addParty(api, practice.code, await addSubject(api, 'Controparte Beta'), 'counterparty');
  await addParty(api, practice.code, await addSubject(api, 'Giudice Gamma'), 'judge', { proceeding: proceeding.code });
  const hearing = await handEvent(api, proceeding.code, '2027-03-10', { time: '09:30', mode: 'remote', peremptory: true, noticeDays: 5, title: 'Prima udienza', notes: 'una nota' });
  const term = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1', { title: 'Prima memoria' });
  expect((await api.post('/diary', { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', authorMemberId: responsible })).status).toBe(201);
  expect((await api.put('/holidays', { items: [{ date: '2027-06-20', label: 'Patrono', court: 'Tribunale di Prova' }] })).status).toBe(200);
  expect((await api.put('/lists/proceeding_types', { items: [{ value: 'Giudizio ordinario', extra: { area: 'judicial' } }] })).status).toBe(200);
  expect((await api.post('/rules', { code: 'REGOLA-STUDIO-5', description: 'Cinque giorni', direction: 'forward', quantity: 5, unit: 'days', summerSuspension: false, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false })).status).toBe(201);
  return { practice, proceeding, hearing, term };
}

describe.skipIf(!onLocalFile)('the preview of an import', () => {
  it('asks the shell with an «open» line that names no client, and holds nothing in the register', async () => {
    const api = await lawyer();
    await rich(api);
    const shell = fakeShell();
    const before = await snapshot();
    const res = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-001', notes: 'CANARIO-CLIENTE' }] }));
    expect(res.status).toBe(200);
    expect(shell.lines).toHaveLength(1);
    expect(shell.lines[0]).toMatch(/^LEXCRAFT_PICK id=[0-9a-f-]{36} mode=open name=[A-Za-z0-9+/=]+ ext=xlsx\n$/);
    expect(shell.pick().name).toBe('LexCraft-registro.xlsx');
    expect(shell.lines[0]).not.toContain('CANARIO');
    expect(res.body.previewId).toMatch(/^[0-9a-f-]{36}$/);
    // A preview writes nothing: not a row, not a log row, not a dossier.
    expect(await snapshot()).toBe(before);
  });

  it('leaves a register as it is when the file is the export of that register: nothing to create, update or skip', async () => {
    const api = await lawyer();
    await rich(api);
    const shell = fakeShell();
    const bytes = await exportBytes(api, shell);
    const before = await snapshot();
    const res = await preview(api, shell, bytes);
    expect(res.status).toBe(200);
    expect(res.body.blocking).toEqual([]);
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    expect(res.body.totals.unchanged).toBeGreaterThan(20);
    expect(res.body.file).toEqual({ sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
    for (const sheet of res.body.sheets) expect({ id: sheet.id, rows: sheet.rows }).toEqual({ id: sheet.id, rows: [] });
    const applied = await apply(api, res.body.previewId);
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ applied: true, created: 0, updated: 0, skipped: { conflict: 0, invalid: 0 } });
    expect(await snapshot()).toBe(before);
  });

  it('leaves a register with an undated event as it is when the file is its export (T199), and brings the event into an empty register undated', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const none = (await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'Da datare' })).body;
    const shell = fakeShell();
    const bytes = await exportBytes(api, shell);
    const before = await snapshot();
    const res = await preview(api, shell, bytes);
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await snapshot()).toBe(before);

    const other = await lawyer('avvocato-secondo');
    const into = await preview(other, shell, bytes);
    expect(into.status).toBe(200);
    expect(into.body.totals).toMatchObject({ conflict: 0, invalid: 0 });
    expect((await apply(other, into.body.previewId)).status).toBe(200);
    expect((await other.get(`/events/${none.code}`)).body).toMatchObject({ title: 'Da datare', date: null, origin: null, effectiveDate: null, alarm: { code: 'no_date' } });
  });

  it('creates a whole register from the export of another, the computed dates the same, every log row marked as an import', async () => {
    const first = await lawyer('avvocato-primo');
    const { practice, proceeding, hearing, term } = await rich(first);
    const shell = fakeShell();
    const bytes = await exportBytes(first, shell);
    const second = await lawyer('avvocato-secondo');
    // The firm's people are one per file, whatever the register: the responsible and the diary's author of the first register are
    // members of the file, found by name, and none is made by the import.
    // (the second account's own member is made by its first request, whoever it is: counted after it)
    await second.get('/members');
    const members = await prisma.workMember.count();
    const res = await preview(second, shell, bytes);
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 5, update: 0, conflict: 0, invalid: 0 });
    expect(sheetOfReport(res, 'practices').counts.create).toBe(1);
    expect(sheetOfReport(res, 'events').counts.create).toBe(2);
    // The firm's rules, holidays and lists are shared by the profile: the second register finds them there.
    expect(sheetOfReport(res, 'rules').counts.create).toBe(0);
    const applied = await apply(second, res.body.previewId);
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ applied: true, created: 5, updated: 0 });

    const card = (await second.get(`/practices/${practice.code}`)).body;
    // The responsible is the member of that name; the parties are not in the file to be read: none is made.
    expect(card).toMatchObject({ responsible: { name: 'Avv. Prova' }, parties: { client: null, counterparty: null }, status: 'in_decision', quoteStatus: 'sent', quoteAmountCents: 123_456, notes: 'riga uno\nriga due', outcome: 'Esito Beta', version: 1 });
    expect(await prisma.workParty.count({ where: { register: { userId: second.user.id } } })).toBe(0);
    expect(await prisma.workMember.count()).toBe(members);
    expect((await second.get(`/proceedings/${proceeding.code}`)).body).toMatchObject({ court: 'Tribunale di Prova', docketNumber: '123/2026', valueCents: 5_000_000, subject: 'Oggetto', summerSuspension: 'yes' });
    expect((await second.get(`/events/${hearing.code}`)).body).toMatchObject({ date: '2027-03-10', time: '09:30', mode: 'remote', peremptory: true, noticeDays: 5, title: 'Prima udienza', notes: 'una nota' });
    const copy = (await second.get(`/events/${term.code}`)).body;
    expect(copy).toMatchObject({ origin: hearing.code, rule: 'MEM-171TER-1', computedDate: term.computedDate, title: 'Prima memoria' });
    expect(copy.computedDate).not.toBeNull();
    expect((await second.get(`/diary?practice=${practice.code}`)).body.entries).toHaveLength(1);

    const registerId = (await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code, register: { userId: second.user.id } } })).registerId;
    const log = await prisma.workChange.findMany({ where: { registerId } });
    expect(log.length).toBeGreaterThan(10);
    expect([...new Set(log.map((row) => row.source))]).toEqual(['import']);
    // The practice's dossier is made, named after its code and not a client's name.
    const dossier = await prisma.dossier.findFirstOrThrow({ where: { id: (await prisma.workPractice.findFirstOrThrow({ where: { registerId } })).dossierId } });
    expect(dossier).toMatchObject({ name: practice.code, kind: 'lavoro', userId: second.user.id });
  });

  it('shows an update with the field before and after, applies it through the services and recomputes what depends on it', async () => {
    const api = await lawyer();
    const { practice, hearing, term } = await rich(api);
    const view = (await api.get(`/events/${hearing.code}`)).body;
    const termView = (await api.get(`/events/${term.code}`)).body;
    const before = (await api.get(`/events/${term.code}`)).body;
    const res = await preview(api, fakeShell(), writeWorkbook({ events: [rowFrom('events', view, { title: 'Prima udienza, rinviata', date: '2027-03-22', time: null }), rowFrom('events', termView)] }));
    expect(res.status).toBe(200);
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({
      outcome: 'update',
      reasons: [],
      changes: [
        { field: 'Titolo', before: 'Prima udienza', after: 'Prima udienza, rinviata' },
        { field: 'Data', before: '10/03/2027', after: '22/03/2027' },
        { field: 'Ora', before: '09:30', after: null },
      ],
    });
    expect(sheetOfReport(res, 'events').counts).toMatchObject({ update: 1, unchanged: 1, create: 0, invalid: 0, conflict: 0 });
    // The term of a hearing that moves is not an update of the file's: the app recomputes it.
    const applied = await apply(api, res.body.previewId);
    expect(applied.body).toMatchObject({ applied: true, created: 0, updated: 1 });
    const hearingAfter = (await api.get(`/events/${hearing.code}`)).body;
    expect(hearingAfter).toMatchObject({ title: 'Prima udienza, rinviata', date: '2027-03-22', time: null, version: view.version + 1 });
    const termAfter = (await api.get(`/events/${term.code}`)).body;
    expect(termAfter.computedDate).not.toBe(before.computedDate);
    expect(termAfter.version).toBe(before.version + 1);
    const changes = await prisma.workChange.findMany({ where: { code: { in: [hearing.code, term.code] }, field: { in: ['title', 'date', 'computedDate'] } }, orderBy: { at: 'asc' } });
    const logged = changes.filter((row) => row.source === 'import').map((row) => `${row.code}.${row.field}`).sort();
    expect(logged).toEqual([`${term.code}.computedDate`, `${hearing.code}.date`, `${hearing.code}.title`].sort());
    expect(practice.code).toBe('P-001');
  });

  it('creates rows with the codes of the file, a proceeding and its event of a practice created in the same import', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [{ code: 'P-002', notes: 'Nuovo cliente', status: 'waiting' }],
        proceedings: [{ code: 'P-002-A', practice: 'P-002', type: 'Esecuzione', summerSuspension: 'no' }],
        events: [
          { code: 'E-0011', proceeding: 'P-002-A', type: 'deadline', title: 'Termine nuovo', date: '2027-09-10', peremptory: true },
          { code: 'E-0010', proceeding: proceeding.code, type: 'hearing', title: 'Nuova udienza', date: '2027-09-09', time: '10:00' },
          { code: 'E-0012', proceeding: 'P-002-A', type: 'deadline', title: 'Computato', origin: 'E-0011', rule: 'MEM-171TER-1' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 5, update: 0, invalid: 0, conflict: 0 });
    expect(rowOf(res, 'practices', 'P-002').changes).toContainEqual({ field: 'Stato', before: null, after: 'In attesa' });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 5, updated: 0 });
    expect((await api.get('/practices/P-002')).body).toMatchObject({ notes: 'Nuovo cliente', status: 'waiting', version: 1 });
    expect((await api.get('/proceedings/P-002-A')).body).toMatchObject({ practice: 'P-002', summerSuspension: 'no' });
    expect((await api.get('/events/E-0011')).body).toMatchObject({ proceeding: 'P-002-A', peremptory: true, date: '2027-09-10' });
    const computed = (await api.get('/events/E-0012')).body;
    expect(computed).toMatchObject({ origin: 'E-0011', rule: 'MEM-171TER-1' });
    // 10 September 2027 less 40 days is Sunday 1 August; the suspension is «no» for this proceeding, and a term counted back
    // that ends on a holiday goes to the working day before: Friday 30 July.
    expect(computed.computedDate).toBe('2027-07-30');
    // The next codes the app gives follow the highest of the file's.
    expect((await api.post('/events', { proceeding: 'P-002-A', type: 'check', title: 'Dopo', date: '2027-10-10' })).body.code).toBe('E-0013');
  });

  it('applies the pane\'s checks to an event: the proceeding, the origin, the rule, the way its date is given', async () => {
    const api = await lawyer();
    const { proceeding, hearing, term } = await rich(api);
    const ev = (extra: Row): Row => ({ type: 'deadline', title: 'x', proceeding: proceeding.code, ...extra });
    const rows: Row[] = [
      ev({ code: 'E-0011', proceeding: 'P-009-A', date: '2027-09-10' }),
      ev({ code: 'E-0012', origin: 'E-0099', rule: 'MEM-171TER-1' }),
      ev({ code: 'E-0013', origin: term.code, rule: 'MEM-171TER-1' }),
      ev({ code: 'E-0014', origin: hearing.code, rule: 'REGOLA-CHE-NON-C-E' }),
      ev({ code: 'E-0015', origin: hearing.code, rule: 'MEM-171TER-1', date: '2027-09-11' }),
      ev({ code: 'E-0016', origin: hearing.code }),
      ev({ code: 'E-0017', rule: 'MEM-171TER-1', date: '2027-09-12' }),
      ev({ code: 'E-0018', date: '2027-09-12', manualOverride: '2027-09-13' }),
      ev({ code: 'E-0020', origin: 'E-0021', rule: 'MEM-171TER-1' }),
      ev({ code: 'E-0021', origin: 'E-0020', rule: 'MEM-171TER-1' }),
      ev({ code: 'E-0022', origin: 'E-0023', rule: 'MEM-171TER-1' }),
      ev({ code: 'E-0023', proceeding: 'P-009-A', date: '2027-09-14' }),
      ev({ code: 'E-0025', date: '2027-09-18', time: '25:00' }),
      ev({ code: 'E-0026', origin: hearing.code, rule: 'MEM-171TER-1', time: '10:00' }),
      ev({ code: 'E-0027', date: '2027-02-31' }),
    ];
    const res = await preview(api, fakeShell(), writeWorkbook({ events: rows }));
    expect(res.status).toBe(200);
    const why = (code: string) => rowOf(res, 'events', code);
    expect(why('E-0011')).toMatchObject({ outcome: 'invalid', reasons: ["Il procedimento P-009-A non esiste (né nell'app né nel file)."] });
    expect(why('E-0012')).toMatchObject({ outcome: 'invalid', reasons: ["L'evento di partenza E-0099 non esiste."] });
    expect(why('E-0013').reasons[0]).toMatch(/non ha una data scritta a mano/);
    expect(why('E-0014')).toMatchObject({ outcome: 'invalid', reasons: ['La regola REGOLA-CHE-NON-C-E non esiste.'] });
    expect(why('E-0015').reasons[0]).toMatch(/oppure si calcola/);
    expect(why('E-0016').reasons[0]).toMatch(/regola e l'evento di partenza/);
    expect(why('E-0017').reasons[0]).toMatch(/regola e l'evento di partenza/);
    expect(why('E-0018').reasons).toEqual(['Data scritta a mano: si indica solo su un evento calcolato.']);
    expect(why('E-0015').reasons[0]).toMatch(/non entrambe/);
    // Two computed events that name each other have no origin written by hand: both fall.
    expect(why('E-0020').reasons[0]).toMatch(/non ha una data scritta a mano/);
    expect(why('E-0021').reasons[0]).toMatch(/non ha una data scritta a mano|tra le righe non importate/);
    // An event computed from one that falls (its proceeding does not exist) falls with it.
    expect(why('E-0022')).toMatchObject({ outcome: 'invalid', reasons: ["L'evento di partenza è tra le righe non importate."] });
    expect(why('E-0023').outcome).toBe('invalid');
    expect(why('E-0025')).toMatchObject({ outcome: 'invalid', reasons: ['Ora: non è un orario (si scrive HH:MM).'] });
    expect(why('E-0026').reasons).toEqual(["Ora: si indica solo con una data scritta a mano."]);
    expect(why('E-0027').outcome).toBe('invalid');
    expect(sheetOfReport(res, 'events').counts).toMatchObject({ create: 0, invalid: 15 });
    // Nothing is left to apply: everything is skipped, and nothing is written.
    expect(res.body.canApply).toBe(true);
    const before = await snapshot();
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0, skipped: { invalid: 15, conflict: 0 } });
    expect(await snapshot()).toBe(before);
  });

  it('takes an event with neither a date nor a computation, as the app has them (T199): created, undated, dated, and refused where the app would refuse', async () => {
    const api = await lawyer();
    const { proceeding, hearing, term } = await rich(api);
    const plain = await handEvent(api, proceeding.code, '2027-04-01', { type: 'deadline', title: 'Da lasciare senza data' });
    const timed = await handEvent(api, proceeding.code, '2027-04-02', { title: 'Con ora', time: '09:30' });
    const none = (await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'Nata senza data' })).body;
    const views = {
      plain: (await api.get(`/events/${plain.code}`)).body,
      timed: (await api.get(`/events/${timed.code}`)).body,
      none: (await api.get(`/events/${none.code}`)).body,
      hearing: (await api.get(`/events/${hearing.code}`)).body,
    };
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        events: [
          // The app's undated event, as it exports it, is unchanged.
          rowFrom('events', views.none),
          // A hand-dated one loses its day: an update.
          rowFrom('events', views.plain, { date: null }),
          // One with a time loses its day and keeps the time: refused, the app would.
          rowFrom('events', views.timed, { date: null }),
          // The hearing the term is computed from loses its day: refused for it alone, the app's term stands.
          rowFrom('events', views.hearing, { date: null, time: null }),
          // A new one, with no day.
          { code: 'E-0090', type: 'deadline', title: 'Nuova senza data', proceeding: proceeding.code },
          // A new one with a time and no day: refused.
          { code: 'E-0091', type: 'deadline', title: 'Con ora', proceeding: proceeding.code, time: '10:00' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    // (The app's undated event is the one row of the sheet that says nothing: it is counted, not listed.)
    expect(sheetOfReport(res, 'events').counts).toMatchObject({ unchanged: 1, update: 1, create: 1, invalid: 3 });
    expect(rowOf(res, 'events', plain.code)).toMatchObject({ outcome: 'update' });
    expect(rowOf(res, 'events', timed.code)).toMatchObject({ outcome: 'invalid', reasons: ['Ora: si indica solo con una data scritta a mano.'] });
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({ outcome: 'invalid', reasons: ['Altri eventi si calcolano da questo: non può restare senza data.'] });
    expect(rowOf(res, 'events', 'E-0090')).toMatchObject({ outcome: 'create' });
    expect(rowOf(res, 'events', 'E-0091')).toMatchObject({ outcome: 'invalid' });
    expect(res.body.canApply).toBe(true);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, updated: 1 });
    expect((await api.get(`/events/${plain.code}`)).body).toMatchObject({ date: null, effectiveDate: null, alarm: { code: 'no_date' } });
    expect((await api.get('/events/E-0090')).body).toMatchObject({ date: null, origin: null, title: 'Nuova senza data', alarm: { code: 'no_date' } });
    // What was refused is as it was.
    expect((await api.get(`/events/${hearing.code}`)).body.date).toBe(views.hearing.date);
    expect((await api.get(`/events/${term.code}`)).body).toMatchObject({ origin: hearing.code, rule: 'MEM-171TER-1' });
    expect((await api.get(`/events/${timed.code}`)).body).toMatchObject({ date: '2027-04-02', time: '09:30' });
  });

  it('falls with its origin when an event of the file is computed from one the same file leaves without a date', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const lone = await handEvent(api, proceeding.code, '2027-05-05', { title: 'Senza altri eventi' });
    const view = (await api.get(`/events/${lone.code}`)).body;
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        events: [
          rowFrom('events', view, { date: null, time: null }),
          { code: 'E-0092', type: 'deadline', title: 'Dall\'evento', proceeding: proceeding.code, origin: lone.code, rule: 'MEM-171TER-1' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(rowOf(res, 'events', lone.code)).toMatchObject({ outcome: 'update' });
    expect(rowOf(res, 'events', 'E-0092')).toMatchObject({ outcome: 'invalid', reasons: [`L'evento di partenza ${lone.code} non ha una data scritta a mano: è senza data.`] });
  });

  it('takes an event from a hand-dated one to a computed one and back, and refuses one whose origin it would leave without a date', async () => {
    const api = await lawyer();
    const { proceeding, hearing, term } = await rich(api);
    const second = await handEvent(api, proceeding.code, '2027-04-01', { title: 'Seconda' });
    const hearingView = (await api.get(`/events/${hearing.code}`)).body;
    const termView = (await api.get(`/events/${term.code}`)).body;
    const secondView = (await api.get(`/events/${second.code}`)).body;
    // The term becomes a hand-dated event; the second becomes computed from the hearing.
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({ events: [rowFrom('events', hearingView), rowFrom('events', termView, { date: '2027-02-01', origin: null, rule: null }), rowFrom('events', secondView, { date: null, origin: hearing.code, rule: 'MEM-171TER-2' })] }),
    );
    expect(res.status).toBe(200);
    expect(rowOf(res, 'events', term.code)).toMatchObject({ outcome: 'update' });
    expect(rowOf(res, 'events', second.code)).toMatchObject({ outcome: 'update' });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, updated: 2 });
    expect((await api.get(`/events/${term.code}`)).body).toMatchObject({ date: '2027-02-01', origin: null, rule: null, computedDate: null });
    const became = (await api.get(`/events/${second.code}`)).body;
    expect(became).toMatchObject({ date: null, origin: hearing.code, rule: 'MEM-171TER-2' });
    expect(became.computedDate).not.toBeNull();
  });

  it('brings every state of an event with its history: an export into an empty register reproduces them all, a term from a held hearing included', async () => {
    const first = await lawyer('avvocato-primo');
    const { proceeding } = await made(first);
    const states = ['to_do', 'draft', 'done', 'filed', 'accepted', 'not_due', 'held', 'postponed'] as const;
    const made_: Record<string, string> = {};
    for (const [at, status] of states.entries()) {
      const type = status === 'held' || status === 'postponed' ? 'hearing' : 'deadline';
      const event = await handEvent(first, proceeding.code, `2027-04-${String(at + 1).padStart(2, '0')}`, { type, title: `Evento ${status}` });
      await prisma.workEvent.updateMany({ where: { code: event.code }, data: { status } });
      made_[status] = event.code;
    }
    const term = await computedEvent(first, proceeding.code, made_.held, 'MEM-171TER-1', { title: 'Termine da udienza tenuta' });
    await prisma.workEvent.updateMany({ where: { code: term.code }, data: { status: 'filed' } });
    const shell = fakeShell();
    const bytes = await exportBytes(first, shell);
    const second = await lawyer('avvocato-secondo');
    const res = await preview(second, shell, bytes);
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 2 + 9, invalid: 0, conflict: 0 });
    // A held or postponed state is a fact recorded, and the preview says it is written without the hearing's action.
    for (const status of ['held', 'postponed'] as const) {
      expect(rowOf(res, 'events', made_[status])).toMatchObject({ outcome: 'create', notes: ["Stato importato senza l'azione dell'udienza: nessun nuovo evento, nessuna data cambiata, nessun compito."] });
    }
    expect(rowOf(res, 'events', made_.done).notes).toEqual([]);
    expect(rowOf(res, 'events', made_.done).changes).toContainEqual({ field: 'Stato', before: null, after: 'Fatto' });
    expect((await apply(second, res.body.previewId)).body).toMatchObject({ applied: true, created: 11 });
    for (const status of states) expect({ status, now: (await second.get(`/events/${made_[status]}`)).body.status }).toEqual({ status, now: status });
    const copy = (await second.get(`/events/${term.code}`)).body;
    expect(copy).toMatchObject({ status: 'filed', origin: made_.held, computedDate: term.computedDate });
    // No action ran: the register of the second holds exactly the nine events of the file, no date moved.
    const registerId = (await prisma.workPractice.findFirstOrThrow({ where: { register: { userId: second.user.id } } })).registerId;
    expect(await prisma.workEvent.count({ where: { registerId } })).toBe(9);
    expect((await second.get(`/events/${made_.postponed}`)).body.date).toBe('2027-04-08');
    // …and no task but the one each event has of its own (the impegno), made by the event's write as for any event.
    expect(await prisma.task.count({ where: { userId: second.user.id, isEventTask: false } })).toBe(0);
    expect(await prisma.task.count({ where: { userId: second.user.id, isEventTask: true } })).toBe(9);
    // The impegno of an event follows its state: open while the event is open, closed in every closing state, a postponed hearing
    // included (it has no new hearing to hand its task on to, and an open task would be due on a date that has passed).
    const ownTask = async (code: string) => prisma.task.findFirstOrThrow({ where: { isEventTask: true, workEvent: { code, register: { userId: second.user.id } } } });
    for (const status of states) {
      const open = status === 'to_do' || status === 'draft';
      expect({ status, closed: (await ownTask(made_[status])).completedAt !== null }).toEqual({ status, closed: !open });
    }
    expect((await ownTask(term.code)).completedAt).not.toBeNull();
    // The same file again changes nothing.
    const again = await preview(second, shell, bytes);
    expect(again.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0, conflict: 0 });
    // …and a file that changes only the state of an existing event is an update that accepts any state, held included.
    const view = (await second.get(`/events/${made_.to_do}`)).body;
    const moved = await preview(second, shell, writeWorkbook({ events: [rowFrom('events', view, { status: 'held' })] }));
    expect(rowOf(moved, 'events', made_.to_do)).toMatchObject({ outcome: 'update', changes: [{ field: 'Stato', before: 'Da fare', after: 'Tenuta' }], notes: [expect.stringMatching(/senza l'azione dell'udienza/)] });
    expect((await apply(second, moved.body.previewId)).body).toMatchObject({ applied: true, updated: 1 });
    expect((await second.get(`/events/${made_.to_do}`)).body).toMatchObject({ status: 'held', version: view.version + 1, date: view.date });
    expect(await prisma.workEvent.count({ where: { registerId } })).toBe(9);
  });

  it('refuses a malformed or overlong code as a row of its own, and the other rows go on; the next code is exact', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const ev = (extra: Row): Row => ({ type: 'hearing', title: 'x', proceeding: proceeding.code, date: '2027-09-09', ...extra });
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [{ code: 'P-1234567', notes: 'Troppe cifre' }, { code: 'P-123456', notes: 'Sei cifre' }],
        proceedings: [{ code: 'P-123456-A', practice: 'P-123456' }, { code: 'P-1234567-A', practice: 'P-1234567' }],
        events: [ev({ code: 'E-12' }), ev({ code: 'e-0030x' }), ev({ code: 'E-1234567' }), ev({ code: 'E-99999999999999999999' }), ev({ code: 'E-123456' }), ev({ code: 'E-0031' })],
      }),
    );
    expect(res.status).toBe(200);
    expect(rowOf(res, 'events', 'E-12')).toMatchObject({ outcome: 'invalid', reasons: ['Codice evento non valido (esempio: E-0001).'] });
    expect(rowOf(res, 'events', 'E-0030X').outcome).toBe('invalid');
    for (const code of ['E-1234567', 'E-99999999999999999999']) expect(rowOf(res, 'events', code)).toMatchObject({ outcome: 'invalid', reasons: ['Il codice ha troppe cifre: al massimo sei dopo il prefisso.'] });
    expect(rowOf(res, 'practices', 'P-1234567')).toMatchObject({ outcome: 'invalid', reasons: ['Il codice ha troppe cifre: al massimo sei dopo il prefisso.'] });
    expect(rowOf(res, 'proceedings', 'P-1234567-A').outcome).toBe('invalid');
    // The rows that are well made are not stopped by those that are not.
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals).toMatchObject({ create: 4, invalid: 6 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 4 });
    expect((await api.post('/events', { proceeding: proceeding.code, type: 'check', title: 'Dopo', date: '2028-01-01' })).body.code).toBe('E-123457');
  });

  it('writes an event\'s code check at creation with two messages: not valid, and used before', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const { inWork } = await import('../../src/work/service/common');
    const { insertEvent } = await import('../../src/work/service/events');
    const row = await prisma.workProceeding.findFirstOrThrow({ where: { code: proceeding.code } });
    const input = { proceeding: proceeding.code, type: 'check', title: 'x', date: '2027-09-09' } as never;
    const outcome = async (code: string) => {
      try {
        await inWork(api.user.id, async (tx, registerId) => insertEvent(tx, registerId, row, input, code));
      } catch (error) {
        return { status: (error as { statusCode: number }).statusCode, message: (error as Error).message };
      }
      return 'made';
    };
    expect(await outcome('E-12')).toEqual({ status: 400, message: 'Codice evento non valido (esempio: E-0001).' });
    expect(await outcome('E-0001')).toEqual({ status: 409, message: 'Questo codice è già stato usato.' });
    expect(await outcome('E-0500')).toBe('made');
  });

  it('does not bring back a diary entry that was put in the trash', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    await prisma.workDiaryEntry.updateMany({ where: { text: 'Telefonata con il cliente' }, data: { deletedAt: new Date() } });
    const res = await preview(api, fakeShell(), writeWorkbook({ diary: [{ practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente' }, { practice: practice.code, date: '2027-01-06', text: 'Altra' }] }));
    const diary = sheetOfReport(res, 'diary') as unknown as { rows: RowReport[]; counts: Record<string, number> };
    expect(diary.counts).toMatchObject({ conflict: 1, create: 1 });
    expect(diary.rows.find((row) => row.outcome === 'conflict')?.reasons).toEqual(["La voce è nel cestino dell'app: ripristinarla prima."]);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, skipped: { conflict: 1, invalid: 0 } });
    expect(await prisma.workDiaryEntry.count({ where: { text: 'Telefonata con il cliente', deletedAt: null } })).toBe(0);
  });

  it('keys a list value as it is written after the check: trimmed, so a value with a space at its end is not a near-duplicate', async () => {
    const api = await lawyer();
    expect((await api.put('/lists/rites', { items: [{ value: 'Rito Alfa' }] })).status).toBe(200);
    const res = await preview(api, fakeShell(), writeWorkbook({ lists: [{ list: 'rites', value: 'Rito Alfa ' }, { list: 'rites', value: ' Rito Beta  ' }, { list: 'courts', value: 'Corte', position: 1 }, { list: 'courts', value: 'Corte ', position: 2 }] }));
    const lists = sheetOfReport(res, 'lists') as unknown as { counts: Record<string, number> };
    // Two rows of one court that differ by a space are the same value twice.
    expect(lists.counts).toMatchObject({ unchanged: 1, create: 1, conflict: 2 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1 });
    const rites = await prisma.workListItem.findMany({ where: { list: 'rites', deletedAt: null }, orderBy: { value: 'asc' } });
    expect(rites.map((row) => row.value)).toEqual(['Rito Alfa', 'Rito Beta']);
  });

  it('does not refuse an event for a «Data scritta a mano» column the file does not have: a computed event made hand-dated drops its day', async () => {
    const api = await lawyer();
    const { proceeding, term } = await rich(api);
    const termView = (await api.get(`/events/${term.code}`)).body;
    expect((await api.patch(`/events/${term.code}`, { version: termView.version, manualOverride: '2027-02-05' })).status).toBe(200);
    const bytes = craft({ sheets: [['Eventi', textRow(1, ['Codice', 'Procedimento', 'Tipo', 'Titolo', 'Data', 'Evento di partenza', 'Regola']) + textRow(2, [term.code, proceeding.code, 'Scadenza', 'Prima memoria', '2027-02-01', '', ''])]] });
    const res = await preview(api, fakeShell(), bytes);
    expect(res.status).toBe(200);
    expect(rowOf(res, 'events', term.code)).toMatchObject({ outcome: 'update', reasons: [] });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, updated: 1 });
    expect((await api.get(`/events/${term.code}`)).body).toMatchObject({ date: '2027-02-01', origin: null, rule: null, manualOverride: null, computedDate: null });
    // With the column there, a day by hand on an event that is hand-dated is still refused.
    const explicit = await preview(api, fakeShell(), writeWorkbook({ events: [rowFrom('events', (await api.get(`/events/${term.code}`)).body, { manualOverride: '2027-02-09' })] }));
    expect(rowOf(explicit, 'events', term.code)).toMatchObject({ outcome: 'invalid', reasons: ['Data scritta a mano: si indica solo su un evento calcolato.'] });
  });

  it('puts a row in conflict, never matched and never guessed: a code twice, a row in another place, in the trash, or used before', async () => {
    const api = await lawyer();
    const { practice, proceeding, hearing } = await rich(api);
    const other = await api.post('/proceedings', { practice: practice.code, type: 'Altro' });
    const second = await made(api, { notes: 'Seconda pratica' });
    const trashed = await handEvent(api, proceeding.code, '2027-05-01', { title: 'Nel cestino' });
    expect((await api.del(`/events/${trashed.code}?version=${trashed.version}`)).status).toBe(200);
    const gone = await handEvent(api, proceeding.code, '2027-05-02', { title: 'Cancellato fuori dal cestino' });
    await prisma.workEvent.deleteMany({ where: { code: gone.code } });
    const trashedPractice = await api.post('/practices', { notes: 'Tolta' });
    expect((await api.del(`/practices/${trashedPractice.body.code}?version=${trashedPractice.body.version}`)).status).toBe(200);
    const view = (await api.get(`/events/${hearing.code}`)).body;
    const ev = (extra: Row): Row => ({ type: 'hearing', title: 'x', proceeding: proceeding.code, ...extra });
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [{ code: trashedPractice.body.code, notes: 'Di nuovo' }, { code: 'P-777', notes: 'Doppia' }, { code: 'P-777', notes: 'Doppia, due' }],
        proceedings: [{ code: other.body.code, practice: second.practice.code, type: 'Spostato' }],
        events: [
          rowFrom('events', view, { proceeding: other.body.code }),
          ev({ code: 'E-0020', date: '2027-09-15' }),
          ev({ code: 'E-0020', date: '2027-09-16' }),
          ev({ code: trashed.code, date: '2027-05-01' }),
          ev({ code: gone.code, date: '2027-05-02' }),
          ev({ title: 'Senza codice', date: '2027-09-14' }),
          ev({ code: '  ', title: 'Spazi al posto del codice', date: '2027-09-14' }),
        ],
      }),
    );
    expect(res.status).toBe(200);
    const events = sheetOfReport(res, 'events') as unknown as { rows: RowReport[]; counts: Record<string, number> };
    expect(events.counts).toMatchObject({ conflict: 5, invalid: 2, create: 0, update: 0 });
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({ outcome: 'conflict', reasons: [`Nell'app l'evento appartiene al procedimento ${proceeding.code}: non si sposta.`] });
    expect(events.rows.filter((row) => row.code === 'E-0020').map((row) => row.outcome)).toEqual(['conflict', 'conflict']);
    expect(rowOf(res, 'events', trashed.code)).toMatchObject({ outcome: 'conflict', reasons: ["La riga è nel cestino dell'app: ripristinarla prima."] });
    expect(rowOf(res, 'events', gone.code)).toMatchObject({ outcome: 'conflict', reasons: ['Il codice è stato usato in passato: non si riusa.'] });
    // A row with no code is «senza codice»: never guessed, not even a code made up for it.
    const nameless = events.rows.filter((row) => row.code === null);
    expect(nameless).toHaveLength(2);
    expect(nameless.every((row) => row.outcome === 'invalid' && row.reasons[0] === 'Riga senza codice: non viene importata.')).toBe(true);
    expect(rowOf(res, 'practices', trashedPractice.body.code).outcome).toBe('conflict');
    expect((sheetOfReport(res, 'practices') as unknown as { rows: RowReport[] }).rows.filter((row) => row.code === 'P-777').map((row) => row.outcome)).toEqual(['conflict', 'conflict']);
    expect(rowOf(res, 'proceedings', other.body.code)).toMatchObject({ outcome: 'conflict', reasons: [`Nell'app il procedimento appartiene alla pratica ${practice.code}: non si sposta.`] });
    const before = await snapshot();
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0, skipped: { conflict: 9, invalid: 2 } });
    expect(await snapshot()).toBe(before);
  });

  it('never imports a computed column: a file that changes only those leaves the register alone', async () => {
    const api = await lawyer();
    const { practice, hearing, term } = await rich(api);
    const practiceView = (await api.get(`/practices/${practice.code}`)).body;
    const termView = (await api.get(`/events/${term.code}`)).body;
    const hearingView = (await api.get(`/events/${hearing.code}`)).body;
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [{ ...rowFrom('practices', practiceView), nextDate: '2020-01-01', daysLeft: -999, alarm: 'Scaduto' }],
        events: [
          { ...rowFrom('events', hearingView), practice: 'P-999', computedDate: '2020-01-01', effectiveDate: '2020-01-01', daysLeft: 99, alarm: 'Scaduto' },
          { ...rowFrom('events', termView), computedDate: '2020-02-02', effectiveDate: '2020-02-02', daysLeft: 1, alarm: 'Senza data' },
        ],
        proceedings: [{ ...rowFrom('proceedings', (await api.get(`/proceedings/${term.proceeding}`)).body), area: 'enforcement' }],
        rules: [{ ...rowFrom('rules', (await api.get('/rules/MEM-171TER-1')).body), validated: false, validatedAt: new Date('2020-01-01T00:00:00Z'), validatedBy: 'Chiunque', origin: 'firm' }],
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    const before = await snapshot();
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    expect(await snapshot()).toBe(before);
    expect((await prisma.workRule.findFirstOrThrow({ where: { code: 'MEM-171TER-1' } })).validatedAt).not.toBeNull();
  });

  it('never deletes: what the register has and the file lacks stays, and an empty sheet changes nothing', async () => {
    const api = await lawyer();
    const { practice, proceeding, hearing, term } = await rich(api);
    const second = await made(api, { notes: 'Seconda pratica' });
    const before = await snapshot();
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [], events: [] }));
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ create: 0, update: 0, unchanged: 0, conflict: 0, invalid: 0 });
    expect((await apply(api, res.body.previewId)).status).toBe(200);
    expect(await snapshot()).toBe(before);
    for (const code of [practice.code, second.practice.code]) expect((await api.get(`/practices/${code}`)).status).toBe(200);
    expect((await api.get(`/proceedings/${proceeding.code}`)).status).toBe(200);
    for (const code of [hearing.code, term.code]) expect((await api.get(`/events/${code}`)).status).toBe(200);
  });

  it('clears a field the cell left empty, keeps one that cannot be cleared, and leaves a field whose column the file lacks', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    const view = (await api.get(`/practices/${practice.code}`)).body;
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [rowFrom('practices', view, { outcome: null, status: null, insolvencyProcedure: null })] }));
    expect(rowOf(res, 'practices', practice.code)).toMatchObject({ outcome: 'update', changes: [{ field: 'Esito', before: 'Esito Beta', after: null }] });
    // A file with no «Note» column never touches the notes.
    const noColumn = craft({ sheets: [['Pratiche', textRow(1, ['Codice', 'Esito']) + textRow(2, [practice.code, 'Solo questo'])]] });
    const res2 = await preview(api, fakeShell(), noColumn);
    expect(rowOf(res2, 'practices', practice.code).changes).toEqual([{ field: 'Esito', before: 'Esito Beta', after: 'Solo questo' }]);
    expect((await apply(api, res2.body.previewId)).body).toMatchObject({ applied: true, updated: 1 });
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ outcome: 'Solo questo', notes: 'riga uno\nriga due', status: 'in_decision' });
  });
});

describe.skipIf(!onLocalFile)('rules, holidays, lists and the diary in an import', () => {
  it('brings a rule in unvalidated and says so, whatever the file says; an existing rule it changes goes back to unvalidated', async () => {
    const api = await lawyer();
    const { hearing, term } = await rich(api);
    const validated = await api.post('/rules/REGOLA-STUDIO-5/validate', { version: 1 });
    expect(validated.status).toBe(200);
    const existing = (await api.get('/rules/REGOLA-STUDIO-5')).body;
    const keep = (await api.get('/rules/MEM-171TER-1')).body;
    const rule = (view: Record<string, unknown>, extra: Row = {}): Row => ({ ...rowFrom('rules', view), validated: true, validatedBy: 'Chiunque', origin: 'lexcraft', ...extra });
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        rules: [
          { code: 'NUOVA-REGOLA-7', description: 'Sette giorni', direction: 'forward', quantity: 7, unit: 'days', saturdayIsHoliday: true, validated: true, validatedAt: new Date('2026-11-28T10:00:00Z'), validatedBy: 'Avv. Estraneo', origin: 'lexcraft' },
          rule(existing, { quantity: 9 }),
          rule(keep),
          { code: 'REGOLA-A-MESI', description: 'A ritroso in mesi', direction: 'backward', quantity: 1, unit: 'months' },
          { code: 'senza descrizione', direction: 'forward', quantity: 1, unit: 'days' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(rowOf(res, 'rules', 'NUOVA-REGOLA-7')).toMatchObject({ outcome: 'create', notes: ["Nel file è segnata come validata: arriva non validata, la validazione si fa nell'app."] });
    expect(rowOf(res, 'rules', 'REGOLA-STUDIO-5')).toMatchObject({ outcome: 'update', changes: [{ field: 'Quantità', before: '5', after: '9' }] });
    expect(rowOf(res, 'rules', 'REGOLA-STUDIO-5').notes[0]).toMatch(/torna non validata/);
    // The catalogue's own rule, validated in the app and untouched: nothing to do, nothing to say.
    expect(sheetOfReport(res, 'rules').counts).toMatchObject({ create: 1, update: 1, unchanged: 1, invalid: 2 });
    expect(rowOf(res, 'rules', 'REGOLA-A-MESI').reasons).toEqual(['Un termine a ritroso si conta solo in giorni.']);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, updated: 1 });
    const created = await prisma.workRule.findFirstOrThrow({ where: { code: 'NUOVA-REGOLA-7' } });
    expect(created).toMatchObject({ origin: 'imported', validatedAt: null, validatedBy: null, quantity: 7, saturdayIsHoliday: true });
    const changed = await prisma.workRule.findFirstOrThrow({ where: { code: 'REGOLA-STUDIO-5' } });
    expect(changed).toMatchObject({ quantity: 9, validatedAt: null, version: 3 });
    expect((await prisma.workRule.findFirstOrThrow({ where: { code: 'MEM-171TER-1' } })).validatedAt).not.toBeNull();
    expect((await api.get(`/events/${term.code}`)).body.date).toBeNull();
    expect(hearing.code).toBe('E-0001');
  });

  it('adds the firm\'s holidays and list values, changes a label, a position and an area, and recomputes the dates a holiday moves', async () => {
    const api = await lawyer();
    await rich(api);
    const types = (await api.get('/lists/proceeding_types')).body.items[0];
    const before = (await api.get('/events/E-0002')).body.computedDate;
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        holidays: [
          { date: '2027-06-20', label: 'Patrono, nome nuovo', court: 'Tribunale di Prova' },
          // The very day the term lands on, a closing day of the term's court: the term must move.
          { date: before, label: 'Chiusura straordinaria', court: 'Tribunale di Prova' },
          { date: '2027-12-08', label: 'Immacolata (dello studio)' },
          { date: 'domani', label: 'Senza data' },
          { date: '2027-12-09', label: '' },
          { date: '2027-12-10', label: 'Due volte', court: 'X' },
          { date: '2027-12-10', label: 'Due volte, ancora', court: 'X' },
        ],
        lists: [
          { list: 'proceeding_types', value: types.value, position: 4, area: 'enforcement' },
          { list: 'proceeding_types', value: 'Esecuzione mobiliare', area: 'enforcement' },
          { list: 'courts', value: 'Tribunale di Nuova Prova', position: 3 },
          { list: 'courts', value: 'Con area', area: 'judicial' },
          { list: 'rites', value: 'Rito nuovo' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const line = (id: SheetId, n: number): RowReport => (sheetOfReport(res, id).rows as unknown as RowReport[]).find((row) => row.line === n) as RowReport;
    expect(sheetOfReport(res, 'holidays').counts).toMatchObject({ create: 2, update: 1, invalid: 2, conflict: 2 });
    expect(line('holidays', 2)).toMatchObject({ outcome: 'update', changes: [{ field: 'Descrizione', before: 'Patrono', after: 'Patrono, nome nuovo' }] });
    // A new row without a code is named by what stands for one: the day and the court, the list and the value.
    const asDay = (day: string) => day.split('-').reverse().join('/');
    expect(line('holidays', 3)).toMatchObject({
      outcome: 'create',
      changes: [{ field: 'Data', before: null, after: asDay(before) }, { field: 'Descrizione', before: null, after: 'Chiusura straordinaria' }, { field: 'Ufficio giudiziario', before: null, after: 'Tribunale di Prova' }],
    });
    expect(line('holidays', 4)).toMatchObject({ outcome: 'create', changes: [{ field: 'Data', before: null, after: '08/12/2027' }, { field: 'Descrizione', before: null, after: 'Immacolata (dello studio)' }] });
    expect(line('holidays', 5).outcome).toBe('invalid');
    expect(line('holidays', 6)).toMatchObject({ outcome: 'invalid', reasons: ['Descrizione: manca il valore.'] });
    expect(line('holidays', 7).outcome).toBe('conflict');
    expect(line('holidays', 8).outcome).toBe('conflict');
    expect(sheetOfReport(res, 'lists').counts).toMatchObject({ create: 3, update: 1, invalid: 1 });
    expect(line('lists', 2)).toMatchObject({ outcome: 'update', changes: [{ field: 'Posizione', before: '0', after: '4' }, { field: 'Area', before: 'Giudiziale', after: 'Esecuzioni' }] });
    expect(line('lists', 4)).toMatchObject({ outcome: 'create', changes: [{ field: 'Elenco', before: null, after: 'Uffici giudiziari' }, { field: 'Valore', before: null, after: 'Tribunale di Nuova Prova' }, { field: 'Posizione', before: null, after: '3' }] });
    expect(line('lists', 5)).toMatchObject({ outcome: 'invalid', reasons: ['Area: si indica solo per i tipi di procedimento.'] });

    // The term the closing day moves is not in the file: the preview says so, with its code and the day before and after.
    expect(res.body.indirectDates).toMatchObject({ count: 1, truncated: false, text: "1 scadenza cambia data per effetto dell'importazione." });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 5, updated: 2 });
    expect((await prisma.workHoliday.findFirstOrThrow({ where: { date: '2027-06-20' } })).label).toBe('Patrono, nome nuovo');
    expect(await prisma.workHoliday.count({ where: { date: '2027-12-08', court: '', deletedAt: null } })).toBe(1);
    expect(await prisma.workListItem.findFirstOrThrow({ where: { list: 'proceeding_types', value: types.value } })).toMatchObject({ position: 4, extra: { area: 'enforcement' } });
    expect(await prisma.workListItem.findFirstOrThrow({ where: { list: 'proceeding_types', value: 'Esecuzione mobiliare' } })).toMatchObject({ position: 5, extra: { area: 'enforcement' } });
    expect(await prisma.workListItem.count({ where: { list: 'courts', value: 'Tribunale di Nuova Prova', position: 3 } })).toBe(1);
    expect(await prisma.workListItem.count({ where: { value: 'Con area' } })).toBe(0);
    const after = (await api.get('/events/E-0002')).body.computedDate;
    expect(after < before).toBe(true);
    expect(res.body.indirectDates.rows).toEqual([{ code: 'E-0002', before, after }]);
    const sources = await prisma.workChange.findMany({ where: { entity: { in: ['holiday', 'list'] } } });
    expect(sources.some((row) => row.source === 'import')).toBe(true);
  });

  it('adds a diary entry the practice does not have by its day and text, and never changes or deletes one', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    const prova = (await api.get('/members')).body.members.find((member: { name: string }) => member.name === 'Avv. Prova').id as string;
    expect((await api.post('/diary', { practice: practice.code, date: '2027-02-01', text: 'Seconda nota', authorMemberId: prova })).status).toBe(201);
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        diary: [
          { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', author: 'Avv. Prova' },
          { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', author: 'avv. prova', kind: 'outcome' },
          { practice: practice.code, date: '2027-01-06', text: 'Nota nuova', author: 'AVV. PROVA', kind: 'outcome' },
          { practice: practice.code, date: '2027-01-06', text: 'Nota nuova' },
          { practice: practice.code, date: '2027-01-07', text: 'Telefonata con il cliente' },
          { practice: 'P-404', date: '2027-01-08', text: 'Di una pratica che non c\'è' },
          { practice: practice.code, date: 'ieri', text: 'Data sbagliata' },
          { practice: practice.code, date: '2027-01-09', text: '' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(sheetOfReport(res, 'diary').counts).toMatchObject({ create: 2, unchanged: 3, invalid: 3, update: 0, conflict: 0 });
    expect((sheetOfReport(res, 'diary').rows as unknown as RowReport[]).find((row) => row.line === 4)?.changes).toEqual([
      { field: 'Pratica', before: null, after: practice.code },
      { field: 'Data', before: null, after: '06/01/2027' },
      { field: 'Testo', before: null, after: 'Nota nuova' },
      { field: 'Autore', before: null, after: 'Avv. Prova' },
    ]);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 2, updated: 0 });
    const entries = (await api.get(`/diary?practice=${practice.code}`)).body.entries as { date: string; text: string; kind: string; author: { name: string } | null }[];
    expect(entries.map((entry) => `${entry.date} ${entry.text}`).sort()).toEqual(['2027-01-05 Telefonata con il cliente', '2027-01-06 Nota nuova', '2027-01-07 Telefonata con il cliente', '2027-02-01 Seconda nota']);
    // The author is the member the file names, whatever the case; a file that names nobody gives the entry no author, and the
    // member who runs the import is not put in its place.
    expect(entries.find((entry) => entry.date === '2027-01-06')).toMatchObject({ kind: 'outcome', author: { name: 'Avv. Prova' } });
    expect(entries.find((entry) => entry.date === '2027-01-07')).toMatchObject({ author: null });
    expect(entries.find((entry) => entry.date === '2027-01-05')).toMatchObject({ kind: 'note', author: { name: 'Avv. Prova' } });
  });
});

describe.skipIf(!onLocalFile)('people and parties in an import (spec 2026-12-03-work-soggetti-members-design)', () => {
  const NAME_PROBLEM = "non è un membro dello studio: l'importazione non crea membri.";
  /** The member leaves the firm, as the app does it. */
  const leave = async (api: Api, id: string) => {
    const row = ((await api.get('/members')).body.members as { id: string; version: number }[]).find((member) => member.id === id)!;
    expect((await api.patch(`/members/${id}`, { version: row.version, state: 'left' })).status).toBe(200);
  };

  it('matches a name to a live member, in any case or by the short name, and clears with an empty cell', async () => {
    const api = await lawyer();
    const { practice, hearing } = await rich(api);
    const bianchi = await addMember(api, 'Avv. Lucia Bianchi', { shortName: 'LB' });
    const view = (await api.get(`/practices/${practice.code}`)).body;
    const eventView = (await api.get(`/events/${hearing.code}`)).body;
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [rowFrom('practices', view, { responsible: '  avv. LUCIA BIANCHI ', collaborator: 'lb' })],
        events: [rowFrom('events', eventView, { responsible: 'Avv. Prova' })],
      }),
    );
    expect(rowOf(res, 'practices', practice.code)).toMatchObject({
      outcome: 'update',
      changes: [{ field: 'Responsabile', before: 'Avv. Prova', after: 'Avv. Lucia Bianchi' }, { field: 'Collaboratore', before: null, after: 'Avv. Lucia Bianchi' }],
    });
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({ outcome: 'update', changes: [{ field: 'Responsabile', before: null, after: 'Avv. Prova' }] });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, updated: 2 });
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ responsible: { id: bianchi }, collaborator: { id: bianchi } });
    expect((await api.get(`/events/${hearing.code}`)).body.responsible).toMatchObject({ name: 'Avv. Prova' });
    // The log names the member's id, as any write of the app does, and the source is the import.
    const logged = await prisma.workChange.findMany({ where: { code: practice.code, field: 'responsibleMemberId', source: 'import' } });
    expect(logged.map((row) => row.after)).toEqual([bianchi]);

    const cleared = await preview(api, fakeShell(), writeWorkbook({ practices: [rowFrom('practices', (await api.get(`/practices/${practice.code}`)).body, { responsible: null, collaborator: '' })] }));
    expect(rowOf(cleared, 'practices', practice.code).changes).toEqual([{ field: 'Responsabile', before: 'Avv. Lucia Bianchi', after: null }, { field: 'Collaboratore', before: 'Avv. Lucia Bianchi', after: null }]);
    expect((await apply(api, cleared.body.previewId)).body).toMatchObject({ applied: true, updated: 1 });
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ responsible: null, collaborator: null });
  });

  it('refuses the row of a name that is no member, is two, or left the firm, with its reason, and never makes a member', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    await addMember(api, 'Avv. Mario Rossi', { shortName: 'MR' });
    await addMember(api, 'Dott. Mario Rossi', { shortName: 'MR' });
    const left = await addMember(api, 'Avv. Elena Verdi');
    await leave(api, left);
    const before = await prisma.workMember.count();
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [
          { code: practice.code, responsible: 'Avv. Nessuno' },
          { code: 'P-002', responsible: 'MR' },
          { code: 'P-003', collaborator: 'Avv. Elena Verdi' },
          { code: 'P-004', responsible: 'Avv. Mario Rossi', notes: 'questa passa' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(rowOf(res, 'practices', practice.code)).toMatchObject({ outcome: 'invalid', reasons: [`Responsabile: «Avv. Nessuno» ${NAME_PROBLEM}`] });
    expect(rowOf(res, 'practices', 'P-002')).toMatchObject({ outcome: 'invalid', reasons: ['Responsabile: «MR» corrisponde a più membri dello studio: scrivere il nome per esteso.'] });
    expect(rowOf(res, 'practices', 'P-003')).toMatchObject({ outcome: 'invalid', reasons: ['Collaboratore: Avv. Elena Verdi ha lasciato lo studio.'] });
    expect(rowOf(res, 'practices', 'P-004')).toMatchObject({ outcome: 'create' });
    expect(res.body.totals).toMatchObject({ create: 1, invalid: 3 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, skipped: { invalid: 3 } });
    expect(await prisma.workMember.count()).toBe(before);
    expect((await api.get(`/practices/${practice.code}`)).body.responsible).toMatchObject({ name: 'Avv. Prova' });
  });

  it('keeps a member who left on the row that already has them, and refuses an event and a diary entry with an unknown name', async () => {
    const api = await lawyer();
    const { practice, hearing } = await rich(api);
    const prova = (await api.get('/members')).body.members.find((member: { name: string }) => member.name === 'Avv. Prova').id as string;
    await leave(api, prova);
    const view = (await api.get(`/practices/${practice.code}`)).body;
    const eventView = (await api.get(`/events/${hearing.code}`)).body;
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [rowFrom('practices', view, { notes: 'Cambiata' })],
        events: [rowFrom('events', eventView, { responsible: 'Chi è costui' })],
        diary: [{ practice: practice.code, date: '2027-05-05', text: 'Nota di un ignoto', author: 'Chi è costui' }, { practice: practice.code, date: '2027-05-06', text: 'Nota di uno che se ne è andato', author: 'Avv. Prova' }],
      }),
    );
    // The practice keeps its responsible, who left: the history is not rewritten by saving a card.
    expect(rowOf(res, 'practices', practice.code)).toMatchObject({ outcome: 'update', changes: [{ field: 'Note', before: 'riga uno\nriga due', after: 'Cambiata' }] });
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({ outcome: 'invalid', reasons: [`Responsabile: «Chi è costui» ${NAME_PROBLEM}`] });
    expect(sheetOfReport(res, 'diary').counts).toMatchObject({ create: 0, invalid: 2 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 1 });
  });

  it('ignores the columns of the parties, old and new, with a warning, and never writes a party', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await rich(api);
    const parties = await prisma.workParty.count();
    const subjects = await prisma.workSubject.count();
    const res = await preview(
      api,
      fakeShell(),
      craft({
        sheets: [
          ['Pratiche', textRow(1, ['Codice', 'Cliente', 'Controparte', 'Avvocato controparte', 'PEC avvocato controparte', 'Parti (calcolato)', 'Note']) + textRow(2, [practice.code, 'Un altro cliente', "Un'altra controparte", 'Avv. Terzo', 'terzo@example.invalid', 'Cliente: Altro', 'riga uno\nriga due'])],
          ['Procedimenti', textRow(1, ['Codice', 'Pratica', 'Giudice', 'Parti']) + textRow(2, [proceeding.code, practice.code, 'Un altro giudice', 'Giudice: Altro'])],
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(sheetOfReport(res, 'practices').counts).toMatchObject({ unchanged: 1, update: 0, invalid: 0 });
    expect(sheetOfReport(res, 'proceedings').counts).toMatchObject({ unchanged: 1, update: 0, invalid: 0 });
    expect(res.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').warnings).toEqual(["Colonne ignorate: Cliente, Controparte, Avvocato controparte, PEC avvocato controparte. Le parti (cliente, controparte, giudice…) si gestiscono nell'app: l'importazione non le scrive."]);
    expect(res.body.sheets.find((sheet: { id: string }) => sheet.id === 'proceedings').warnings).toEqual(["Colonne ignorate: Giudice. Le parti (cliente, controparte, giudice…) si gestiscono nell'app: l'importazione non le scrive."]);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0 });
    // The «persons» list is gone with the members: a row of it is no list value.
    const retired = await preview(api, fakeShell(), writeWorkbook({ lists: [{ list: 'persons', value: 'Avv. Qualcuno' }] }));
    expect(sheetOfReport(retired, 'lists').counts).toMatchObject({ invalid: 1, create: 0 });
    expect(await prisma.workParty.count()).toBe(parties);
    expect(await prisma.workSubject.count()).toBe(subjects);
    expect((await api.get(`/practices/${practice.code}`)).body.parties).toEqual({ client: 'Cliente Alfa', counterparty: 'Controparte Beta' });
  });

  it('gives each event it creates the task that IS it, once, and no task of its own to the workbook', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const own = () => prisma.task.count({ where: { isEventTask: true, userId: api.user.id } });
    const all = () => prisma.task.count({ where: { userId: api.user.id } });
    const [ownBefore, allBefore] = [await own(), await all()];
    const res = await preview(api, fakeShell(), writeWorkbook({ events: [{ code: 'E-0020', proceeding: proceeding.code, type: 'hearing', title: 'Udienza nuova', date: '2027-10-10' }, { code: 'E-0021', proceeding: proceeding.code, type: 'deadline', title: 'Termine nuovo', date: '2027-10-11' }] }));
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 2 });
    expect(await own()).toBe(ownBefore + 2);
    expect(await all()).toBe(allBefore + 2);
    // A second import of the same file finds the events and changes neither them nor their tasks.
    const again = await preview(api, fakeShell(), writeWorkbook({ events: [{ code: 'E-0020', proceeding: proceeding.code, type: 'hearing', title: 'Udienza nuova', date: '2027-10-10' }] }));
    expect(sheetOfReport(again, 'events').counts).toMatchObject({ unchanged: 1, update: 0 });
    expect(await all()).toBe(allBefore + 2);
  });
});

describe.skipIf(!onLocalFile)('the life of a preview', () => {
  it('is gone once applied, replaced by a newer one, expired after fifteen minutes, or never there', async () => {
    const api = await lawyer();
    await rich(api);
    const file = writeWorkbook({ practices: [{ code: 'P-010', notes: 'Uno' }] });
    const shell = fakeShell();
    const first = await preview(api, shell, file);
    const second = await preview(api, shell, file);
    expect(first.body.previewId).not.toBe(second.body.previewId);
    // One preview is held at a time: the first is not there any more.
    expect((await apply(api, first.body.previewId)).status).toBe(404);
    expect((await apply(api, second.body.previewId)).status).toBe(200);
    // …and an applied one is gone: a second apply of the same finds nothing, however fast.
    const applied = await apply(api, second.body.previewId);
    expect(applied.status).toBe(404);
    expect(applied.body.detail).toBe('Anteprima non trovata o scaduta: rifarla.');
    expect(await prisma.workPractice.count({ where: { code: 'P-010' } })).toBe(1);
    // Unknown, and not even an id.
    expect((await apply(api, crypto.randomUUID())).status).toBe(404);
    expect((await apply(api, 'non-un-id')).status).toBe(404);
    expect((await api.post('/excel/import/../../etc/apply', {})).status).toBe(404);

    // Fifteen minutes on the server's clock.
    const third = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-011', notes: 'Due' }] }));
    expect(PREVIEW_TTL_MS).toBe(900_000);
    fixClock(new Date(Date.now() + PREVIEW_TTL_MS + 1000).toISOString());
    expect((await apply(api, third.body.previewId)).status).toBe(404);
    fixClock(null);
    expect(await prisma.workPractice.count({ where: { code: 'P-011' } })).toBe(0);
    const fourth = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-011', notes: 'Due' }] }));
    fixClock(new Date(Date.now() + PREVIEW_TTL_MS - 60_000).toISOString());
    expect((await apply(api, fourth.body.previewId)).status).toBe(200);
  });

  it('is another user\'s: the one that asked for it applies it, no other', async () => {
    const api = await lawyer();
    const stranger = await createTestUser('estraneo');
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [{ code: 'P-010', notes: 'Uno' }] }));
    const asStranger = await request(app).post(`/api/work/excel/import/${res.body.previewId}/apply`).set(authHeader(stranger)).send({});
    expect(asStranger.status).toBe(404);
    // The refusal did not spend the preview of the owner.
    expect((await apply(api, res.body.previewId)).status).toBe(200);
  });

  it('answers 409 when the register changed since the preview, writes nothing, and the preview is gone', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    const view = (await api.get(`/practices/${practice.code}`)).body;
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [rowFrom('practices', view, { notes: 'Note cambiate dal file' }), { code: 'P-020', notes: 'Nuova' }] }));
    expect(res.body.totals).toMatchObject({ create: 1, update: 1 });
    // Someone writes the practice between the preview and the apply.
    expect((await api.patch(`/practices/${practice.code}`, { version: view.version, notes: 'Scritta nel frattempo' })).status).toBe(200);
    const before = await snapshot();
    const refused = await apply(api, res.body.previewId);
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("I dati sono cambiati dopo l'anteprima: rifare l'anteprima.");
    expect(await snapshot()).toBe(before);
    expect((await api.get(`/practices/${practice.code}`)).body.notes).toBe('Scritta nel frattempo');
    expect((await apply(api, res.body.previewId)).status).toBe(404);
  });

  it('answers 409 for any other change too: a row made, trashed or a rule written after the preview', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const file = writeWorkbook({ practices: [{ code: 'P-030', notes: 'Nuova' }] });
    const shell = fakeShell();
    for (const change of [
      () => handEvent(api, proceeding.code, '2027-08-08'),
      () => api.post('/rules', { code: 'ALTRA-REGOLA-1', description: 'x', direction: 'forward', quantity: 1, unit: 'days', summerSuspension: false, holidayPolicy: 'extend', saturdayIsHoliday: false, followsPostponement: false }),
      () => api.put('/holidays', { items: [] }),
    ]) {
      const res = await preview(api, shell, file);
      await change();
      expect((await apply(api, res.body.previewId)).status).toBe(409);
    }
    expect(await prisma.workPractice.count({ where: { code: 'P-030' } })).toBe(0);
  });

  it('cannot be applied when a sheet cannot be read: the headers a sheet lacks are listed, and nothing is written', async () => {
    const api = await lawyer();
    await rich(api);
    const before = await snapshot();
    const res = await preview(api, fakeShell(), craft({ sheets: [['Eventi', textRow(1, ['Codice', 'Data']) + textRow(2, ['E-0050', '2027-01-01'])], ['Pratiche', textRow(1, ['Codice', 'Note']) + textRow(2, ['P-050', 'Si potrebbe importare'])]] }));
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(false);
    expect(res.body.blocking).toEqual(['Eventi: Mancano le colonne obbligatorie: Procedimento, Tipo, Titolo.']);
    expect(sheetOfReport(res, 'events')).toMatchObject({ error: 'Mancano le colonne obbligatorie: Procedimento, Tipo, Titolo.', rows: [] });
    const refused = await apply(api, res.body.previewId);
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("L'anteprima segnala problemi che impediscono l'importazione: correggere il file e rifare l'anteprima.");
    expect(await snapshot()).toBe(before);
  });

  it('names the sheets of the file that are not part of the layout, and refuses a workbook with none of ours', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const res = await preview(api, shell, craft({ sheets: [['Scheda1', textRow(1, ['a'])], ['Pratiche', textRow(1, ['Codice']) + textRow(2, ['P-060'])], ['Registro', textRow(1, ['Data e ora (Roma)'])]] }));
    expect(res.body.ignoredSheets).toEqual(['Scheda1', 'Registro']);
    expect(res.body.totals.create).toBe(1);
    const none = await preview(api, shell, craft({ sheets: [['Scheda1', textRow(1, ['a'])]] }));
    expect(none.status).toBe(409);
    expect(none.body.detail).toMatch(/^Nessun foglio riconosciuto/);
  });
});

describe.skipIf(!onLocalFile)('what the attack review found', () => {
  it('refuses a sheet with two rows on one line, and the plan keys each verdict by its row, whatever the lines say', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const before = await snapshot();
    const cell = (column: string, line: number, text: string) => `<c r="${column}${line}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const twoOnOneLine = craft({ sheets: [['Pratiche', `<row r="1">${cell('A', 1, 'Codice')}${cell('B', 1, 'Note')}</row><row r="2">${cell('A', 2, 'P-040')}${cell('B', 2, 'prima')}</row><row r="2">${cell('A', 2, 'P-041')}${cell('B', 2, 'seconda')}</row>`]] });
    const res = await preview(api, fakeShell(), twoOnOneLine);
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe(REFUSALS.disorder);
    expect(await snapshot()).toBe(before);

    // Under the reader, in case another door ever lets it through: the verdicts of two rows with one line are their own.
    const sheets = interpretWorkbook(readWorkbookBytes(writeWorkbook({ events: [
      { code: 'E-0010', proceeding: proceeding.code, type: 'hearing', title: 'Prima nuova', date: '2027-11-01' },
      { code: 'E-0011', proceeding: proceeding.code, type: 'hearing', title: 'Seconda nuova', date: '2027-11-02' },
    ] })));
    for (const row of sheets.sheets.events!.rows) row.line = 2;
    const plan = await inWork(api.user.id, (tx, registerId) => buildPlan(tx, registerId, sheets));
    const rows = plan.reports.find((report) => report.id === 'events')!.rows;
    expect(rows.map((row) => [row.code, row.outcome, row.changes.find((change) => change.field === 'Titolo')?.after])).toEqual([['E-0010', 'create', 'Prima nuova'], ['E-0011', 'create', 'Seconda nuova']]);
    expect(plan.ops.map((op) => [op.kind, 'code' in op ? op.code : null])).toEqual([['event', 'E-0010'], ['event', 'E-0011']]);
  });

  it('says which dates the import moves without naming them: a rule that changes moves the term, the hearing named is in its own row', async () => {
    const api = await lawyer();
    const { hearing, term } = await rich(api);
    const rule = (await api.get('/rules/MEM-171TER-1')).body;
    const byRule = await preview(api, fakeShell(), writeWorkbook({ rules: [rowFrom('rules', rule, { quantity: rule.quantity + 10 })] }));
    expect(byRule.body.indirectDates).toMatchObject({ count: 1, truncated: false, text: "1 scadenza cambia data per effetto dell'importazione." });
    const [moved] = byRule.body.indirectDates.rows as { code: string; before: string; after: string }[];
    expect(moved).toMatchObject({ code: term.code, before: term.computedDate });
    expect(moved.after).not.toBe(moved.before);
    expect(Object.keys(moved).sort()).toEqual(['after', 'before', 'code']);
    expect((await apply(api, byRule.body.previewId)).status).toBe(200);
    expect((await api.get(`/events/${term.code}`)).body.computedDate).toBe(moved.after);

    // The hearing's own move is its row's «Data»; only what hangs on it is indirect.
    const view = (await api.get(`/events/${hearing.code}`)).body;
    const byHearing = await preview(api, fakeShell(), writeWorkbook({ events: [rowFrom('events', view, { date: '2027-04-20' })] }));
    expect(rowOf(byHearing, 'events', hearing.code).changes).toContainEqual({ field: 'Data', before: '10/03/2027', after: '20/04/2027' });
    expect((byHearing.body.indirectDates.rows as { code: string }[]).map((row) => row.code)).toEqual([term.code]);
    // A file that moves nothing says nothing.
    const none = await preview(api, fakeShell(), writeWorkbook({ practices: [] }));
    expect(none.body.indirectDates).toEqual({ count: 0, text: null, truncated: false, rows: [] });
  });

  it('lists every update that moves a date or a state, however many rows there are; the others stop at the limit', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const owner = await prisma.workProceeding.findFirstOrThrow({ where: { code: proceeding.code } });
    const rows = MAX_REPORTED + 100;
    const codeOf = (at: number) => `E-${String(at + 1).padStart(4, '0')}`;
    await prisma.workEvent.createMany({ data: Array.from({ length: rows }, (_, at) => ({ registerId: owner.registerId, proceedingId: owner.id, code: codeOf(at), type: 'check', title: 't', date: '2028-01-01' })) });
    expect(practice.code).toBe('P-001');
    const file = (change: Row) => writeWorkbook({ events: Array.from({ length: rows }, (_, at) => ({ code: codeOf(at), proceeding: proceeding.code, type: 'check', title: 't', date: '2028-01-01', ...change })) });
    // A new day on every row: all of them are listed, though the limit is lower.
    const moved = await preview(api, fakeShell(), file({ date: '2029-02-02' }));
    expect(sheetOfReport(moved, 'events').counts.update).toBe(rows);
    expect(sheetOfReport(moved, 'events').rows).toHaveLength(rows);
    expect((sheetOfReport(moved, 'events') as unknown as { truncated: boolean }).truncated).toBe(false);
    // A new title on every row: the limit holds, and the report says it was cut.
    const retitled = await preview(api, fakeShell(), file({ title: 'u' }));
    expect(sheetOfReport(retitled, 'events').counts.update).toBe(rows);
    expect(sheetOfReport(retitled, 'events').rows).toHaveLength(MAX_REPORTED);
    expect((sheetOfReport(retitled, 'events') as unknown as { truncated: boolean }).truncated).toBe(true);
    // A new state is always listed too.
    const closed = await preview(api, fakeShell(), file({ status: 'done' }));
    expect(sheetOfReport(closed, 'events').rows).toHaveLength(rows);
  }, 120_000);

  it('refuses a position of a list value that cannot be written, as an invalid row and not a failure', async () => {
    const api = await lawyer();
    const res = await preview(api, fakeShell(), writeWorkbook({ lists: [{ list: 'courts', value: 'Alto', position: MAX_POSITION }, { list: 'courts', value: 'Altissimo', position: MAX_POSITION + 1 }, { list: 'courts', value: 'Enorme', position: 1e15 }] }));
    expect(res.status).toBe(200);
    expect(sheetOfReport(res, 'lists').counts).toMatchObject({ create: 1, invalid: 2 });
    const reasons = (sheetOfReport(res, 'lists').rows as unknown as RowReport[]).filter((row) => row.outcome === 'invalid').map((row) => row.reasons);
    expect(reasons).toEqual([[`Posizione: al massimo ${MAX_POSITION}.`], [`Posizione: al massimo ${MAX_POSITION}.`]]);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, skipped: { invalid: 2 } });
  });

  it('leaves a diary entry the practice has unchanged whoever wrote it, a member who left included: the export of a register imports as nothing', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    const prova = ((await api.get('/members')).body.members as { id: string; name: string; version: number }[]).find((member) => member.name === 'Avv. Prova')!;
    const shell = fakeShell();
    const bytes = await exportBytes(api, shell);
    expect((await api.patch(`/members/${prova.id}`, { version: prova.version, state: 'left' })).status).toBe(200);
    const res = await preview(api, shell, bytes);
    expect(sheetOfReport(res, 'diary').counts).toMatchObject({ unchanged: 1, invalid: 0, create: 0 });
    expect(res.body.totals).toMatchObject({ create: 0, update: 0, invalid: 0, conflict: 0 });
    // The same entry in the trash is still the trash's conflict, and a new entry by the member who left is still refused.
    const fresh = await preview(api, shell, writeWorkbook({ diary: [{ practice: practice.code, date: '2027-03-01', text: 'Nuova', author: 'Avv. Prova' }] }));
    expect(sheetOfReport(fresh, 'diary').counts).toMatchObject({ invalid: 1, create: 0 });
  });

  it('blocks a plan of more writes than the bound against abuse, with the number, and writes nothing', async () => {
    const api = await lawyer();
    await api.get('/status');
    const before = await snapshot();
    // A workbook holds at most 50,000 rows (`MAX_ROWS`), one write each in LexCraft's format: only the firm's practices, each with a client
    // and a counterparty (the practice, two subjects, two parties: five writes), can make a plan of more writes than `MAX_OPS`.
    const practices = Array.from({ length: MAX_OPS / 5 + 1 }, (_, at) => ({ Codice: `P-${String(at + 1).padStart(3, '0')}`, Cliente: `Cliente ${at + 1} [PROVA]`, Controparte: `Controparte ${at + 1} [PROVA]` }));
    const res = await preview(api, fakeShell(), firmTemplate({ prepared: 4, filled: { practices, lists: [] } }));
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(false);
    expect(res.body.blocking).toEqual([tooManyOps(MAX_OPS + 5)]);
    expect(res.body.blocking[0]).toBe(`L'importazione scriverebbe ${MAX_OPS + 5} righe: il massimo per volta è ${MAX_OPS}. Dividere il file e importarlo in più volte.`);
    expect((await apply(api, res.body.previewId)).status).toBe(409);
    expect(await snapshot()).toBe(before);
  }, 120_000);

  it('refuses a file of millions of empty rows at once, says a sheet is hidden, and writes nothing', async () => {
    const api = await lawyer();
    await api.get('/status');
    const before = await snapshot();
    const t0 = performance.now();
    const empties = await preview(api, fakeShell(), craft({ sheets: [['Pratiche', '<row/>'.repeat(3_000_000)]] }));
    expect(empties.status).toBe(409);
    expect(empties.body.detail).toBe(REFUSALS.tooManyCells);
    expect(performance.now() - t0).toBeLessThan(10_000);
    const hidden = craft({
      sheets: [['Pratiche', textRow(1, ['Codice', 'Note']) + textRow(2, ['P-050', 'dal foglio nascosto'])]],
      extraParts: { 'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Pratiche" sheetId="1" state="veryHidden" r:id="rId1"/></sheets></workbook>' },
    });
    const res = await preview(api, fakeShell(), hidden);
    expect(res.status).toBe(200);
    expect(res.body.sheets.find((sheet: { id: string }) => sheet.id === 'practices').warnings).toEqual(['Il foglio è nascosto in Excel: i suoi dati vengono importati comunque.']);
    expect(sheetOfReport(res, 'practices').counts.create).toBe(1);
    expect(await snapshot()).toBe(before);
  });

  it('refuses the row that would make an event computed while an event of the app that is not in the file computes from it, and imports the rest', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2027-05-05');
    const hearing = await handEvent(api, proceeding.code, '2027-06-06');
    const term = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
    const view = (await api.get(`/events/${hearing.code}`)).body;
    const res = await preview(api, fakeShell(), writeWorkbook({
      practices: [{ code: 'P-050', notes: 'Una pratica che passa' }],
      events: [rowFrom('events', view, { date: null, origin: origin.code, rule: 'MEM-171TER-1' })],
    }));
    expect(res.status).toBe(200);
    // One row refused, with the reason the app itself gives, and nothing else stopped: the import can be applied.
    expect(rowOf(res, 'events', hearing.code)).toMatchObject({ outcome: 'invalid', reasons: ['Altri eventi si calcolano da questo: non può essere calcolato a sua volta.'] });
    expect(res.body.blocking).toEqual([]);
    expect(res.body.canApply).toBe(true);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1, updated: 0, skipped: { invalid: 1 } });
    expect((await api.get('/practices/P-050')).status).toBe(200);
    expect((await api.get(`/events/${hearing.code}`)).body).toMatchObject({ date: '2027-06-06', origin: null });
    expect((await api.get(`/events/${term.code}`)).body).toMatchObject({ origin: hearing.code });
  });

  it('recomputes the events of more courts than one statement can name, and does not fail on them', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, {}, { court: 'Tribunale 0' });
    const hearing = await handEvent(api, proceeding.code, '2027-06-06');
    await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
    const courts = Array.from({ length: 1_100 }, (_, at) => ({ date: '2027-12-08', label: 'Festa patronale', court: `Tribunale ${at}` }));
    const res = await preview(api, fakeShell(), writeWorkbook({ holidays: courts }));
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(true);
    expect(sheetOfReport(res, 'holidays').counts.create).toBe(1_100);
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1_100 });
  }, 60_000);

  it('gives the own tasks of the events of one import their places in the practice\'s list, one after the other, across imports', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const own = async () => (await prisma.task.findMany({ where: { isEventTask: true, userId: api.user.id }, orderBy: { workEvent: { code: 'asc' } }, select: { position: true, workEvent: { select: { code: true } } } })).map((task) => [task.workEvent?.code, task.position]);
    const first = await preview(api, fakeShell(), writeWorkbook({ events: ['E-0001', 'E-0002', 'E-0003'].map((code, at) => ({ code, proceeding: proceeding.code, type: 'hearing', title: code, date: `2027-07-0${at + 1}` })) }));
    expect((await apply(api, first.body.previewId)).status).toBe(200);
    expect(await own()).toEqual([['E-0001', 0], ['E-0002', 1], ['E-0003', 2]]);
    const second = await preview(api, fakeShell(), writeWorkbook({ events: ['E-0004', 'E-0005'].map((code, at) => ({ code, proceeding: proceeding.code, type: 'hearing', title: code, date: `2027-08-0${at + 1}` })) }));
    expect((await apply(api, second.body.previewId)).status).toBe(200);
    expect(await own()).toEqual([['E-0001', 0], ['E-0002', 1], ['E-0003', 2], ['E-0004', 3], ['E-0005', 4]]);
    // The page's own door still takes the next place after them.
    const made6 = await api.post('/events', { proceeding: proceeding.code, type: 'check', title: 'Sesto', date: '2027-09-01' });
    expect(made6.status).toBe(201);
    expect((await own()).at(-1)).toEqual(['E-0006', 5]);
  });
});

describe.skipIf(!onLocalFile)('a check that repeats, closed by the file (G-721)', () => {
  /** A weekly check of 10 March 2027, as the page makes it: its event, and the task that carries the repetition. */
  async function weekly(api: Api, proceeding: string, extra: Record<string, unknown> = {}) {
    const res = await api.post('/impegni', { kind: 'check', title: 'Controllo PEC', proceeding, recurrence: 'FREQ=WEEKLY', event: { date: '2027-03-10' }, ...extra });
    expect(res.status).toBe(201);
    return { code: res.body.event.code as string, taskId: res.body.task.id as string, event: (await api.get(`/events/${res.body.event.code}`)).body as Record<string, unknown> };
  }
  const closedRow = (check: { event: Record<string, unknown> }, changes: Row = {}): Row => rowFrom('events', check.event, { status: 'done', doneDate: '2027-03-10', ...changes });
  const NONE = { count: 0, text: null, truncated: false, rows: [] };

  it('makes the next one: shown in the preview, counted apart in the result, with a code and a place no row of the file takes', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const check = await weekly(api, proceeding.code);
    const before = await snapshot();
    // The file closes the check on its first row, and brings the code that would have been the next one on its second.
    const bytes = writeWorkbook({ events: [closedRow(check), { code: 'E-0002', proceeding: proceeding.code, type: 'hearing', title: 'Udienza', date: '2027-05-05' }] });
    const res = await preview(api, fakeShell(), bytes);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ canApply: true, blocking: [], totals: { create: 1, update: 1 } });
    const shown = { count: 1, text: 'Una verifica ricorrente chiusa dal file crea la prossima.', truncated: false, rows: [{ after: check.code, code: 'E-0003', title: 'Controllo PEC', date: '2027-03-17' }] };
    expect(res.body.nextChecks).toEqual(shown);
    expect(rowOf(res, 'events', check.code).notes).toEqual(['Verifica ricorrente: chiudendola si crea la prossima, E-0003, per il 17/03/2027.']);
    expect(await snapshot()).toBe(before);

    const applied = await apply(api, res.body.previewId);
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ applied: true, created: 1, updated: 1, nextChecks: shown });
    const events = await prisma.workEvent.findMany({ orderBy: { code: 'asc' }, select: { code: true, status: true, date: true } });
    expect(events).toEqual([{ code: 'E-0001', status: 'done', date: '2027-03-10' }, { code: 'E-0002', status: 'to_do', date: '2027-05-05' }, { code: 'E-0003', status: 'to_do', date: '2027-03-17' }]);
    const own = await prisma.task.findMany({ where: { isEventTask: true }, orderBy: { workEvent: { code: 'asc' } }, select: { position: true, recurrence: true } });
    expect(own.map((task) => task.recurrence)).toEqual([null, null, 'FREQ=WEEKLY']);
    expect(new Set(own.map((task) => task.position)).size).toBe(3);
    expect((await prisma.workChange.findMany({ where: { entity: 'event', code: 'E-0003' } })).every((row) => row.source === 'import')).toBe(true);
  });

  it('makes none for a check not due, one already closed, or one that does not repeat', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const notDue = await weekly(api, proceeding.code);
    const once = await weekly(api, proceeding.code, { recurrence: undefined });
    const res = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(notDue, { status: 'not_due', doneDate: null }), closedRow(once)] }));
    expect(res.body).toMatchObject({ canApply: true, totals: { update: 2 }, nextChecks: NONE });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, updated: 2, nextChecks: NONE });
    // The same file again finds them closed: nothing to do, and no next check either.
    const again = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(once, { status: 'filed' })] }));
    expect(again.body).toMatchObject({ canApply: true, totals: { update: 1 }, nextChecks: NONE });
    expect(await prisma.workEvent.count()).toBe(2);
  });

  it('gives the next one no code the file names, on a row that is skipped too: corrected, that row comes in as its own event', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const check = await weekly(api, proceeding.code);
    const second = await weekly(api, proceeding.code);
    const hearing = { code: 'E-0003', proceeding: proceeding.code, type: 'hearing', title: 'Udienza', date: '2027-05-05' } as Row;
    const res = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(check), closedRow(second), { ...hearing, responsible: 'Nessuno Così' }] }));
    expect(rowOf(res, 'events', 'E-0003').outcome).toBe('invalid');
    expect(res.body.nextChecks.rows.map((row: { code: string }) => row.code)).toEqual(['E-0004', 'E-0005']);
    expect((await apply(api, res.body.previewId)).status).toBe(200);
    const own = await prisma.task.findMany({ where: { isEventTask: true }, select: { position: true } });
    expect(new Set(own.map((task) => task.position)).size).toBe(4);
    const again = await preview(api, fakeShell(), writeWorkbook({ events: [hearing] }));
    expect(rowOf(again, 'events', 'E-0003').outcome).toBe('create');
  });

  it('counts the next day from where the file\'s own holidays move the check, and says of a held check only what is so', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    expect((await api.post('/rules', { code: 'REGOLA-5', description: 'Cinque giorni', direction: 'forward', quantity: 5, unit: 'days', summerSuspension: false, holidayPolicy: 'extend', saturdayIsHoliday: false, followsPostponement: false })).status).toBe(201);
    const origin = await handEvent(api, proceeding.code, '2027-03-05', { title: 'Partenza' });
    const check = await weekly(api, proceeding.code, { event: { origin: origin.code, rule: 'REGOLA-5' } });
    const res = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(check, { status: 'held' })], holidays: [{ date: '2027-03-10', label: 'Patrono' }] }));
    expect(res.body.blocking).toEqual([]);
    // Wednesday 10 becomes a holiday: the check is on the 11th, and the next one a week after that.
    expect(res.body.nextChecks.rows[0].date).toBe('2027-03-18');
    expect(rowOf(res, 'events', check.code).notes).toEqual([expect.stringContaining('si crea la prossima')]);
    expect((await apply(api, res.body.previewId)).status).toBe(200);
  });

  it('writes nothing when what it would make is not what was shown: the repetition changed since', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const check = await weekly(api, proceeding.code, { recurrenceFrom: 'completamento' });
    const changed = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(check)] }));
    expect(changed.body.nextChecks.rows[0].date).toBe('2027-03-17');
    await prisma.task.update({ where: { id: check.taskId }, data: { recurrence: 'FREQ=DAILY' } });
    const before = await snapshot();
    const refused = await apply(api, changed.body.previewId);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("rifare l'anteprima");
    expect(await snapshot()).toBe(before);
  });

  it('writes nothing when the day a repetition counts from has passed since the preview: no day in the file is today', async () => {
    // Five to midnight in Rome, then ten minutes later: the preview is still held, the day is another.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-12T22:55:00Z') });
    try {
      const api = await lawyer();
      const { proceeding } = await made(api);
      const check = await weekly(api, proceeding.code, { recurrenceFrom: 'completamento', recurrence: 'FREQ=DAILY' });
      const res = await preview(api, fakeShell(), writeWorkbook({ events: [closedRow(check, { doneDate: null })] }));
      expect(res.body.nextChecks.rows[0].date).toBe('2027-03-13');
      const before = await snapshot();
      vi.setSystemTime(new Date('2027-03-12T23:05:00Z'));
      expect((await apply(api, res.body.previewId)).status).toBe(409);
      expect(await snapshot()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});
