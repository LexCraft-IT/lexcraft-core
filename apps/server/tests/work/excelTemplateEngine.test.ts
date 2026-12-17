import { describe, expect, it } from 'vitest';
import { templateDay, type TemplateRule } from '../../src/work/excel/templateEngine';

/**
 * The template's own engine in TypeScript (`excel/templateEngine.ts`), against cases whose days are worked out by hand from the calendar
 * of 2027 (1 January 2027 is a Friday). Invented rules and origins; pure.
 */

const days = (quantity: number, over: Partial<TemplateRule> = {}): TemplateRule => ({ direction: 'forward', quantity, unit: 'days', summerSuspension: false, holidayPolicy: 'extend', ...over });
const none = new Set<string>();
const at = (originDay: string, rule: TemplateRule, suspension: 'yes' | 'no' | null = null, holidays: ReadonlySet<string> = none) => templateDay({ originDay, rule, suspension, holidays });

describe('the template\'s engine', () => {
  it('counts days forward without the first, and takes the next working day when the end falls on a Saturday or a Sunday', () => {
    // 10 March 2027 is a Wednesday: +10 days is Saturday 20 March, which goes to Monday 22.
    expect(at('2027-03-10', days(10))).toBe('2027-03-22');
    // +11 days is Sunday 21: Monday 22 as well. +12 is Monday 22 itself.
    expect(at('2027-03-10', days(11))).toBe('2027-03-22');
    expect(at('2027-03-10', days(12))).toBe('2027-03-22');
    // +5 is Monday 15 March: a working day, as it is.
    expect(at('2027-03-10', days(5))).toBe('2027-03-15');
  });

  it('counts back and anticipates to the previous working day when the rule says «Anticipa»', () => {
    // 15 April 2027 is a Thursday: -10 days is Monday 5 April (a working day for the template: it knows no Easter Monday).
    expect(at('2027-04-15', days(10, { direction: 'backward', holidayPolicy: 'anticipate' }))).toBe('2027-04-05');
    // -4 days is Sunday 11 April: back to Friday 9.
    expect(at('2027-04-15', days(4, { direction: 'backward', holidayPolicy: 'anticipate' }))).toBe('2027-04-09');
    // The same end with «Proroga» goes forward, to Monday 12.
    expect(at('2027-04-15', days(4, { direction: 'backward', holidayPolicy: 'extend' }))).toBe('2027-04-12');
  });

  it('keeps off the days of the sheet «Festività», and only those: not a national holiday it does not list', () => {
    // 1 June 2027 is a Tuesday: +1 is Wednesday 2 June, the Republic's day. Not in the sheet: the template says 2 June.
    expect(at('2027-06-01', days(1))).toBe('2027-06-02');
    // In the sheet: Thursday 3 June.
    expect(at('2027-06-01', days(1), null, new Set(['2027-06-02']))).toBe('2027-06-03');
    // A run of holidays and a weekend: Thursday 3 and Friday 4 in the sheet, then Saturday and Sunday: Monday 7.
    expect(at('2027-06-01', days(1), null, new Set(['2027-06-02', '2027-06-03', '2027-06-04']))).toBe('2027-06-07');
  });

  it('counts the months by EDATE, the last day of the month when it has none, then settles on a working day', () => {
    // 31 January 2027 plus one month: 28 February 2027, a Sunday: Monday 1 March.
    expect(at('2027-01-31', days(1, { unit: 'months' }))).toBe('2027-03-01');
    // 15 March plus three months: Tuesday 15 June.
    expect(at('2027-03-15', days(3, { unit: 'months' }))).toBe('2027-06-15');
  });

  it('leaves out August only when the rule and the proceeding both say «Sì»', () => {
    const suspending = days(30, { summerSuspension: true });
    // 20 July 2027 (a Tuesday) +30 days is Thursday 19 August, which lies in August.
    expect(at('2027-07-20', suspending, 'no')).toBe('2027-08-19');
    expect(at('2027-07-20', suspending, null)).toBe('2027-08-19');
    expect(at('2027-07-20', days(30), 'yes')).toBe('2027-08-19');
    // With the suspension: 11 days to 31 July, then from 1 September 19 more: Monday 20 September... counted from 31 July (Saturday):
    // the 11 days of July 21-31 are used, the 19 left start on 1 September: 19 September, a Sunday: Monday 20.
    expect(at('2027-07-20', suspending, 'yes')).toBe('2027-09-20');
    // A start inside August begins on 1 September: 5 August +10 days: 31 August + 10 = Friday 10 September.
    expect(at('2027-08-05', days(10, { summerSuspension: true }), 'yes')).toBe('2027-09-10');
  });

  it('counts back across August when suspended', () => {
    // A hearing on Tuesday 14 September 2027, a term 20 days before: 13 days in September leave 7 more, from 31 July back: 24 July (a Saturday),
    // anticipated to Friday 23.
    expect(at('2027-09-14', days(20, { direction: 'backward', holidayPolicy: 'anticipate', summerSuspension: true }), 'yes')).toBe('2027-07-23');
    // Not suspended: 25 August 2027, a Wednesday.
    expect(at('2027-09-14', days(20, { direction: 'backward', holidayPolicy: 'anticipate', summerSuspension: true }), 'no')).toBe('2027-08-25');
  });

  it('cannot count a term back in months, or a quantity that is no whole number', () => {
    expect(at('2027-03-10', days(2, { direction: 'backward', unit: 'months' }))).toBeNull();
    expect(at('2027-03-10', days(-1))).toBeNull();
    expect(at('2027-03-10', days(1.5))).toBeNull();
    expect(at('not a day', days(1))).toBeNull();
  });
});
