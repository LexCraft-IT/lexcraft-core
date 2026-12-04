import { describe, expect, it } from 'vitest';
import { request, app, authHeader } from '../helpers';
import { handEvent, lawyer, made, onLocalFile, prisma } from './support';

/** The impegno, whole (round 3): responsible, repetition of a check, one transaction for the edit, the range read, the backfill. */

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

describe.skipIf(!onLocalFile)('the impegno, whole', () => {
  it('gives a plain task a responsible, edits it, and reads it back as a task field', async () => {
    const api = await lawyer();
    const res = await api.post('/impegni', { kind: 'task', title: 'Preparare la memoria', responsible: 'Avv. Rossi' });
    expect(res.status).toBe(201);
    expect(res.body.task.responsible).toBe('Avv. Rossi');
    const patched = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ responsible: null, priority: 2 });
    expect(patched.status).toBe(200);
    expect(patched.body.task).toMatchObject({ responsible: null, priority: 2 });
  });

  it('keeps a task with no date without a date', async () => {
    const api = await lawyer();
    const res = await api.post('/impegni', { kind: 'task', title: 'Senza data' });
    expect(res.body.task).toMatchObject({ planned_date: null, due_date: null });
  });

  it('gives a hearing its responsible on the event, and moves it with one edit', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, responsible: 'Avv. Bianchi', event: { date: '2027-03-10' } });
    expect(res.body.event.responsible).toBe('Avv. Bianchi');
    const patched = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ responsible: 'Avv. Verdi', priority: 3, title: 'Prima udienza' });
    expect(patched.status).toBe(200);
    expect(patched.body.event).toMatchObject({ responsible: 'Avv. Verdi', title: 'Prima udienza' });
    expect(patched.body.task).toMatchObject({ priority: 3, title: 'Prima udienza' });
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
    const check = await api.post('/impegni', { kind: 'check', title: 'Controllo PEC', proceeding: proceeding.code, recurrence: 'FREQ=WEEKLY', priority: 2, labels: ['pec'], responsible: 'Avv. Rossi', event: { date: '2027-03-10' } });
    const done = await request(app).post(`/api/work/impegni/${check.body.task.id}/complete`).set(authHeader(api.user)).send({ date: '2027-03-10' });
    expect(done.status).toBe(200);
    const next = await prisma.workEvent.findMany({ where: { type: 'check', title: 'Controllo PEC', status: 'to_do' } });
    expect(next).toHaveLength(1);
    expect(next[0].date).toBe('2027-03-17');
    expect(next[0].responsible).toBe('Avv. Rossi');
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
    const userId = (await prisma.workRegister.findFirstOrThrow()).userId;
    // Loaded here: the module exists only in the desktop mode, and this file is also collected online (where it is skipped).
    const { backfillEventTasks } = await import('../../src/work/service/backfill');
    const made1 = await prisma.$transaction((tx) => backfillEventTasks(tx as never, userId));
    expect(made1).toBeGreaterThanOrEqual(4);
    const tasks = await prisma.task.findMany({ where: { isEventTask: true }, include: { workEvent: true } });
    const byTitle = new Map(tasks.map((t) => [t.title, t]));
    expect(byTitle.get('Vecchia udienza')).toMatchObject({ priority: 1, completedAt: null, deletedAt: null });
    expect(byTitle.get('Vecchio termine')).toMatchObject({ priority: 4, completedAt: null });
    expect(byTitle.get('Termine chiuso')?.completedAt).not.toBeNull();
    expect(byTitle.get('Verifica cestinata')?.deletedAt).not.toBeNull();
    expect(day(byTitle.get('Vecchio termine')?.dueDate ?? null)).toBe('2027-06-02');
    // Idempotent: a second pass writes nothing.
    expect(await prisma.$transaction((tx) => backfillEventTasks(tx as never, userId))).toBe(0);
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
});
