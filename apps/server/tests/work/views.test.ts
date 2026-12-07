import { describe, expect, it } from 'vitest';
import { addMember, computedEvent, handEvent, lawyer, made, onLocalFile, prisma, ref, selfMember, type Lawyer } from './support';

/** The views (spec §7.2), on the 1st of March 2027 (a Monday): 14 days is the 15th, 30 days the 31st. */
const TODAY = '2027-03-01';
const codes = (body: { events: Array<{ code: string }> }) => body.events.map((event) => event.code);

async function scene(api: Lawyer) {
  const { practice, proceeding } = await made(api, { responsibleMemberId: await addMember(api, 'Bianchi') });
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

  it('groups the open events by member (the event\'s, or else the practice\'s) and by area', async () => {
    const api = await lawyer();
    await api.put('/lists/proceeding_types', { items: [{ value: 'Giudizio ordinario', extra: { area: 'judicial' } }] });
    const [bianchi, verdi, nobody] = [await addMember(api, 'Bianchi'), await addMember(api, 'Verdi'), await addMember(api, 'Nessuno')];
    const { proceeding } = await made(api, { responsibleMemberId: bianchi });
    const mine = await handEvent(api, proceeding.code, '2027-03-05', { type: 'deadline', responsibleMemberId: verdi });
    const inherits = await handEvent(api, proceeding.code, '2027-03-06', { type: 'deadline' });
    const closed = await handEvent(api, proceeding.code, '2027-03-07', { type: 'deadline', responsibleMemberId: verdi });
    await api.post(`/events/${closed.code}/done`, { version: 1, status: 'done', date: '2027-03-01' });
    expect(codes((await api.get(`/views/person/${verdi}?today=${TODAY}`)).body)).toEqual([mine.code]);
    expect(codes((await api.get(`/views/person/${bianchi}?today=${TODAY}`)).body)).toEqual([inherits.code]);
    expect(codes((await api.get(`/views/person/${nobody}?today=${TODAY}`)).body)).toEqual([]);
    expect((await api.get(`/views/person/${verdi}?today=${TODAY}`)).body.member).toEqual(ref(verdi, 'Verdi'));
    // An event says who answers for it: its own member, or else the practice's.
    const byCode = new Map(((await api.get('/events')).body.events as Array<{ code: string; responsible: unknown; answeringMember: unknown }>).map((event) => [event.code, event]));
    expect(byCode.get(mine.code)).toMatchObject({ responsible: ref(verdi, 'Verdi'), answeringMember: ref(verdi, 'Verdi') });
    expect(byCode.get(inherits.code)).toMatchObject({ responsible: null, answeringMember: ref(bianchi, 'Bianchi') });
    // A member who left still has his open events to hand over; a name, or an id that is nobody's, is no address.
    const leaving = (await api.get('/members')).body.members.find((member: { id: string }) => member.id === verdi);
    await api.patch(`/members/${verdi}`, { version: leaving.version, state: 'left' });
    expect((await api.get(`/views/person/${verdi}?today=${TODAY}`)).body).toMatchObject({ member: ref(verdi, 'Verdi', 'left'), events: [{ code: mine.code }] });
    expect((await api.get('/views/person/Verdi')).status).toBe(404);
    expect((await api.get('/views/person/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    // A member in the trash is nobody.
    const unused = (await api.get('/members')).body.members.find((member: { id: string }) => member.id === nobody);
    expect((await api.del(`/members/${nobody}?version=${unused.version}`)).status).toBe(200);
    expect((await api.get(`/views/person/${nobody}`)).status).toBe(404);
    expect(codes((await api.get(`/views/area/judicial?today=${TODAY}`)).body)).toEqual([mine.code, inherits.code]);
    expect(codes((await api.get(`/views/area/enforcement?today=${TODAY}`)).body)).toEqual([]);
    expect((await api.get('/views/area/nowhere')).status).toBe(400);
  });
});

/** «Tutto lo studio / I miei» (spec 2026-12-03-work-soggetti-members-design §3.5): a way of looking, not a permission. */
describe.skipIf(!onLocalFile)('the scope of the views: the firm\'s, or the session\'s member\'s', () => {
  async function firm() {
    const api = await lawyer();
    const self = await selfMember(api);
    const other = await addMember(api, 'Paolo Conti');
    // A practice I answer for; one I only collaborate on; another's, with one event that is mine; nobody's.
    const asResponsible = await made(api, { responsibleMemberId: self });
    const asCollaborator = await made(api, { responsibleMemberId: other, collaboratorMemberId: self });
    const others = await made(api, { responsibleMemberId: other });
    const nobodys = await made(api);
    const e = {
      responsible: await handEvent(api, asResponsible.proceeding.code, '2027-03-05', { type: 'deadline', title: 'Mia, da responsabile' }),
      // In my practice, and given to another member: he answers for it, not I.
      delegated: await handEvent(api, asResponsible.proceeding.code, '2027-03-06', { type: 'deadline', title: 'Mia pratica, evento di un altro', responsibleMemberId: other }),
      collaborator: await handEvent(api, asCollaborator.proceeding.code, '2027-03-07', { type: 'deadline', title: 'Mia, da collaboratore' }),
      own: await handEvent(api, others.proceeding.code, '2027-03-08', { type: 'deadline', title: 'Evento mio in pratica altrui', responsibleMemberId: self }),
      theirs: await handEvent(api, others.proceeding.code, '2027-03-09', { type: 'deadline', title: 'Altrui' }),
      unassigned: await handEvent(api, nobodys.proceeding.code, '2027-02-20', { type: 'deadline', title: 'Di nessuno, scaduta' }),
    };
    return { api, self, other, e, practices: { asResponsible, asCollaborator, others, nobodys } };
  }

  it('shows everything to the firm, by default, and to «mine» the events the member answers for: its own, or its practices\' that nobody else has', async () => {
    const { api, self, e } = await firm();
    const all = [e.unassigned.code, e.responsible.code, e.delegated.code, e.collaborator.code, e.own.code, e.theirs.code];
    const mine = [e.responsible.code, e.own.code];
    // One rule, the view by member's: «I miei» is that view of oneself.
    expect(codes((await api.get(`/views/person/${self}?today=${TODAY}`)).body)).toEqual(mine);
    for (const view of ['week', 'acts']) {
      expect({ view, codes: codes((await api.get(`/views/${view}?today=${TODAY}`)).body) }).toEqual({ view, codes: all });
      const firmWide = (await api.get(`/views/${view}?today=${TODAY}&scope=firm`)).body;
      expect({ view, scope: firmWide.scope, codes: codes(firmWide) }).toEqual({ view, scope: 'firm', codes: all });
      const own = (await api.get(`/views/${view}?today=${TODAY}&scope=mine`)).body;
      expect({ view, scope: own.scope, codes: codes(own) }).toEqual({ view, scope: 'mine', codes: mine });
    }
    // The alarms: the overdue one is nobody's, so «mine» has none.
    expect(codes((await api.get(`/views/alarms?today=${TODAY}`)).body)).toEqual([e.unassigned.code]);
    expect(codes((await api.get(`/views/alarms?today=${TODAY}&scope=mine`)).body)).toEqual([]);
    const month = (await api.get(`/views/month?today=${TODAY}&month=2027-03&scope=mine`)).body;
    expect(month.scope).toBe('mine');
    expect(month.days.flatMap((day: { events: Array<{ code: string }> }) => day.events.map((event) => event.code))).toEqual(mine);
    expect((await api.get('/views/week?scope=theirs')).status).toBe(400);
  });

  it('lists the practices the member answers for, as responsible or collaborator, and filters by member and by visibility', async () => {
    const { api, other, practices } = await firm();
    const list = async (query: string) => ((await api.get(`/practices${query}`)).body.practices as Array<{ code: string }>).map((practice) => practice.code);
    expect(await list('')).toHaveLength(4);
    expect(await list('?scope=mine')).toEqual([practices.asResponsible.practice.code, practices.asCollaborator.practice.code]);
    expect(await list(`?member=${other}`)).toEqual([practices.asCollaborator.practice.code, practices.others.practice.code]);
    expect(await list(`?member=${other}&scope=mine`)).toEqual([practices.asCollaborator.practice.code]);
    expect(await list('?visibility=own')).toEqual([]);
    expect(await list('?visibility=firm')).toHaveLength(4);
    for (const bad of ['?scope=theirs', '?member=Paolo', '?visibility=public']) expect({ bad, status: (await api.get(`/practices${bad}`)).status }).toEqual({ bad, status: 400 });
  });

  it('is a way of looking, not a permission: «mine» hides nothing that the firm\'s view does not show', async () => {
    const { api, e, practices } = await firm();
    // What is not «mine» is read, written and listed as before (G-667: data only, no enforced permission).
    expect((await api.get(`/events/${e.theirs.code}`)).status).toBe(200);
    expect((await api.patch(`/events/${e.theirs.code}`, { version: 1, notes: 'letta e scritta' })).status).toBe(200);
    expect((await api.get(`/views/practice/${practices.others.practice.code}`)).status).toBe(200);
  });
});

/**
 * A register passes a thousand live events within a year or two of a firm's work, and the views read all of them. Past
 * 999 values Prisma does not split an ordered query with a long `in` (`src/work/chunks.ts`): every view, the events'
 * list, the alerts and the status answered 500.
 */
describe.skipIf(!onLocalFile)('a large register: more live events than one statement takes values', () => {
  it('still answers the views, the events, the alerts and the status, with each event\'s open tasks in their order', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const register = await prisma.workRegister.findFirstOrThrow();
    const row = await prisma.workProceeding.findFirstOrThrow({ where: { code: proceeding.code } });
    const N = 1100;
    const { randomUUID } = await import('node:crypto');
    const events = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), registerId: register.id, proceedingId: row.id, code: `E-${String(i + 1).padStart(4, '0')}`, type: i % 2 ? 'hearing' : 'deadline', title: 'Evento', date: `2027-03-${String((i % 28) + 1).padStart(2, '0')}` }));
    for (let i = 0; i < events.length; i += 400) await prisma.workEvent.createMany({ data: events.slice(i, i + 400) });
    // Three open tasks on the last event, out of order: planned late, planned early, not planned.
    const last = events[N - 1];
    const task = (title: string, plannedDate: string | null, position: number, id?: string) => prisma.task.create({ data: { ...(id ? { id } : {}), userId: api.user.id, dossierId: practice.dossierId, title, position, origin: 'lavoro', workEventId: last.id, plannedDate: plannedDate === null ? null : new Date(`${plannedDate}T00:00:00.000Z`) } });
    await task('Dopo', '2027-03-20', 0);
    await task('Prima', '2027-03-10', 1);
    await task('Senza data', null, 2);
    // The same day: by place. The same day and place: by id, whatever the order they were written in.
    await task('Stesso giorno, posto 4', '2027-03-15', 4);
    await task('Stesso giorno, posto 3', '2027-03-15', 3);
    await task('Stesso posto, id b', '2027-03-15', 7, '00000000-0000-4000-8000-00000000000b');
    await task('Stesso posto, id a', '2027-03-15', 7, '00000000-0000-4000-8000-00000000000a');

    for (const route of [`/views/week?today=${TODAY}`, `/views/month?today=${TODAY}`, `/views/acts?today=${TODAY}`, `/views/alarms?today=2027-04-01`, '/events', '/alerts', '/alerts/missed', '/status', `/views/practice/${practice.code}?today=${TODAY}`]) {
      const res = await api.get(route);
      expect({ route, status: res.status }).toEqual({ route, status: 200 });
    }
    const all = (await api.get('/events')).body.events as Array<{ code: string; openTasks: Array<{ title: string }> }>;
    expect(all).toHaveLength(N);
    expect(all.find((event) => event.code === last.code)?.openTasks.map((entry) => entry.title)).toEqual([
      'Prima', 'Stesso giorno, posto 3', 'Stesso giorno, posto 4', 'Stesso posto, id a', 'Stesso posto, id b', 'Dopo', 'Senza data',
    ]);
    expect(all.filter((event) => event.openTasks.length > 0)).toHaveLength(1);
    // The practice goes to the trash and comes back with all of them.
    const card = (await api.get(`/practices/${practice.code}`)).body;
    const trashed = await api.del(`/practices/${practice.code}?version=${card.version}`);
    expect(trashed.status).toBe(200);
    expect((await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    expect(await prisma.workEvent.count({ where: { deletedAt: null } })).toBe(N);
  }, 120_000);

  /** Rows written straight into the tables, 400 at a time: a thousand requests would take minutes. */
  const many = async <T,>(rows: T[], write: (part: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 400) await write(rows.slice(i, i + 400));
  };
  const pad = (n: number, width: number) => String(n).padStart(width, '0');

  // An event is read with its proceeding, its practice and its origin: three loads by id, each of them past the 999
  // values a statement takes once a firm has that many proceedings. Prisma splits them today; this holds it to that.
  it('more proceedings than one statement takes values: each event still comes with its proceeding, its practice and its origin', async () => {
    const api = await lawyer();
    await api.get('/status');
    const register = await prisma.workRegister.findFirstOrThrow();
    const N = 1100;
    const { randomUUID } = await import('node:crypto');
    const dossiers = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), name: `Pratica ${i + 1}`, userId: api.user.id, kind: 'lavoro' }));
    const practices = dossiers.map((dossier, i) => ({ id: randomUUID(), registerId: register.id, dossierId: dossier.id, code: `P-${pad(i + 1, 4)}` }));
    const proceedings = practices.map((practice) => ({ id: randomUUID(), registerId: register.id, practiceId: practice.id, code: `${practice.code}-A` }));
    const hearings = proceedings.map((proceeding, i) => ({ id: randomUUID(), registerId: register.id, proceedingId: proceeding.id, code: `E-${pad(i + 1, 5)}`, type: 'hearing', title: 'Udienza', date: `2027-03-${pad((i % 28) + 1, 2)}` }));
    const terms = proceedings.map((proceeding, i) => ({ id: randomUUID(), registerId: register.id, proceedingId: proceeding.id, code: `E-${pad(N + i + 1, 5)}`, type: 'deadline', title: 'Termine', computedDate: `2027-02-${pad((i % 28) + 1, 2)}`, originEventId: hearings[i].id, ruleCode: 'COST-CONV-70' }));
    await many(dossiers, (data) => prisma.dossier.createMany({ data }));
    await many(practices, (data) => prisma.workPractice.createMany({ data }));
    await many(proceedings, (data) => prisma.workProceeding.createMany({ data }));
    await many(hearings, (data) => prisma.workEvent.createMany({ data }));
    await many(terms, (data) => prisma.workEvent.createMany({ data }));

    const self = await selfMember(api);
    const routes = [
      `/views/week?today=${TODAY}`, `/views/month?today=${TODAY}`, `/views/acts?today=${TODAY}`, '/views/alarms?today=2027-04-01', `/views/person/${self}?today=${TODAY}`,
      `/views/area/judicial?today=${TODAY}`, `/views/practice/P-1100?today=${TODAY}`, '/events', '/alerts', '/alerts/missed', '/status', '/practices', '/practices?scope=mine', '/proceedings',
      '/tasks/assignees', '/rules',
    ];
    for (const route of routes) {
      const res = await api.get(route);
      expect({ route, status: res.status }).toEqual({ route, status: 200 });
    }
    const events = (await api.get('/events')).body.events as Array<{ code: string; proceeding: string; practice: string; origin: string | null }>;
    expect(events).toHaveLength(2 * N);
    const byCode = new Map(events.map((event) => [event.code, event]));
    // The last practice written, and one past the 999th: each term names its own proceeding, practice and origin.
    for (const i of [0, 998, 999, 1000, N - 1]) {
      expect(byCode.get(terms[i].code)).toMatchObject({ proceeding: proceedings[i].code, practice: practices[i].code, origin: hearings[i].code });
    }
    const listed = (await api.get('/proceedings')).body.proceedings as Array<{ code: string; practice: string }>;
    expect(listed).toHaveLength(N);
    expect(listed[N - 1]).toMatchObject({ code: 'P-1100-A', practice: 'P-1100' });
    // Validating the rule those 1,100 terms are computed with reads each one's practice.
    const rule = (await api.get('/rules/COST-CONV-70')).body;
    const validated = await api.post('/rules/COST-CONV-70/validate', { version: rule.version });
    expect(validated.status).toBe(200);
    // One diary line in each of the 1,100 practices.
    expect(validated.body).toMatchObject({ rule: { code: 'COST-CONV-70', validated: true }, practices: N });
  }, 180_000);

  // The two counts read in parts (`src/work/chunks.ts`): what is computed from a proceeding's events elsewhere, and
  // the origins that are still in the trash when events come back. Each fails on a count that takes every id at once.
  it('a proceeding with more events than one statement takes values: its trash and its restore still count', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const other = (await api.post('/proceedings', { practice: practice.code })).body as { code: string };
    const register = await prisma.workRegister.findFirstOrThrow();
    const [a, b] = await Promise.all([proceeding.code as string, other.code].map((code) => prisma.workProceeding.findFirstOrThrow({ where: { code } })));
    const N = 1100;
    const { randomUUID } = await import('node:crypto');
    const hearings = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), registerId: register.id, proceedingId: a.id, code: `E-${pad(i + 1, 5)}`, type: 'hearing', title: 'Udienza', date: `2027-03-${pad((i % 28) + 1, 2)}` }));
    const terms = hearings.map((hearing, i) => ({ id: randomUUID(), registerId: register.id, proceedingId: b.id, code: `E-${pad(N + i + 1, 5)}`, type: 'deadline', title: 'Termine', computedDate: `2027-02-${pad((i % 28) + 1, 2)}`, originEventId: hearing.id, ruleCode: 'COST-CONV-70' }));
    await many(hearings, (data) => prisma.workEvent.createMany({ data }));
    await many(terms, (data) => prisma.workEvent.createMany({ data }));
    const card = async (code: string) => (await api.get(`/proceedings/${code}`)).body as { version: number };

    // The first proceeding holds the hearings the second one's terms are computed from: it does not go.
    const refused = await api.del(`/proceedings/${a.code}?version=${(await card(a.code)).version}`);
    expect(refused.status).toBe(409);
    // The second one goes, and comes back: every origin of its terms is live.
    const trashed = await api.del(`/proceedings/${b.code}?version=${(await card(b.code)).version}`);
    expect(trashed.status).toBe(200);
    expect(await prisma.workEvent.count({ where: { proceedingId: b.id, deletedAt: null } })).toBe(0);
    expect((await api.post(`/proceedings/${b.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    expect(await prisma.workEvent.count({ where: { proceedingId: b.id, deletedAt: null } })).toBe(N);
    // With one origin in the trash, the last one written, it no longer comes back: the count reaches every part.
    const again = await api.del(`/proceedings/${b.code}?version=${(await card(b.code)).version}`);
    expect(again.status).toBe(200);
    const lastHearing = (await api.get(`/events/${hearings[N - 1].code}`)).body as { version: number };
    expect((await api.del(`/events/${hearings[N - 1].code}?version=${lastHearing.version}`)).status).toBe(200);
    const blocked = await api.post(`/proceedings/${b.code}/restore`, { version: again.body.version });
    expect(blocked.status).toBe(409);
    expect(await prisma.workEvent.count({ where: { proceedingId: b.id, deletedAt: null } })).toBe(0);
  }, 180_000);
});

