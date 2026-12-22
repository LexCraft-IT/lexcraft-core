import { addDays as addDaysChecked } from '../../lingo/studyDay';
import { isItalianHoliday } from '../../tasks/italianHolidays';

/**
 * Civil-day arithmetic for the term engine. A day is a 'YYYY-MM-DD' string, as everywhere in Work: no time zone, no
 * clock. Inside the engine a day is also a number, the days since 1970-01-01 (UTC), because counting a term day by day
 * on strings would be slow and the parity test walks five years of origins across every rule.
 *
 * The national holidays are not listed here: they come from `tasks/italianHolidays.ts`.
 */

const MS_PER_DAY = 86_400_000;

/** Days since 1970-01-01 of a 'YYYY-MM-DD' day. Throws a RangeError for a malformed day or one the calendar does not have. */
export function dayNumber(day: string): number {
  // The planner's addDays checks shape and calendar before anything is read from the day.
  addDaysChecked(day, 0);
  return Date.parse(`${day}T00:00:00.000Z`) / MS_PER_DAY;
}

/** The 'YYYY-MM-DD' day of a number of days since 1970-01-01. Refuses a year that has no four digits. */
export function dayFromNumber(n: number): string {
  const year = new Date(n * MS_PER_DAY).getUTCFullYear();
  if (!Number.isInteger(n) || year < 1000 || year > 9999) throw new RangeError('a day within the years 1000 to 9999');
  return new Date(n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The year and the month (1 to 12) of a number of days. */
export function yearOf(n: number): number {
  return new Date(n * MS_PER_DAY).getUTCFullYear();
}
export function monthOf(n: number): number {
  return new Date(n * MS_PER_DAY).getUTCMonth() + 1;
}

/** The day number of a year's date, month 1 to 12. */
export function dayNumberOf(year: number, month: number, date: number): number {
  return Date.UTC(year, month - 1, date) / MS_PER_DAY;
}

/** `day` plus `plusDays` (negative goes back). */
export function addDays(day: string, plusDays: number): string {
  return dayFromNumber(dayNumber(day) + plusDays);
}

/**
 * Excel's EDATE on day numbers: the same day of the month `months` later (earlier if negative), and the last day of
 * that month when it has no such day (31 March plus one month is 30 April).
 */
export function addMonthsToNumber(n: number, months: number): number {
  const at = new Date(n * MS_PER_DAY);
  const total = at.getUTCFullYear() * 12 + at.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return dayNumberOf(year, month + 1, Math.min(at.getUTCDate(), lastDay));
}

/** `day` plus `months` calendar months, with Excel's EDATE semantics (the last day of the month when the day is missing). */
export function addMonths(day: string, months: number): string {
  return dayFromNumber(addMonthsToNumber(dayNumber(day), months));
}

/** 0 for Sunday to 6 for Saturday. */
export function weekdayOfNumber(n: number): number {
  return new Date(n * MS_PER_DAY).getUTCDay();
}
export function weekday(day: string): number {
  return weekdayOfNumber(dayNumber(day));
}

export type WorkingDayOptions = {
  /** A Saturday is not a working day (a rule's setting: art. 155, co. 5, c.p.c. for acts outside a hearing). */
  saturdayIsHoliday: boolean;
  /** A court's own holidays, as 'YYYY-MM-DD'. */
  extraHolidays?: ReadonlySet<string> | readonly string[];
};

export function isWorkingDayNumber(n: number, options: WorkingDayOptions): boolean {
  const weekdayOfDay = weekdayOfNumber(n);
  if (weekdayOfDay === 0) return false;
  if (weekdayOfDay === 6 && options.saturdayIsHoliday) return false;
  const day = dayFromNumber(n);
  const extra = options.extraHolidays;
  if (extra && (Array.isArray(extra) ? extra.includes(day) : (extra as ReadonlySet<string>).has(day))) return false;
  return !isItalianHoliday(day);
}

/** Not a Sunday, not a Saturday where the rule counts it a holiday, not a national holiday, not one of the court's. */
export function isWorkingDay(day: string, options: WorkingDayOptions): boolean {
  return isWorkingDayNumber(dayNumber(day), options);
}
