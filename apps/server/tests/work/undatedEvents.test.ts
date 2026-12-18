import { describe, expect, it } from 'vitest';
import { addMember, changesOf, computedEvent, fixClock, handEvent, lawyer, made, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';

resetClockAfterEach();

/**
 * Events without a date (T199, the owner's decision of 18 Dec 2026): the app admits an event with neither a date nor a
 * computation, as the firm's own register does, and says «Senza data» until it has one. What each surface does with a null
 * date. The exports, the practice folder and the AI applications' channel have their cases in their own files.
 */

const TODAY = '2027-03-10';
const NOW = '2027-03-10T09:00:00Z'; // 10:00 in Rome

/** An event with neither a date nor an origin. */
async function undated(api: Lawyer, proceeding: string, extra: Record<string, unknown> = {}) {
  const res = await api.post('/events', { proceeding, type: 'deadline', title: 'Da datare', ...extra });
  expect(res.status).toBe(201);
  return res.body;
}
const codes = (body: { events: Array<{ code: string }> }) => body.events.map((event) => event.code);
const ownTask = (eventCode: string) => prisma.task.findFirstOrThrow({ where: { isEventTask: true, workEvent: { code: eventCode } } });

describe.skipIf(!onLocalFile)('creating an undated event', () => {
  it('takes an event with neither a date nor an origin: no day, no days left, the «Senza data» alarm, and a log of what was written', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/events', { proceeding: proceeding.code, type: 'hearing', title: 'Udienza da fissare' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      date: null, time: null, origin: null, rule: null, manualOverride: null, computedDate: null, effectiveDate: null, daysLeft: null,
      status: 'to_do', open: true, alarm: { code: 'no_date', text: 'Senza data' }, version: 1, openTasks: [], taskWarnings: [],
    });
    expect((await api.get(`/events/${res.body.code}`)).body).toMatchObject({ date: null, effectiveDate: null, alarm: { code: 'no_date' } });
    expect((await changesOf('event', res.body.code)).map(([field]) => field)).toEqual(expect.arrayContaining(['title', 'type']));
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: res.body.code } })).date).toBeNull();
    // Its own task (the impegno) is made as for any event, and has no day either.
    const task = await ownTask(res.body.code);
    expect(task).toMatchObject({ title: 'Udienza da fissare', plannedDate: null, dueDate: null, completedAt: null });
  });

  it('still refuses both a date and an origin, a rule without an origin, an origin without a rule, and a time with no date', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-06-10');
    const base = { proceeding: proceeding.code, type: 'deadline', title: 'x' };
    const both = await api.post('/events', { ...base, date: '2027-03-10', origin: h.code, rule: 'MEM-171TER-1' });
    expect(both.status).toBe(400);
    expect(both.body.detail).toContain('non entrambe');
    expect((await api.post('/events', { ...base, rule: 'MEM-171TER-1' })).status).toBe(400);
    expect((await api.post('/events', { ...base, origin: h.code })).status).toBe(400);
    const timed = await api.post('/events', { ...base, time: '10:00' });
    expect(timed.status).toBe(400);
    expect(timed.body.detail).toContain("L'ora si indica solo con una data scritta a mano.");
    expect(await prisma.workEvent.count()).toBe(1);
  });

  it('is no origin to compute from: the engine asks for its date first, in words', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const none = await undated(api, proceeding.code, { type: 'hearing' });
    const res = await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'Memoria', origin: none.code, rule: 'MEM-171TER-1' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('Un termine non si calcola da un evento senza data: scrivere prima la data di quello di partenza.');
    expect(await prisma.workEvent.count()).toBe(1);
  });
});

describe.skipIf(!onLocalFile)('dating and undating an event', () => {
  it('dates an undated event: its task takes the day, the alarm goes, events can be computed from it', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await undated(api, proceeding.code, { type: 'hearing' });
    const res = await api.patch(`/events/${e.code}`, { version: 1, date: '2027-06-10', time: '09:30' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: '2027-06-10', time: '09:30', effectiveDate: '2027-06-10', alarm: null, version: 2 });
    expect(await changesOf('event', e.code)).toContainEqual(['date', null, '2027-06-10']);
    const task = await ownTask(e.code);
    expect(task.dueDate?.toISOString().slice(0, 10)).toBe('2027-06-10');
    expect(task.plannedDate?.toISOString().slice(0, 10)).toBe('2027-06-10');
    expect((await computedEvent(api, proceeding.code, e.code, 'MEM-171TER-1')).computedDate).not.toBeNull();
  });

  it('undates a hand-dated event: the day goes from the event and from its task, with the time, and the log says it', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-06-10', { type: 'deadline' });
    const res = await api.patch(`/events/${e.code}`, { version: 1, date: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: null, effectiveDate: null, daysLeft: null, alarm: { code: 'no_date' }, version: 2 });
    expect(await changesOf('event', e.code)).toContainEqual(['date', '2027-06-10', null]);
    expect(await ownTask(e.code)).toMatchObject({ plannedDate: null, dueDate: null });
  });

  it('refuses an undated event that keeps a time of day, and one that other events are computed from', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const timed = await handEvent(api, proceeding.code, '2027-06-10', { time: '09:30' });
    const refused = await api.patch(`/events/${timed.code}`, { version: 1, date: null });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toBe("L'ora si indica solo con una data scritta a mano.");
    // With the time cleared in the same write it goes.
    expect((await api.patch(`/events/${timed.code}`, { version: 1, date: null, time: null })).status).toBe(200);
    expect((await api.patch(`/events/${timed.code}`, { version: 2, time: '10:00' })).status).toBe(400);

    const origin = await handEvent(api, proceeding.code, '2027-06-10');
    await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    const held = await api.patch(`/events/${origin.code}`, { version: 1, date: null });
    expect(held.status).toBe(400);
    expect(held.body.detail).toBe('Altri eventi si calcolano da questo: non può restare senza data.');
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: origin.code } })).date).toBe('2027-06-10');
  });

  it('turns a computed event into an undated one by dropping its origin and rule, and refuses a rule with no origin', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2027-06-10');
    const term = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    const lone = await api.patch(`/events/${term.code}`, { version: 1, origin: null });
    expect(lone.status).toBe(400);
    const res = await api.patch(`/events/${term.code}`, { version: 1, origin: null, rule: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: null, origin: null, rule: null, computedDate: null, manualOverride: null, effectiveDate: null, alarm: { code: 'no_date' } });
    const row = await prisma.workEvent.findFirstOrThrow({ where: { code: term.code } });
    expect(row).toMatchObject({ date: null, originEventId: null, ruleCode: null, computedDate: null, computedBy: null });
    expect(await ownTask(term.code)).toMatchObject({ plannedDate: null, dueDate: null });
  });

  it('closes, reopens, trashes and restores an undated event, and postpones an undated hearing to a day', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const deadline = await undated(api, proceeding.code);
    const done = await api.post(`/events/${deadline.code}/done`, { version: 1, status: 'done', date: '2027-03-09' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'done', open: false, alarm: null, doneDate: '2027-03-09' });
    expect((await api.patch(`/events/${deadline.code}`, { version: 2, status: 'to_do' })).body).toMatchObject({ open: true, alarm: { code: 'no_date' } });
    expect((await api.post(`/events/${deadline.code}/done`, { version: 3, status: 'not_due' })).status).toBe(200);

    const trashed = await undated(api, proceeding.code);
    expect((await api.del(`/events/${trashed.code}?version=1`)).status).toBe(200);
    const back = await api.post(`/events/${trashed.code}/restore`, { version: 2 });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ date: null, alarm: { code: 'no_date' } });

    const hearing = await undated(api, proceeding.code, { type: 'hearing' });
    const moved = await api.post(`/events/${hearing.code}/postpone`, { version: 1, date: '2027-05-05', time: '10:00' });
    expect(moved.status).toBe(200);
    expect(moved.body.event).toMatchObject({ status: 'postponed', date: null });
    expect(moved.body.nextHearing).toMatchObject({ date: '2027-05-05', time: '10:00', alarm: null });
  });

  it('takes a hearing held with its outcome and a check looked at again, with no date, and a payment on an undated instalment', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const hearing = await undated(api, proceeding.code, { type: 'hearing' });
    const held = await api.post(`/events/${hearing.code}/held`, { version: 1, outcome: 'Rinvio per precisazioni', nextHearing: { date: '2027-07-07' } });
    expect(held.status).toBe(200);
    expect(held.body.event).toMatchObject({ status: 'held', alarm: null });
    const check = await undated(api, proceeding.code, { type: 'check' });
    const rechecked = await api.post(`/events/${check.code}/recheck`, { version: 1, recheckOn: '2027-04-01' });
    expect(rechecked.status).toBe(200);
    expect(rechecked.body).toMatchObject({ recheckOn: '2027-04-01', effectiveDate: null, alarm: { code: 'no_date' } });
    const instalment = await undated(api, proceeding.code, { expectedAmountCents: 10000 });
    const paid = await api.post(`/events/${instalment.code}/payment`, { version: 1, date: '2027-03-09', amount: 4000, full: false });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ paidAmountCents: 4000, effectiveDate: null, alarm: { code: 'no_date' } });
  });
});

describe.skipIf(!onLocalFile)('what an undated event cannot do', () => {
  it('does not lose the series of a repeating check: its date is not taken away (400), through the event and through its impegno', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const made_ = await api.post('/impegni', { kind: 'check', title: 'Controllo periodico', proceeding: proceeding.code, event: { date: '2027-04-01' }, recurrence: 'FREQ=WEEKLY' });
    expect(made_.status).toBe(201);
    const code = made_.body.event.code as string;
    const direct = await api.patch(`/events/${code}`, { version: 1, date: null });
    expect(direct.status).toBe(400);
    expect(direct.body.detail).toBe('Una verifica che si ripete ha bisogno di una data.');
    const viaImpegno = await api.patch(`/impegni/${made_.body.task.id}`, { event: { date: null } });
    expect(viaImpegno.status).toBe(400);
    expect(viaImpegno.body.detail).toBe('Una verifica che si ripete ha bisogno di una data.');
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code } })).toMatchObject({ date: '2027-04-01', version: 1 });
    expect((await ownTask(code)).recurrence).toBe('FREQ=WEEKLY');
    // Once it no longer repeats, the day may go.
    expect((await api.patch(`/impegni/${made_.body.task.id}`, { recurrence: null })).status).toBe(200);
    expect((await api.patch(`/events/${code}`, { version: 1, date: null })).status).toBe(200);
  });

  it('cannot bring a computed term back from the trash once its origin has lost its date: 409 and nothing written', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const origin = await handEvent(api, proceeding.code, '2027-06-10');
    const term = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    expect((await api.del(`/events/${term.code}?version=${term.version}`)).status).toBe(200);
    // Nothing live is computed from the origin now: its day may go.
    expect((await api.patch(`/events/${origin.code}`, { version: 1, date: null })).status).toBe(200);
    const before = await prisma.workEvent.findFirstOrThrow({ where: { code: term.code } });
    const changes = await prisma.workChange.count();
    const res = await api.post(`/events/${term.code}/restore`, { version: before.version });
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe("L'evento di partenza non ha una data scritta a mano.");
    const after = await prisma.workEvent.findFirstOrThrow({ where: { code: term.code } });
    expect(after).toMatchObject({ deletedAt: before.deletedAt, version: before.version, computedDate: before.computedDate });
    expect(await prisma.workChange.count()).toBe(changes);
  });
});

describe.skipIf(!onLocalFile)('an undated event as an impegno', () => {
  it('is made, read, dated through its impegno and closed, and a repeating check still needs a day', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'deadline', title: 'Termine da fissare', proceeding: proceeding.code });
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({ date: null, effectiveDate: null, alarm: { code: 'no_date' } });
    expect(res.body.task).toMatchObject({ planned_date: null, due_date: null, is_event_task: true });
    const id = res.body.task.id as string;
    expect((await api.get(`/impegni/${id}`)).body.event).toMatchObject({ date: null, effectiveDate: null });
    expect((await api.get('/impegni?undated=true')).body.tasks.map((task: { id: string }) => task.id)).toEqual([]);

    const repeating = await api.post('/impegni', { kind: 'check', title: 'Controllo', practice: practice.code, recurrence: 'FREQ=WEEKLY' });
    expect(repeating.status).toBe(400);
    expect(repeating.body.detail).toBe('Una verifica che si ripete ha bisogno di una data.');

    const dated = await api.patch(`/impegni/${id}`, { event: { date: '2027-08-01' } });
    expect(dated.status).toBe(200);
    expect(dated.body.event).toMatchObject({ date: '2027-08-01', effectiveDate: '2027-08-01', alarm: null });
    expect(dated.body.task).toMatchObject({ planned_date: '2027-08-01', due_date: '2027-08-01' });
    const undone = await api.patch(`/impegni/${id}`, { event: { date: null } });
    expect(undone.body.event).toMatchObject({ date: null, alarm: { code: 'no_date' } });
    expect(undone.body.task).toMatchObject({ planned_date: null, due_date: null });
    const closed = await api.post(`/impegni/${id}/complete`, { event: { status: 'not_due' } });
    expect(closed.status).toBe(200);
    expect(closed.body.event).toMatchObject({ status: 'not_due', open: false, alarm: null });
  });
});

describe.skipIf(!onLocalFile)('the alerts of an undated event', () => {
  it('raises «Senza data» for an open one, named with «none» for its day, and not for a closed one or one of a closed practice', async () => {
    const api = await lawyer();
    fixClock(NOW);
    const { practice, proceeding } = await made(api);
    const open = await undated(api, proceeding.code);
    const closed = await undated(api, proceeding.code);
    await api.post(`/events/${closed.code}/done`, { version: 1, status: 'done', date: '2027-03-09' });
    const res = await api.get('/alerts');
    expect(res.status).toBe(200);
    expect(res.body.alerts).toHaveLength(1);
    expect(res.body.alerts[0]).toMatchObject({ id: `${open.code}.none.to_do.no_date`, kind: 'no_date', state: 'to_do', effectiveDate: null, daysLeft: null });
    expect(res.body.alerts[0].event.code).toBe(open.code);
    expect((await api.get('/alerts/missed')).body.alerts).toHaveLength(1);
    expect((await api.get('/status')).body.alerts).toBe(1);
    // It snoozes within the day, like any alert with no term.
    expect((await api.post(`/alerts/${open.code}.none.to_do.no_date/snooze`, { until: '2027-03-10T12:00:00Z' })).status).toBe(200);
    expect((await api.get('/alerts')).body.alerts[0].snoozedUntil).toBe('2027-03-10T12:00:00.000Z');

    await api.patch(`/practices/${practice.code}`, { version: practice.version, status: 'closed' });
    expect((await api.get('/alerts')).body.alerts).toEqual([]);
  });

  it('is gone with the alert once the event has a date, and a past date raises «Scaduto» instead', async () => {
    const api = await lawyer();
    fixClock(NOW);
    const { proceeding } = await made(api);
    const e = await undated(api, proceeding.code);
    expect((await api.get('/alerts')).body.alerts.map((alert: { kind: string }) => alert.kind)).toEqual(['no_date']);
    await api.patch(`/events/${e.code}`, { version: 1, date: '2027-03-30' });
    expect((await api.get('/alerts')).body.alerts).toEqual([]);
    await api.patch(`/events/${e.code}`, { version: 2, date: '2027-03-01' });
    expect((await api.get('/alerts')).body.alerts.map((alert: { kind: string }) => alert.kind)).toEqual(['overdue']);
  });

  it('puts «Senza data» after what is overdue and before what is only due, on the page\'s order', async () => {
    const api = await lawyer();
    fixClock(NOW);
    const { proceeding } = await made(api);
    const due = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const none = await undated(api, proceeding.code);
    const overdue = await handEvent(api, proceeding.code, '2027-03-08', { type: 'deadline' });
    const kinds = (await api.get('/alerts')).body.alerts.map((alert: { kind: string; event: { code: string } }) => `${alert.event.code}:${alert.kind}`);
    expect(kinds).toEqual([`${overdue.code}:overdue`, `${none.code}:no_date`, `${due.code}:due`]);
  });
});

describe.skipIf(!onLocalFile)('the views with an undated event', () => {
  it('shows it in the week (Agenda), after the dated ones, with its alarm, and in the alarms; in the acts if it is a deadline', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const dated = await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const none = await undated(api, proceeding.code);
    const hearing = await undated(api, proceeding.code, { type: 'hearing' });
    const week = (await api.get(`/views/week?today=${TODAY}`)).body;
    expect(codes(week)).toEqual([dated.code, none.code, hearing.code]);
    expect(week.events[1]).toMatchObject({ effectiveDate: null, daysLeft: null, open: true, alarm: { code: 'no_date', text: 'Senza data' } });
    expect(codes((await api.get(`/views/alarms?today=${TODAY}`)).body)).toEqual([none.code, hearing.code]);
    expect(codes((await api.get(`/views/acts?today=${TODAY}`)).body)).toEqual([dated.code, none.code]);
    // A closed one is out of the week and the alarms.
    await api.post(`/events/${none.code}/done`, { version: 1, status: 'not_due' });
    expect(codes((await api.get(`/views/week?today=${TODAY}`)).body)).toEqual([dated.code, hearing.code]);
  });

  it('leaves it out of the month, which is days, and of the interval of impegni, and lists it in the member\'s and the area\'s views', async () => {
    const api = await lawyer();
    const owner = await addMember(api, 'Bianchi');
    const { proceeding } = await made(api, { responsibleMemberId: owner });
    await api.put('/lists/proceeding-types', { items: [{ value: 'Giudizio ordinario', area: 'judicial' }] });
    const none = await undated(api, proceeding.code);
    const month = (await api.get(`/views/month?month=2027-03&today=${TODAY}`)).body;
    expect(month.days.flatMap((day: { events: unknown[] }) => day.events)).toEqual([]);
    expect(codes((await api.get('/impegni?from=2027-03-01&to=2027-03-31')).body)).toEqual([]);
    expect(codes((await api.get(`/views/person/${owner}?today=${TODAY}`)).body)).toEqual([none.code]);
    expect((await api.get(`/events?status=to_do`)).body.events.map((event: { code: string }) => event.code)).toEqual([none.code]);
  });

  it('is the practice\'s alarm, never its next event, and sorts after the dated events in the card', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const none = await undated(api, proceeding.code);
    const later = await handEvent(api, proceeding.code, '2027-05-01', { type: 'deadline' });
    const card = (await api.get(`/views/practice/${practice.code}?today=${TODAY}`)).body;
    expect(card.events.map((event: { code: string }) => event.code)).toEqual([later.code, none.code]);
    expect(card.nextEvent).toMatchObject({ code: later.code, effectiveDate: '2027-05-01' });
    expect(card.alarm).toMatchObject({ code: 'no_date', text: 'Senza data' });
    // Only an undated event: no next event, the alarm says so.
    const alone = await made(api);
    await undated(api, alone.proceeding.code);
    const aloneCard = (await api.get(`/views/practice/${alone.practice.code}?today=${TODAY}`)).body;
    expect(aloneCard.nextEvent).toBeNull();
    expect(aloneCard.alarm).toMatchObject({ code: 'no_date' });
  });
});

describe.skipIf(!onLocalFile)('the events list and the practice list', () => {
  it('lists an undated event with its null date, as the page\'s order by deadline reads it', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const none = await undated(api, proceeding.code);
    const list = (await api.get('/events?practice=' + practice.code)).body.events;
    expect(list).toEqual([expect.objectContaining({ code: none.code, date: null, effectiveDate: null, daysLeft: null, open: true, alarm: expect.objectContaining({ code: 'no_date' }) })]);
    // The practice list itself carries no deadline: the list by deadline is the page's, read from these events (see the report of T199).
    const practices = (await api.get('/practices')).body.practices as Array<Record<string, unknown>>;
    expect(practices.map((row) => row.code)).toEqual([practice.code]);
    expect(practices[0]).not.toHaveProperty('nextEvent');
  });
});
