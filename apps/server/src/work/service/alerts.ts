import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { romeDay } from '../clock';
import { CLOSING_STATES } from '../alarms';
import { alertId, ALERT_TEXT, mergeAlerts, parseAlertId, raisedKinds, snoozeLatest, snoozeRefusal, sortAlerts, type RaisedAlert } from '../alerts';
import { isWorkingDay } from '../terms/calendar';
import { inWork, type WorkTx } from './common';
import { holidaysOf, loadHolidays } from './computation';
import { EVENT_INCLUDE, viewEvents } from './read';

/**
 * The alerts, read from the rows (spec §6): every active register of the profile (the main one today, the branches and the
 * workbook's register when they exist), one alert for the same event, day, state and kind across them, each naming its
 * registers. Nothing about an alert is stored except what the lawyer did with it, in `WorkAlertState`, one row per register
 * and alert: when it was snoozed to, when the page last showed it. «Missed» are the raised alerts the page never showed
 * (no row, or no `lastShownAt`), unsnoozed: an alert is named by its code, its day and its state, so a new one (a date
 * that moved, a term that became overdue) has never been shown, and one the page showed does not come back as missed
 * on the next day of its notice window.
 *
 * `now` is an instant a request may name (a test, or a page that looks at another moment); it defaults to the clock.
 */

export const nowSchema = z.object({ now: z.iso.datetime({ offset: true, error: 'Un istante si scrive come 2027-03-10T10:00:00+01:00.' }).optional() }).strict();
export const snoozeSchema = z
  .object({
    until: z.iso.datetime({ offset: true, error: 'Un istante si scrive come 2027-03-10T10:00:00+01:00.' }),
    now: nowSchema.shape.now,
  })
  .strict();
export const seenSchema = z.object({ ids: z.array(z.string().max(120)).max(500).optional(), now: nowSchema.shape.now }).strict();

export const clockOf = (now: string | undefined): Date => (now === undefined ? new Date() : new Date(now));

type Row = { registerId: string; alertKey: string; snoozedUntil: Date | null; lastShownAt: Date | null };

/** A raised alert with what the lawyer did with it. */
export type StatefulAlert = RaisedAlert & { snoozedUntil: Date | null; shown: boolean };

/** Whether the alert is snoozed at `now`. */
export const isSnoozed = (alert: { snoozedUntil: Date | null }, now: Date): boolean => alert.snoozedUntil !== null && alert.snoozedUntil.getTime() > now.getTime();

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);

/** Every alert raised at `now` across the profile's active registers, with its snooze and whether it was ever shown. */
export async function raisedAlerts(tx: WorkTx, userId: string, now: Date): Promise<StatefulAlert[]> {
  const today = romeDay(now);
  const registers = await tx.workRegister.findMany({ where: { userId, state: 'active', deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (registers.length === 0) return [];
  const registerIds = registers.map((register) => register.id);
  const closing = [...CLOSING_STATES];
  // An open event, or a closed one the receipts or a missing outcome still concern.
  const rows = await tx.workEvent.findMany({
    where: {
      registerId: { in: registerIds },
      deletedAt: null,
      proceeding: { deletedAt: null, practice: { deletedAt: null, status: { not: 'closed' } } },
      OR: [{ status: { notIn: closing } }, { type: 'hearing', status: 'held' }, { channel: 'telematic', status: { in: ['filed', 'accepted', 'done'] } }],
    },
    include: EVENT_INCLUDE,
    orderBy: { code: 'asc' },
  });
  const views = await viewEvents(tx, rows, today);
  const holidays = await loadHolidays(tx);
  const calendars = new Map<string, (day: string) => boolean>();
  const calendarOf = (court: string | null) => {
    const key = court ?? '';
    let calendar = calendars.get(key);
    if (!calendar) {
      const extraHolidays = new Set(holidaysOf(holidays, court));
      calendar = (day: string) => isWorkingDay(day, { saturdayIsHoliday: true, extraHolidays });
      calendars.set(key, calendar);
    }
    return calendar;
  };
  const registerOf = new Map(registers.map((register, index) => [register.id, { register, index }]));

  const raised: RaisedAlert[] = [];
  const ordered = rows.map((row, index) => ({ row, view: views[index] })).sort((a, b) => registerOf.get(a.row.registerId)!.index - registerOf.get(b.row.registerId)!.index);
  for (const { row, view } of ordered) {
    const register = registerOf.get(row.registerId)!.register;
    for (const { kind, term } of raisedKinds(row, row.proceeding.practice, today, calendarOf(row.proceeding.court))) {
      raised.push({
        id: alertId(row.code, view.effectiveDate, row.status, kind),
        kind,
        text: ALERT_TEXT[kind],
        state: row.status,
        effectiveDate: view.effectiveDate,
        daysLeft: view.daysLeft,
        term,
        // The marks come with an alert and never raise one: an unvalidated rule, a suspension not stated.
        event: { code: row.code, title: row.title, type: row.type, practice: view.practice, proceeding: view.proceeding, time: row.time, peremptory: row.peremptory, responsible: row.responsible, marks: view.marks },
        sources: [{ registerId: register.id, registerName: register.name, eventId: row.id }],
      });
    }
  }
  const merged = sortAlerts(mergeAlerts(raised));

  const states = await tx.workAlertState.findMany({ where: { registerId: { in: registerIds } }, select: { registerId: true, alertKey: true, snoozedUntil: true, lastShownAt: true } });
  const byKey = new Map<string, Row[]>();
  for (const state of states) byKey.set(state.alertKey, [...(byKey.get(state.alertKey) ?? []), state]);
  return merged.map((alert) => {
    const mine = (byKey.get(alert.id) ?? []).filter((state) => alert.sources.some((source) => source.registerId === state.registerId));
    const snoozed = mine.map((state) => state.snoozedUntil).filter((at): at is Date => at !== null);
    const everyShown = alert.sources.every((source) => mine.some((state) => state.registerId === source.registerId && state.lastShownAt !== null));
    return { ...alert, snoozedUntil: snoozed.length === 0 ? null : new Date(Math.max(...snoozed.map((at) => at.getTime()))), shown: everyShown };
  });
}

/** An alert as the page reads it: the registers by name, the snooze only while it holds, the latest instant it may be snoozed to. */
export function serializeAlert(alert: StatefulAlert, now: Date) {
  const latest = snoozeLatest(alert.term, now);
  return {
    id: alert.id,
    kind: alert.kind,
    text: alert.text,
    state: alert.state,
    effectiveDate: alert.effectiveDate,
    daysLeft: alert.daysLeft,
    event: alert.event,
    registers: alert.sources.map((source) => ({ id: source.registerId, name: source.registerName })),
    snoozedUntil: isSnoozed(alert, now) ? iso(alert.snoozedUntil) : null,
    shown: alert.shown,
    snooze: { latest: iso(latest) },
  };
}

export function listAlerts(userId: string, now: Date) {
  return inWork(userId, async (tx) => ({ today: romeDay(now), alerts: (await raisedAlerts(tx, userId, now)).map((alert) => serializeAlert(alert, now)) }));
}

/** How many alerts are ringing: raised and not snoozed. What `/status` counts. */
export async function ringingCount(tx: WorkTx, userId: string, now: Date): Promise<number> {
  return (await raisedAlerts(tx, userId, now)).filter((alert) => !isSnoozed(alert, now)).length;
}

/** The alert ids are the page's: one that names nothing raised today is not found. */
const NOT_FOUND = 'Avviso non trovato.';

/**
 * Snoozes an alert (spec §6.3): later on the same day only, never past the deadline, never a peremptory term on its last
 * day (409). The snooze is kept for every register the alert is raised in. Not a change of Work's data: no log row.
 */
export function snoozeAlert(userId: string, id: string, until: Date, now: Date) {
  return inWork(userId, async (tx) => {
    if (!parseAlertId(id)) throw new AppError(404, NOT_FOUND);
    const alert = (await raisedAlerts(tx, userId, now)).find((candidate) => candidate.id === id);
    if (!alert) throw new AppError(404, NOT_FOUND);
    const refusal = snoozeRefusal(alert.term, until, now);
    if (refusal) throw new AppError(409, refusal);
    for (const source of alert.sources) {
      await tx.workAlertState.upsert({
        where: { registerId_alertKey: { registerId: source.registerId, alertKey: id } },
        create: { registerId: source.registerId, eventId: source.eventId, alertKey: id, snoozedUntil: until },
        update: { eventId: source.eventId, snoozedUntil: until, version: { increment: 1 } },
      });
    }
    return serializeAlert({ ...alert, snoozedUntil: until }, now);
  });
}

/** The alerts raised and never shown by the page, and not snoozed now: what it shows first at start. */
export function missedAlerts(userId: string, now: Date) {
  return inWork(userId, async (tx) => {
    const missed = (await raisedAlerts(tx, userId, now)).filter((alert) => !alert.shown && !isSnoozed(alert, now));
    return { today: romeDay(now), alerts: missed.map((alert) => serializeAlert(alert, now)) };
  });
}

/** The page showed them: `lastShownAt` is now for the named missed alerts, or for all of them when none is named. */
export function markMissedSeen(userId: string, ids: readonly string[] | undefined, now: Date) {
  return inWork(userId, async (tx) => {
    const wanted = ids === undefined ? null : new Set(ids);
    const missed = (await raisedAlerts(tx, userId, now)).filter((alert) => !alert.shown && !isSnoozed(alert, now) && (wanted === null || wanted.has(alert.id)));
    for (const alert of missed) {
      for (const source of alert.sources) {
        await tx.workAlertState.upsert({
          where: { registerId_alertKey: { registerId: source.registerId, alertKey: alert.id } },
          create: { registerId: source.registerId, eventId: source.eventId, alertKey: alert.id, lastShownAt: now },
          update: { eventId: source.eventId, lastShownAt: now, version: { increment: 1 } },
        });
      }
    }
    return { marked: missed.length };
  });
}
