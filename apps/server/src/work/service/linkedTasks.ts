import { dateToDay, dayToDate } from '../../lingo/studyDays';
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
 */
export async function syncLinkedDueDates(tx: WorkTx, eventIds: readonly string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const tasks = await tx.task.findMany({ where: { workEventId: { in: [...eventIds] } }, select: { id: true, workEventId: true, dueDate: true } });
  if (tasks.length === 0) return;
  const events = await tx.workEvent.findMany({ where: { id: { in: [...new Set(tasks.map((task) => task.workEventId as string))] } } });
  const due = new Map(events.map((event) => [event.id, effectiveDay(event)]));
  for (const task of tasks) {
    const wanted = due.get(task.workEventId as string) ?? null;
    if (day(task.dueDate) === wanted) continue;
    await tx.task.update({ where: { id: task.id }, data: wanted === null ? { dueDate: null, dueTime: null } : { dueDate: dayToDate(wanted) } });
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

/** The open tasks (not done, not in the trash) linked to each of these events, in planned order. */
export async function openTasksByEvent(tx: WorkTx, eventIds: readonly string[], people: People): Promise<Map<string, LinkedTask[]>> {
  const out = new Map<string, LinkedTask[]>();
  if (eventIds.length === 0) return out;
  // The views ask this of every live event of the register, well past a thousand: the ids go in pieces and the order
  // is given here, since an ordered query with a long `in` is one Prisma does not split (`../chunks`).
  const rows = [];
  for (const part of chunks(eventIds)) {
    rows.push(...(await tx.task.findMany({
      where: { workEventId: { in: part }, completedAt: null, deletedAt: null },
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
