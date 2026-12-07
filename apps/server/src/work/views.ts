import { z } from 'zod';
import { addDays } from '../lingo/studyDay';
import { dayToDate } from '../lingo/studyDays';
import { serializeTask, VIEW_LIMIT } from '../tasks/tasks';
import * as v from './validation';
import { inWork, todayRome, type WorkTx } from './service/common';
import { AppError } from '../middleware/errorHandler';
import { areasByType } from './service/lists';
import { loadPeople, memberRef } from './service/people';
import { EVENT_INCLUDE, livePractice, viewEvents, type LoadedEvent } from './service/read';
import { accountsOfPractice } from './service/accounts';
import { NO_PARTY_NAMES, partyNames } from './service/parties';
import { serializePractice, serializeProceeding } from './service/serialize';

/**
 * The views (spec §7.2): week, month, acts, alarms, a practice's card, by member, by area. Computed from the live rows
 * of the main register on every call and never stored. «Open» is `isOpenEvent`: not in a closing state, not in a
 * closed practice. `today` is Rome's day unless a request names one (a test, or a page that wants to look at another day).
 *
 * «Tutto lo studio / I miei» (spec 2026-12-03 §3.5): week, month, acts and alarms take `scope=firm|mine`. An event is
 * a member's when the member answers for it: the event's own responsible or, when it has none, the practice's. The
 * same rule as the view by member, so «I miei» is that view of oneself. A way of looking, not a permission: `firm`
 * shows everything, to everyone (G-667).
 */

/** A hearing is on the week's list from this many days away; any other event from `OTHER_DAYS`. */
export const HEARING_DAYS = 14;
export const OTHER_DAYS = 30;
/** A month is shown as six weeks: 42 days from the first. */
export const MONTH_DAYS = 42;

const today = v.day.optional();
const scope = v.closed(v.SCOPES, 'Ambito non previsto.').default('firm');
export const dayQuerySchema = z.object({ today });
export const scopedDayQuerySchema = z.object({ today, scope });
export const monthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Un mese si scrive AAAA-MM.' }).refine((value) => v.isDay(`${value}-01`), { message: 'Mese non valido.' }).optional(),
  area: v.closed(v.AREAS, 'Area non prevista.').optional(),
  today,
  scope,
});
export const areaParamSchema = v.closed(v.AREAS, 'Area non prevista.');

type View = Awaited<ReturnType<typeof viewEvents>>[number];

/** Every live event of the register in a live proceeding and practice, as the page reads it. */
async function loadAll(tx: WorkTx, registerId: string, day: string) {
  const rows = await tx.workEvent.findMany({
    where: { registerId, deletedAt: null, proceeding: { deletedAt: null, practice: { deletedAt: null } } },
    include: EVENT_INCLUDE,
    orderBy: { code: 'asc' },
  });
  const views = await viewEvents(tx, rows, day);
  return rows.map((row, index) => ({ row, view: views[index] }));
}

/** Whether the member answers for an event: its own responsible or, when it has none, the practice's. */
const isOf = (row: LoadedEvent, memberId: string | null): boolean => memberId !== null && (row.responsibleMemberId ?? row.proceeding.practice.responsibleMemberId) === memberId;
/** The filter of a scope: everything for the firm, the session's member's for «I miei» (nothing, on a file without members). */
const inScope = (wanted: (typeof v.SCOPES)[number], selfMemberId: string | null) => ({ row }: { row: LoadedEvent }): boolean => wanted === 'firm' || isOf(row, selfMemberId);
/**
 * The open tasks of the days from `from` to `to`, by the day they are planned (or, with none, due): the plain ones and the ones
 * an event generated, never the task that IS an event (the event is listed). With the code of the practice they are filed under.
 */
export async function tasksInRange(tx: WorkTx, userId: string, from: string, to: string) {
  const range = { gte: dayToDate(from), lte: dayToDate(to) };
  const rows = await tx.task.findMany({
    where: { userId, deletedAt: null, completedAt: null, isEventTask: false, OR: [{ plannedDate: range }, { plannedDate: null, dueDate: range }] },
    orderBy: [{ plannedDate: 'asc' }, { dueDate: 'asc' }, { priority: 'asc' }, { position: 'asc' }],
    take: VIEW_LIMIT,
  });
  const dossiers = [...new Set(rows.flatMap((row) => (row.dossierId ? [row.dossierId] : [])))];
  const practices = dossiers.length === 0 ? [] : await tx.workPractice.findMany({ where: { dossierId: { in: dossiers }, deletedAt: null }, select: { dossierId: true, code: true } });
  const code = new Map(practices.map((p) => [p.dossierId, p.code]));
  const people = await loadPeople(tx);
  return rows.map((row) => {
    const task = serializeTask(row as never);
    // Who the task is given to, a member of the firm (`Task.workAssigneeMemberId`), as an event's row says who answers for it.
    return { ...task, day: task.planned_date ?? task.due_date, practice: row.dossierId ? code.get(row.dossierId) ?? null : null, responsible: memberRef(people, row.workAssigneeMemberId) };
  });
}

/** The Agenda's own tasks (origin «lavoro») with no date at all, top-level and open: Oggi's «Senza data». */
export async function undatedTasks(tx: WorkTx, userId: string) {
  const rows = await tx.task.findMany({
    where: { userId, deletedAt: null, completedAt: null, isEventTask: false, parentId: null, origin: 'lavoro', plannedDate: null, dueDate: null },
    orderBy: [{ priority: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
    take: VIEW_LIMIT,
  });
  const people = await loadPeople(tx);
  return rows.map((row) => ({ ...serializeTask(row as never), responsible: memberRef(people, row.workAssigneeMemberId) }));
}

export function undatedImpegni(userId: string) {
  return inWork(userId, async (tx) => ({ tasks: await undatedTasks(tx, userId) }));
}

const byDate = (a: View, b: View): number => {
  if (a.effectiveDate === b.effectiveDate) return a.code < b.code ? -1 : 1;
  if (a.effectiveDate === null) return 1;
  if (b.effectiveDate === null) return -1;
  return a.effectiveDate < b.effectiveDate ? -1 : 1;
};

/** The week: open events with an alarm, hearings within 14 days, the others within 30. Only open events: the firm's workbook limits its week to them too. */
export function weekView(userId: string, query: z.infer<typeof scopedDayQuerySchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day))
      .filter(inScope(query.scope, selfMemberId))
      .filter(({ view }) => view.open)
      .filter(({ view }) => {
        if (view.alarm) return true;
        if (view.daysLeft === null || view.daysLeft < 0) return false;
        return view.daysLeft <= (view.type === 'hearing' ? HEARING_DAYS : OTHER_DAYS);
      })
      .map(({ view }) => view)
      .sort(byDate);
    return { today: day, scope: query.scope, hearingDays: HEARING_DAYS, otherDays: OTHER_DAYS, events };
  });
}

/** The month: 42 days from the first of the month, every live event by its effective day, optionally of one area. */
export function monthView(userId: string, query: z.infer<typeof monthQuerySchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const day = query.today ?? todayRome();
    const first = `${query.month ?? day.slice(0, 7)}-01`;
    const last = addDays(first, MONTH_DAYS - 1);
    const areas = query.area ? await areasByType(tx) : null;
    const events = (await loadAll(tx, registerId, day))
      .filter(inScope(query.scope, selfMemberId))
      .filter(({ view }) => view.effectiveDate !== null && view.effectiveDate >= first && view.effectiveDate <= last)
      .filter(({ row }) => !areas || (row.proceeding.type !== null && areas.get(row.proceeding.type) === query.area))
      .map(({ view }) => view)
      .sort(byDate);
    // The tasks of the month too (the plain ones and the ones an event generated): no area, a task has none.
    const tasks = query.area ? [] : await tasksInRange(tx, userId, first, last);
    const days = Array.from({ length: MONTH_DAYS }, (_, index) => {
      const date = addDays(first, index);
      return { date, events: events.filter((event) => event.effectiveDate === date), tasks: tasks.filter((task) => task.day === date) };
    });
    return { today: day, scope: query.scope, first, last, area: query.area ?? null, days };
  });
}

export const rangeQuerySchema = z
  .object({ from: v.day, to: v.day })
  .strict()
  // (A refinement runs on days that are not days too: it says nothing of them, their own rule already did.)
  .refine((query) => !v.isDay(query.from) || !v.isDay(query.to) || query.from <= query.to, { message: 'La prima data non può seguire la seconda.' })
  .refine((query) => !v.isDay(query.from) || !v.isDay(query.to) || query.to <= addDays(query.from, 366), { message: 'Un intervallo è al più di un anno.' });

/** The impegni of an interval: the open tasks and the events (open or closed) that fall in it, for the client and the MCP to list. */
export function impegniInRange(userId: string, query: z.infer<typeof rangeQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const events = (await loadAll(tx, registerId, todayRome()))
      .filter(({ view }) => view.effectiveDate !== null && view.effectiveDate >= query.from && view.effectiveDate <= query.to)
      .map(({ view }) => view)
      .sort(byDate);
    return { from: query.from, to: query.to, tasks: await tasksInRange(tx, userId, query.from, query.to), events };
  });
}

/** The acts: the open deadlines, in date order (what is to be drafted or filed). */
export function actsView(userId: string, query: z.infer<typeof scopedDayQuerySchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day)).filter(inScope(query.scope, selfMemberId)).filter(({ view }) => view.open && view.type === 'deadline').map(({ view }) => view).sort(byDate);
    return { today: day, scope: query.scope, events };
  });
}

/** Every event that raises an alarm today: a date past, a hearing without outcome, no date at all. */
export async function alarmEvents(tx: WorkTx, registerId: string, day: string): Promise<View[]> {
  return (await loadAll(tx, registerId, day)).filter(({ view }) => view.alarm !== null).map(({ view }) => view).sort(byDate);
}

export function alarmsView(userId: string, query: z.infer<typeof scopedDayQuerySchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day)).filter(inScope(query.scope, selfMemberId)).filter(({ view }) => view.alarm !== null).map(({ view }) => view).sort(byDate);
    return { today: day, scope: query.scope, events };
  });
}

/** A practice's card: the practice, its proceedings and events, its next event and alarm, its latest diary entries. */
export function practiceCard(userId: string, code: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const practice = await livePractice(tx, registerId, code);
    const proceedings = await tx.workProceeding.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: { code: 'asc' } });
    const rows = await tx.workEvent.findMany({ where: { registerId, deletedAt: null, proceeding: { practiceId: practice.id, deletedAt: null } }, include: EVENT_INCLUDE, orderBy: { code: 'asc' } });
    const people = await loadPeople(tx);
    const events = (await viewEvents(tx, rows, day, people)).sort(byDate);
    const diary = await tx.workDiaryEntry.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 20 });
    const next = events.find((event) => event.open && event.effectiveDate !== null && (event.daysLeft as number) >= 0) ?? null;
    return {
      today: day,
      practice: serializePractice(practice, people, (await partyNames(tx, [practice])).get(practice.id) ?? NO_PARTY_NAMES),
      // «Conti della pratica»: its totals of time and fees (spec 2026-12-07 §6).
      accounts: await accountsOfPractice(tx, registerId, practice.id),
      proceedings: proceedings.map((proceeding) => serializeProceeding(proceeding, practice.code)),
      events,
      nextEvent: next && { code: next.code, title: next.title, effectiveDate: next.effectiveDate, daysLeft: next.daysLeft },
      alarm: practice.status === 'closed' ? null : (events.find((event) => event.alarm)?.alarm ?? null),
      diary: diary.map((entry) => ({ id: entry.id, date: entry.date, author: memberRef(people, entry.authorMemberId), authorText: entry.author, text: entry.text, kind: entry.kind })),
    };
  });
}

/**
 * The open events a member answers for: the event's own responsible, or, when it has none, the practice's. A member
 * who left is still a member here (his open events are what the firm must hand over); one in the trash is nobody (404).
 */
export function memberView(userId: string, memberId: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const member = memberRef(await loadPeople(tx), (await tx.workMember.findFirst({ where: { id: memberId, deletedAt: null }, select: { id: true } }))?.id ?? null);
    if (!member) throw new AppError(404, 'Membro non trovato.');
    const events = (await loadAll(tx, registerId, day))
      .filter(({ view, row }) => view.open && isOf(row, memberId))
      .map(({ view }) => view)
      .sort(byDate);
    return { today: day, member, events };
  });
}

/** The open events of the proceedings whose type the firm placed in an area. */
export function areaView(userId: string, area: v.Area, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const areas = await areasByType(tx);
    const events = (await loadAll(tx, registerId, day))
      .filter(({ view, row }) => view.open && row.proceeding.type !== null && areas.get(row.proceeding.type) === area)
      .map(({ view }) => view)
      .sort(byDate);
    return { today: day, area, events };
  });
}
