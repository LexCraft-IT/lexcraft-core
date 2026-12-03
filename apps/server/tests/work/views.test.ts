import { describe, expect, it } from 'vitest';
import { computedEvent, handEvent, lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

/** The views (spec §7.2), on the 1st of March 2027 (a Monday): 14 days is the 15th, 30 days the 31st. */
const TODAY = '2027-03-01';
const codes = (body: { events: Array<{ code: string }> }) => body.events.map((event) => event.code);

async function scene(api: Lawyer) {
  const { practice, proceeding } = await made(api, { responsible: 'Bianchi' });
  const code = proceeding.code as string;
  const e = {
    hearing14: await handEvent(api, code, '2027-03-15', { title: 'Udienza a 14 giorni' }),
    hearing15: await handEvent(api, code, '2027-03-16', { title: 'Udienza a 15 giorni' }),
    deadline30: await handEvent(api, code, '2027-03-31', { type: 'deadline', title: 'Scadenza a 30 giorni' }),
    deadline31: await handEvent(api, code, '2027-04-01', { type: 'deadline', title: 'Scadenza a 31 giorni' }),
    overdue: await handEvent(api, code, '2027-02-20', { type: 'deadline', title: 'Scaduta' }),
    hearingPast: await handEvent(api, code, '2027-02-25', { title: 'Udienza passata' }),
    today: await handEvent(api, code, TODAY, { type: 'check', title: 'Oggi' }),
  };
  return { practice, proceeding, e };
}

describe.skipIf(!onLocalFile)('the week', () => {
  it('lists open events with an alarm, hearings within 14 days and the others within 30, by date', async () => {
    const api = await lawyer();
    const { e } = await scene(api);
    const week = (await api.get(`/views/week?today=${TODAY}`)).body;
    expect(week).toMatchObject({ today: TODAY, hearingDays: 14, otherDays: 30 });
    expect(codes(week)).toEqual([e.overdue.code, e.hearingPast.code, e.today.code, e.hearing14.code, e.deadline30.code]);
    const byCode = Object.fromEntries(week.events.map((event: { code: string }) => [event.code, event]));
    expect(byCode[e.overdue.code].alarm).toMatchObject({ code: 'overdue', text: 'Scaduto', daysPast: 9 });
    expect(byCode[e.hearingPast.code].alarm).toMatchObject({ code: 'hearing_without_outcome' });
    expect(byCode[e.hearing14.code]).toMatchObject({ alarm: null, daysLeft: 14, open: true });
    expect(byCode[e.today.code].daysLeft).toBe(0);
  });

  it('leaves out closing states and every event of a closed practice', async () => {
    const api = await lawyer();
    const { e, practice } = await scene(api);
    await api.post(`/events/${e.overdue.code}/done`, { version: 1, status: 'filed', date: '2027-02-28' });
    await api.post(`/events/${e.hearingPast.code}/held`, { version: 1, outcome: 'Rinvio' });
    await api.post(`/events/${e.deadline30.code}/done`, { version: 1, status: 'not_due' });
    expect(codes((await api.get(`/views/week?today=${TODAY}`)).body)).toEqual([e.today.code, e.hearing14.code]);
    const closed = await api.patch(`/practices/${practice.code}`, { version: practice.version, status: 'closed' });
    expect(closed.status).toBe(200);
    expect(codes((await api.get(`/views/week?today=${TODAY}`)).body)).toEqual([]);
    expect(codes((await api.get(`/views/alarms?today=${TODAY}`)).body)).toEqual([]);
    expect((await api.get('/status')).body.alerts).toBe(0);
    // The month still shows them: it is the calendar, with each event's own `open`.
    const month = (await api.get(`/views/month?month=2027-03&today=${TODAY}`)).body;
    expect(month.days.flatMap((day: { events: Array<{ open: boolean }> }) => day.events).every((event: { open: boolean }) => event.open === false)).toBe(true);
  });

  it('leaves out events of a practice, proceeding or event in the trash', async () => {
    const api = await lawyer();
    const { e, proceeding } = await scene(api);
    await api.del(`/events/${e.today.code}?version=1`);
    expect(codes((await api.get(`/views/week?today=${TODAY}`)).body)).not.toContain(e.today.code);
    await api.del(`/proceedings/${proceeding.code}?version=1`);
    expect(codes((await api.get(`/views/week?today=${TODAY}`)).body)).toEqual([]);
  });

  it('answers 400 to a day that is not one, and defaults to today in Rome', async () => {
    const api = await lawyer();
    expect((await api.get('/views/week?today=2027-02-30')).status).toBe(400);
    const res = await api.get('/views/week');
    expect(res.body.today).toMatch(/^\d{4}-\d\d-\d\d$/);
  });
});

describe.skipIf(!onLocalFile)('alarms and the status', () => {
  it('lists the events that raise one: a date past, a hearing without outcome, no date, a held hearing with no outcome', async () => {
    const api = await lawyer();
    const { e, proceeding } = await scene(api);
    const origin = await handEvent(api, proceeding.code, '2027-06-10');
    const computed = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    // No date at all: a computed event whose computation was lost.
    await prisma.workEvent.updateMany({ where: { code: computed.code }, data: { computedDate: null } });
    // A hearing held with no outcome written (the action would not allow it for a judicial hearing).
    await prisma.workEvent.updateMany({ where: { code: e.hearing15.code }, data: { status: 'held' } });
    const alarms = (await api.get(`/views/alarms?today=${TODAY}`)).body;
    const byCode = Object.fromEntries(alarms.events.map((event: { code: string; alarm: { code: string } }) => [event.code, event.alarm.code]));
    expect(byCode).toEqual({
      [e.overdue.code]: 'overdue',
      [e.hearingPast.code]: 'hearing_without_outcome',
      [e.hearing15.code]: 'held_without_outcome',
      [computed.code]: 'no_date',
    });
    expect(alarms.events[alarms.events.length - 1].code).toBe(computed.code);
  });

  it('counts the alarms in the status, whatever day it is', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2199-12-31', { type: 'deadline' });
    expect((await api.get('/status')).body.alerts).toBe(0);
    await handEvent(api, proceeding.code, '1990-01-01', { type: 'deadline' });
    expect((await api.get('/status')).body.alerts).toBe(1);
    const origin = await handEvent(api, proceeding.code, '2199-06-10');
    const computed = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    await prisma.workEvent.updateMany({ where: { code: computed.code }, data: { computedDate: null } });
    expect((await api.get('/status')).body.alerts).toBe(2);
  });
});

describe.skipIf(!onLocalFile)('month, acts, the card, by person, by area', () => {
  it('shows 42 days from the first of the month, with the events on their effective day', async () => {
    const api = await lawyer();
    const { e } = await scene(api);
    const month = (await api.get(`/views/month?month=2027-03&today=${TODAY}`)).body;
    expect(month).toMatchObject({ first: '2027-03-01', last: '2027-04-11', area: null });
    expect(month.days).toHaveLength(42);
    expect(month.days[0].date).toBe('2027-03-01');
    expect(month.days[41].date).toBe('2027-04-11');
    const on = (date: string) => month.days.find((day: { date: string }) => day.date === date).events.map((event: { code: string }) => event.code);
    expect(on('2027-03-15')).toEqual([e.hearing14.code]);
    expect(on('2027-04-01')).toEqual([e.deadline31.code]);
    expect(on('2027-03-01')).toEqual([e.today.code]);
    // The overdue ones of February are before the first: not in this month's grid.
    const all = month.days.flatMap((day: { events: Array<{ code: string }> }) => day.events.map((event) => event.code));
    expect(all).not.toContain(e.overdue.code);
    // February's grid starts on 1 February and holds the overdue ones.
    const february = (await api.get(`/views/month?month=2027-02&today=${TODAY}`)).body;
    expect(february.last).toBe('2027-03-14');
    expect(february.days.flatMap((day: { events: Array<{ code: string }> }) => day.events.map((event) => event.code))).toEqual(expect.arrayContaining([e.overdue.code, e.hearingPast.code]));
    expect((await api.get('/views/month?month=2027-13')).status).toBe(400);
    // A computed event is on its computed day, an overridden one on its override.
    const computed = await computedEvent(api, 'P-001-A', e.hearing14.code, 'MEM-171TER-3');
    expect(computed.computedDate).toBe('2027-03-05');
    expect((await api.get(`/views/month?month=2027-03&today=${TODAY}`)).body.days.find((day: { date: string }) => day.date === '2027-03-05').events.map((event: { code: string }) => event.code)).toEqual([computed.code]);
  });

  it('filters the month by the area of the proceeding\'s type', async () => {
    const api = await lawyer();
    await api.put('/lists/proceeding_types', { items: [{ value: 'Giudizio ordinario', extra: { area: 'judicial' } }, { value: 'Mediazione', extra: { area: 'out_of_court' } }] });
    const { proceeding } = await made(api);
    const mediation = await api.post('/proceedings', { practice: 'P-001', type: 'Mediazione' });
    const judicial = await handEvent(api, proceeding.code, '2027-03-15');
    const oop = await handEvent(api, mediation.body.code, '2027-03-16');
    const ids = (area: string) => (response: { body: { days: Array<{ events: Array<{ code: string }> }> } }) => response.body.days.flatMap((day) => day.events.map((event) => event.code));
    expect(ids('judicial')(await api.get(`/views/month?month=2027-03&area=judicial&today=${TODAY}`))).toEqual([judicial.code]);
    expect(ids('out_of_court')(await api.get(`/views/month?month=2027-03&area=out_of_court&today=${TODAY}`))).toEqual([oop.code]);
    expect(ids('')(await api.get(`/views/month?month=2027-03&today=${TODAY}`))).toEqual([judicial.code, oop.code]);
    expect((await api.get(`/views/month?month=2027-03&area=enforcement&today=${TODAY}`)).body.days.flatMap((day: { events: unknown[] }) => day.events)).toEqual([]);
    expect((await api.get('/views/month?area=nowhere')).status).toBe(400);
  });

  it('lists the acts: the open deadlines, in date order', async () => {
    const api = await lawyer();
    const { e } = await scene(api);
    await api.post(`/events/${e.deadline30.code}/done`, { version: 1, status: 'filed', date: '2027-03-02' });
    expect(codes((await api.get(`/views/acts?today=${TODAY}`)).body)).toEqual([e.overdue.code, e.deadline31.code]);
  });

  it('gives a practice\'s card: its next event, its alarm, its proceedings and diary', async () => {
    const api = await lawyer();
    const { e } = await scene(api);
    await api.post('/diary', { practice: 'P-001', text: 'Prima nota', date: '2027-02-01' });
    await api.post('/diary', { practice: 'P-001', text: 'Seconda nota', date: '2027-02-15' });
    const card = (await api.get(`/views/practice/P-001?today=${TODAY}`)).body;
    expect(card.practice).toMatchObject({ code: 'P-001' });
    expect(card.proceedings.map((p: { code: string }) => p.code)).toEqual(['P-001-A']);
    expect(card.events).toHaveLength(7);
    expect(card.nextEvent).toEqual({ code: e.today.code, title: 'Oggi', effectiveDate: TODAY, daysLeft: 0 });
    expect(card.alarm).toMatchObject({ code: 'overdue' });
    expect(card.diary.map((entry: { text: string }) => entry.text)).toEqual(['Seconda nota', 'Prima nota']);
    expect((await api.get('/views/practice/P-099')).status).toBe(404);
  });

  it('groups the open events by person (the event\'s, or else the practice\'s) and by area', async () => {
    const api = await lawyer();
    await api.put('/lists/proceeding_types', { items: [{ value: 'Giudizio ordinario', extra: { area: 'judicial' } }] });
    const { proceeding } = await made(api, { responsible: 'Bianchi' });
    const mine = await handEvent(api, proceeding.code, '2027-03-05', { type: 'deadline', responsible: 'Verdi' });
    const inherits = await handEvent(api, proceeding.code, '2027-03-06', { type: 'deadline' });
    const closed = await handEvent(api, proceeding.code, '2027-03-07', { type: 'deadline', responsible: 'Verdi' });
    await api.post(`/events/${closed.code}/done`, { version: 1, status: 'done', date: '2027-03-01' });
    expect(codes((await api.get(`/views/person/Verdi?today=${TODAY}`)).body)).toEqual([mine.code]);
    expect(codes((await api.get(`/views/person/Bianchi?today=${TODAY}`)).body)).toEqual([inherits.code]);
    expect(codes((await api.get(`/views/person/Nessuno?today=${TODAY}`)).body)).toEqual([]);
    expect((await api.get(`/views/person/Verdi?today=${TODAY}`)).body.person).toBe('Verdi');
    expect(codes((await api.get(`/views/area/judicial?today=${TODAY}`)).body)).toEqual([mine.code, inherits.code]);
    expect(codes((await api.get(`/views/area/enforcement?today=${TODAY}`)).body)).toEqual([]);
    expect((await api.get('/views/area/nowhere')).status).toBe(400);
  });
});
