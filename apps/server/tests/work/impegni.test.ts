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

  it('makes a plain task of a practice named by its code, in the practice\'s dossier, as an event impegno names it', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const res = await api.post('/impegni', { kind: 'task', title: 'Telefonare al cliente', practice: practice.code, plannedDate: '2027-02-01' });
    expect(res.status).toBe(201);
    expect(res.body.task).toMatchObject({ dossier_id: practice.dossierId, is_event_task: false, planned_date: '2027-02-01' });
    expect((await api.post('/impegni', { kind: 'task', title: 'x', practice: 'P-999' })).status).toBe(404);
    expect((await api.post('/impegni', { kind: 'task', title: 'x', practice: practice.code, dossierId: practice.dossierId })).status).toBe(400);
    expect((await api.post('/impegni', { kind: 'task', title: 'x', practice: 'not a code' })).status).toBe(400);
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

  it('closes the task when the event is closed from the event, keeps it out of the generated tasks, and gives the event its task', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const made1 = await api.post('/impegni', { kind: 'deadline', title: 'Deposito', proceeding: proceeding.code, event: { date: '2027-05-01' }, labels: ['atti'] });
    expect(made1.body.event.openTasks).toEqual([]);
    // A term that is not peremptory starts at P3 (`src/work/priorities.ts`).
    expect(made1.body.event.impegno).toMatchObject({ id: made1.body.task.id, priority: 3, labels: ['atti'] });
    // Closed from the event's own action, as the Registro does: its task closes in the same transaction.
    const done = await api.post(`/events/${made1.body.event.code}/done`, { version: made1.body.event.version, status: 'done', date: '2027-04-30' });
    expect(done.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: made1.body.task.id } })).completedAt).not.toBeNull();
    // Reopened, the task is open again.
    const reopened = await api.patch(`/events/${made1.body.event.code}`, { version: done.body.version, status: 'to_do' });
    expect(reopened.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: made1.body.task.id } })).completedAt).toBeNull();
  });

  it('trashes and restores the task with its event, and hands it on to the next hearing when one is held or postponed', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const a = await api.post('/impegni', { kind: 'hearing', title: 'Udienza', proceeding: proceeding.code, event: { date: '2027-06-15' }, priority: 2 });
    const postponed = await api.post(`/events/${a.body.event.code}/postpone`, { version: a.body.event.version, date: '2027-06-30' });
    expect(postponed.status).toBe(200);
    const row = await prisma.task.findUniqueOrThrow({ where: { id: a.body.task.id } });
    expect(row.completedAt).toBeNull();
    const nextEvent = await prisma.workEvent.findFirstOrThrow({ where: { code: postponed.body.nextHearing.code } });
    expect(row.workEventId).toBe(nextEvent.id);
    expect(postponed.body.nextHearing.impegno).toMatchObject({ id: a.body.task.id, priority: 2 });
    const trashed = await request(app).delete(`/api/work/impegni/${a.body.task.id}`).set(authHeader(api.user));
    expect(trashed.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: a.body.task.id } })).deletedAt).not.toBeNull();
    const restored = await api.post(`/events/${postponed.body.nextHearing.code}/restore`, { version: nextEvent.version + 1 });
    expect(restored.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: a.body.task.id } })).deletedAt).toBeNull();
  });

  it('reads an impegno: the task, and its event for a hearing, a term or a check', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const a = await api.post('/impegni', { kind: 'check', title: 'Verifica', proceeding: proceeding.code, event: { date: '2027-07-01' } });
    const read = await request(app).get(`/api/work/impegni/${a.body.task.id}`).set(authHeader(api.user));
    expect(read.status).toBe(200);
    expect(read.body.event).toMatchObject({ code: a.body.event.code });
    const plain = await api.post('/impegni', { kind: 'task', title: 'Chiamare' });
    expect((await request(app).get(`/api/work/impegni/${plain.body.task.id}`).set(authHeader(api.user))).body.event).toBeNull();
  });
});
