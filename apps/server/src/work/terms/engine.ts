import {
  addMonthsToNumber,
  dayFromNumber,
  dayNumber,
  dayNumberOf,
  isWorkingDayNumber,
  monthOf,
  yearOf,
} from './calendar';

/**
 * The term engine (spec §4): a pure function from an origin day, a rule, the proceeding's summer suspension and the
 * court's holidays to a day, or to a refusal that says what is missing. No database, no clock.
 *
 * Every step comes from a norm or from a setting the rule carries:
 * - art. 155 c.p.c.: the first day is not counted; months and years on the common calendar; an end on a holiday moves
 *   to the first day after that is not one (co. 4), and a Saturday only where the rule says so (co. 5);
 * - l. 742/1969, art. 1: the running of procedural terms is suspended from 1 to 31 August, and a start inside August is
 *   deferred to its end;
 * - art. 147, co. 3, c.p.c.: a PEC receipt generated from 21:00 is perfected at 07:00 of the next day.
 */

export type TermDirection = 'forward' | 'backward';
export type TermUnit = 'days' | 'months' | 'years';
export type HolidayPolicy = 'extend' | 'anticipate';

/** What the engine reads of a rule (`WorkRule` carries more: description, norm, validation, notes). */
export type TermRule = {
  code: string;
  direction: TermDirection;
  quantity: number;
  unit: TermUnit;
  /** Whether the summer suspension can apply to this rule at all. */
  summerSuspension: boolean;
  /** 'extend' moves an end on a non-working day to the next working day, 'anticipate' to the previous one. */
  holidayPolicy: HolidayPolicy;
  saturdayIsHoliday: boolean;
};

export type TermInput = {
  /** The day the term starts from: a hearing, a service, a publication. A civil day, 'YYYY-MM-DD'. */
  originDay: string;
  rule: TermRule;
  /** The proceeding's choice: yes, no, or null when it does not say. */
  suspension: 'yes' | 'no' | null;
  /** The court's own holidays, 'YYYY-MM-DD'. */
  extraHolidays?: readonly string[];
  /** The time of a receipt, 'HH:MM', for a notification by PEC. */
  originTime?: string;
  viaPec?: boolean;
};

export type TermMark = 'suspension-not-stated' | 'pec-after-21' | 'saturday-moved';

export type TermResult = { ok: true; day: string; marks: TermMark[] } | { ok: false; refused: string };

const PEC_PERFECTION_FROM = '21:00';
/** An end that finds no working day within this many days is a data error (a holiday list of a whole year). */
const MAX_HOLIDAY_STEPS = 400;

const augustStart = (year: number): number => dayNumberOf(year, 8, 1);
const augustEnd = (year: number): number => dayNumberOf(year, 8, 31);

/**
 * A forward term in days, counted day by day with every August left out. A start inside August is deferred to 31
 * August (the count begins on 1 September); a term that reaches 1 August pauses and resumes on 1 September, in as many
 * Augusts as it meets.
 */
function forwardDaysSuspended(start: number, quantity: number): number {
  let current = start;
  let remaining = quantity;
  for (;;) {
    if (monthOf(current + 1) === 8) current = augustEnd(yearOf(current + 1));
    const year = yearOf(current);
    const nextAugust = augustStart(year) > current ? augustStart(year) : augustStart(year + 1);
    const room = nextAugust - 1 - current;
    if (remaining <= room) return current + remaining;
    remaining -= room;
    current = nextAugust - 1;
  }
}

/**
 * A backward term in days with every August left out. A hearing inside August counts back from 1 August; a count that
 * reaches 31 August from after it skips the month and goes on from 31 July.
 */
function backwardDaysSuspended(start: number, quantity: number): number {
  let current = start;
  let remaining = quantity;
  for (;;) {
    if (monthOf(current) === 8) current = augustStart(yearOf(current));
    const year = yearOf(current);
    const previousAugustEnd = augustEnd(year) < current ? augustEnd(year) : augustEnd(year - 1);
    const room = current - 1 - previousAugustEnd;
    if (remaining <= room) return current - remaining;
    remaining -= room;
    current = previousAugustEnd;
  }
}

/** How many 1 Augusts fall in the days after `after` up to and including `until`. */
function augustsStartedIn(after: number, until: number): number {
  let count = 0;
  for (let year = yearOf(after); year <= yearOf(until); year += 1) {
    const start = augustStart(year);
    if (start > after && start <= until) count += 1;
  }
  return count;
}

/**
 * A forward term in months or years: counted on the common calendar (art. 155, co. 2), then lengthened by the 31 days
 * of each August it crosses, as the firm's workbook does. A start inside August is deferred to 31 August first.
 */
function forwardMonthsSuspended(start: number, months: number): number {
  const base = monthOf(start) === 8 ? augustEnd(yearOf(start)) : start;
  let low = base;
  let high = addMonthsToNumber(base, months);
  for (;;) {
    const crossed = augustsStartedIn(low, high);
    if (crossed === 0) return high;
    low = high;
    high += 31 * crossed;
  }
}

/** The end of the term before the holidays are looked at (`templateEngine.ts` of the firm's workbook counts the same way). */
export function rawEnd(start: number, rule: TermRule, suspended: boolean): number {
  if (rule.direction === 'backward') {
    return suspended ? backwardDaysSuspended(start, rule.quantity) : start - rule.quantity;
  }
  if (rule.unit === 'days') {
    return suspended ? forwardDaysSuspended(start, rule.quantity) : start + rule.quantity;
  }
  const months = rule.unit === 'years' ? rule.quantity * 12 : rule.quantity;
  return suspended ? forwardMonthsSuspended(start, months) : addMonthsToNumber(start, months);
}

/** A day that is not a working day moves to the next one, or the previous one, as the rule says. */
function settleOnWorkingDay(end: number, rule: TermRule, extraHolidays: ReadonlySet<string>): number | null {
  const step = rule.holidayPolicy === 'extend' ? 1 : -1;
  let day = end;
  for (let moved = 0; moved <= MAX_HOLIDAY_STEPS; moved += 1) {
    if (isWorkingDayNumber(day, { saturdayIsHoliday: rule.saturdayIsHoliday, extraHolidays })) return day;
    day += step;
  }
  return null;
}

function validTime(time: string): boolean {
  if (typeof time !== 'string' || time.length !== 5 || time[2] !== ':') return false;
  const hours = Number(time.slice(0, 2));
  const minutes = Number(time.slice(3, 5));
  return /^\d\d:\d\d$/.test(time) && hours <= 23 && minutes <= 59;
}

const refuse = (refused: string): TermResult => ({ ok: false, refused });

export function computeTerm(input: TermInput): TermResult {
  const { rule } = input;
  if (!Number.isInteger(rule.quantity) || rule.quantity < 0) {
    return refuse('La quantità della regola non è valida: serve un numero intero, zero o più.');
  }
  if (rule.direction === 'backward' && rule.unit !== 'days') {
    return refuse('Un termine a ritroso in mesi o anni non è calcolato: scrivere la data a mano.');
  }
  if (input.originTime !== undefined && !validTime(input.originTime)) {
    return refuse("L'ora di ricezione non è valida: serve il formato HH:MM.");
  }
  const marks: TermMark[] = [];
  try {
    const extraHolidays = new Set<string>();
    for (const holiday of input.extraHolidays ?? []) {
      dayNumber(holiday);
      extraHolidays.add(holiday);
    }
    let start: number;
    try {
      start = dayNumber(input.originDay);
    } catch {
      return refuse('La data di partenza non è valida: serve un giorno nel formato AAAA-MM-GG.');
    }
    // Art. 147, co. 3, c.p.c.: a receipt from 21:00 is perfected at 07:00 of the next day; the term starts from that day.
    // A receipt before 07:00 is perfected at 07:00 of the same day, which changes nothing in a count of days.
    if (input.viaPec === true && input.originTime !== undefined && input.originTime >= PEC_PERFECTION_FROM) {
      start += 1;
      marks.push('pec-after-21');
    }

    let end: number;
    // The two ends when the proceeding does not say whether the suspension applies; null when it does, or the rule has none.
    let unstated: { suspended: number; plain: number } | null = null;
    if (rule.summerSuspension && input.suspension === null) {
      // The proceeding does not say: the earlier of the two dates, which can only make a lawyer act early.
      unstated = { suspended: rawEnd(start, rule, true), plain: rawEnd(start, rule, false) };
      end = Math.min(unstated.suspended, unstated.plain);
    } else {
      end = rawEnd(start, rule, rule.summerSuspension && input.suspension === 'yes');
    }

    const settled = settleOnWorkingDay(end, rule, extraHolidays);
    if (settled === null) return refuse('Non si trova un giorno lavorativo vicino alla scadenza: controllare i giorni festivi inseriti.');
    // The mark only where the suspension moves the day shown (W10), compared once each end is on its working day: a term
    // far from August, or two ends a holiday brings to the same day, do not need it.
    if (unstated && settleOnWorkingDay(unstated.suspended, rule, extraHolidays) !== settleOnWorkingDay(unstated.plain, rule, extraHolidays)) {
      marks.push('suspension-not-stated');
    }
    // A Saturday treated as a holiday moved the date (spec §4.0): the app shows the rule's note, since art. 155, co. 5,
    // c.p.c. covers procedural acts outside a hearing and art. 2963 c.c. does not name the Saturday.
    if (rule.saturdayIsHoliday && settleOnWorkingDay(end, { ...rule, saturdayIsHoliday: false }, extraHolidays) !== settled) {
      marks.push('saturday-moved');
    }
    return { ok: true, day: dayFromNumber(settled), marks };
  } catch (error) {
    if (error instanceof RangeError) return refuse('Una data è fuori dall’intervallo che il calcolo sa trattare o non esiste nel calendario.');
    throw error;
  }
}
