import type { MemberRef } from './service/people';
import { addDays } from './terms/calendar';
import { daysLeft, effectiveDay, eventAlarm, isClosingState } from './alarms';
import { endOfRomeDay, romeDay, romeInstant } from './clock';

/**
 * The alerts of Work (spec §6): what an event raises today, the same event across registers as one alert, and how far an
 * alert may be snoozed. Pure and free of the database (the server job runs its tests too); `service/alerts.ts` reads the
 * rows and keeps the snoozes. Alerts are raised on events only, never on tasks (G-643): the planner keeps its own reminders,
 * so the same term never rings twice.
 *
 * An alert is named by `E-0001.2027-03-10.to_do.due`: the event's code, its effective day (`none` when it has no date), its
 * state and the kind of alert. The same string is the `alertKey` of `WorkAlertState`, and the id the page snoozes by. One
 * event may raise several kinds at once (a due date and a receipt), each is its own alert.
 */

export const DEFAULT_NOTICE_DAYS = 7;
/** A filing with no acceptance after this many working days, and receipts not archived after these. */
export const RECEIPT_MISSING_AFTER = 5;
export const RECEIPT_ARCHIVE_AFTER = 3;

export type AlertKind =
  | 'overdue'
  | 'hearing_without_outcome'
  | 'held_without_outcome'
  | 'receipt_missing'
  | 'no_date'
  | 'due'
  | 'recheck'
  | 'receipt_to_archive'
  | 'receipt_anomaly';

/** In the order the page lists them: what is already wrong first. */
export const ALERT_KINDS: readonly AlertKind[] = ['overdue', 'hearing_without_outcome', 'held_without_outcome', 'receipt_missing', 'no_date', 'due', 'recheck', 'receipt_to_archive', 'receipt_anomaly'];

export const ALERT_TEXT: Record<AlertKind, string> = {
  overdue: 'Scaduto',
  hearing_without_outcome: 'Udienza senza esito',
  held_without_outcome: 'Udienza tenuta senza esito scritto',
  receipt_missing: 'Manca accettazione',
  no_date: 'Senza data',
  due: 'In scadenza',
  recheck: 'Da ricontrollare',
  receipt_to_archive: 'Ricevute da archiviare',
  receipt_anomaly: 'Anomalia nel deposito',
};

/** The term an alert is about, for snoozing: the day (and time) it falls on, and whether it is peremptory. */
export type AlertTerm = { day: string; time: string | null; peremptory: boolean };

export type EventFacts = {
  type: string;
  status: string;
  date: string | null;
  time: string | null;
  manualOverride: string | null;
  computedDate: string | null;
  hearingOutcome: string | null;
  peremptory: boolean;
  noticeDays: number | null;
  recheckOn: string | null;
  doneDate: string | null;
  channel: string | null;
  receiptsComplete: boolean;
  receiptsArchived: boolean;
  receiptsAnomaly: boolean;
};

export type RaisedKind = { kind: AlertKind; term: AlertTerm | null };

/** Whether `day` is a working day for the receipts: the term engine's calendar, Saturdays off, with the court's holidays. */
export type WorkingDay = (day: string) => boolean;

/** The working days after `from`, up to and including `today`, counted until `needed` (more is not asked). */
export function workingDaysPassed(from: string, today: string, isWorking: WorkingDay, needed: number): number {
  let count = 0;
  for (let day = addDays(from, 1); day <= today && count < needed; day = addDays(day, 1)) if (isWorking(day)) count += 1;
  return count;
}

/** The states in which the receipts of a telematic filing matter: «Depositato», «Accettato», «Fatto». */
const RECEIPT_STATES = ['filed', 'accepted', 'done'];

/**
 * Every alert an event raises today (spec §6.1). A closed practice raises none. An open event raises: a date past («scaduto»,
 * «udienza senza esito»), no date, its effective date within its notice days, the recheck date of a check within them. A
 * hearing held with no outcome raises one though «tenuta» closes it. The two receipt alerts of the firm's workbook apply
 * to a telematic filing in its closing states on purpose: they are about the receipts, not about the term.
 */
export function raisedKinds(event: EventFacts, practice: { status: string }, today: string, isWorking: WorkingDay): RaisedKind[] {
  if (practice.status === 'closed') return [];
  const out: RaisedKind[] = [];
  const day = effectiveDay(event);
  const term: AlertTerm | null = day === null ? null : { day, time: event.time, peremptory: event.peremptory };
  const alarm = eventAlarm(event, practice, today);
  if (alarm) out.push({ kind: alarm.code, term: alarm.code === 'overdue' || alarm.code === 'hearing_without_outcome' ? term : null });

  if (!isClosingState(event.status)) {
    const notice = event.noticeDays ?? DEFAULT_NOTICE_DAYS;
    if (day !== null) {
      const left = daysLeft(day, today);
      if (left >= 0 && left <= notice) out.push({ kind: 'due', term });
    }
    // A check's recheck date: it rings within the notice days and keeps ringing once past, since looking again is still to do.
    if (event.type === 'check' && event.recheckOn !== null && daysLeft(event.recheckOn, today) <= notice) {
      out.push({ kind: 'recheck', term: { day: event.recheckOn, time: null, peremptory: false } });
    }
  }

  if (event.channel === 'telematic') {
    const since = event.doneDate ?? day;
    if (since !== null) {
      if (event.status === 'filed' && !event.receiptsComplete && workingDaysPassed(since, today, isWorking, RECEIPT_MISSING_AFTER) >= RECEIPT_MISSING_AFTER) {
        out.push({ kind: 'receipt_missing', term: null });
      }
      if (RECEIPT_STATES.includes(event.status) && !event.receiptsArchived && workingDaysPassed(since, today, isWorking, RECEIPT_ARCHIVE_AFTER) >= RECEIPT_ARCHIVE_AFTER) {
        out.push({ kind: 'receipt_to_archive', term: null });
      }
    }
  }
  // A receipt that says the filing or the notice went wrong (the firm's «Anomalia», spec 2026-12-17 §5): at once, whatever
  // the state, for the channels that have receipts. «Notifica UNEP» and «Altro» have none to read.
  if ((event.channel === 'telematic' || event.channel === 'pec') && event.receiptsAnomaly) out.push({ kind: 'receipt_anomaly', term: null });
  return out;
}

// --- Names -------------------------------------------------------------------------------------------------

/** `E-0001.2027-03-10.to_do.due`: the four parts have no dot of their own. */
export const alertId = (code: string, day: string | null, state: string, kind: AlertKind): string => `${code}.${day ?? 'none'}.${state}.${kind}`;

const ID_PATTERN = /^(E-\d{4,})\.(\d{4}-\d{2}-\d{2}|none)\.([a-z_]+)\.([a-z_]+)$/;

/** The parts of an alert id, or null when it is not one (an id from a page is never trusted). */
export function parseAlertId(id: string): { code: string; day: string | null; state: string; kind: AlertKind } | null {
  const match = ID_PATTERN.exec(id);
  if (!match || !(ALERT_KINDS as readonly string[]).includes(match[4])) return null;
  return { code: match[1], day: match[2] === 'none' ? null : match[2], state: match[3], kind: match[4] as AlertKind };
}

// --- One alert across the registers (spec §6.2) --------------------------------------------------------------

export type AlertSource = { registerId: string; registerName: string; eventId: string };

export type RaisedAlert = {
  id: string;
  kind: AlertKind;
  text: string;
  /** The event's state (a status of the fixed list). */
  state: string;
  effectiveDate: string | null;
  daysLeft: number | null;
  term: AlertTerm | null;
  /** The event as the first register that holds it reads it. */
  event: { code: string; title: string; type: string; practice: string; proceeding: string; time: string | null; peremptory: boolean; responsible: MemberRef | null; marks: Array<{ code: string; text: string }> };
  /** Every register the same event, with the same date and state, is alerting in. */
  sources: AlertSource[];
};

/**
 * The term of one alert as two registers' copies read it, prudently: peremptory if any copy is, and the earliest time (a
 * copy with no time ends with its day, so any time is earlier). The snooze limits read the merged term. A copy with no term
 * leaves the other's as it is.
 */
function mergeTerms(a: AlertTerm | null, b: AlertTerm | null): AlertTerm | null {
  if (a === null || b === null) return a ?? b;
  const time = a.time !== null && b.time !== null ? (a.time <= b.time ? a.time : b.time) : (a.time ?? b.time);
  return { day: a.day < b.day ? a.day : b.day, time, peremptory: a.peremptory || b.peremptory };
}

/**
 * The same event code, effective day, state and kind in two registers is one alert naming both; the first copy is kept, with
 * the term merged prudently (`mergeTerms`), and the event's own `peremptory` and `time` as the merged term says.
 */
export function mergeAlerts(alerts: readonly RaisedAlert[]): RaisedAlert[] {
  const byId = new Map<string, RaisedAlert>();
  for (const alert of alerts) {
    const seen = byId.get(alert.id);
    if (!seen) {
      byId.set(alert.id, { ...alert, sources: [...alert.sources] });
      continue;
    }
    for (const source of alert.sources) if (!seen.sources.some((s) => s.registerId === source.registerId)) seen.sources.push(source);
    seen.term = mergeTerms(seen.term, alert.term);
    seen.event = { ...seen.event, peremptory: seen.event.peremptory || alert.event.peremptory, time: seen.term?.time ?? seen.event.time };
  }
  return [...byId.values()];
}

export function sortAlerts<T extends { kind: AlertKind; effectiveDate: string | null; event: { code: string } }>(alerts: readonly T[]): T[] {
  const rank = (kind: AlertKind) => ALERT_KINDS.indexOf(kind);
  return [...alerts].sort((a, b) => {
    if (a.kind !== b.kind) return rank(a.kind) - rank(b.kind);
    if (a.effectiveDate !== b.effectiveDate) {
      if (a.effectiveDate === null) return 1;
      if (b.effectiveDate === null) return -1;
      return a.effectiveDate < b.effectiveDate ? -1 : 1;
    }
    return a.event.code < b.event.code ? -1 : a.event.code > b.event.code ? 1 : 0;
  });
}

// --- Snoozing (spec §6.3) -------------------------------------------------------------------------------------

export const SNOOZE_LATER_COPY = 'Si può rinviare solo a un orario successivo a quello attuale.';
export const SNOOZE_SAME_DAY_COPY = 'Si può rinviare solo a un orario dello stesso giorno.';
export const SNOOZE_PEREMPTORY_COPY = 'Un termine perentorio nel suo ultimo giorno non si rinvia.';
export const SNOOZE_DEADLINE_COPY = 'Non si può rinviare oltre la scadenza.';

/**
 * The latest instant an alert may be snoozed to at `now`, or null when it may not be snoozed at all: later on the same
 * day only, never past the deadline itself (its time, or the end of its day), and not at all for a peremptory term on its
 * last day (or after it). An alert that is not about a term (no date, a hearing without outcome, the receipts) is bound
 * by the day alone.
 */
export function snoozeLatest(term: AlertTerm | null, now: Date): Date | null {
  const endOfToday = endOfRomeDay(romeDay(now));
  if (!term) return endOfToday;
  const today = romeDay(now);
  if (term.peremptory && term.day <= today) return null;
  const deadline = term.time ? romeInstant(term.day, term.time) : endOfRomeDay(term.day);
  const latest = deadline < endOfToday ? deadline : endOfToday;
  return latest.getTime() > now.getTime() ? latest : null;
}

/** Why `until` is refused for an alert about `term`, in Italian, or null when it is allowed. Fixed texts: no echo of anything sent. */
export function snoozeRefusal(term: AlertTerm | null, until: Date, now: Date): string | null {
  if (until.getTime() <= now.getTime()) return SNOOZE_LATER_COPY;
  if (romeDay(until) !== romeDay(now)) return SNOOZE_SAME_DAY_COPY;
  if (term && term.peremptory && term.day <= romeDay(now)) return SNOOZE_PEREMPTORY_COPY;
  const latest = snoozeLatest(term, now);
  return latest === null || until.getTime() > latest.getTime() ? SNOOZE_DEADLINE_COPY : null;
}
