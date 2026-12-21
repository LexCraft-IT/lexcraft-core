import { describe, expect, it } from 'vitest';
import { addMember, changesOf, computedEvent, handEvent, lawyer, made, noLostDates, onLocalFile, prisma, ref } from './support';

noLostDates();

/**
 * The dates (spec §2.4, §4.6). The engine's own cases are in terms.test.ts; here the services around it: what is stored,
 * what is recomputed, what is refused. 2027-03-10 is a Wednesday; COST-CONV-70 counts back 70 days from the hearing with
 * the summer suspension (August is skipped going back), so from 10 March 2027 it ends on 30 December 2026 (a Wednesday).
 */

describe.skipIf(!onLocalFile)('events with a hand-written date', () => {
  it('creates, reads and lists an event under its proceeding', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/events', { proceeding: proceeding.code, type: 'hearing', title: 'Prima udienza', date: '2027-03-10', time: '09:30', mode: 'in_person', peremptory: false, noticeDays: 10 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      code: 'E-0001', proceeding: 'P-001-A', practice: 'P-001', type: 'hearing', date: '2027-03-10', time: '09:30', origin: null, rule: null,
      computedDate: null, effectiveDate: '2027-03-10', status: 'to_do', open: true, alarm: null, marks: [], version: 1, noticeDays: 10, mode: 'in_person',
    });
    expect((await api.get('/events/E-0001')).body.title).toBe('Prima udienza');
    expect((await api.get('/events')).body.events).toHaveLength(1);
    expect((await api.get('/events?proceeding=P-001-B')).body.events).toHaveLength(0);
    expect((await api.get('/events?practice=P-001&status=to_do')).body.events).toHaveLength(1);
  });

  it('refuses both ways of dating, a rule alone, a time with no date or on a computed date, and unknown or closed targets', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const base = { proceeding: proceeding.code, type: 'deadline', title: 'x' };
    // Neither a date nor an origin is an undated event (T199, tests/work/undatedEvents.test.ts); a time then has no day to be on.
    expect((await api.post('/events', { ...base, time: '10:00' })).status).toBe(400);
    expect((await api.post('/events', { ...base, date: '2027-03-10', origin: h.code, rule: 'COST-CONV-70' })).status).toBe(400);
    expect((await api.post('/events', { ...base, origin: h.code })).status).toBe(400);
    expect((await api.post('/events', { ...base, rule: 'COST-CONV-70' })).status).toBe(400);
    expect((await api.post('/events', { ...base, origin: h.code, rule: 'COST-CONV-70', time: '10:00' })).status).toBe(400);
    expect((await api.post('/events', { ...base, date: '2027-02-30' })).status).toBe(400);
    expect((await api.post('/events', { ...base, date: '2027-03-10', time: '25:00' })).status).toBe(400);
    expect((await api.post('/events', { ...base, date: '2027-03-10', type: 'party' })).status).toBe(400);
    expect((await api.post('/events', { ...base, proceeding: 'P-009-A', date: '2027-03-10' })).status).toBe(404);
    const noRule = await api.post('/events', { ...base, origin: h.code, rule: 'NO-SUCH-RULE' });
    expect(noRule.status).toBe(400);
    expect(noRule.body.detail).toBe('Regola non trovata.');
    expect((await api.post('/events', { ...base, origin: 'E-0099', rule: 'COST-CONV-70' })).status).toBe(400);
    expect(await prisma.workEvent.count()).toBe(1);
  });

  it('updates under the version, logging each field, and answers 409 to an old version', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10', { time: '09:30' });
    const verdi = await addMember(api, 'Verdi');
    const upd = await api.patch(`/events/${h.code}`, { version: 1, title: 'Udienza di precisazione', time: '11:00', responsibleMemberId: verdi });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ title: 'Udienza di precisazione', time: '11:00', responsible: ref(verdi, 'Verdi'), answeringMember: ref(verdi, 'Verdi'), version: 2 });
    expect((await api.patch(`/events/${h.code}`, { version: 1, title: 'x' })).status).toBe(409);
    const log = await changesOf('event', h.code);
    expect(log).toEqual(expect.arrayContaining([['title', 'Prima udienza', 'Udienza di precisazione'], ['time', '09:30', '11:00'], ['responsibleMemberId', null, verdi]]));
    // A name written as text, or a member that is not there, is refused.
    expect((await api.patch(`/events/${h.code}`, { version: 2, responsible: 'Verdi' })).status).toBe(400);
    expect((await api.patch(`/events/${h.code}`, { version: 2, responsibleMemberId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    // States only the actions set, and a field the schema does not know.
    expect((await api.patch(`/events/${h.code}`, { version: 2, status: 'held' })).status).toBe(400);
    expect((await api.patch(`/events/${h.code}`, { version: 2, status: 'postponed' })).status).toBe(400);
    expect((await api.patch(`/events/${h.code}`, { version: 2, registerId: 'x' })).status).toBe(400);
    // A date must stay: a hand-written event cannot lose it without a computation to take over.
    expect((await api.patch(`/events/${h.code}`, { version: 2, date: null })).status).toBe(400);
  });
});

describe.skipIf(!onLocalFile)('computed events (spec §4.6)', () => {
  it('computes the date with the engine and stores the day, the versions and the marks', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    expect(c).toMatchObject({ code: 'E-0002', date: null, time: null, origin: 'E-0001', rule: 'COST-CONV-70', computedDate: '2026-12-30', effectiveDate: '2026-12-30', ruleValidated: true, version: 1 });
    const row = await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0002' } });
    expect(row.date).toBeNull();
    expect(row.computedDate).toBe('2026-12-30');
    expect(JSON.parse(row.computedBy as string)).toEqual({ engine: 1, rule: 'COST-CONV-70', ruleVersion: 1, marks: [] });
    // The marks of the engine: the proceeding's suspension not stated gives the earlier date, and says so where the
    // suspension moves it (70 days before 20 September cross August; before 10 March they did not: no mark, W10).
    const open = await api.post('/proceedings', { practice: 'P-001' });
    const h2 = await api.post('/events', { proceeding: open.body.code, type: 'hearing', title: 'U', date: '2027-09-20' });
    const c2 = await computedEvent(api, open.body.code, h2.body.code, 'COST-CONV-70');
    expect(c2.marks.map((mark: { code: string }) => mark.code)).toContain('suspension-not-stated');
    expect(c2.marks.find((mark: { code: string }) => mark.code === 'suspension-not-stated').text).toMatch(/non dice se vale la sospensione feriale/);
  });

  it('refuses to compute from a computed origin', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    const refused = await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'x', origin: c.code, rule: 'MEM-171TER-1' });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(/a sua volta calcolato/);
    expect(await prisma.workEvent.count()).toBe(2);
    // Nor by an update.
    const other = await handEvent(api, proceeding.code, '2027-04-01');
    const third = await computedEvent(api, proceeding.code, other.code, 'MEM-171TER-1');
    const viaPatch = await api.patch(`/events/${third.code}`, { version: 1, origin: c.code });
    expect(viaPatch.status).toBe(400);
    expect(viaPatch.body.detail).toMatch(/a sua volta calcolato/);
  });

  it('keeps an origin within its practice, and refuses an event that is an origin becoming computed', async () => {
    const api = await lawyer();
    const one = await made(api);
    const two = await made(api);
    const h1 = await handEvent(api, one.proceeding.code, '2027-03-10');
    const h2 = await handEvent(api, two.proceeding.code, '2027-03-10');
    expect((await api.post('/events', { proceeding: two.proceeding.code, type: 'deadline', title: 'x', origin: h1.code, rule: 'COST-CONV-70' })).status).toBe(400);
    await computedEvent(api, one.proceeding.code, h1.code, 'COST-CONV-70');
    const toComputed = await api.patch(`/events/${h1.code}`, { version: 1, date: null, origin: h2.code, rule: 'COST-CONV-70' });
    expect(toComputed.status).toBe(400);
  });

  it('does not let a rule in months backward be written: the engine would refuse every date', async () => {
    const api = await lawyer();
    const bad = await api.post('/rules', { code: 'MESI-INDIETRO', description: 'x', direction: 'backward', quantity: 2, unit: 'months', summerSuspension: false, holidayPolicy: 'anticipate', saturdayIsHoliday: true, followsPostponement: false });
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toBe('Un termine a ritroso si conta solo in giorni.');
    const ok = await api.post('/rules', { code: 'MESI-AVANTI', description: 'x', direction: 'forward', quantity: 2, unit: 'months', summerSuspension: false, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false });
    expect(ok.status).toBe(201);
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    expect((await api.patch('/rules/MESI-AVANTI', { version: 1, direction: 'backward' })).status).toBe(400);
    expect((await computedEvent(api, proceeding.code, h.code, 'MESI-AVANTI')).computedDate).toBe('2027-05-10');
  });

  it('recomputes the dependents of an origin when its date changes, and logs each changed date', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const a = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    const b = await computedEvent(api, proceeding.code, h.code, 'MEM-171TER-1');
    expect([a.computedDate, b.computedDate]).toEqual(['2026-12-30', '2027-01-29']);
    const moved = await api.patch(`/events/${h.code}`, { version: 1, date: '2027-04-14' });
    expect(moved.status).toBe(200);
    const [a2, b2] = [(await api.get(`/events/${a.code}`)).body, (await api.get(`/events/${b.code}`)).body];
    // 70 and 40 days back from Wednesday 14 April 2027, August not met: 3 February and 5 March.
    expect(a2).toMatchObject({ computedDate: '2027-02-03', effectiveDate: '2027-02-03', version: 2 });
    expect(b2).toMatchObject({ computedDate: '2027-03-05', version: 2 });
    expect(await changesOf('event', a.code)).toEqual(expect.arrayContaining([['computedDate', '2026-12-30', '2027-02-03']]));
    expect(await changesOf('event', b.code)).toEqual(expect.arrayContaining([['computedDate', '2027-01-29', '2027-03-05']]));
    // A change that moves nothing writes nothing: the title of the origin is not an input of the term.
    const rows = await prisma.workChange.count();
    await api.patch(`/events/${h.code}`, { version: 2, title: 'Altro titolo' });
    expect(await prisma.workChange.count()).toBe(rows + 1);
    expect((await api.get(`/events/${a.code}`)).body.version).toBe(2);
  });

  it('recomputes when the rule\'s settings change, and when the proceeding\'s suspension or court change', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, {}, { summerSuspension: 'no' });
    const h = await handEvent(api, proceeding.code, '2027-09-20');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    // Back from 20 September 2027: 70 days with no suspension is 12 July; with it, August is skipped: 11 June.
    expect(c.computedDate).toBe('2027-07-12');
    const proc = await api.get(`/proceedings/${proceeding.code}`);
    expect((await api.patch(`/proceedings/${proceeding.code}`, { version: proc.body.version, summerSuspension: 'yes' })).status).toBe(200);
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2027-06-11');
    expect(await changesOf('event', c.code)).toEqual(expect.arrayContaining([['computedDate', '2027-07-12', '2027-06-11']]));

    const rule = (await api.get('/rules/COST-CONV-70')).body;
    expect((await api.patch('/rules/COST-CONV-70', { version: rule.version, quantity: 30 })).status).toBe(200);
    const after = (await api.get(`/events/${c.code}`)).body;
    // 30 days back from 20 September 2027, August skipped: 11 days are left at 31 August, counted from 1 August: 21 July.
    expect(after.computedDate).toBe('2027-07-21');
    expect(JSON.parse((await prisma.workEvent.findFirstOrThrow({ where: { code: c.code } })).computedBy as string)).toMatchObject({ rule: 'COST-CONV-70', ruleVersion: 2 });
  });

  it('recomputes when a holiday of the proceeding\'s court is added or removed', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    expect(c.computedDate).toBe('2026-12-30');
    // The court's patron day on the date itself: a backward term anticipates to the previous working day.
    const put = await api.put('/holidays', { items: [{ date: '2026-12-30', label: 'Patrono', court: 'Tribunale di Roma' }] });
    expect(put.status).toBe(200);
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2026-12-29');
    // Another court's day does not move it.
    const other = await api.put('/holidays', { items: [{ ...put.body.holidays[0] }, { date: '2026-12-29', label: 'Altro', court: 'Tribunale di Milano' }] });
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2026-12-29');
    expect(other.body.holidays).toHaveLength(2);
    // Removing the day gives the date back.
    const kept = other.body.holidays.filter((holiday: { court: string }) => holiday.court === 'Tribunale di Milano');
    await api.put('/holidays', { items: kept });
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2026-12-30');
    expect(await changesOf('event', c.code)).toEqual(expect.arrayContaining([['computedDate', '2026-12-30', '2026-12-29'], ['computedDate', '2026-12-29', '2026-12-30']]));
  });

  it('switches an event between hand-written and computed, and holds a manual override beside the computed date', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const free = await handEvent(api, proceeding.code, '2027-02-01', { type: 'deadline', time: '12:00' });
    const toComputed = await api.patch(`/events/${free.code}`, { version: 1, date: null, origin: h.code, rule: 'MEM-171TER-1' });
    expect(toComputed.status).toBe(200);
    expect(toComputed.body).toMatchObject({ date: null, time: null, origin: h.code, rule: 'MEM-171TER-1', computedDate: '2027-01-29' });
    const over = await api.patch(`/events/${free.code}`, { version: 2, manualOverride: '2027-01-27' });
    expect(over.body).toMatchObject({ manualOverride: '2027-01-27', computedDate: '2027-01-29', effectiveDate: '2027-01-27' });
    // A change of the origin still recomputes beneath the override.
    await api.patch(`/events/${h.code}`, { version: 1, date: '2027-04-14' });
    expect((await api.get(`/events/${free.code}`)).body).toMatchObject({ manualOverride: '2027-01-27', computedDate: '2027-03-05', effectiveDate: '2027-01-27' });
    const back = await api.patch(`/events/${free.code}`, { version: 4, date: '2027-02-15', origin: null, rule: null });
    expect(back.body).toMatchObject({ date: '2027-02-15', origin: null, rule: null, computedDate: null, manualOverride: null, effectiveDate: '2027-02-15' });
    // An override on a hand-written event has nothing to stand on.
    expect((await api.patch(`/events/${free.code}`, { version: back.body.version, manualOverride: '2027-02-01' })).status).toBe(400);
  });

  it('keeps an origin from the trash while events are computed from it, and from coming back after its origin', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    const refused = await api.del(`/events/${h.code}?version=1`);
    expect(refused.status).toBe(409);
    expect((await api.del(`/events/${c.code}?version=1`)).status).toBe(200);
    expect((await api.del(`/events/${h.code}?version=1`)).status).toBe(200);
    const back = await api.post(`/events/${c.code}/restore`, { version: 2 });
    expect(back.status).toBe(409);
    expect((await api.post(`/events/${h.code}/restore`, { version: 2 })).status).toBe(200);
    const restored = await api.post(`/events/${c.code}/restore`, { version: 2 });
    expect(restored.status).toBe(200);
    expect(restored.body.computedDate).toBe('2026-12-30');
  });

  it('refuses to restore a proceeding whose events are computed from an origin still in the trash, in either order', async () => {
    const api = await lawyer();
    const { proceeding: a } = await made(api);
    const b = await api.post('/proceedings', { practice: 'P-001', summerSuspension: 'yes' });
    const h = await handEvent(api, a.code, '2027-03-10');
    const d = await computedEvent(api, b.body.code, h.code, 'COST-CONV-70');
    // B first (its deadline goes), then A (its hearing goes); B cannot come back before A.
    const bGone = await api.del(`/proceedings/${b.body.code}?version=${b.body.version}`);
    const aGone = await api.del(`/proceedings/${a.code}?version=${a.version}`);
    expect([bGone.status, aGone.status]).toEqual([200, 200]);
    const refused = await api.post(`/proceedings/${b.body.code}/restore`, { version: bGone.body.version });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("L'evento di partenza è nel cestino: ripristinarlo prima.");
    expect(await prisma.workProceeding.count({ where: { code: b.body.code, deletedAt: null } })).toBe(0);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: d.code } })).deletedAt).not.toBeNull();
    // A first, then B: both come back, and the deadline keeps its date.
    expect((await api.post(`/proceedings/${a.code}/restore`, { version: aGone.body.version })).status).toBe(200);
    expect((await api.post(`/proceedings/${b.body.code}/restore`, { version: bGone.body.version })).status).toBe(200);
    expect((await api.get(`/events/${d.code}`)).body).toMatchObject({ computedDate: '2026-12-30', origin: h.code });
  });

  it('logs a change in the marks even when the date stays', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, {}, { summerSuspension: null });
    const h = await handEvent(api, proceeding.code, '2027-09-20');
    const c = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    expect(c.marks.map((mark: { code: string }) => mark.code)).toEqual(['suspension-not-stated']);
    const proc = (await api.get(`/proceedings/${proceeding.code}`)).body;
    // Backward, the earlier date is the one with the suspension: stated «yes», the date stays and the mark goes.
    expect((await api.patch(`/proceedings/${proceeding.code}`, { version: proc.version, summerSuspension: 'yes' })).status).toBe(200);
    const after = (await api.get(`/events/${c.code}`)).body;
    expect(after.computedDate).toBe(c.computedDate);
    expect(after.marks).toEqual([]);
    expect((await changesOf('event', c.code)).filter(([field]) => field === 'marks')).toEqual([['marks', '["suspension-not-stated"]', '[]']]);
    // The date itself did not change: only the row of its creation.
    expect((await changesOf('event', c.code)).filter(([field]) => field === 'computedDate')).toEqual([['computedDate', null, '2027-06-11']]);
  });

  it('moves a proceeding\'s events to the trash with it, unless another proceeding\'s events start from one', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const b = await api.post('/proceedings', { practice: 'P-001', summerSuspension: 'no' });
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    await computedEvent(api, b.body.code, h.code, 'COST-CONV-70');
    const refused = await api.del(`/proceedings/${proceeding.code}?version=1`);
    expect(refused.status).toBe(409);
    expect((await api.del(`/proceedings/${b.body.code}?version=1`)).status).toBe(200);
    expect((await api.del(`/proceedings/${proceeding.code}?version=1`)).status).toBe(200);
    expect((await api.get(`/events/${h.code}`)).status).toBe(404);
    expect((await api.post(`/proceedings/${proceeding.code}/restore`, { version: 2 })).status).toBe(200);
    expect((await api.get(`/events/${h.code}`)).status).toBe(200);
  });
});
