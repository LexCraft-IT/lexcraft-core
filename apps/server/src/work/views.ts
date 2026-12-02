import { z } from 'zod';
import { addDays } from '../lingo/studyDay';
import * as v from './validation';
import { inWork, todayRome, type WorkTx } from './service/common';
import { areasByType } from './service/lists';
import { EVENT_INCLUDE, livePractice, viewEvents } from './service/read';
import { serializePractice, serializeProceeding } from './service/serialize';

/**
 * The views (spec §7.2): week, month, acts, alarms, a practice's card, by person, by area. Computed from the live rows
 * of the main register on every call and never stored. «Open» is `isOpenEvent`: not in a closing state, not in a
 * closed practice. `today` is Rome's day unless a request names one (a test, or a page that wants to look at another day).
 */

/** A hearing is on the week's list from this many days away; any other event from `OTHER_DAYS`. */
export const HEARING_DAYS = 14;
export const OTHER_DAYS = 30;
/** A month is shown as six weeks: 42 days from the first. */
export const MONTH_DAYS = 42;

const today = v.day.optional();
export const dayQuerySchema = z.object({ today });
export const monthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Un mese si scrive AAAA-MM.' }).refine((value) => v.isDay(`${value}-01`), { message: 'Mese non valido.' }).optional(),
  area: v.closed(v.AREAS, 'Area non prevista.').optional(),
  today,
});
export const personParamSchema = v.name;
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

const byDate = (a: View, b: View): number => {
  if (a.effectiveDate === b.effectiveDate) return a.code < b.code ? -1 : 1;
  if (a.effectiveDate === null) return 1;
  if (b.effectiveDate === null) return -1;
  return a.effectiveDate < b.effectiveDate ? -1 : 1;
};

/** The week: open events with an alarm, hearings within 14 days, the others within 30. Only open events: the firm's workbook limits its week to them too. */
export function weekView(userId: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day))
      .filter(({ view }) => view.open)
      .filter(({ view }) => {
        if (view.alarm) return true;
        if (view.daysLeft === null || view.daysLeft < 0) return false;
        return view.daysLeft <= (view.type === 'hearing' ? HEARING_DAYS : OTHER_DAYS);
      })
      .map(({ view }) => view)
      .sort(byDate);
    return { today: day, hearingDays: HEARING_DAYS, otherDays: OTHER_DAYS, events };
  });
}

/** The month: 42 days from the first of the month, every live event by its effective day, optionally of one area. */
export function monthView(userId: string, query: z.infer<typeof monthQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const first = `${query.month ?? day.slice(0, 7)}-01`;
    const last = addDays(first, MONTH_DAYS - 1);
    const areas = query.area ? await areasByType(tx) : null;
    const events = (await loadAll(tx, registerId, day))
      .filter(({ view }) => view.effectiveDate !== null && view.effectiveDate >= first && view.effectiveDate <= last)
      .filter(({ row }) => !areas || (row.proceeding.type !== null && areas.get(row.proceeding.type) === query.area))
      .map(({ view }) => view)
      .sort(byDate);
    const days = Array.from({ length: MONTH_DAYS }, (_, index) => {
      const date = addDays(first, index);
      return { date, events: events.filter((event) => event.effectiveDate === date) };
    });
    return { today: day, first, last, area: query.area ?? null, days };
  });
}

/** The acts: the open deadlines, in date order (what is to be drafted or filed). */
export function actsView(userId: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day)).filter(({ view }) => view.open && view.type === 'deadline').map(({ view }) => view).sort(byDate);
    return { today: day, events };
  });
}

/** Every event that raises an alarm today: a date past, a hearing without outcome, no date at all. */
export async function alarmEvents(tx: WorkTx, registerId: string, day: string): Promise<View[]> {
  return (await loadAll(tx, registerId, day)).filter(({ view }) => view.alarm !== null).map(({ view }) => view).sort(byDate);
}

export function alarmsView(userId: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    return { today: day, events: await alarmEvents(tx, registerId, day) };
  });
}

/** A practice's card: the practice, its proceedings and events, its next event and alarm, its latest diary entries. */
export function practiceCard(userId: string, code: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const practice = await livePractice(tx, registerId, code);
    const proceedings = await tx.workProceeding.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: { code: 'asc' } });
    const rows = await tx.workEvent.findMany({ where: { registerId, deletedAt: null, proceeding: { practiceId: practice.id, deletedAt: null } }, include: EVENT_INCLUDE, orderBy: { code: 'asc' } });
    const events = (await viewEvents(tx, rows, day)).sort(byDate);
    const diary = await tx.workDiaryEntry.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 20 });
    const next = events.find((event) => event.open && event.effectiveDate !== null && (event.daysLeft as number) >= 0) ?? null;
    return {
      today: day,
      practice: serializePractice(practice),
      proceedings: proceedings.map((proceeding) => serializeProceeding(proceeding, practice.code)),
      events,
      nextEvent: next && { code: next.code, title: next.title, effectiveDate: next.effectiveDate, daysLeft: next.daysLeft },
      alarm: practice.status === 'closed' ? null : (events.find((event) => event.alarm)?.alarm ?? null),
      diary: diary.map((entry) => ({ id: entry.id, date: entry.date, author: entry.author, text: entry.text, kind: entry.kind })),
    };
  });
}

/** The open events a person answers for: the event's own responsible, or, when it has none, the practice's. */
export function personView(userId: string, person: string, query: z.infer<typeof dayQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const day = query.today ?? todayRome();
    const events = (await loadAll(tx, registerId, day))
      .filter(({ view, row }) => view.open && (row.responsible ?? row.proceeding.practice.responsible) === person)
      .map(({ view }) => view)
      .sort(byDate);
    return { today: day, person, events };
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
