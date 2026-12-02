import { describe, expect, it } from 'vitest';
import { computedEvent, fixClock, handEvent, lawyer, made, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';

resetClockAfterEach();

/** The alerts on the local file (spec §6, §10 «Alerts»): every condition, across registers, the snooze, the missed. */

const NOW = '2027-03-10T09:00:00Z'; // Wednesday 10 March 2027, 10:00 in Rome
/** The routes on the server's clock, put at an instant: no request names it. */
const missedGet = (api: Lawyer, now = NOW) => { fixClock(now); return api.get('/alerts/missed'); };
const seen = (api: Lawyer, ids: string[] | undefined, now = NOW) => { fixClock(now); return api.post('/alerts/missed/seen', ids === undefined ? {} : { ids }); };
const snoozeAt = (api: Lawyer, id: string, until: string, now = NOW) => { fixClock(now); return api.post(`/alerts/${id}/snooze`, { until }); };

type Alert = { id: string; kind: string; event: { code: string; marks: Array<{ code: string }> }; registers: Array<{ id: string; name: string }>; snoozedUntil: string | null; shown: boolean; snooze: { latest: string | null }; state: string; effectiveDate: string | null };

async function alerts(api: Lawyer, now = NOW): Promise<Alert[]> {
  fixClock(now);
  const res = await api.get('/alerts');
  expect(res.status).toBe(200);
  return res.body.alerts;
}
const pairs = (list: Alert[]) => list.map((alert) => `${alert.event.code}:${alert.kind}`).sort();

describe.skipIf(!onLocalFile)('every condition of spec §6.1', () => {
  it('raises an alert for a date past, a hearing without outcome, a held one with none, no date, and the notice days', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const p = proceeding.code;
    const overdue = await handEvent(api, p, '2027-03-08', { type: 'deadline' });
    const hearingPast = await handEvent(api, p, '2027-03-01');
    const held = await handEvent(api, p, '2027-03-02');
    await prisma.workEvent.updateMany({ where: { code: held.code }, data: { status: 'held' } });
    const origin = await handEvent(api, p, '2027-06-10');
    const noDate = await computedEvent(api, p, origin.code, 'MEM-171TER-1');
    await prisma.workEvent.updateMany({ where: { code: noDate.code }, data: { computedDate: null } });
    const due = await handEvent(api, p, '2027-03-14', { type: 'deadline' });
    const today = await handEvent(api, p, '2027-03-10', { type: 'deadline' });
    const far = await handEvent(api, p, '2027-03-18', { type: 'deadline' });
    const wide = await handEvent(api, p, '2027-03-18', { type: 'deadline', noticeDays: 10 });
    const zero = await handEvent(api, p, '2027-03-11', { type: 'deadline', noticeDays: 0 });
    const check = await handEvent(api, p, '2027-06-01', { type: 'check', recheckOn: '2027-03-12' });
    const checkFar = await handEvent(api, p, '2027-06-01', { type: 'check', recheckOn: '2027-03-30' });

    const list = await alerts(api);
    expect(pairs(list)).toEqual([
      `${overdue.code}:overdue`, `${hearingPast.code}:hearing_without_outcome`, `${held.code}:held_without_outcome`, `${noDate.code}:no_date`,
      `${due.code}:due`, `${today.code}:due`, `${wide.code}:due`, `${check.code}:recheck`,
    ].sort());
    expect(pairs(list)).not.toContain(`${far.code}:due`);
    expect([zero.code, checkFar.code, origin.code].filter((code) => list.some((alert) => alert.event.code === code))).toEqual([]);
    // What is already wrong first.
    expect(list.slice(0, 3).map((alert) => alert.kind)).toEqual(['overdue', 'hearing_without_outcome', 'held_without_outcome']);
    expect(list[list.length - 1].kind).toBe('recheck');
  });

  it('names each alert by event, day, state and kind, and says where the event lives', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const [alert] = await alerts(api);
    expect(alert).toMatchObject({ id: `${e.code}.2027-03-12.to_do.due`, kind: 'due', state: 'to_do', effectiveDate: '2027-03-12', snoozedUntil: null, shown: false });
    expect(alert.registers).toHaveLength(1);
    expect(alert.registers[0].name).toBe('Registro principale');
    expect(alert.snooze.latest).toBe('2027-03-10T22:59:59.999Z');
  });

  it('leaves out a closed practice, an event or practice in the trash, and a closing state', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const a = await handEvent(api, proceeding.code, '2027-03-08', { type: 'deadline' });
    const b = await handEvent(api, proceeding.code, '2027-03-09', { type: 'deadline' });
    const c = await handEvent(api, proceeding.code, '2027-03-09', { type: 'deadline' });
    expect(await alerts(api)).toHaveLength(3);
    await api.post(`/events/${c.code}/done`, { version: 1, status: 'filed', date: '2027-03-07' });
    expect(pairs(await alerts(api))).toEqual([`${a.code}:overdue`, `${b.code}:overdue`]);
    await api.del(`/events/${b.code}?version=1`);
    expect(pairs(await alerts(api))).toEqual([`${a.code}:overdue`]);
    const closed = await api.patch(`/practices/${practice.code}`, { version: practice.version, status: 'closed' });
    expect(closed.status).toBe(200);
    expect(await alerts(api)).toEqual([]);
    await api.patch(`/practices/${practice.code}`, { version: closed.body.version, status: 'active' });
    expect(await alerts(api)).toHaveLength(1);
    await api.del(`/practices/${practice.code}?version=${closed.body.version + 1}`);
    expect(await alerts(api)).toEqual([]);
  });

  it('is never raised by a task', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'In ritardo', position: 0, dueDate: new Date('2027-03-01T00:00:00Z'), plannedDate: new Date('2027-03-01T00:00:00Z') } });
    expect(await alerts(api)).toEqual([]);
  });

  it('takes no clock from a client: a now or a today in a query is refused', async () => {
    const api = await lawyer();
    expect((await api.get('/alerts?now=2027-03-10T09:00:00Z')).status).toBe(400);
    expect((await api.get('/alerts?now=ieri')).status).toBe(400);
    expect((await api.get('/alerts?today=2027-03-10')).status).toBe(400);
    expect((await api.get('/alerts/missed?now=2027-03-10T09:00:00Z')).status).toBe(400);
  });
});

describe.skipIf(!onLocalFile)('the receipts of a telematic filing, on events that are closed on purpose', () => {
  async function filing(api: Lawyer, proceeding: string, channel: string | null = 'telematic') {
    const e = await handEvent(api, proceeding, '2027-03-20', { type: 'deadline', ...(channel ? { channel } : {}) });
    const done = await api.post(`/events/${e.code}/done`, { version: 1, status: 'filed', date: '2027-03-02' });
    expect(done.status).toBe(200);
    return { code: e.code as string, version: done.body.version as number };
  }

  it('raises «manca accettazione» after five working days and «ricevute da archiviare» after three, until they are done', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const { code, version } = await filing(api, proceeding.code);
    expect(pairs(await alerts(api, '2027-03-04T09:00:00Z'))).toEqual([]);
    expect(pairs(await alerts(api, '2027-03-05T09:00:00Z'))).toEqual([`${code}:receipt_to_archive`]);
    expect(pairs(await alerts(api, '2027-03-08T09:00:00Z'))).toEqual([`${code}:receipt_to_archive`]);
    expect(pairs(await alerts(api))).toEqual([`${code}:receipt_missing`, `${code}:receipt_to_archive`]);
    const [first] = await alerts(api);
    expect(first.id).toBe(`${code}.2027-03-20.filed.receipt_missing`);

    const complete = await api.patch(`/events/${code}`, { version, receiptsComplete: true });
    expect(complete.status).toBe(200);
    expect(pairs(await alerts(api))).toEqual([`${code}:receipt_to_archive`]);
    const accepted = await api.post(`/events/${code}/done`, { version: complete.body.version, status: 'accepted', date: '2027-03-03' });
    expect(accepted.body).toMatchObject({ status: 'accepted', open: false, alarm: null });
    expect(pairs(await alerts(api))).toEqual([`${code}:receipt_to_archive`]);
    expect((await alerts(api))[0].id).toBe(`${code}.2027-03-20.accepted.receipt_to_archive`);
    const archived = await api.patch(`/events/${code}`, { version: accepted.body.version, receiptsArchived: true, receiptsArchivedOn: '2027-03-10' });
    expect(archived.status).toBe(200);
    expect(await alerts(api)).toEqual([]);
  });

  it('raises «ricevute da archiviare» for «Fatto» too, and nothing for another channel or none', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const pec = await filing(api, proceeding.code, 'pec');
    const none = await filing(api, proceeding.code, null);
    expect(await alerts(api)).toEqual([]);
    const done = await handEvent(api, proceeding.code, '2027-03-20', { type: 'deadline', channel: 'telematic' });
    await api.post(`/events/${done.code}/done`, { version: 1, status: 'done', date: '2027-03-02' });
    expect(pairs(await alerts(api))).toEqual([`${done.code}:receipt_to_archive`]);
    expect([pec.code, none.code]).not.toContain(done.code);
  });

  it('counts a court\'s holiday out, from its proceeding\'s court', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const { code } = await filing(api, proceeding.code);
    expect(pairs(await alerts(api, '2027-03-09T09:00:00Z'))).toEqual([`${code}:receipt_missing`, `${code}:receipt_to_archive`]);
    const put = await api.put('/holidays', { items: [{ date: '2027-03-04', label: 'Patrono', court: 'Tribunale di Roma' }] });
    expect(put.status).toBe(200);
    expect(pairs(await alerts(api, '2027-03-09T09:00:00Z'))).toEqual([`${code}:receipt_to_archive`]);
    expect(pairs(await alerts(api, '2027-03-10T09:00:00Z'))).toEqual([`${code}:receipt_missing`, `${code}:receipt_to_archive`]);
  });
});

describe.skipIf(!onLocalFile)('the marks come with an alert and never raise one', () => {
  it('shows an unvalidated rule on the alert of an event within its notice days, and no alert for it far away', async () => {
    const api = await lawyer();
    await api.post('/rules', { code: 'MIA-REGOLA-12', description: 'Un termine dello studio', reference: 'prassi', direction: 'forward', quantity: 12, unit: 'days', summerSuspension: true, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false });
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2027-03-10');
    const computed = await computedEvent(api, proceeding.code, origin.code, 'MIA-REGOLA-12');
    expect(computed.computedDate).toBe('2027-03-22');
    // The hearing it counts from is over: it raises nothing of its own.
    expect((await api.post(`/events/${origin.code}/held`, { version: 1, outcome: 'Rinvio' })).status).toBe(200);
    expect(computed.marks.map((mark: { code: string }) => mark.code)).toContain('rule-unvalidated');
    // Twelve days away: the mark alone is no alert.
    expect(await alerts(api)).toEqual([]);
    // Four days away: the alert shows the mark.
    const list = await alerts(api, '2027-03-18T09:00:00Z');
    expect(pairs(list)).toEqual([`${computed.code}:due`]);
    expect(list[0].event.marks.map((mark) => mark.code)).toContain('rule-unvalidated');
    // Validated, the mark goes, the alert stays.
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedBy: 'Avv. Bianchi' })).status).toBe(200);
    const validated = await alerts(api, '2027-03-18T09:00:00Z');
    expect(pairs(validated)).toEqual([`${computed.code}:due`]);
    expect(validated[0].event.marks.map((mark) => mark.code)).not.toContain('rule-unvalidated');
  });

  it('shows «sospensione non indicata» on the alert, and none when the date is far', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, {}, { summerSuspension: null });
    const origin = await handEvent(api, proceeding.code, '2027-09-20');
    const computed = await computedEvent(api, proceeding.code, origin.code, 'COST-CONV-70');
    expect(computed.marks.map((mark: { code: string }) => mark.code)).toContain('suspension-not-stated');
    expect(await alerts(api)).toEqual([]);
    const near = new Date(`${computed.computedDate}T09:00:00Z`);
    near.setUTCDate(near.getUTCDate() - 3);
    const list = await alerts(api, near.toISOString());
    expect(pairs(list)).toEqual([`${computed.code}:due`]);
    expect(list[0].event.marks.map((mark) => mark.code)).toContain('suspension-not-stated');
  });
});

describe.skipIf(!onLocalFile)('the same event in two versions alerts once (spec §6.2)', () => {
  /** A branch holding the same event code, with the date and the state given. */
  async function inBranch(api: Lawyer, practice: { dossierId: string; code: string }, proceeding: { code: string }, event: { code: string }, over: Record<string, unknown> = {}) {
    const main = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const branch = await prisma.workRegister.create({ data: { userId: api.user.id, kind: 'branch', name: 'Ramo prova', parentId: main.id } });
    const p = await prisma.workPractice.create({ data: { registerId: branch.id, dossierId: practice.dossierId, code: practice.code } });
    const a = await prisma.workProceeding.create({ data: { registerId: branch.id, practiceId: p.id, code: proceeding.code } });
    const e = await prisma.workEvent.create({ data: { registerId: branch.id, proceedingId: a.id, code: event.code, type: 'deadline', title: 'Termine', date: '2027-03-12', ...over } });
    return { branch, event: e };
  }

  it('merges it into one alert naming both registers, and keeps apart one with another date or state', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const same = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const moved = await handEvent(api, proceeding.code, '2027-03-13', { type: 'deadline' });
    const drafted = await handEvent(api, proceeding.code, '2027-03-14', { type: 'deadline' });
    const { branch } = await inBranch(api, practice, proceeding, same);
    const p = await prisma.workPractice.findFirstOrThrow({ where: { registerId: branch.id } });
    const a = await prisma.workProceeding.findFirstOrThrow({ where: { registerId: branch.id } });
    await prisma.workEvent.create({ data: { registerId: branch.id, proceedingId: a.id, code: moved.code, type: 'deadline', title: 'Termine', date: '2027-03-15' } });
    await prisma.workEvent.create({ data: { registerId: branch.id, proceedingId: a.id, code: drafted.code, type: 'deadline', title: 'Termine', date: '2027-03-14', status: 'draft' } });
    expect(p.code).toBe(practice.code);

    const list = await alerts(api);
    const byId = new Map(list.map((alert) => [alert.id, alert]));
    expect([...byId.keys()].sort()).toEqual([
      `${same.code}.2027-03-12.to_do.due`, `${moved.code}.2027-03-13.to_do.due`, `${moved.code}.2027-03-15.to_do.due`, `${drafted.code}.2027-03-14.to_do.due`, `${drafted.code}.2027-03-14.draft.due`,
    ].sort());
    expect(byId.get(`${same.code}.2027-03-12.to_do.due`)!.registers.map((register) => register.name)).toEqual(['Registro principale', 'Ramo prova']);
    expect(byId.get(`${moved.code}.2027-03-13.to_do.due`)!.registers).toHaveLength(1);
    expect(byId.get(`${moved.code}.2027-03-15.to_do.due`)!.registers.map((register) => register.name)).toEqual(['Ramo prova']);
  });

  it('merges the term prudently: peremptory if any copy is, the earliest time, and snoozes by the merged term', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const calm = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    await inBranch(api, practice, proceeding, calm, { date: '2027-03-10', peremptory: true });
    const id = `${calm.code}.2027-03-10.to_do.due`;
    const [merged] = await alerts(api);
    expect(merged).toMatchObject({ id, snooze: { latest: null } });
    expect(merged.registers).toHaveLength(2);
    const refused = await snoozeAt(api, id, '2027-03-10T14:00:00Z');
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe('Un termine perentorio nel suo ultimo giorno non si rinvia.');
    expect(await prisma.workAlertState.count({ where: { alertKey: id } })).toBe(0);
  });

  it('merges the earliest time of the copies as the deadline a snooze may not pass', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const late = await handEvent(api, proceeding.code, '2027-03-10', { type: 'hearing', time: '12:00' });
    await inBranch(api, practice, proceeding, late, { type: 'hearing', date: '2027-03-10', time: '11:00' });
    const id = `${late.code}.2027-03-10.to_do.due`;
    expect((await alerts(api))[0].snooze.latest).toBe('2027-03-10T10:00:00.000Z');
    expect((await snoozeAt(api, id, '2027-03-10T10:30:00Z')).status).toBe(409);
    expect((await snoozeAt(api, id, '2027-03-10T09:30:00Z')).status).toBe(200);
  });

  it('alerts for an event that exists only in another active register, and not in an archived one', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-06-01', { type: 'deadline' });
    const { branch } = await inBranch(api, practice, proceeding, { code: 'E-0099' });
    expect(pairs(await alerts(api))).toEqual(['E-0099:due']);
    await prisma.workRegister.update({ where: { id: branch.id }, data: { state: 'archived' } });
    expect(await alerts(api)).toEqual([]);
    expect(e.code).not.toBe('E-0099');
  });

  it('snoozes and marks as shown in every register the alert is in', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const { branch } = await inBranch(api, practice, proceeding, e);
    const id = `${e.code}.2027-03-12.to_do.due`;
    expect((await snoozeAt(api, id, '2027-03-10T14:00:00Z')).status).toBe(200);
    expect(await prisma.workAlertState.count({ where: { alertKey: id, snoozedUntil: { not: null } } })).toBe(2);
    expect((await alerts(api))[0].snoozedUntil).toBe('2027-03-10T14:00:00.000Z');
    const rows = await prisma.workAlertState.findMany({ where: { alertKey: id } });
    expect(rows.map((row: { registerId: string }) => row.registerId)).toContain(branch.id);

    const missed = await missedGet(api, '2027-03-10T15:00:00Z');
    expect(missed.body.alerts).toHaveLength(1);
    expect((await seen(api, undefined, '2027-03-10T15:00:00Z')).body).toEqual({ marked: 1 });
    expect(await prisma.workAlertState.count({ where: { alertKey: id, lastShownAt: { not: null } } })).toBe(2);
    expect((await missedGet(api, '2027-03-10T15:00:00Z')).body.alerts).toEqual([]);
  });
});

describe.skipIf(!onLocalFile)('snoozing (spec §6.3)', () => {
  async function scene(extra: Record<string, unknown>, date = '2027-03-10', name = 'avvocato') {
    const api = await lawyer(name);
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, date, { type: 'deadline', ...extra });
    return { api, code: e.code as string, id: `${e.code}.${date}.to_do.due` };
  }
  const snooze = snoozeAt;

  it('snoozes to a later time the same day: the alert says so, then rings again when it ends', async () => {
    const { api, id } = await scene({});
    const ok = await snooze(api, id, '2027-03-10T14:00:00Z');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id, snoozedUntil: '2027-03-10T14:00:00.000Z' });
    expect((await alerts(api))[0].snoozedUntil).toBe('2027-03-10T14:00:00.000Z');
    expect((await alerts(api, '2027-03-10T14:00:01Z'))[0].snoozedUntil).toBeNull();
    // Again, to another time: the later one stands.
    expect((await snooze(api, id, '2027-03-10T16:00:00Z')).body.snoozedUntil).toBe('2027-03-10T16:00:00.000Z');
    expect(await prisma.workAlertState.count({ where: { alertKey: id } })).toBe(1);
    expect((await prisma.workAlertState.findFirstOrThrow({ where: { alertKey: id } })).version).toBe(2);
  });

  it('takes no clock from the body: a now is refused, and cannot walk round a peremptory term', async () => {
    // The page claims it is the 14th at 08:00 to snooze, until 23:00 that day, a peremptory term due on the 15th; it is the 10th.
    const { api, id } = await scene({ peremptory: true }, '2027-03-15');
    const claimed = await api.post(`/alerts/${id}/snooze`, { until: '2027-03-14T22:00:00Z', now: '2027-03-14T07:00:00Z' });
    expect(claimed.status).toBe(400);
    expect(await prisma.workAlertState.count({ where: { alertKey: id } })).toBe(0);
    // On the server's clock the same request is simply another day.
    expect((await snooze(api, id, '2027-03-14T22:00:00Z')).status).toBe(409);
    expect((await api.post('/alerts/missed/seen', { now: '2027-03-10T09:00:00Z' })).status).toBe(400);
    expect(await prisma.workAlertState.count({ where: { alertKey: id } })).toBe(0);
  });

  it('refuses another day, a time that is not later, and a malformed time', async () => {
    const { api, id } = await scene({}, '2027-03-12');
    const next = await snooze(api, id, '2027-03-11T09:00:00Z');
    expect(next.status).toBe(409);
    expect(next.body.detail).toBe('Si può rinviare solo a un orario dello stesso giorno.');
    const past = await snooze(api, id, '2027-03-10T08:00:00Z');
    expect(past.status).toBe(409);
    expect(past.body.detail).toBe('Si può rinviare solo a un orario successivo a quello attuale.');
    expect((await snooze(api, id, 'dopo pranzo')).status).toBe(400);
    expect((await api.post(`/alerts/${id}/snooze`, {})).status).toBe(400);
    expect((await prisma.workAlertState.count({ where: { alertKey: id } }))).toBe(0);
  });

  it('never goes past the deadline itself: a hearing at noon is snoozed to before noon only', async () => {
    const { api, id } = await scene({ type: 'hearing', time: '12:00' });
    const late = await snooze(api, id, '2027-03-10T11:30:00Z');
    expect(late.status).toBe(409);
    expect(late.body.detail).toBe('Non si può rinviare oltre la scadenza.');
    expect((await snooze(api, id, '2027-03-10T10:30:00Z')).status).toBe(200);
    expect((await alerts(api))[0].snooze.latest).toBe('2027-03-10T11:00:00.000Z');
  });

  it('refuses an alert whose deadline is past', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-08', { type: 'deadline' });
    const id = `${e.code}.2027-03-08.to_do.overdue`;
    expect((await alerts(api))[0]).toMatchObject({ id, snooze: { latest: null } });
    expect((await snooze(api, id, '2027-03-10T14:00:00Z')).status).toBe(409);
  });

  it('never snoozes a peremptory term on its last day, but does the days before', async () => {
    const { api, id } = await scene({ peremptory: true });
    const refused = await snooze(api, id, '2027-03-10T14:00:00Z');
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe('Un termine perentorio nel suo ultimo giorno non si rinvia.');
    expect((await alerts(api))[0].snooze.latest).toBeNull();
    // The day before its last day.
    expect((await snooze(api, id, '2027-03-09T14:00:00Z', '2027-03-09T09:00:00Z')).status).toBe(200);
    // Not peremptory, same day: allowed (above). Peremptory a day ahead: allowed today.
    const ahead = await scene({ peremptory: true }, '2027-03-11', 'avvocato-due');
    expect((await snooze(ahead.api, ahead.id, '2027-03-10T14:00:00Z')).status).toBe(200);
  });

  it('snoozes an alert with no term (no date, a hearing without outcome) within the day', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2027-06-10');
    const noDate = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    await prisma.workEvent.updateMany({ where: { code: noDate.code }, data: { computedDate: null } });
    const id = `${noDate.code}.none.to_do.no_date`;
    expect((await snooze(api, id, '2027-03-10T22:00:00Z')).status).toBe(200);
    expect((await snooze(api, id, '2027-03-10T23:00:00Z')).status).toBe(409);
  });

  it('answers 404 to an alert that is not raised, or an id that is none', async () => {
    const { api, id } = await scene({});
    expect((await snooze(api, 'E-0777.2027-03-10.to_do.due', '2027-03-10T14:00:00Z')).status).toBe(404);
    expect((await snooze(api, id.replace('.due', '.overdue'), '2027-03-10T14:00:00Z')).status).toBe(404);
    expect((await snooze(api, 'nonsense', '2027-03-10T14:00:00Z')).status).toBe(404);
    expect((await snooze(api, `${id}.x`, '2027-03-10T14:00:00Z')).status).toBe(404);
    // Another profile's alert is not found.
    const other = await lawyer('altro-avvocato');
    expect((await snooze(other, id, '2027-03-10T14:00:00Z')).status).toBe(404);
  });

  it('is not counted by the status while it holds', async () => {
    const api = await lawyer();
    fixClock(null);
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2199-06-10');
    const noDate = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    await prisma.workEvent.updateMany({ where: { code: noDate.code }, data: { computedDate: null } });
    expect((await api.get('/status')).body.alerts).toBe(1);
    // The status reads the clock itself: snooze for half a minute from now (not across midnight, where there is nothing to test).
    const now = new Date();
    const until = new Date(now.getTime() + 30_000);
    const sameDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(now) === new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(until);
    if (!sameDay) return;
    const res = await api.post(`/alerts/${noDate.code}.none.to_do.no_date/snooze`, { until: until.toISOString() });
    expect(res.status).toBe(200);
    expect((await api.get('/status')).body.alerts).toBe(0);
  });
});

describe.skipIf(!onLocalFile)('the missed alerts (spec §6.3, «at every start»)', () => {
  it('lists what the page never showed, marks it shown, and lists a new alert again', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const a = await handEvent(api, proceeding.code, '2027-03-08', { type: 'deadline' });
    const b = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const c = await handEvent(api, proceeding.code, '2027-03-13', { type: 'deadline' });
    const missed = async (now = NOW) => ((await missedGet(api, now)).body.alerts as Alert[]).map((alert) => alert.event.code).sort();
    expect(await missed()).toEqual([a.code, b.code, c.code].sort());
    expect((await alerts(api)).every((alert) => !alert.shown)).toBe(true);

    const some = await seen(api, [`${a.code}.2027-03-08.to_do.overdue`, 'E-0777.none.to_do.due']);
    expect(some.body).toEqual({ marked: 1 });
    expect(await missed()).toEqual([b.code, c.code].sort());
    expect((await alerts(api)).find((alert) => alert.event.code === a.code)!.shown).toBe(true);

    expect((await seen(api, undefined)).body).toEqual({ marked: 2 });
    expect(await missed()).toEqual([]);
    expect((await seen(api, undefined)).body).toEqual({ marked: 0 });
    // Shown alerts stay in the list, shown; the next day of the same window does not make them missed again.
    expect(await alerts(api, '2027-03-11T09:00:00Z')).toHaveLength(3);
    expect(await missed('2027-03-11T09:00:00Z')).toEqual([]);

    // A new one, and one that became overdue (another alert, never shown) are missed.
    const d = await handEvent(api, proceeding.code, '2027-03-14', { type: 'deadline' });
    expect(await missed()).toEqual([d.code]);
    const overdueB = await missed('2027-03-13T09:00:00Z');
    expect(overdueB).toContain(b.code);
    expect(overdueB).toContain(d.code);
  });

  it('leaves out a snoozed alert, which is not marked either, until its snooze ends', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    const id = `${e.code}.2027-03-10.to_do.due`;
    expect((await snoozeAt(api, id, '2027-03-10T14:00:00Z')).status).toBe(200);
    expect((await missedGet(api)).body.alerts).toEqual([]);
    expect((await seen(api, undefined)).body).toEqual({ marked: 0 });
    expect((await missedGet(api, '2027-03-10T14:30:00Z')).body.alerts).toHaveLength(1);
  });

  it('refuses a body that names more than it should', async () => {
    const api = await lawyer();
    expect((await api.post('/alerts/missed/seen', { everything: true })).status).toBe(400);
    expect((await api.post('/alerts/missed/seen', { ids: 'E-0001' })).status).toBe(400);
  });
});
