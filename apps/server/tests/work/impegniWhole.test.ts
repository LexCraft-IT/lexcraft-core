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

  it('refuses an interval that is not one, without failing', async () => {
    const api = await lawyer();
    for (const bad of ['from=ieri&to=oggi', 'from=2027-03-01', 'from=2027-03-10&to=2027-03-01', 'from=2027-01-01&to=2028-06-01']) {
      expect({ bad, status: (await api.get(`/impegni?${bad}`)).status }).toEqual({ bad, status: 400 });
    }
    expect((await api.get('/impegni?from=2027-03-01&to=2027-03-31')).status).toBe(200);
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
    expect(byTitle.get('Vecchia udienza')).toMatchObject({ priority: 2, completedAt: null, deletedAt: null });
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
    expect(task).toMatchObject({ priority: 2 });
  });

  // G-805 (14 Dec 2026): a hearing and a peremptory term are born «Alta», not «Urgente», which is the lawyer's own choice.
  it('starts each kind at its own priority, from one table: a hearing and a peremptory term P2, another term P3, a check P4', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const born = async (body: Record<string, unknown>) => (await api.post('/impegni', { title: 'x', proceeding: proceeding.code, ...body })).body.task.priority;
    expect(await born({ kind: 'hearing', event: { date: '2027-03-10' } })).toBe(2);
    expect(await born({ kind: 'deadline', event: { date: '2027-03-11', peremptory: true } })).toBe(2);
    expect(await born({ kind: 'deadline', event: { date: '2027-03-12' } })).toBe(3);
    expect(await born({ kind: 'check', event: { date: '2027-03-13' } })).toBe(4);
    // Named by the lawyer, it is his: «Urgente» on a hearing is a choice, never a default.
    expect(await born({ kind: 'check', priority: 2, event: { date: '2027-03-14' } })).toBe(2);
    expect(await born({ kind: 'hearing', priority: 1, event: { date: '2027-03-15' } })).toBe(1);
    const { STARTING_PRIORITY } = await import('../../src/work/priorities');
    expect(STARTING_PRIORITY).toEqual({ hearing: 2, peremptoryTerm: 2, term: 3, check: 4 });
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

  it('the planner leaves to the event what is the event\'s: the task that is one is not moved, renamed, planned again or made a parent', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const hearing = (await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-03-10' } })).body;
    const other = (await api.post('/impegni', { kind: 'task', title: 'Contenitore' })).body;
    const elsewhere = await prisma.dossier.create({ data: { name: 'Altro dossier', userId: api.user.id } });
    const put = (id: string, body: Record<string, unknown>) => request(app).put(`/api/tasks/${id}`).set(authHeader(api.user)).send(body);
    // Under another task, closing or trashing that one would close or trash the hearing behind its event.
    for (const body of [{ parentId: other.task.id }, { dossierId: elsewhere.id }, { dossierId: null }, { plannedDate: '2027-03-09' }, { plannedTime: '09:00' }, { title: 'Altro titolo' }]) {
      const res = await put(hearing.task.id, body);
      expect({ body, status: res.status }).toEqual({ body, status: 409 });
      expect(JSON.stringify(res.body)).toContain(hearing.event.code);
    }
    // Nor is it anyone's parent, new or moved.
    expect((await put(other.task.id, { parentId: hearing.task.id })).status).toBe(409);
    expect((await request(app).post('/api/tasks').set(authHeader(api.user)).send({ title: 'Sotto l\'udienza', parentId: hearing.task.id })).status).toBe(409);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: hearing.task.id }, select: { parentId: true, dossierId: true, title: true } })).toEqual({ parentId: null, dossierId: practice.dossierId, title: 'Udienza' });
    expect(await prisma.task.count({ where: { parentId: hearing.task.id } })).toBe(0);
    // What is the task's own stays the lawyer's to change there too; the same values sent back change nothing.
    expect((await put(hearing.task.id, { priority: 2, labels: ['udienze'], description: 'Portare il fascicolo', title: 'Udienza', plannedDate: '2027-03-10' })).status).toBe(200);
    // Nobody else is named on it: who answers for a hearing is the event's responsible.
    const colleague = await addMember(api, 'Paolo Conti');
    expect((await api.post(`/tasks/${hearing.task.id}/assignee`, { memberId: colleague })).status).toBe(409);
    expect((await api.post(`/tasks/${other.task.id}/assignee`, { memberId: colleague })).status).toBe(200);
  });

  it('the task that is an event is planned on the event\'s day and named as the event, wherever either is changed', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const term = (await api.post('/impegni', { kind: 'deadline', title: 'Memoria', proceeding: proceeding.code, event: { date: '2027-03-10' } })).body;
    const own = async (id: string) => {
      const task = await prisma.task.findUniqueOrThrow({ where: { id } });
      return `${task.title} planned ${day(task.plannedDate)} due ${day(task.dueDate)}`;
    };
    // Moved from the event, as the register does.
    const moved = await api.patch(`/events/${term.event.code}`, { version: term.event.version, date: '2027-03-12', title: 'Memoria istruttoria' });
    expect(moved.status).toBe(200);
    expect(await own(term.task.id)).toBe('Memoria istruttoria planned 2027-03-12 due 2027-03-12');
    // Moved from the impegno: the title the impegno names wins over one under `event`.
    const again = await api.patch(`/impegni/${term.task.id}`, { title: 'Memoria di replica', event: { date: '2027-03-15', title: 'Altro' } });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ task: { title: 'Memoria di replica', planned_date: '2027-03-15', due_date: '2027-03-15' }, event: { title: 'Memoria di replica' } });
    // A hearing postponed: its task goes on to the new one, on the new day.
    const hearing = (await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-04-10' } })).body;
    const postponed = await api.post(`/events/${hearing.event.code}/postpone`, { version: hearing.event.version, date: '2027-05-20' });
    expect(postponed.status).toBe(200);
    expect(await own(hearing.task.id)).toBe('Udienza planned 2027-05-20 due 2027-05-20');
    expect(postponed.body.nextHearing.impegno.id).toBe(hearing.task.id);
    // The postponed one, opened again, has a task of its own again.
    const old = (await api.get(`/events/${hearing.event.code}`)).body;
    expect(old.impegno).toBeNull();
    const reopened = await api.patch(`/events/${hearing.event.code}`, { version: old.version, status: 'to_do' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.impegno).toMatchObject({ priority: 2 });
    expect(reopened.body.impegno.id).not.toBe(hearing.task.id);
    expect(await prisma.task.count({ where: { isEventTask: true } })).toBe(3);
  });

  it('a check that repeats counts from the day it is on now, and goes on however it is closed', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const check = (await api.post('/impegni', { kind: 'check', title: 'Controllo PEC', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', event: { date: '2027-03-10' } })).body;
    // Moved two days on, then done: the next one is a week after where it was moved to.
    const moved = await api.patch(`/events/${check.event.code}`, { version: check.event.version, date: '2027-03-12' });
    const done = await api.post(`/impegni/${check.task.id}/complete`, { event: { date: '2027-03-12' } });
    expect(done.status).toBe(200);
    expect(moved.status).toBe(200);
    const second = await prisma.workEvent.findFirstOrThrow({ where: { type: 'check', status: 'to_do' } });
    expect(second.date).toBe('2027-03-19');
    // Closed by an edit of its state, not by «done»: the series goes on all the same, and the rule moves with it.
    const closed = await api.patch(`/events/${second.code}`, { version: second.version, status: 'done', doneDate: '2027-03-19' });
    expect(closed.status).toBe(200);
    const open = await prisma.workEvent.findMany({ where: { type: 'check', status: 'to_do' } });
    expect(open.map((event) => event.date)).toEqual(['2027-03-26']);
    const rules = await prisma.task.findMany({ where: { isEventTask: true }, select: { recurrence: true, completedAt: true }, orderBy: { plannedDate: 'asc' } });
    expect(rules.map((task) => `${task.recurrence ?? '-'} ${task.completedAt ? 'closed' : 'open'}`)).toEqual(['- closed', '- closed', 'FREQ=WEEKLY open']);
    // «Non dovuta» ends it.
    const last = await api.post(`/events/${open[0].code}/done`, { version: open[0].version, status: 'not_due' });
    expect(last.status).toBe(200);
    expect(await prisma.workEvent.count({ where: { type: 'check', status: 'to_do' } })).toBe(0);
  });

  it('an event that comes back without its task gets one again: the planner empties its trash, the register does not', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const hearing = (await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-03-10' } })).body;
    const term = (await api.post('/impegni', { kind: 'deadline', title: 'Memoria', proceeding: proceeding.code, event: { date: '2027-03-01' } })).body;
    const own = (code: string) => prisma.task.findMany({ where: { isEventTask: true, workEvent: { code } }, select: { id: true, deletedAt: true, priority: true } });
    // The hearing goes to the trash and the planner's sweep, a month later, takes its task away for good.
    expect((await api.del(`/impegni/${hearing.task.id}`)).status).toBe(200);
    await prisma.task.delete({ where: { id: hearing.task.id } });
    const event = await prisma.workEvent.findFirstOrThrow({ where: { code: hearing.event.code } });
    expect((await api.post(`/events/${hearing.event.code}/restore`, { version: event.version })).status).toBe(200);
    expect(await own(hearing.event.code)).toEqual([{ id: expect.not.stringMatching(hearing.task.id), deletedAt: null, priority: 2 }]);
    // The same with its practice: both events come back, each with one task of its own.
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    await prisma.task.deleteMany({ where: { isEventTask: true, workEvent: { code: term.event.code } } });
    expect((await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    expect(await own(term.event.code)).toHaveLength(1);
    expect(await own(hearing.event.code)).toHaveLength(1);
    // Held with a next hearing after its own task is gone: the next one has its own all the same, and nobody's account on it.
    await prisma.task.deleteMany({ where: { isEventTask: true, workEvent: { code: hearing.event.code } } });
    const now = (await api.get(`/events/${hearing.event.code}`)).body;
    const held = await api.post(`/events/${hearing.event.code}/held`, { version: now.version, outcome: 'Rinvio', nextHearing: { date: '2027-06-10' } });
    expect(held.status).toBe(200);
    expect(await prisma.task.findFirstOrThrow({ where: { isEventTask: true, workEvent: { code: held.body.nextHearing.code } }, select: { priority: true, assigneeId: true, workAssigneeMemberId: true } })).toEqual({ priority: 2, assigneeId: null, workAssigneeMemberId: null });
  });
});
