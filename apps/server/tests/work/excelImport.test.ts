import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { clearHeldPreview, PREVIEW_TTL_MS } from '../../src/work/excel/import';
import { sheetOf, type SheetId } from '../../src/work/excel/layout';
import { detachShellPicker } from '../../src/work/excel/pick';
import { REFUSALS } from '../../src/work/excel/read';
import { writeWorkbook, type Row } from '../../src/work/excel/xlsx';
import { app, authHeader, computedEvent, createTestUser, fixClock, handEvent, lawyer, made, onLocalFile, prisma, request, resetClockAfterEach, type Lawyer } from './support';
import { b64, cleanFolders, craft, fakeShell, readWorkbook, rewrite, tempFolder, textRow, wait } from './support.excel';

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

/** A row of a sheet from what the app answers: the input columns of the layout, by key. */
const rowFrom = (id: SheetId, view: Record<string, unknown>, changes: Row = {}): Row => ({
  ...Object.fromEntries(sheetOf(id).columns.filter((column) => column.kind === 'input').map((column) => [column.key, view[column.key] as never])),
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
  const { practice, proceeding } = await made(api, { client: 'Cliente Alfa', counterparty: 'Controparte Beta', responsible: 'Avv. Prova', status: 'in_decision', quoteStatus: 'sent', quoteAmountCents: 123_456, notes: 'riga uno\nriga due' }, { court: 'Tribunale di Prova', docketNumber: '123/2026', valueCents: 5_000_000, subject: 'Oggetto' });
  const hearing = await handEvent(api, proceeding.code, '2027-03-10', { time: '09:30', mode: 'remote', peremptory: true, noticeDays: 5, title: 'Prima udienza', notes: 'una nota' });
  const term = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1', { title: 'Prima memoria' });
  expect((await api.post('/diary', { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', author: 'Avv. Prova' })).status).toBe(201);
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
    const res = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-001', client: 'CANARIO-CLIENTE' }] }));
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

  it('creates a whole register from the export of another, the computed dates the same, every log row marked as an import', async () => {
    const first = await lawyer('avvocato-primo');
    const { practice, proceeding, hearing, term } = await rich(first);
    const shell = fakeShell();
    const bytes = await exportBytes(first, shell);
    const second = await lawyer('avvocato-secondo');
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
    expect(card).toMatchObject({ client: 'Cliente Alfa', counterparty: 'Controparte Beta', status: 'in_decision', quoteStatus: 'sent', quoteAmountCents: 123_456, notes: 'riga uno\nriga due', version: 1 });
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
        practices: [{ code: 'P-002', client: 'Nuovo cliente', status: 'waiting' }],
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
    expect((await api.get('/practices/P-002')).body).toMatchObject({ client: 'Nuovo cliente', status: 'waiting', version: 1 });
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
      ev({ code: 'E-0019' }),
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
    expect(why('E-0019').reasons[0]).toMatch(/non entrambe, non nessuna/);
    // Two computed events that name each other have no origin written by hand: both fall.
    expect(why('E-0020').reasons[0]).toMatch(/non ha una data scritta a mano/);
    expect(why('E-0021').reasons[0]).toMatch(/non esiste|non ha una data scritta a mano/);
    // An event computed from one that falls (its proceeding does not exist) falls with it.
    expect(why('E-0022')).toMatchObject({ outcome: 'invalid', reasons: ["L'evento di partenza E-0023 non esiste."] });
    expect(why('E-0023').outcome).toBe('invalid');
    expect(why('E-0025')).toMatchObject({ outcome: 'invalid', reasons: ['Ora: non è un orario (si scrive HH:MM).'] });
    expect(why('E-0026').reasons).toEqual(["Ora: si indica solo con una data scritta a mano."]);
    expect(why('E-0027').outcome).toBe('invalid');
    expect(sheetOfReport(res, 'events').counts).toMatchObject({ create: 0, invalid: 16 });
    // Nothing is left to apply: everything is skipped, and nothing is written.
    expect(res.body.canApply).toBe(true);
    const before = await snapshot();
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 0, updated: 0, skipped: { invalid: 16, conflict: 0 } });
    expect(await snapshot()).toBe(before);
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
    const { proceeding } = await made(first, { client: 'Cliente Alfa' });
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
    // No action ran: the register of the second holds exactly the nine events of the file, no date moved, no task made.
    const registerId = (await prisma.workPractice.findFirstOrThrow({ where: { register: { userId: second.user.id } } })).registerId;
    expect(await prisma.workEvent.count({ where: { registerId } })).toBe(9);
    expect((await second.get(`/events/${made_.postponed}`)).body.date).toBe('2027-04-08');
    expect(await prisma.task.count({ where: { userId: second.user.id } })).toBe(0);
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
        practices: [{ code: 'P-1234567', client: 'Troppe cifre' }, { code: 'P-123456', client: 'Sei cifre' }],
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
    expect((await api.put('/lists/persons', { items: [{ value: 'Mario Rossi' }] })).status).toBe(200);
    const res = await preview(api, fakeShell(), writeWorkbook({ lists: [{ list: 'persons', value: 'Mario Rossi ' }, { list: 'persons', value: ' Luigi Bianchi  ' }, { list: 'courts', value: 'Corte', position: 1 }, { list: 'courts', value: 'Corte ', position: 2 }] }));
    const lists = sheetOfReport(res, 'lists') as unknown as { counts: Record<string, number> };
    // Two rows of one court that differ by a space are the same value twice.
    expect(lists.counts).toMatchObject({ unchanged: 1, create: 1, conflict: 2 });
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 1 });
    const persons = await prisma.workListItem.findMany({ where: { list: 'persons', deletedAt: null }, orderBy: { value: 'asc' } });
    expect(persons.map((row) => row.value)).toEqual(['Luigi Bianchi', 'Mario Rossi']);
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
    const second = await made(api, { client: 'Seconda pratica' });
    const trashed = await handEvent(api, proceeding.code, '2027-05-01', { title: 'Nel cestino' });
    expect((await api.del(`/events/${trashed.code}?version=${trashed.version}`)).status).toBe(200);
    const gone = await handEvent(api, proceeding.code, '2027-05-02', { title: 'Cancellato fuori dal cestino' });
    await prisma.workEvent.deleteMany({ where: { code: gone.code } });
    const trashedPractice = await api.post('/practices', { client: 'Tolta' });
    expect((await api.del(`/practices/${trashedPractice.body.code}?version=${trashedPractice.body.version}`)).status).toBe(200);
    const view = (await api.get(`/events/${hearing.code}`)).body;
    const ev = (extra: Row): Row => ({ type: 'hearing', title: 'x', proceeding: proceeding.code, ...extra });
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        practices: [{ code: trashedPractice.body.code, client: 'Di nuovo' }, { code: 'P-777', client: 'Doppia' }, { code: 'P-777', client: 'Doppia, due' }],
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
    const second = await made(api, { client: 'Seconda pratica' });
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
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [rowFrom('practices', view, { counterparty: null, status: null, insolvencyProcedure: null })] }));
    expect(rowOf(res, 'practices', practice.code)).toMatchObject({ outcome: 'update', changes: [{ field: 'Controparte', before: 'Controparte Beta', after: null }] });
    // A file with no «Cliente» column never touches the client.
    const noColumn = craft({ sheets: [['Pratiche', textRow(1, ['Codice', 'Controparte']) + textRow(2, [practice.code, 'Solo questa'])]] });
    const res2 = await preview(api, fakeShell(), noColumn);
    expect(rowOf(res2, 'practices', practice.code).changes).toEqual([{ field: 'Controparte', before: 'Controparte Beta', after: 'Solo questa' }]);
    expect((await apply(api, res2.body.previewId)).body).toMatchObject({ applied: true, updated: 1 });
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ counterparty: 'Solo questa', client: 'Cliente Alfa', status: 'in_decision' });
  });
});

describe.skipIf(!onLocalFile)('rules, holidays, lists and the diary in an import', () => {
  it('brings a rule in unvalidated and says so, whatever the file says; an existing rule it changes goes back to unvalidated', async () => {
    const api = await lawyer();
    const { hearing, term } = await rich(api);
    const validated = await api.post('/rules/REGOLA-STUDIO-5/validate', { version: 1, validatedBy: 'Avv. Prova' });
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
          { list: 'persons', value: 'Avv. Nuovo' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const line = (id: SheetId, n: number): RowReport => (sheetOfReport(res, id).rows as unknown as RowReport[]).find((row) => row.line === n) as RowReport;
    expect(sheetOfReport(res, 'holidays').counts).toMatchObject({ create: 2, update: 1, invalid: 2, conflict: 2 });
    expect(line('holidays', 2)).toMatchObject({ outcome: 'update', changes: [{ field: 'Descrizione', before: 'Patrono', after: 'Patrono, nome nuovo' }] });
    expect(line('holidays', 3).outcome).toBe('create');
    expect(line('holidays', 4).outcome).toBe('create');
    expect(line('holidays', 5).outcome).toBe('invalid');
    expect(line('holidays', 6)).toMatchObject({ outcome: 'invalid', reasons: ['Descrizione: manca il valore.'] });
    expect(line('holidays', 7).outcome).toBe('conflict');
    expect(line('holidays', 8).outcome).toBe('conflict');
    expect(sheetOfReport(res, 'lists').counts).toMatchObject({ create: 3, update: 1, invalid: 1 });
    expect(line('lists', 2)).toMatchObject({ outcome: 'update', changes: [{ field: 'Posizione', before: '0', after: '4' }, { field: 'Area', before: 'Giudiziale', after: 'Esecuzioni' }] });
    expect(line('lists', 5)).toMatchObject({ outcome: 'invalid', reasons: ['Area: si indica solo per i tipi di procedimento.'] });

    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 5, updated: 2 });
    expect((await prisma.workHoliday.findFirstOrThrow({ where: { date: '2027-06-20' } })).label).toBe('Patrono, nome nuovo');
    expect(await prisma.workHoliday.count({ where: { date: '2027-12-08', court: '', deletedAt: null } })).toBe(1);
    expect(await prisma.workListItem.findFirstOrThrow({ where: { list: 'proceeding_types', value: types.value } })).toMatchObject({ position: 4, extra: { area: 'enforcement' } });
    expect(await prisma.workListItem.findFirstOrThrow({ where: { list: 'proceeding_types', value: 'Esecuzione mobiliare' } })).toMatchObject({ position: 5, extra: { area: 'enforcement' } });
    expect(await prisma.workListItem.count({ where: { list: 'courts', value: 'Tribunale di Nuova Prova', position: 3 } })).toBe(1);
    expect(await prisma.workListItem.count({ where: { value: 'Con area' } })).toBe(0);
    const after = (await api.get('/events/E-0002')).body.computedDate;
    expect(after < before).toBe(true);
    const sources = await prisma.workChange.findMany({ where: { entity: { in: ['holiday', 'list'] } } });
    expect(sources.some((row) => row.source === 'import')).toBe(true);
  });

  it('adds a diary entry the practice does not have by its day and text, and never changes or deletes one', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    expect((await api.post('/diary', { practice: practice.code, date: '2027-02-01', text: 'Seconda nota', author: 'Avv. Prova' })).status).toBe(201);
    const res = await preview(
      api,
      fakeShell(),
      writeWorkbook({
        diary: [
          { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', author: 'Un altro autore' },
          { practice: practice.code, date: '2027-01-05', text: 'Telefonata con il cliente', author: 'Avv. Prova', kind: 'outcome' },
          { practice: practice.code, date: '2027-01-06', text: 'Nota nuova', author: 'Avv. Prova', kind: 'outcome' },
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
    expect((await apply(api, res.body.previewId)).body).toMatchObject({ applied: true, created: 2, updated: 0 });
    const entries = (await api.get(`/diary?practice=${practice.code}`)).body.entries as { date: string; text: string; kind: string; author: string | null }[];
    expect(entries.map((entry) => `${entry.date} ${entry.text}`).sort()).toEqual(['2027-01-05 Telefonata con il cliente', '2027-01-06 Nota nuova', '2027-01-07 Telefonata con il cliente', '2027-02-01 Seconda nota']);
    expect(entries.find((entry) => entry.date === '2027-01-06')).toMatchObject({ kind: 'outcome', author: 'Avv. Prova' });
    expect(entries.find((entry) => entry.date === '2027-01-05')).toMatchObject({ kind: 'note', author: 'Avv. Prova' });
  });
});

describe.skipIf(!onLocalFile)('the life of a preview', () => {
  it('is gone once applied, replaced by a newer one, expired after fifteen minutes, or never there', async () => {
    const api = await lawyer();
    await rich(api);
    const file = writeWorkbook({ practices: [{ code: 'P-010', client: 'Uno' }] });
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
    const third = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-011', client: 'Due' }] }));
    expect(PREVIEW_TTL_MS).toBe(900_000);
    fixClock(new Date(Date.now() + PREVIEW_TTL_MS + 1000).toISOString());
    expect((await apply(api, third.body.previewId)).status).toBe(404);
    fixClock(null);
    expect(await prisma.workPractice.count({ where: { code: 'P-011' } })).toBe(0);
    const fourth = await preview(api, shell, writeWorkbook({ practices: [{ code: 'P-011', client: 'Due' }] }));
    fixClock(new Date(Date.now() + PREVIEW_TTL_MS - 60_000).toISOString());
    expect((await apply(api, fourth.body.previewId)).status).toBe(200);
  });

  it('is another user\'s: the one that asked for it applies it, no other', async () => {
    const api = await lawyer();
    const stranger = await createTestUser('estraneo');
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [{ code: 'P-010', client: 'Uno' }] }));
    const asStranger = await request(app).post(`/api/work/excel/import/${res.body.previewId}/apply`).set(authHeader(stranger)).send({});
    expect(asStranger.status).toBe(404);
    // The refusal did not spend the preview of the owner.
    expect((await apply(api, res.body.previewId)).status).toBe(200);
  });

  it('answers 409 when the register changed since the preview, writes nothing, and the preview is gone', async () => {
    const api = await lawyer();
    const { practice } = await rich(api);
    const view = (await api.get(`/practices/${practice.code}`)).body;
    const res = await preview(api, fakeShell(), writeWorkbook({ practices: [rowFrom('practices', view, { client: 'Cliente cambiato dal file' }), { code: 'P-020', client: 'Nuova' }] }));
    expect(res.body.totals).toMatchObject({ create: 1, update: 1 });
    // Someone writes the practice between the preview and the apply.
    expect((await api.patch(`/practices/${practice.code}`, { version: view.version, notes: 'Scritta nel frattempo' })).status).toBe(200);
    const before = await snapshot();
    const refused = await apply(api, res.body.previewId);
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("I dati sono cambiati dopo l'anteprima: rifare l'anteprima.");
    expect(await snapshot()).toBe(before);
    expect((await api.get(`/practices/${practice.code}`)).body.client).toBe('Cliente Alfa');
    expect((await apply(api, res.body.previewId)).status).toBe(404);
  });

  it('answers 409 for any other change too: a row made, trashed or a rule written after the preview', async () => {
    const api = await lawyer();
    const { proceeding } = await rich(api);
    const file = writeWorkbook({ practices: [{ code: 'P-030', client: 'Nuova' }] });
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
    const res = await preview(api, fakeShell(), craft({ sheets: [['Eventi', textRow(1, ['Codice', 'Data']) + textRow(2, ['E-0050', '2027-01-01'])], ['Pratiche', textRow(1, ['Codice', 'Cliente']) + textRow(2, ['P-050', 'Si potrebbe importare'])]] }));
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
