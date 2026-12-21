import { daysBetween } from '../lingo/studyDay';

/**
 * The legal alarms of an event, computed and never stored (spec §6.1, first bullets): a date that is past, a hearing
 * with no outcome, no date at all. Pure: the views use it now, and the alerts of PR 4 build on it. The other
 * conditions of §6.1 (the notice days, the telematic filing) are theirs.
 */

/** The states that close an event (spec §2.4): the last six of the fixed list. */
export const CLOSING_STATES = ['done', 'filed', 'accepted', 'held', 'postponed', 'not_due'] as const;

export const isClosingState = (status: string): boolean => (CLOSING_STATES as readonly string[]).includes(status);

/** The date an event counts on: a day written by hand over a computed event wins, then the computed day, then its own. */
export function effectiveDay(event: { date: string | null; manualOverride: string | null; computedDate: string | null }): string | null {
  return event.manualOverride ?? event.computedDate ?? event.date ?? null;
}

/** Open: not in a closing state, and not in a closed practice (a closed practice closes all its events). */
export function isOpenEvent(event: { status: string }, practice: { status: string }): boolean {
  return !isClosingState(event.status) && practice.status !== 'closed';
}

/** Whole days from `today` to `day`: negative when it is past. */
export const daysLeft = (day: string, today: string): number => daysBetween(today, day);

export type AlarmCode = 'overdue' | 'hearing_without_outcome' | 'held_without_outcome' | 'no_date';
export type Alarm = { code: AlarmCode; text: string; /** Days past the date, for the two alarms about a past date. */ daysPast?: number };

export const ALARM_TEXT: Record<AlarmCode, string> = {
  overdue: 'Scaduto',
  hearing_without_outcome: 'Udienza senza esito',
  held_without_outcome: 'Udienza tenuta senza esito scritto',
  no_date: 'Senza data',
};

type AlarmEvent = {
  type: string;
  status: string;
  date: string | null;
  manualOverride: string | null;
  computedDate: string | null;
  hearingOutcome: string | null;
};

/**
 * The alarm an event raises today, or null. A closed practice raises none. For an open event: no date at all is
 * «senza data»; a date before today is «scaduto», «udienza senza esito» for a hearing. A hearing held with no outcome
 * written is an alarm too, though its state closes it.
 */
export function eventAlarm(event: AlarmEvent, practice: { status: string }, today: string): Alarm | null {
  if (practice.status === 'closed') return null;
  if (event.type === 'hearing' && event.status === 'held' && !event.hearingOutcome?.trim()) {
    return { code: 'held_without_outcome', text: ALARM_TEXT.held_without_outcome };
  }
  if (isClosingState(event.status)) return null;
  const day = effectiveDay(event);
  if (day === null) return { code: 'no_date', text: ALARM_TEXT.no_date };
  const left = daysLeft(day, today);
  if (left >= 0) return null;
  const code: AlarmCode = event.type === 'hearing' ? 'hearing_without_outcome' : 'overdue';
  return { code, text: ALARM_TEXT[code], daysPast: -left };
}

/**
 * The order the views show events in: by effective day, undated ones last, the code breaking a tie. The practice's card and
 * the workbook's computed columns of a practice share it, so the file says what the card says.
 */
export function byEffectiveDate(a: { code: string; effectiveDate: string | null }, b: { code: string; effectiveDate: string | null }): number {
  if (a.effectiveDate === b.effectiveDate) return a.code < b.code ? -1 : 1;
  if (a.effectiveDate === null) return 1;
  if (b.effectiveDate === null) return -1;
  return a.effectiveDate < b.effectiveDate ? -1 : 1;
}
