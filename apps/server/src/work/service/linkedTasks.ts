import { dateToDay, dayToDate } from '../../lingo/studyDays';
import { dayOfMonth } from '../../tasks/recurrence';
import { effectiveDay } from '../alarms';
import { chunks } from '../chunks';
import type { WorkTx } from './common';
import { memberRef, type MemberRef, type People } from './people';

/**
 * The tasks an event generated (spec §2.8, G-643), seen from the event's side: the link is `Task.workEventId`, which exists
 * only in the local schema. A linked task's due date is the event's effective date, always: every write that can change that
 * date (a hand date, an override, a recomputation) calls `syncLinkedDueDates` in its own transaction. This module reads and
 * writes tasks through Work's own client and imports no other service, so the services that move dates can use it.
 */

/** What an event's page needs of a task: enough to propose closing it and to say whose it is, never its description. */
export type LinkedTask = { id: string; title: string; plannedDate: string | null; dueDate: string | null; assignee: MemberRef | null };

const day = (date: Date | null): string | null => (date ? dateToDay(date) : null);

/**
 * Sets the due date of every task linked to these events (open, closed or in the trash: the date is the event's, and a
 * task that comes back must not carry an old one) to the event's effective date. A task is written only when its date is
 * not already that one. With no date left, a time of day goes too (a due time needs a due date).
 *
 * The task that IS the event is planned on the event's day too, and a check that repeats counts from it: its planned
 * date and the day its repetition keeps follow, or the planner would list a moved hearing on its old day and the next
 * check would be counted from where this one no longer is. A task the event only generated keeps the day the lawyer
 * planned it for.
 */
export async function syncLinkedDueDates(tx: WorkTx, eventIds: readonly string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const tasks = await tx.task.findMany({ where: { workEventId: { in: [...eventIds] } }, select: { id: true, workEventId: true, dueDate: true, plannedDate: true, isEventTask: true, recurrence: true } });
  if (tasks.length === 0) return;
  const events = await tx.workEvent.findMany({ where: { id: { in: [...new Set(tasks.map((task) => task.workEventId as string))] } } });
  const due = new Map(events.map((event) => [event.id, effectiveDay(event)]));
  for (const task of tasks) {
    const wanted = due.get(task.workEventId as string) ?? null;
    const data: Record<string, unknown> = {};
    if (day(task.dueDate) !== wanted) Object.assign(data, wanted === null ? { dueDate: null, dueTime: null } : { dueDate: dayToDate(wanted) });
    if (task.isEventTask && day(task.plannedDate) !== wanted) {
      Object.assign(data, wanted === null ? { plannedDate: null, plannedTime: null, recurrenceDay: null } : { plannedDate: dayToDate(wanted), ...(task.recurrence ? { recurrenceDay: dayOfMonth(wanted) } : {}) });
    }
    if (Object.keys(data).length > 0) await tx.task.update({ where: { id: task.id }, data: data as never });
  }
}

/**
 * A postponed hearing is a new event: the tasks still to do move to it (and `syncLinkedDueDates` then gives them its date),
 * while those already done stay with the hearing they belonged to. Returns how many moved.
 */
export async function moveOpenTasks(tx: WorkTx, fromEventId: string, toEventId: string): Promise<number> {
  const { count } = await tx.task.updateMany({ where: { workEventId: fromEventId, completedAt: null, deletedAt: null }, data: { workEventId: toEventId } });
  return count;
}

/** The open tasks (not done, not in the trash) an event generated, in planned order: its own task, the impegno's, is not among them (`eventTasksByEvent`). */
export async function openTasksByEvent(tx: WorkTx, eventIds: readonly string[], people: People): Promise<Map<string, LinkedTask[]>> {
  const out = new Map<string, LinkedTask[]>();
  if (eventIds.length === 0) return out;
  // The views ask this of every live event of the register, well past a thousand: the ids go in pieces and the order
  // is given here, since an ordered query with a long `in` is one Prisma does not split (`../chunks`).
  const rows = [];
  for (const part of chunks(eventIds)) {
    rows.push(...(await tx.task.findMany({
      where: { workEventId: { in: part }, isEventTask: false, completedAt: null, deletedAt: null },
      select: { id: true, title: true, plannedDate: true, dueDate: true, position: true, workEventId: true, workAssigneeMemberId: true },
    })));
  }
  // By planned date, the unplanned last; then by place; then by id.
  rows.sort((a, b) => {
    const [x, y] = [a.plannedDate?.getTime() ?? Infinity, b.plannedDate?.getTime() ?? Infinity];
    if (x !== y) return x < y ? -1 : 1;
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const row of rows) {
    const list = out.get(row.workEventId as string) ?? [];
    list.push({ id: row.id, title: row.title, plannedDate: day(row.plannedDate), dueDate: day(row.dueDate), assignee: memberRef(people, row.workAssigneeMemberId) });
    out.set(row.workEventId as string, list);
  }
  return out;
}

/** The open tasks whose planned date falls after their due date (the event moved earlier): the warning of §2.8. */
export const plannedAfterDue = (tasks: readonly LinkedTask[]): Array<{ task: string; plannedDate: string; dueDate: string }> =>
  tasks.flatMap((task) => (task.plannedDate !== null && task.dueDate !== null && task.plannedDate > task.dueDate ? [{ task: task.id, plannedDate: task.plannedDate, dueDate: task.dueDate }] : []));

/** The task that IS the event (the impegno's, `Task.isEventTask`), with what the task keeps of its own. */
export type EventTaskLink = { id: string; priority: number; labels: string[]; recurrence: string | null; recurrenceFrom: string };

/** The event task of each of these events (the one in the trash is not read: an event in the trash is not shown either). */
export async function eventTasksByEvent(tx: WorkTx, eventIds: readonly string[]): Promise<Map<string, EventTaskLink>> {
  const out = new Map<string, EventTaskLink>();
  if (eventIds.length === 0) return out;
  const rows = await tx.task.findMany({ where: { workEventId: { in: [...eventIds] }, isEventTask: true, deletedAt: null }, select: { id: true, priority: true, labels: true, workEventId: true, recurrence: true, recurrenceFrom: true } });
  for (const row of rows) out.set(row.workEventId as string, { id: row.id, priority: row.priority, labels: (row.labels ?? []) as string[], recurrence: row.recurrence, recurrenceFrom: row.recurrenceFrom });
  return out;
}

/**
 * The event task follows its event, in the event's own transaction: closed with it (and open again when the event is), in the
 * trash with it (and out again when it is restored). A postponed hearing does not close it: the task goes on to the new one.
 */
export async function syncEventTask(tx: WorkTx, eventId: string, change: { closed: boolean } | { trashed: boolean }): Promise<void> {
  const now = new Date();
  if ('closed' in change) {
    await tx.task.updateMany({
      where: { workEventId: eventId, isEventTask: true, deletedAt: null, completedAt: change.closed ? null : { not: null } },
      data: { completedAt: change.closed ? now : null },
    });
  } else {
    await tx.task.updateMany({
      where: { workEventId: eventId, isEventTask: true, deletedAt: change.trashed ? null : { not: null } },
      data: { deletedAt: change.trashed ? now : null },
    });
  }
}

/**
 * The same for the events that go to the trash with their practice or their proceeding, or come back with it: their
 * own tasks follow, at the same instant (`trashedAt`), or come back (null). In pieces: a practice may hold thousands.
 */
export async function syncEventTasksOf(tx: WorkTx, eventIds: readonly string[], trashedAt: Date | null): Promise<void> {
  for (const part of chunks(eventIds)) {
    await tx.task.updateMany({ where: { workEventId: { in: part }, isEventTask: true, deletedAt: trashedAt === null ? { not: null } : null }, data: { deletedAt: trashedAt } });
  }
}

/**
 * Makes the task that IS this event (`Task.isEventTask`): in the practice's dossier, dated by the event's effective day, at
 * the end of that dossier's tasks. A hearing is born at P2 and a peremptory term too (`priority` says otherwise; G-805).
 *
 * `positions` is for a caller that makes many in one transaction (the import): the next position of each dossier is read
 * once and counted up from there, instead of one `max` over all the dossier's tasks per event, which costs the square of the
 * number of events of one practice. Without it (every route) the position is read each time, as it always was.
 */
export async function createEventTask(
  tx: WorkTx,
  userId: string,
  event: Parameters<typeof effectiveDay>[0] & { id: string },
  dossierId: string | null,
  own: {
    title: string;
    description: string | null;
    priority: number;
    labels: string[];
    assigneeId: string | null;
    /** Only a check repeats (`events.ts`, `repeatCheck`). */
    recurrence?: string | null;
    recurrenceFrom?: 'pianificata' | 'completamento';
    recurrenceDay?: number | null;
  },
  positions?: Map<string | null, number>,
) {
  const due = effectiveDay(event);
  let position = positions?.get(dossierId);
  if (position === undefined) {
    const last = await tx.task.aggregate({ where: { userId, dossierId, parentId: null, deletedAt: null }, _max: { position: true } });
    position = (last._max.position ?? -1) + 1;
  }
  positions?.set(dossierId, position + 1);
  return tx.task.create({
    data: {
      userId,
      dossierId,
      position,
      ...own,
      plannedDate: due === null ? null : dayToDate(due),
      dueDate: due === null ? null : dayToDate(due),
      origin: 'lavoro',
      workEventId: event.id,
      isEventTask: true,
    },
  });
}
