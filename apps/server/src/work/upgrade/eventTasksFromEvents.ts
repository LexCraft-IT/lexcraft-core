import { randomUUID } from 'node:crypto';
import { dayToDate } from '../../lingo/studyDays';
import { effectiveDay, isClosingState } from '../alarms';
import { startingPriority } from '../priorities';
import type { WorkTx } from '../service/common';
import { chunks, type UpgradeContext, type UpgradeCounts } from './common';

/**
 * The step `event_tasks_from_events` (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md §3): every event made
 * before the impegno existed gets the task that IS it (`Task.isEventTask`), so that the events made before and after
 * behave alike. An event made after gets its task in the transaction that makes it (`events.ts`, `impegni.ts`).
 *
 * The task is what `createEventTask` makes: in the dossier of the event's practice, for the account whose register holds
 * the event, dated by the event's effective day, with the starting priority of its kind (`../priorities`), after the last
 * task of its list. It takes the state of its event: closed with it (on the day it was done, else when it was last
 * written), in the trash with it, at the same instant, so that restoring the event brings its task back.
 *
 * Read plainly and joined here, never through a relation nor with a list of ids (`../chunks`): a register may hold
 * thousands of events. Nothing is logged: the change log does not keep tasks, and a title may name a client.
 */
export async function eventTasksFromEvents(tx: WorkTx, _context: UpgradeContext & { at: Date }): Promise<UpgradeCounts> {
  const have = new Set((await tx.task.findMany({ where: { isEventTask: true, workEventId: { not: null } }, select: { workEventId: true } })).map((row) => row.workEventId as string));
  const events = (await tx.workEvent.findMany()).filter((event) => !have.has(event.id));
  if (events.length === 0) return { events: 0, closed: 0, trashed: 0 };
  events.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.id < b.id ? -1 : 1));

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
  const tasks = events.map((event) => {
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
