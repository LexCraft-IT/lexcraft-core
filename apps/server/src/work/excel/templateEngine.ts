import { addMonthsToNumber, dayFromNumber, dayNumber, dayNumberOf, monthOf, weekdayOfNumber, yearOf } from '../terms/calendar';

/**
 * The firm's template computes the dates of its computed events itself (spec 2026-12-17-work-firm-workbook-format-design §2.3), and this
 * is that engine in TypeScript, step for step the formulas of the sheet «Eventi» (read from the empty template), so that the export can tell
 * where it and the app's (`terms/engine.ts`) would give another day. Pure: no database, no file, no clock.
 *
 * The hidden columns, in the template's words:
 * - **DataOrig** (Y): the origin's «Data», the day typed in it, nothing else.
 * - **RQ, RDir, RUnit** (Z, AA, AB): the rule's «Quantità», «Direzione» («avanti» or «indietro») and «Unità» («mesi» or days).
 * - **PFer** (AQ): the proceeding's «Sospensione feriale», «Sì», «No» or empty.
 * - **RFer** (AC): whether the suspension applies. A rule that does not say «Sì» to it: no. One that does: «Sì» when the proceeding says
 *   «Sì», no when it says «No»; when the proceeding says nothing, **«Sì» for a term counted back and «No» for one counted forward** (the
 *   prudent date: back from the hearing the suspension makes the act earlier, so it is applied; forward it would make it later, so it is not).
 * - **Base** (AD): the origin; with the suspension and an origin in August, 31 August for a term forward and 1 August for one back.
 * - **Grezza** (AE): back, the quantity taken off **as days whatever the unit**; forward, the days added or the months by `EDATE` (the
 *   same day of the month, the last day when the month has none).
 * - **ConFer** (AF): without the suspension, Grezza. With it, back: one day short of the origin's August leaves 31 days earlier
 *   when the end falls on or before that year's 31 August (an origin after 31 August), or on or before the previous year's (an origin before
 *   1 August); forward: an origin before 1 August whose end reaches 1 August or later is 31 days later. Nothing else moves.
 * - **DataCalc** (AG): back, `WORKDAY(ConFer+1, -1, Festività)`: the last day on or before ConFer that is none of Saturday, Sunday and a day of
 *   the sheet «Festività»; forward, `WORKDAY(ConFer-1, 1, Festività)`: the first day on or after it. The rule's «Se cade di festivo» is not read.
 *
 * So it differs from the app's engine in what the app knows and the template does not: the national holidays the sheet does not list (the app
 * has them in code), the Saturday of a rule that counts it a working day (the template never does), a court's own holidays (the sheet has no
 * court), the postponement a rule follows, a PEC receipt from 21:00, the suspension the app shows as the earlier of two days when the
 * proceeding says nothing (the template decides by the direction), a term back in months (the template counts days), and the way the two count
 * across an August. The export writes the app's day beside the origin and the rule where they differ, and the template's «Controllo calcolo»
 * then says «Diversa dal calcolo».
 */

export type TemplateRule = {
  direction: 'forward' | 'backward';
  quantity: number;
  /** «mesi» is `months`; anything else is counted in days. Ignored by a term back. */
  unit: 'days' | 'months';
  /** The rule's «Sospensione feriale» is «Sì». */
  summerSuspension: boolean;
};

export type TemplateInput = {
  /** The origin's typed «Data», 'YYYY-MM-DD'. */
  originDay: string;
  rule: TemplateRule;
  /** The proceeding's «Sospensione feriale»: «Sì» is `yes`, «No» is `no`, empty is null. */
  suspension: 'yes' | 'no' | null;
  /** The days of the sheet «Festività», 'YYYY-MM-DD'. */
  holidays: ReadonlySet<string>;
};

/** The days between a day and the working day it moves to, at most: a sheet that holds a whole year of holidays is a data error. */
const MAX_STEPS = 400;

const augustFirst = (n: number): number => dayNumberOf(yearOf(n), 8, 1);
const augustLast = (n: number): number => dayNumberOf(yearOf(n), 8, 31);

/** RFer: whether the suspension applies (`IFERROR(…,"")` of the template is a rule that is not there: not here). */
function suspended(rule: TemplateRule, suspension: 'yes' | 'no' | null): boolean {
  if (!rule.summerSuspension) return false;
  if (suspension === 'yes') return true;
  if (suspension === 'no') return false;
  return rule.direction === 'backward';
}

/** The day the template computes, or null when it cannot (a day it cannot read, a quantity that is no whole number of days or months). */
export function templateDay(input: TemplateInput): string | null {
  const { rule } = input;
  if (!Number.isInteger(rule.quantity) || rule.quantity < 0) return null;
  try {
    const origin = dayNumber(input.originDay);
    const back = rule.direction === 'backward';
    const applies = suspended(rule, input.suspension);
    // Base
    const base = applies && monthOf(origin) === 8 ? (back ? augustFirst(origin) : augustLast(origin)) : origin;
    // Grezza
    const rough = back ? base - rule.quantity : rule.unit === 'months' ? addMonthsToNumber(base, rule.quantity) : base + rule.quantity;
    // ConFer
    let end = rough;
    if (applies) {
      if (back) {
        const afterAugust = base > augustLast(base) && rough <= augustLast(base);
        const beforeAugust = base < augustFirst(base) && rough <= dayNumberOf(yearOf(base) - 1, 8, 31);
        if (afterAugust || beforeAugust) end = rough - 31;
      } else if (base < augustFirst(base) && rough >= augustFirst(base)) {
        end = rough + 31;
      }
    }
    // DataCalc: WORKDAY over Saturdays, Sundays and the sheet, the direction of the term deciding which way.
    const step = back ? -1 : 1;
    for (let day = end, moved = 0; moved <= MAX_STEPS; day += step, moved += 1) {
      const weekday = weekdayOfNumber(day);
      if (weekday !== 0 && weekday !== 6 && !input.holidays.has(dayFromNumber(day))) return dayFromNumber(day);
    }
    return null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
