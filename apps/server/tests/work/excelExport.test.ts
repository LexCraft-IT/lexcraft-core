import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detachShellPicker } from '../../src/work/excel/pick';
import { addMember, addParty, addSubject, authHeader, computedEvent, createTestUser, handEvent, lawyer, made, onLocalFile, prisma, request, app, type Lawyer } from './support';
import { SHEETS } from '../../src/work/excel/layout';
import { cellOf, cleanFolders, fakeShell, headers, readWorkbook, tempFolder, wait } from './support.excel';

/**
 * The export through the shell's pick channel (spec §5.8, §5.10) on the encrypted local file, with a fake shell: its stdout is
 * an array of lines, its stdin the picker's `handleLine`. The page never names a path; the file is the one the fake shell chose.
 */

const CANARIES = ['CANARIO-CLIENTE-Rossi', 'CANARIO-CONTROPARTE-Bianchi', 'CANARIO-TITOLO-Memoria', 'CANARIO-CARTELLA-Verdi'];
const JUDGE = 'CANARIO-GIUDICE-Neri';
const folder = (): string => tempFolder(`lexcraft-export-${CANARIES[3]}`);

afterEach(() => {
  detachShellPicker();
  cleanFolders();
});

async function withData(api: Lawyer) {
  const responsible = await addMember(api, 'Avv. Prova');
  const { practice, proceeding } = await made(api, { responsibleMemberId: responsible, status: 'in_decision' });
  // The parties are the address book's: two on the practice and a judge on the proceeding.
  await addParty(api, practice.code, await addSubject(api, CANARIES[0]), 'client');
  await addParty(api, practice.code, await addSubject(api, CANARIES[1]), 'counterparty');
  await addParty(api, practice.code, await addSubject(api, JUDGE), 'judge', { proceeding: proceeding.code });
  const hearing = await handEvent(api, proceeding.code, '2027-03-10', { title: CANARIES[2], responsibleMemberId: responsible });
  await api.post('/diary', { practice: practice.code, date: '2027-03-01', text: 'Telefonata', authorMemberId: responsible });
  const term = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
  return { practice, proceeding, hearing, term };
}

describe.skipIf(!onLocalFile)('GET /api/work/excel', () => {
  it('says there is no link yet and that the export and the import are there', async () => {
    const api = await lawyer();
    const res = await api.get('/excel');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ linked: false, export: true, import: true });
  });

  it('needs the session, and takes no query', async () => {
    expect((await request(app).get('/api/work/excel')).status).toBe(401);
    const api = await lawyer();
    expect((await api.get('/excel?path=/tmp/x.xlsx')).status).toBe(400);
  });
});

describe.skipIf(!onLocalFile)('POST /api/work/excel/export', () => {
  it('asks the shell, writes the file it chose and answers with the base name only', async () => {
    const api = await lawyer();
    const { practice, hearing, term } = await withData(api);
    const shell = fakeShell();
    const target = path.join(folder(), 'Mio registro.xlsx');
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    expect(shell.pick().name).toMatch(/^LexCraft-registro-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(shell.choose(target)).toBe(true);
    const res = await answered;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ written: true, name: 'Mio registro.xlsx' });

    const workbook = await readWorkbook(new Uint8Array(fs.readFileSync(target)));
    // Without the log: the seven sheets.
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Pratiche', 'Procedimenti', 'Eventi', 'Diario', 'Regole', 'Festivi', 'Elenchi']);
    const practices = workbook.getWorksheet('Pratiche')!;
    expect(cellOf(practices, 'Codice', 2).value).toBe(practice.code);
    // The parties in one read only cell; the old columns are gone, and the member answers by name.
    expect(cellOf(practices, 'Parti (calcolato)', 2).value).toBe(`Cliente: ${CANARIES[0]}; Controparte: ${CANARIES[1]}`);
    for (const gone of ['Cliente', 'Controparte', 'Avvocato controparte', 'PEC avvocato controparte']) expect(headers(practices)).not.toContain(gone);
    expect(cellOf(practices, 'Responsabile', 2).value).toBe('Avv. Prova');
    expect(cellOf(practices, 'Stato', 2).value).toBe('In decisione');
    const proceedings = workbook.getWorksheet('Procedimenti')!;
    expect(headers(proceedings)).not.toContain('Giudice');
    expect(cellOf(proceedings, 'Parti (calcolato)', 2).value).toBe(`Giudice: ${JUDGE}`);
    expect(cellOf(workbook.getWorksheet('Diario')!, 'Autore', 2).value).toBe('Avv. Prova');
    const events = workbook.getWorksheet('Eventi')!;
    expect(headers(events)).toContain('Data calcolata (calcolato)');
    const rows = [2, 3].map((row) => ({ code: cellOf(events, 'Codice', row).value, effective: cellOf(events, 'Data effettiva (calcolato)', row).value }));
    expect(rows.map((row) => row.code)).toEqual([hearing.code, term.code]);
    // The computed term is written as a value, the same date the page shows.
    expect((rows[1].effective as Date).toISOString().slice(0, 10)).toBe(term.effectiveDate);
    expect(cellOf(events, 'Responsabile', 2).value).toBe('Avv. Prova');
    // The event's own task (the impegno) is no row of the workbook: the event is its row, and there is no task sheet.
    expect(events.rowCount).toBe(3);
    expect(cellOf(events, 'Evento di partenza', 3).value).toBe(hearing.code);
    expect(cellOf(events, 'Regola', 3).value).toBe('MEM-171TER-1');
    // The firm's rules and lists come with it: the catalogue is seeded at first use.
    expect(workbook.getWorksheet('Regole')!.rowCount).toBeGreaterThan(10);
    expect(fs.readdirSync(path.dirname(target))).toEqual(['Mio registro.xlsx']);
  });

  it('writes the log sheet only when asked, from the change log, with the Italian names', async () => {
    const api = await lawyer();
    const { practice } = await withData(api);
    await api.patch(`/practices/${practice.code}`, { version: practice.version, status: 'closed' });
    const shell = fakeShell();
    const dir = folder();
    for (const [includeLog, name] of [[false, 'senza.xlsx'], [true, 'con.xlsx']] as const) {
      const answered = api.post('/excel/export', { includeLog }).then((res) => res);
      await wait(() => shell.lines.length === (includeLog ? 2 : 1), 'the request line');
      shell.choose(path.join(dir, name));
      expect((await answered).status).toBe(200);
    }
    expect((await readWorkbook(new Uint8Array(fs.readFileSync(path.join(dir, 'senza.xlsx'))))).getWorksheet('Registro')).toBeUndefined();
    const withLog = (await readWorkbook(new Uint8Array(fs.readFileSync(path.join(dir, 'con.xlsx'))))).getWorksheet('Registro')!;
    expect(headers(withLog)).toEqual(['Data e ora (Roma)', 'Autore', 'Foglio', 'Codice', 'Campo', 'Valore prima', 'Valore dopo', 'Origine']);
    const logged = Array.from({ length: withLog.rowCount - 1 }, (_, at) => [cellOf(withLog, 'Foglio', at + 2).value, cellOf(withLog, 'Codice', at + 2).value, cellOf(withLog, 'Campo', at + 2).value, cellOf(withLog, 'Valore prima', at + 2).value, cellOf(withLog, 'Valore dopo', at + 2).value]);
    expect(logged).toContainEqual(['Pratiche', practice.code, 'Stato', 'In decisione', 'Chiusa']);
    expect(logged).toContainEqual(['Eventi', 'E-0002', 'Regola', null, 'MEM-171TER-1']);
    // The change log's other entities that have no sheet (the task templates) are not in it.
    expect(logged.every((row) => ['Pratiche', 'Procedimenti', 'Eventi', 'Diario', 'Regole', 'Festivi', 'Elenchi'].includes(row[0] as string))).toBe(true);
  });

  it('leaves out what is in the trash, and what hangs from it', async () => {
    const api = await lawyer();
    const { practice, proceeding, hearing, term } = await withData(api);
    const other = await made(api);
    expect((await api.del(`/practices/${other.practice.code}?version=${other.practice.version}`)).status).toBe(200);
    expect((await api.del(`/events/${term.code}?version=${term.version}`)).status).toBe(200);
    const shell = fakeShell();
    const target = path.join(folder(), 'cestino.xlsx');
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(target);
    expect((await answered).status).toBe(200);
    const workbook = await readWorkbook(new Uint8Array(fs.readFileSync(target)));
    expect(workbook.getWorksheet('Pratiche')!.rowCount).toBe(2);
    expect(cellOf(workbook.getWorksheet('Pratiche')!, 'Codice', 2).value).toBe(practice.code);
    expect(workbook.getWorksheet('Procedimenti')!.rowCount).toBe(2);
    expect(cellOf(workbook.getWorksheet('Procedimenti')!, 'Codice', 2).value).toBe(proceeding.code);
    const events = workbook.getWorksheet('Eventi')!;
    expect(events.rowCount).toBe(2);
    expect(cellOf(events, 'Codice', 2).value).toBe(hearing.code);
  });

  it('writes a practice\'s computed columns as its card shows them: the undated event does not outrank the overdue one', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    // E-0001 a hearing far ahead; E-0002 without any date (the lowest code with an alarm); E-0003 long overdue.
    const hearing = await handEvent(api, proceeding.code, '2099-01-01');
    const undated = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
    await prisma.workEvent.updateMany({ where: { code: undated.code }, data: { computedDate: null } });
    await handEvent(api, proceeding.code, '2020-01-01', { type: 'deadline', title: 'Scaduta' });
    const card = (await api.get(`/views/practice/${practice.code}`)).body;
    expect(card.alarm?.text).toBe('Scaduto');
    expect(card.nextEvent.effectiveDate).toBe('2099-01-01');

    const shell = fakeShell();
    const target = path.join(folder(), 'carta.xlsx');
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(target);
    expect((await answered).status).toBe(200);
    const practices = (await readWorkbook(new Uint8Array(fs.readFileSync(target)))).getWorksheet('Pratiche')!;
    expect(cellOf(practices, 'Allarme (calcolato)', 2).value).toBe(card.alarm.text);
    expect((cellOf(practices, 'Prossima data (calcolato)', 2).value as Date).toISOString().slice(0, 10)).toBe(card.nextEvent.effectiveDate);
    expect(cellOf(practices, 'Giorni alla prossima data (calcolato)', 2).value).toBe(card.nextEvent.daysLeft);
  });

  it('writes an event with no date as a row with an empty «Data», an empty effective date and the «Senza data» alarm, in its place after the dated ones', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const none = (await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: CANARIES[2] })).body;
    const dated = await handEvent(api, proceeding.code, '2099-01-01');
    expect(none.alarm).toMatchObject({ code: 'no_date' });
    const shell = fakeShell();
    const target = path.join(folder(), 'senza-data.xlsx');
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(target);
    expect((await answered).status).toBe(200);
    const workbook = await readWorkbook(new Uint8Array(fs.readFileSync(target)));
    const events = workbook.getWorksheet('Eventi')!;
    expect(events.rowCount).toBe(3);
    // The workbook lists the events by code, as it always did; the undated one has nothing in its date columns.
    expect([2, 3].map((row) => cellOf(events, 'Codice', row).value)).toEqual([none.code, dated.code]);
    expect(cellOf(events, 'Data', 2).value).toBeNull();
    expect(cellOf(events, 'Data effettiva (calcolato)', 2).value).toBeNull();
    expect(cellOf(events, 'Data calcolata (calcolato)', 2).value).toBeNull();
    expect(cellOf(events, 'Evento di partenza', 2).value).toBeNull();
    expect(cellOf(events, 'Regola', 2).value).toBeNull();
    expect(cellOf(events, 'Titolo', 2).value).toBe(CANARIES[2]);
    expect((cellOf(events, 'Data', 3).value as Date).toISOString().slice(0, 10)).toBe('2099-01-01');
    // The practice's card says what the page says: «Senza data» is its alarm, the dated event its next one.
    const practices = workbook.getWorksheet('Pratiche')!;
    expect(cellOf(practices, 'Codice', 2).value).toBe(practice.code);
    expect(cellOf(practices, 'Allarme (calcolato)', 2).value).toBe('Senza data');
    expect((cellOf(practices, 'Prossima data (calcolato)', 2).value as Date).toISOString().slice(0, 10)).toBe('2099-01-01');
    // The round trip: the file is read back as the register it was made from, the undated event unchanged.
    const again = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 2, 'the pick line');
    shell.choose(target);
    const read = await again;
    expect(read.status).toBe(200);
    expect(read.body.totals).toMatchObject({ create: 0, update: 0, conflict: 0, invalid: 0 });
    expect(read.body.totals.unchanged).toBeGreaterThan(3);
  });

  it('puts no internal id and no raw field name in the log sheet, and shows the trash and the way back in Italian', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const hearing = await handEvent(api, proceeding.code, '2027-03-10');
    const term = await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
    expect((await api.del(`/events/${term.code}?version=${term.version}`)).status).toBe(200);
    const trashed = await prisma.workEvent.findFirstOrThrow({ where: { code: term.code } });
    expect((await api.post(`/events/${term.code}/restore`, { version: trashed.version })).status).toBe(200);
    const prova = await addMember(api, 'Avv. Prova');
    expect((await api.patch(`/practices/${practice.code}`, { version: practice.version, notes: 'una nota', responsibleMemberId: prova })).status).toBe(200);
    await api.put('/lists/courts', { items: [{ value: 'Tribunale di Prova' }] });
    // A rule validated by a member: the log names the member, never its id.
    expect((await api.post('/rules', { code: 'MIA-REGOLA-12', description: 'Un termine dello studio', reference: 'prassi', direction: 'forward', quantity: 12, unit: 'days', summerSuspension: true, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false })).status).toBe(201);
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedByMemberId: prova })).status).toBe(200);
    const shell = fakeShell();
    const target = path.join(folder(), 'registro-log.xlsx');
    const answered = api.post('/excel/export', { includeLog: true }).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(target);
    expect((await answered).status).toBe(200);
    const workbook = await readWorkbook(new Uint8Array(fs.readFileSync(target)));
    const log = workbook.getWorksheet('Registro')!;
    const rows = Array.from({ length: log.rowCount - 1 }, (_, at) => ['Foglio', 'Codice', 'Campo', 'Valore prima', 'Valore dopo'].map((header) => cellOf(log, header, at + 2).value));
    // A member is a name in the log, as in the practice's cell, and the author of a write is the session's member by name.
    expect(rows).toContainEqual(['Pratiche', practice.code, 'Responsabile', null, 'Avv. Prova']);
    expect(rows).toContainEqual(['Regole', 'MIA-REGOLA-12', 'Validata da', null, 'Avv. Prova']);
    const authors = new Set(Array.from({ length: log.rowCount - 1 }, (_, at) => cellOf(log, 'Autore', at + 2).value));
    expect(authors.size).toBeGreaterThan(0);
    for (const author of authors) expect(typeof author === 'string' && author.length > 0).toBe(true);
    // The trash and the restore of the event, as what they are, with no timestamp as a value.
    expect(rows).toContainEqual(['Eventi', term.code, 'Cestino', null, null]);
    expect(rows).toContainEqual(['Eventi', term.code, 'Ripristino', null, null]);
    // A list is named in Italian.
    expect(rows).toContainEqual(['Elenchi', 'Uffici giudiziari', 'Valore', null, 'Tribunale di Prova']);
    expect(rows).toContainEqual(['Pratiche', practice.code, 'Note', null, 'una nota']);
    const fields = new Set(rows.map((row) => row[2]));
    for (const raw of ['deletedAt', 'dossierId', 'computedBy', 'marks', 'proceedingId', 'practiceId', 'originEventId', 'registerId', 'id']) expect(fields).not.toContain(raw);
    // No field name of the model, in English, is a «Campo»: each is a header of the layout, or one of the two labels above.
    const headersOfLayout = new Set(SHEETS.flatMap((sheet) => sheet.columns.map((column) => column.header)).concat(['Cestino', 'Ripristino']));
    for (const field of fields) expect({ field, known: headersOfLayout.has(field as string) }).toEqual({ field, known: true });
    // No internal id reaches any sheet: the dossier's, the rows'.
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => row.eachCell((cell) => expect({ sheet: sheet.name, found: uuid.test(String(cell.value)) }).toEqual({ sheet: sheet.name, found: false })));
    }
    const dossierId = (await prisma.workPractice.findFirst({ where: { code: practice.code } }))!.dossierId;
    expect(JSON.stringify(rows)).not.toContain(dossierId);
  });

  it('answers 409 «Esportazione annullata.» on a cancel, and writes nothing', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = folder();
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.cancel();
    const res = await answered;
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe('Esportazione annullata.');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('answers 409 «Nessun file scelto.» when nobody answers in time, and is free for the next request', async () => {
    const api = await lawyer();
    const shell = fakeShell({ timeoutMs: 80 });
    const res = await api.post('/excel/export', {});
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe('Nessun file scelto.');
    expect(shell.picker.pending()).toBe(false);
    const again = api.post('/excel/export', {}).then((next) => next);
    await wait(() => shell.lines.length === 2, 'the second request line');
    shell.cancel();
    expect((await again).status).toBe(409);
  });

  it('refuses a second request while one is pending, with a 409, and the first still completes', async () => {
    const api = await lawyer();
    await withData(api);
    const shell = fakeShell();
    const target = path.join(folder(), 'primo.xlsx');
    const first = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    const second = await api.post('/excel/export', {});
    expect(second.status).toBe(409);
    expect(second.body.detail).toBe('Una scelta di file è già in corso: completarla o annullarla.');
    expect(shell.lines).toHaveLength(1);
    shell.choose(target);
    expect((await first).status).toBe(200);
    expect(fs.existsSync(target)).toBe(true);
  });

  it('refuses a path anywhere in the body or the query with a 400, asks the shell for nothing and writes nothing', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = folder();
    const target = path.join(dir, 'dalla-pagina.xlsx');
    for (const body of [{ path: target }, { includeLog: true, path: target }, { filePath: target }, { file: target }, { target }, { includeLog: true, extra: 1 }, { includeLog: 'yes' }, [target], target]) {
      const res = await api.post('/excel/export', body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    const viaQuery = await api.post(`/excel/export?path=${encodeURIComponent(target)}`, {});
    expect(viaQuery.status).toBe(400);
    expect(shell.lines).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a relative path or one that is not .xlsx, as the shell answered it, with a 409 and no file', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = folder();
    let asked = 0;
    for (const chosen of ['registro.xlsx', path.join(dir, 'registro.csv'), path.join(dir, 'registro.xlsm'), `${dir}${path.sep}..${path.sep}x.xlsx`]) {
      asked += 1;
      const answered = api.post('/excel/export', {}).then((res) => res);
      await wait(() => shell.lines.length === asked, 'the request line');
      shell.choose(chosen);
      const res = await answered;
      expect({ chosen, status: res.status }).toEqual({ chosen, status: 409 });
      expect(JSON.stringify(res.body)).not.toContain(CANARIES[3]);
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses a symbolic link as the target and leaves what it points to alone', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = folder();
    const real = path.join(dir, 'real.xlsx');
    fs.writeFileSync(real, 'precious');
    const link = path.join(dir, 'link.xlsx');
    fs.symlinkSync(real, link);
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(link);
    const res = await answered;
    expect(res.status).toBe(409);
    expect(fs.readFileSync(real, 'utf8')).toBe('precious');
    expect(fs.readdirSync(dir).sort()).toEqual(['link.xlsx', 'real.xlsx']);
  });

  it('answers 409 for a folder that is not there, with no client name in the answer', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const answered = api.post('/excel/export', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    shell.choose(path.join(os.tmpdir(), CANARIES[3], 'non-esiste', 'registro.xlsx'));
    const res = await answered;
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).not.toContain(CANARIES[3]);
  });

  it('answers 503 when the app\'s shell is not there to ask', async () => {
    const api = await lawyer();
    detachShellPicker();
    expect((await api.post('/excel/export', {})).status).toBe(503);
  });

  it('puts no name of a client on the shell\'s channel, in the file name it proposes or in any answer', async () => {
    const api = await lawyer();
    await withData(api);
    const shell = fakeShell();
    const target = path.join(folder(), 'registro.xlsx');
    const answered = api.post('/excel/export', { includeLog: true }).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    for (const canary of CANARIES) {
      expect(shell.lines[0]).not.toContain(canary);
      expect(shell.pick().name).not.toContain(canary);
    }
    shell.choose(target);
    const res = await answered;
    for (const canary of CANARIES.slice(0, 3)) expect(JSON.stringify(res.body)).not.toContain(canary);
    expect(res.body.name).toBe('registro.xlsx');
  });

  it('reads the register of the session\'s own user, and nobody else\'s', async () => {
    const api = await lawyer();
    await withData(api);
    const shell = fakeShell();
    const stranger = await createTestUser('estraneo');
    const answered = request(app).post('/api/work/excel/export').set(authHeader(stranger)).send({}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the request line');
    const target = path.join(folder(), 'estraneo.xlsx');
    shell.choose(target);
    expect((await answered).status).toBe(200);
    const workbook = await readWorkbook(new Uint8Array(fs.readFileSync(target)));
    // Another user has a register of its own: none of the first lawyer's practices is in it.
    expect(workbook.getWorksheet('Pratiche')!.rowCount).toBe(1);
    expect(await prisma.workPractice.count()).toBe(1);
  });
});
