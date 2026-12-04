import { describe, expect, it } from 'vitest';
import { request, app, authHeader } from '../helpers';
import { lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

/** The impegno (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md): one way in for a task, a hearing, a deadline, a check. */

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

describe.skipIf(!onLocalFile)('POST /work/impegni', () => {
  it('makes a plain task as /api/tasks does, with no event', async () => {
    const api = await lawyer();
    const res = await api.post('/impegni', { kind: 'task', title: 'Chiamare il cliente', priority: 2, labels: ['telefono'] });
    expect(res.status).toBe(201);
    expect(res.body.event).toBeNull();
    expect(res.body.task).toMatchObject({ title: 'Chiamare il cliente', priority: 2, labels: ['telefono'], is_event_task: false, work_event_id: null });
  });

  it('makes a plain task with every field /api/tasks takes (deadline, origin, repetition) and refuses what it refuses', async () => {
    const api = await lawyer();
    const ok = await api.post('/impegni', { kind: 'task', title: 'Fatturare', plannedDate: '2027-02-01', plannedTime: '10:00', dueDate: '2027-02-10', dueTime: '12:00', origin: 'lavoro', priority: 1 });
    expect(ok.status).toBe(201);
    expect(ok.body.task).toMatchObject({ planned_date: '2027-02-01', planned_time: '10:00', due_date: '2027-02-10', due_time: '12:00', origin: 'lavoro', priority: 1 });
    const repeating = await api.post('/impegni', { kind: 'task', title: 'Rassegna', plannedDate: '2027-02-01', recurrence: 'FREQ=WEEKLY', recurrenceFrom: 'completamento' });
    expect(repeating.status).toBe(201);
    expect(repeating.body.task).toMatchObject({ recurrence: 'FREQ=WEEKLY', recurrence_from: 'completamento' });
    expect((await api.post('/impegni', { kind: 'task', title: 'x', recurrence: 'every day' })).status).toBe(400);
    expect((await api.post('/impegni', { kind: 'task', title: 'x', dueDate: '2027-13-40' })).status).toBe(400);
    expect((await api.post('/impegni', { kind: 'task', title: '   ' })).status).toBe(400);
  });

  it('makes a hearing: the event and its task in one go, the task at P1, dated by the event, in the practice\'s dossier', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'hearing', title: 'Prima udienza', proceeding: proceeding.code, event: { date: '2027-03-10', time: '09:30' } });
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({ type: 'hearing', title: 'Prima udienza', date: '2027-03-10' });
    expect(res.body.task).toMatchObject({ priority: 1, planned_date: '2027-03-10', due_date: '2027-03-10', is_event_task: true, dossier_id: practice.dossierId ?? expect.anything() });
    const row = await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id } });
    expect(row.workEventId).not.toBeNull();
    expect(row.isEventTask).toBe(true);
  });

  it('keeps the priority editable, and the task of a hearing in the views as a task', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-03-10' } });
    const patched = await request(app).patch(`/api/work/impegni/${res.body.task.id}`).set(authHeader(api.user)).send({ priority: 3, labels: ['istruttoria'] });
    expect(patched.status).toBe(200);
    expect(patched.body.task).toMatchObject({ priority: 3, labels: ['istruttoria'] });
    const row = await prisma.task.findUniqueOrThrow({ where: { id: res.body.task.id } });
    expect(row.priority).toBe(3);
  });

  it('moves the date of the task with the event, and refuses a date sent for the task alone', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const res = await api.post('/impegni', { kind: 'deadline', title: 'Deposito memoria', proceeding: proceeding.code, event: { date: '2027-04-01' } });
    const id = res.body.task.id as string;
    const bad = await request(app).patch(`/api/work/impegni/${id}`).set(authHeader(api.user)).send({ plannedDate: '2027-04-05' });
    expect(bad.status).toBe(409);
    const moved = await request(app).patch(`/api/work/impegni/${id}`).set(authHeader(api.user)).send({ event: { version: res.body.event.version, date: '2027-04-02' } });
    expect(moved.status).toBe(200);
    expect(day((await prisma.task.findUniqueOrThrow({ where: { id } })).dueDate)).toBe('2027-04-02');
  });

  it('refuses a repetition on an event, an event on a plain task, a hearing with no proceeding', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    expect((await api.post('/impegni', { kind: 'hearing', title: 'x', proceeding: proceeding.code, recurrence: 'daily', event: { date: '2027-03-10' } })).status).toBe(400);
    expect((await api.post('/impegni', { kind: 'task', title: 'x', event: { date: '2027-03-10' } })).status).toBe(400);
    expect((await api.post('/impegni', { kind: 'hearing', title: 'x', event: { date: '2027-03-10' } })).status).toBe(400);
  });

  it('trashes the task and its event together, and marks a deadline done with its task', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const a = await api.post('/impegni', { kind: 'deadline', title: 'Termine A', proceeding: proceeding.code, event: { date: '2027-05-01' } });
    const b = await api.post('/impegni', { kind: 'deadline', title: 'Termine B', proceeding: proceeding.code, event: { date: '2027-05-02' } });
    const done = await request(app).post(`/api/work/impegni/${a.body.task.id}/complete`).set(authHeader(api.user)).send({});
    expect(done.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: a.body.task.id } })).completedAt).not.toBeNull();
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: a.body.event.code } })).status).toBe('done');
    const gone = await request(app).delete(`/api/work/impegni/${b.body.task.id}`).set(authHeader(api.user));
    expect(gone.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: b.body.task.id } })).deletedAt).not.toBeNull();
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: b.body.event.code } })).deletedAt).not.toBeNull();
  });
});
