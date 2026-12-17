import { dayFromNumber, dayNumber, weekdayOfNumber } from '../terms/calendar';
import { rawEnd, type TermRule } from '../terms/engine';

/**
 * The firm's template computes the dates of its computed events itself (spec 2026-12-17-work-firm-workbook-format-design §2.3), and
 * this is that engine in TypeScript, so that the export can tell where it and the app's (`terms/engine.ts`) would give another day.
 * Pure: no database, no file, no clock.
 *
 * What the template does, step by step (its hidden columns `Base`, `Grezza`, `ConFer`, `DataCalc`):
 * - **Base**: the origin's day, and the suspension: the 31 days of August are left out only when the rule says «Sì» to the summer
 *   suspension **and** the proceeding says «Sì» too. A proceeding that says «No» or nothing is not suspended: the template has no
 *   «unstated» case, which the app has (it shows the earlier of the two days).
 * - **Grezza**: the end before the holidays: the days added or taken away, or the months by `EDATE` (the same day of the month, the
 *   last day when the month has none); the first day is not counted.
 * - **ConFer**: what the suspension adds: a term that crosses an August is longer by its 31 days, and a start inside August
 *   begins on 1 September (the app counts the same, `rawEnd`).
 * - **DataCalc**: `WORKDAY` over **Saturdays, Sundays and the days of the sheet «Festività»**, nothing else: forward to the next day
 *   that is none of them when the rule's «Se cade di festivo» is «Proroga», back to the previous one when it is «Anticipa».
 *
 * So it differs from the app's engine in what the app knows and the template does not: the national holidays that are not in the
 * sheet (the app has them in code), a Saturday that a rule counts as a working day (the template counts every Saturday as a holiday), a
 * court's own holidays (the sheet has no court), the postponement a rule follows, and a PEC receipt from 21:00. The export writes
 * the app's day beside the origin and the rule where the two engines differ, and the template's «Controllo calcolo» then says so.
 */

export type TemplateRule = Pick<TermRule, 'direction' | 'quantity' | 'unit' | 'summerSuspension' | 'holidayPolicy'>;

export type TemplateInput = {
  /** The origin's day, 'YYYY-MM-DD'. */
  originDay: string;
  rule: TemplateRule;
  /** What the proceeding says of the summer suspension: «Sì» is `yes`. */
  suspension: 'yes' | 'no' | null;
  /** The days of the sheet «Festività», 'YYYY-MM-DD'. */
  holidays: ReadonlySet<string>;
};

/** The days between an end and the working day it moves to, at most: a sheet that holds a whole year of holidays is a data error. */
const MAX_STEPS = 400;

/** The day the template computes, or null when it cannot (a term counted back in months or years, a day it cannot count to). */
export function templateDay(input: TemplateInput): string | null {
  const { rule } = input;
  if (!Number.isInteger(rule.quantity) || rule.quantity < 0) return null;
  if (rule.direction === 'backward' && rule.unit !== 'days') return null;
  try {
    const start = dayNumber(input.originDay);
    const suspended = rule.summerSuspension && input.suspension === 'yes';
    let day = rawEnd(start, { code: '', saturdayIsHoliday: true, ...rule }, suspended);
    const step = rule.holidayPolicy === 'extend' ? 1 : -1;
    for (let moved = 0; moved <= MAX_STEPS; moved += 1, day += step) {
      const weekday = weekdayOfNumber(day);
      if (weekday !== 0 && weekday !== 6 && !input.holidays.has(dayFromNumber(day))) return dayFromNumber(day);
    }
    return null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
