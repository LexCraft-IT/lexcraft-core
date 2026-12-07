import { describe, expect, it } from 'vitest';
import { request, app, authHeader } from '../helpers';
import { addMember, handEvent, lawyer, made, onLocalFile, prisma, ref, selfMember } from './support';

/**
 * The impegno, whole: who answers for it (a member of the firm), the repetition of a check, one transaction for each
 * write, the range read, the events made before it.
 */

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

describe.skipIf(!onLocalFile)('the impegno, whole', () => {
  it('gives a plain task to a member of the firm, changes it, and answers who it is; a name as text is refused', async () => {
    const api = await lawyer();
    const [rossi, self] = [await addMember(api, 'Avv. Rossi'), await selfMember(api)];
    const res = await api.post('/impegni', { kind: 'task', title: 'Preparare la memoria', responsibleMemberId: rossi });
    expect(res.status).toBe(201);
    expect(res.body.responsible).toEqual(ref(rossi, 'Avv. Rossi'));
    expect(res.body.event).toBeNull();
    // A member without an account: the local column names it, the planner's own stays empty.
    expect(await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: rossi, assigneeId: null });
    expect((await api.get(`/impegni/${res.body.task.id}`)).body.responsible).toEqual(ref(rossi, 'Avv. Rossi'));
    // The session's member has the account: the planner's column takes it.
    const mine = await api.patch(`/impegni/${res.body.task.id}`, { responsibleMemberId: self, priority: 2 });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ responsible: { id: self }, task: { priority: 2 } });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: self, assigneeId: api.user.id });
    const nobody = await api.patch(`/impegni/${res.body.task.id}`, { responsibleMemberId: null });
    expect(nobody.body.responsible).toBeNull();
    expect(await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: null, assigneeId: null });
    // No name is written as text, and no answer of a task carries one; a member that is not there, or left, is refused.
    expect(res.body.task).not.toHaveProperty('responsible');
    for (const body of [{ responsible: 'Avv. Rossi' }, { responsibleMemberId: 'Avv. Rossi' }, { responsibleMemberId: '00000000-0000-4000-8000-000000000000' }, { assigneeId: api.user.id }]) {
      expect({ body, status: (await api.post('/impegni', { kind: 'task', title: 'Altro', ...body })).status }).toEqual({ body, status: 400 });
    }
    const gone = await addMember(api, 'Paolo Conti', { state: 'left' });
    expect((await api.post('/impegni', { kind: 'task', title: 'Altro', responsibleMemberId: gone })).status).toBe(400);
    // A refused member leaves no task behind: the task and its member are one write.
    expect(await prisma.task.count()).toBe(1);
  });

  it('keeps a task with no date without a date', async () => {
    const api = await lawyer();
    const res = await api.post('/impegni', { kind: 'task', title: 'Senza data' });
    expect(res.body.task).toMatchObject({ planned_date: null, due_date: null });
  });

  it('gives a hearing its responsible on the event, and moves it with one edit', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const [bianchi, verdi] = [await addMember(api, 'Avv. Bianchi'), await addMember(api, 'Avv. Verdi')];
    const res = await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, responsibleMemberId: bianchi, event: { date: '2027-03-10' } });
    expect(res.status).toBe(201);
    // One place: the event's own responsible, which the register and the views read; the impegno answers the same.
    expect(res.body.event.responsible).toEqual(ref(bianchi, 'Avv. Bianchi'));
    expect(res.body.responsible).toEqual(ref(bianchi, 'Avv. Bianchi'));
    expect(await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: null, assigneeId: null });
    const patched = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ responsibleMemberId: verdi, priority: 3, title: 'Prima udienza' });
    expect(patched.status).toBe(200);
    expect(patched.body.event).toMatchObject({ responsible: ref(verdi, 'Avv. Verdi'), title: 'Prima udienza' });
    expect(patched.body.responsible).toEqual(ref(verdi, 'Avv. Verdi'));
    expect(patched.body.task).toMatchObject({ priority: 3, title: 'Prima udienza' });
    expect((await api.post('/impegni', { kind: 'hearing', title: 'x', proceeding: proceeding.code, responsible: 'Avv. Bianchi', event: { date: '2027-03-12' } })).status).toBe(400);
  });

  it('refuses a repetition for a hearing and a term, with the reason, and takes it for a check', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const hearing = await api.post('/impegni', { kind: 'hearing', title: 'x', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', event: { date: '2027-03-10' } });
    expect(hearing.status).toBe(400);
    expect(JSON.stringify(hearing.body)).toContain('giudice');
    const term = await api.post('/impegni', { kind: 'deadline', title: 'x', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', event: { date: '2027-03-10' } });
    expect(term.status).toBe(400);
    expect(JSON.stringify(term.body)).toContain('verifica');
    const check = await api.post('/impegni', { kind: 'check', title: 'Controllo PEC', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', event: { date: '2027-03-10' } });
    expect(check.status).toBe(201);
    expect(check.body.task).toMatchObject({ recurrence: 'FREQ=WEEKLY', planned_date: '2027-03-10' });
    // Also on edit: a hearing refuses it, a check takes it.
    const hearingTask = await api.post('/impegni', { kind: 'hearing', title: 'y', proceeding: proceeding.code, event: { date: '2027-03-11' } });
    expect((await request(app).patch(`/api/work/impegni/${hearingTask.body.task.id}`).set(authHeader(api.user)).send({ recurrence: 'FREQ=DAILY' })).status).toBe(400);
  });

  it('gives the next check when a repeating one is done, and the series goes on in the new task', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const rossi = await addMember(api, 'Avv. Rossi');
    const check = await api.post('/impegni', { kind: 'check', title: 'Controllo PEC', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', priority: 2, labels: ['pec'], responsibleMemberId: rossi, event: { date: '2027-03-10' } });
    // What closes it is said as the event asks it, under `event`; anything else in the body is refused.
    expect((await api.post(`/impegni/${check.body.task.id}/complete`, { date: '2027-03-10' })).status).toBe(400);
    const done = await request(app).post(`/api/work/impegni/${check.body.task.id}/complete`).set(authHeader(api.user)).send({ event: { date: '2027-03-10' } });
    expect(done.status).toBe(200);
    const next = await prisma.workEvent.findMany({ where: { type: 'check', title: 'Controllo PEC', status: 'to_do' } });
    expect(next).toHaveLength(1);
    expect(next[0].date).toBe('2027-03-17');
    expect(next[0].responsibleMemberId).toBe(rossi);
    const task = await prisma.task.findFirstOrThrow({ where: { workEventId: next[0].id, isEventTask: true } });
    expect(task).toMatchObject({ recurrence: 'FREQ=WEEKLY', priority: 2, labels: ['pec'] });
    expect(day(task.plannedDate)).toBe('2027-03-17');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: check.body.task.id } })).recurrence).toBeNull();
  });

  it('writes the event and its task in one transaction: a refused event field leaves the task as it was', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'deadline', title: 'Termine', proceeding: proceeding.code, priority: 2, event: { date: '2027-04-01' } });
    // A stale version is refused by the event; the task's priority sent with it must not stay written.
    const stale = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ priority: 4, event: { version: res.body.event.version + 5, date: '2027-04-09' } });
    expect(stale.status).toBe(409);
    const row = await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id } });
    expect(row.priority).toBe(2);
    expect(day(row.dueDate)).toBe('2027-04-01');
    // And the good edit moves both.
    const ok = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ priority: 4, event: { version: res.body.event.version, date: '2027-04-09' } });
    expect(ok.status).toBe(200);
    const after = await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id } });
    expect(after.priority).toBe(4);
    expect(day(after.dueDate)).toBe('2027-04-09');
  });

  it('lists the impegni of an interval: the open tasks with a date, and the events', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await api.post('/impegni', { kind: 'task', title: 'Nel mese', plannedDate: '2027-05-12' });
    await api.post('/impegni', { kind: 'task', title: 'Solo scadenza', dueDate: '2027-05-20' });
    await api.post('/impegni', { kind: 'task', title: 'Altro mese', plannedDate: '2027-07-01' });
    await api.post('/impegni', { kind: 'task', title: 'Senza data' });
    await api.post('/impegni', { kind: 'hearing', title: 'Udienza di maggio', proceeding: proceeding.code, event: { date: '2027-05-15' } });
    const range = await request(app).get('/api/work/impegni?from=2027-05-01&to=2027-05-31').set(authHeader(api.user));
    expect(range.status).toBe(200);
    expect(range.body.tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Nel mese', 'Solo scadenza']);
    expect(range.body.events.map((e: { title: string }) => e.title)).toEqual(['Udienza di maggio']);
    expect((await request(app).get('/api/work/impegni?from=2027-06-01&to=2027-05-01').set(authHeader(api.user))).status).toBe(400);
    const month = await request(app).get('/api/work/views/month?month=2027-05').set(authHeader(api.user));
    const flat = month.body.days.flatMap((d: { tasks: Array<{ title: string }> }) => d.tasks.map((t) => t.title)).sort();
    expect(flat).toEqual(['Nel mese', 'Solo scadenza']);
  });

  it('lists the tasks with no date, open and top-level, and not an event\'s', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await api.post('/impegni', { kind: 'task', title: 'Da fare un giorno', priority: 2 });
    await api.post('/impegni', { kind: 'task', title: 'Con data', plannedDate: '2027-05-12' });
    await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-05-15' } });
    const res = await request(app).get('/api/work/impegni?undated=true').set(authHeader(api.user));
    expect(res.status).toBe(200);
    expect(res.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Da fare un giorno']);
  });

  it('gives every old event its task, once, and the task takes the state of its event', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const a = await handEvent(api, proceeding.code, '2027-06-01', { type: 'hearing', title: 'Vecchia udienza' });
    const b = await handEvent(api, proceeding.code, '2027-06-02', { type: 'deadline', title: 'Vecchio termine' });
    const c = await handEvent(api, proceeding.code, '2027-06-03', { type: 'deadline', title: 'Termine chiuso' });
    await api.post(`/events/${c.code}/done`, { version: c.version, status: 'done', date: '2027-06-03' });
    const d = await handEvent(api, proceeding.code, '2027-06-04', { type: 'check', title: 'Verifica cestinata' });
    await api.del(`/events/${d.code}?version=${d.version}`);
    // Events made before the impegno had no task: take the tasks away to look like them.
    await prisma.task.deleteMany({ where: { isEventTask: true } });
    expect(await prisma.task.count({ where: { isEventTask: true } })).toBe(0);
    const register = await prisma.workRegister.findFirstOrThrow();
    // The one-time step, by itself (the launch that runs it through the gate is in `upgrades.test.ts`).
    const { eventTasksFromEvents } = await import('../../src/work/upgrade/eventTasksFromEvents');
    const run = () => prisma.$transaction((tx) => eventTasksFromEvents(tx as never, { userId: register.userId, registerId: register.id, at: new Date() }));
    expect(await run()).toEqual({ events: 4, closed: 1, trashed: 1 });
    const tasks = await prisma.task.findMany({ where: { isEventTask: true }, include: { workEvent: true } });
    const byTitle = new Map(tasks.map((t) => [t.title, t]));
    expect(byTitle.get('Vecchia udienza')).toMatchObject({ priority: 1, completedAt: null, deletedAt: null });
    expect(byTitle.get('Vecchio termine')).toMatchObject({ priority: 3, completedAt: null });
    expect(byTitle.get('Termine chiuso')?.completedAt).not.toBeNull();
    expect(byTitle.get('Verifica cestinata')?.deletedAt).not.toBeNull();
    expect(day(byTitle.get('Vecchio termine')?.dueDate ?? null)).toBe('2027-06-02');
    // Each is its user's, in its practice's dossier, and in the trash at its event's instant.
    expect(tasks.every((task) => task.userId === api.user.id && task.dossierId !== null && task.origin === 'lavoro')).toBe(true);
    expect(byTitle.get('Verifica cestinata')?.deletedAt?.getTime()).toBe(byTitle.get('Verifica cestinata')?.workEvent?.deletedAt?.getTime());
    expect(new Set(tasks.map((task) => task.position)).size).toBe(tasks.length);
    // A second pass writes nothing.
    expect(await run()).toEqual({ events: 0, closed: 0, trashed: 0 });
    expect(await prisma.task.count({ where: { isEventTask: true } })).toBe(tasks.length);
    void a; void b;
  });

  it('gives an event made through /events its task too', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-08-01', { type: 'hearing', title: 'Udienza da /events' });
    const task = await prisma.task.findFirst({ where: { workEvent: { code: e.code }, isEventTask: true } });
    expect(task).toMatchObject({ priority: 1 });
  });

  it('starts each kind at its own priority, from one table: a hearing and a peremptory term P1, another term P3, a check P4', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const born = async (body: Record<string, unknown>) => (await api.post('/impegni', { title: 'x', proceeding: proceeding.code, ...body })).body.task.priority;
    expect(await born({ kind: 'hearing', event: { date: '2027-03-10' } })).toBe(1);
    expect(await born({ kind: 'deadline', event: { date: '2027-03-11', peremptory: true } })).toBe(1);
    expect(await born({ kind: 'deadline', event: { date: '2027-03-12' } })).toBe(3);
    expect(await born({ kind: 'check', event: { date: '2027-03-13' } })).toBe(4);
    // Named by the lawyer, it is his.
    expect(await born({ kind: 'check', priority: 2, event: { date: '2027-03-14' } })).toBe(2);
    const { STARTING_PRIORITY } = await import('../../src/work/priorities');
    expect(STARTING_PRIORITY).toEqual({ hearing: 1, peremptoryTerm: 1, term: 3, check: 4 });
  });

  it('the task that is an event follows its practice and its proceeding into the trash and back', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const a = (await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-03-10' } })).body;
    const b = (await api.post('/impegni', { kind: 'deadline', title: 'Memoria', proceeding: proceeding.code, event: { date: '2027-03-01' } })).body;
    const own = () => prisma.task.findMany({ where: { isEventTask: true }, select: { deletedAt: true } });
    const card = (await api.get(`/proceedings/${proceeding.code}`)).body;
    const gone = await api.del(`/proceedings/${proceeding.code}?version=${card.version}`);
    expect(gone.status).toBe(200);
    expect((await own()).every((task) => task.deletedAt !== null)).toBe(true);
    expect((await api.get(`/impegni/${a.task.id}`)).status).toBe(404);
    expect((await api.post(`/proceedings/${proceeding.code}/restore`, { version: gone.body.version })).status).toBe(200);
    expect((await own()).every((task) => task.deletedAt === null)).toBe(true);
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    expect(trashed.status).toBe(200);
    const instants = new Set((await own()).map((task) => task.deletedAt?.getTime()));
    expect(instants.size).toBe(1);
    expect([...instants][0]).toBe((await prisma.workEvent.findFirstOrThrow({ where: { code: a.event.code } })).deletedAt?.getTime());
    expect((await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    expect((await own()).every((task) => task.deletedAt === null)).toBe(true);
    expect((await api.get(`/impegni/${b.task.id}`)).body).toMatchObject({ event: { code: b.event.code }, task: { is_event_task: true } });
  });

  it('the planner neither closes nor trashes the task that is an event: the event does; a task an event generated is the lawyer\'s to tick', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const hearing = (await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-03-10' } })).body;
    const tasks = (path: string) => request(app).post(`/api/tasks/${path}`).set(authHeader(api.user)).send({});
    const closed = await tasks(`${hearing.task.id}/complete`);
    expect(closed.status).toBe(409);
    expect(JSON.stringify(closed.body)).toContain(hearing.event.code);
    expect((await request(app).delete(`/api/tasks/${hearing.task.id}`).set(authHeader(api.user))).status).toBe(409);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: hearing.task.id }, select: { completedAt: true, deletedAt: true } })).toEqual({ completedAt: null, deletedAt: null });
    // Through the impegno it is the event that closes, and its task with it; then the planner does not reopen it either.
    expect((await api.post(`/impegni/${hearing.task.id}/complete`, { event: { outcome: 'Rinvio per la precisazione delle conclusioni' } })).status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: hearing.task.id } })).completedAt).not.toBeNull();
    expect((await tasks(`${hearing.task.id}/reopen`)).status).toBe(409);
    expect((await api.del(`/impegni/${hearing.task.id}`)).status).toBe(200);
    expect((await tasks(`${hearing.task.id}/restore`)).status).toBe(409);
    // A task the event generated, and a plain one, are ticked and trashed as ever.
    const generated = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Preparare il fascicolo', position: 9, origin: 'lavoro', workEventId: (await prisma.workEvent.findFirstOrThrow({ where: { code: hearing.event.code } })).id } });
    expect((await tasks(`${generated.id}/complete`)).status).toBe(200);
    const plain = (await api.post('/impegni', { kind: 'task', title: 'Telefonare' })).body;
    expect((await api.post(`/impegni/${plain.task.id}/complete`)).status).toBe(200);
    expect((await api.del(`/impegni/${plain.task.id}`)).status).toBe(200);
    // In the trash it is no longer there to tick; and a plain task has nothing of an event to be closed with.
    expect((await api.post(`/impegni/${plain.task.id}/complete`)).status).toBe(404);
    expect((await api.post(`/impegni/${plain.task.id}/complete`, { event: { date: '2027-03-10' } })).status).toBe(400);
  });
});
