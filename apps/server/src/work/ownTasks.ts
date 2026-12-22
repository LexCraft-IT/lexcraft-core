import { randomUUID } from 'node:crypto';
import type { WorkEvent } from '../generated/prisma-local/client';
import { dayToDate } from '../lingo/studyDays';
import { effectiveDay, isClosingState } from './alarms';
import { chunks } from './chunks';
import { startingPriority } from './priorities';
import type { WorkTx } from './service/common';

/**
 * The task that IS an event (`Task.isEventTask`, the impegno), for events that have none: the ones made before the
 * impegno existed (the one-time step `event_tasks_from_events`), and the ones that come back, from the trash or from
 * «rinviata», after theirs is gone (`ensureOwnTasks`). An event made today gets its task in the transaction that makes
 * it (`service/linkedTasks.ts`, `createEventTask`), and this makes the same one.
 *
 * In the dossier of the event's practice, for the account whose register holds the event, dated by the event's
 * effective day, with the starting priority of its kind (`priorities.ts`), after the last task of its list. It takes the
 * state of its event: closed with it (on the day it was done, else when it was last written), in the trash with it at
 * the same instant, so that restoring the event brings its task back.
 *
 * A postponed hearing gets none, as in the live flow: its task went on to the hearing that took its place.
 *
 * Read plainly and joined here, never through a relation nor with a growing list of ids (`chunks.ts`). Nothing is logged:
 * the change log does not keep tasks, and a title may name a client. This module opens no database of its own.
 */
export async function makeOwnTasks(tx: WorkTx, events: readonly WorkEvent[]): Promise<{ events: number; closed: number; trashed: number }> {
  const todo = events.filter((event) => event.status !== 'postponed').sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.id < b.id ? -1 : 1));
  if (todo.length === 0) return { events: 0, closed: 0, trashed: 0 };
  const practiceOf = new Map((await tx.workProceeding.findMany({ select: { id: true, practiceId: true } })).map((row) => [row.id, row.practiceId]));
  const dossierOf = new Map((await tx.workPractice.findMany({ select: { id: true, dossierId: true } })).map((row) => [row.id, row.dossierId]));
  const userOf = new Map((await tx.workRegister.findMany({ select: { id: true, userId: true } })).map((row) => [row.id, row.userId]));
  // After the last top-level task of each list, the trash included: a place is never given twice.
  const last = new Map<string, number>();
  for (const row of await tx.task.groupBy({ by: ['userId', 'dossierId'], where: { parentId: null }, _max: { position: true } })) {
    last.set(`${row.userId} ${row.dossierId ?? ''}`, row._max.position ?? -1);
  }
  let closed = 0;
  let trashed = 0;
  const tasks = todo.map((event) => {
    const userId = userOf.get(event.registerId) as string;
    const dossierId = dossierOf.get(practiceOf.get(event.proceedingId) as string) ?? null;
    const list = `${userId} ${dossierId ?? ''}`;
    const position = (last.get(list) ?? -1) + 1;
    last.set(list, position);
    const due = effectiveDay(event);
    const isClosed = isClosingState(event.status);
    if (isClosed) closed += 1;
    if (event.deletedAt !== null) trashed += 1;
    return {
      id: randomUUID(),
      userId,
      dossierId,
      position,
      title: event.title,
      priority: startingPriority(event.type, event.peremptory),
      labels: [],
      plannedDate: due === null ? null : dayToDate(due),
      dueDate: due === null ? null : dayToDate(due),
      origin: 'lavoro' as const,
      workEventId: event.id,
      isEventTask: true,
      completedAt: isClosed ? (event.doneDate ? new Date(`${event.doneDate}T12:00:00.000Z`) : event.updatedAt) : null,
      deletedAt: event.deletedAt,
    };
  });
  for (const part of chunks(tasks)) await tx.task.createMany({ data: part });
  return { events: tasks.length, closed, trashed };
}

/**
 * Every one of these events that has no task of its own gets one. For an event that comes back: the planner empties
 * its trash after thirty days while an event stays restorable for good, and a hearing that had been postponed handed
 * its task on. A task of its own in the trash is not one to make again: `syncEventTask` brings it back.
 */
export async function ensureOwnTasks(tx: WorkTx, eventIds: readonly string[]): Promise<void> {
  for (const part of chunks([...new Set(eventIds)])) {
    const have = new Set((await tx.task.findMany({ where: { workEventId: { in: part }, isEventTask: true }, select: { workEventId: true } })).map((row) => row.workEventId as string));
    const missing = part.filter((id) => !have.has(id));
    if (missing.length > 0) await makeOwnTasks(tx, await tx.workEvent.findMany({ where: { id: { in: missing } } }));
  }
}
