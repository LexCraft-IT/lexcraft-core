import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { templateDay, type TemplateRule } from '../../src/work/excel/templateEngine';

/**
 * The template's own engine in TypeScript (`excel/templateEngine.ts`), the formulas of its sheet «Eventi» (Base, Grezza, ConFer, DataCalc), against
 * cases whose days are worked out by hand from those formulas and the calendar of 2027 (1 January 2027 is a Friday). Invented rules and
 * origins; pure.
 */

const rule = (quantity: number, over: Partial<TemplateRule> = {}): TemplateRule => ({ direction: 'forward', quantity, unit: 'days', summerSuspension: false, ...over });
const back = (quantity: number, over: Partial<TemplateRule> = {}): TemplateRule => rule(quantity, { direction: 'backward', ...over });
const none = new Set<string>();
const at = (originDay: string, term: TemplateRule, suspension: 'yes' | 'no' | null = null, holidays: ReadonlySet<string> = none) => templateDay({ originDay, rule: term, suspension, holidays });

describe('Grezza and DataCalc: the days, the months, the working day', () => {
  it('adds days without counting the first, and WORKDAY(ConFer-1, 1) takes the first working day on or after the end', () => {
    // 10 March 2027 is a Wednesday: +10 days is Saturday 20 March, whose next working day is Monday 22.
    expect(at('2027-03-10', rule(10))).toBe('2027-03-22');
    expect(at('2027-03-10', rule(11))).toBe('2027-03-22');
    expect(at('2027-03-10', rule(12))).toBe('2027-03-22');
    // +5 is Monday 15 March: it stays.
    expect(at('2027-03-10', rule(5))).toBe('2027-03-15');
  });

  it('takes days off for a term back, and WORKDAY(ConFer+1, -1) takes the last working day on or before the end', () => {
    // 15 April 2027 is a Thursday: -10 days is Monday 5 April.
    expect(at('2027-04-15', back(10))).toBe('2027-04-05');
    // -4 days is Sunday 11 April: Friday 9.
    expect(at('2027-04-15', back(4))).toBe('2027-04-09');
    // -5 days is Saturday 10 April: Friday 9 too.
    expect(at('2027-04-15', back(5))).toBe('2027-04-09');
  });

  it('counts a term back in months as days: the unit is ignored', () => {
    // 15 April 2027 less 2 «months» is 13 April, a Tuesday (not 15 February).
    expect(at('2027-04-15', back(2, { unit: 'months' }))).toBe('2027-04-13');
  });

  it('counts the months forward by EDATE, the last day of the month when it has none', () => {
    // 31 January 2027 plus one month is 28 February, a Sunday: Monday 1 March.
    expect(at('2027-01-31', rule(1, { unit: 'months' }))).toBe('2027-03-01');
    // 15 March plus three months is Tuesday 15 June.
    expect(at('2027-03-15', rule(3, { unit: 'months' }))).toBe('2027-06-15');
    // 30 November plus 3 months is 28 February 2028 +... 2028 is a leap year: 29 February 2028, a Tuesday.
    expect(at('2027-11-30', rule(3, { unit: 'months' }))).toBe('2028-02-29');
  });

  it('moves on over the days of «Festività» as well as the weekend, and over nothing else', () => {
    // 1 June 2027 is a Tuesday: +1 is Wednesday 2 June, which the sheet does not list: it stays.
    expect(at('2027-06-01', rule(1))).toBe('2027-06-02');
    expect(at('2027-06-01', rule(1), null, new Set(['2027-06-02']))).toBe('2027-06-03');
    // Thursday 3 and Friday 4 listed too, then the weekend: Monday 7.
    expect(at('2027-06-01', rule(1), null, new Set(['2027-06-02', '2027-06-03', '2027-06-04']))).toBe('2027-06-07');
    // Back: Friday 4 June less 1 is Thursday 3, listed: Wednesday 2, listed: Tuesday 1.
    expect(at('2027-06-04', back(1), null, new Set(['2027-06-03', '2027-06-02']))).toBe('2027-06-01');
  });

  it('does not read the rule\'s holiday policy: forward always goes on, back always goes back', () => {
    // The type has no such field; the end of a term forward on a Sunday goes to Monday whatever a rule says of «Anticipa».
    expect(at('2027-03-10', rule(11))).toBe('2027-03-22');
    expect(at('2027-04-15', back(4))).toBe('2027-04-09');
  });
});

describe('RFer: when the suspension applies', () => {
  it('needs the rule\'s «Sì»; the proceeding\'s «Sì» or «No» then decides', () => {
    // 20 July 2027 is a Tuesday; +30 days is Thursday 19 August, inside August.
    expect(at('2027-07-20', rule(30), 'yes')).toBe('2027-08-19');
    expect(at('2027-07-20', rule(30, { summerSuspension: true }), 'no')).toBe('2027-08-19');
    // ConFer: the origin is before 1 August and the end after it: +31 days is Sunday 19 September, then Monday 20.
    expect(at('2027-07-20', rule(30, { summerSuspension: true }), 'yes')).toBe('2027-09-20');
  });

  it('a proceeding that says nothing: forward, no suspension; back, the suspension (the prudent date)', () => {
    expect(at('2027-07-20', rule(30, { summerSuspension: true }), null)).toBe('2027-08-19');
    // 14 September 2027 is a Tuesday; 20 days back is Wednesday 25 August; the origin is after 31 August and the end on or before it: -31 days is
    // Sunday 25 July, whose last working day is Friday 23.
    expect(at('2027-09-14', back(20, { summerSuspension: true }), null)).toBe('2027-07-23');
    expect(at('2027-09-14', back(20, { summerSuspension: true }), 'yes')).toBe('2027-07-23');
    expect(at('2027-09-14', back(20, { summerSuspension: true }), 'no')).toBe('2027-08-25');
  });
});

describe('Base: an origin in August', () => {
  it('forward, the count starts from 31 August', () => {
    // 5 August 2027 is a Thursday: Base 31 August, +10 days is Friday 10 September; ConFer does not move it (Base is not before 1 August).
    expect(at('2027-08-05', rule(10, { summerSuspension: true }), 'yes')).toBe('2027-09-10');
    // Without the suspension it counts from 5 August: Sunday 15 August, Monday 16.
    expect(at('2027-08-05', rule(10, { summerSuspension: true }), 'no')).toBe('2027-08-16');
  });

  it('back, the count starts from 1 August', () => {
    // 20 August 2027: Base is 1 August, -5 days is Tuesday 27 July; ConFer: Base is neither after 31 August nor before 1 August: no jump.
    expect(at('2027-08-20', back(5, { summerSuspension: true }), 'yes')).toBe('2027-07-27');
    // Not suspended: 15 August is a Sunday: Friday 13.
    expect(at('2027-08-20', back(5, { summerSuspension: true }), 'no')).toBe('2027-08-13');
  });
});

describe('ConFer: the jumps of 31 days', () => {
  it('forward, +31 only when the origin is before 1 August of its year and the end reaches it', () => {
    // 10 June 2027, +60 days is Monday 9 August: +31 is Thursday 9 September.
    expect(at('2027-06-10', rule(60, { summerSuspension: true }), 'yes')).toBe('2027-09-09');
    // +30 days is Saturday 10 July, before August: no jump, Monday 12.
    expect(at('2027-06-10', rule(30, { summerSuspension: true }), 'yes')).toBe('2027-07-12');
    // An origin after 1 August: no jump (10 September +30 is Sunday 10 October: Monday 11).
    expect(at('2027-09-10', rule(30, { summerSuspension: true }), 'yes')).toBe('2027-10-11');
  });

  it('back, -31 when the end falls on or before the August the origin stands over, either the same year\'s or the one before', () => {
    // An origin after 31 August 2027, 20 days back: Grezza 25 August is on or before 31 August: 25 July, Friday 23 (above). One past it, 10 days back
    // from 14 September is Saturday 4 September, after 31 August: no jump, Friday 3.
    expect(at('2027-09-14', back(10, { summerSuspension: true }), 'yes')).toBe('2027-09-03');
    // An origin before 1 August 2027 (10 March), 200 days back: Grezza is 22 August 2026, on or before 31 August 2026: -31 is Wednesday 22 July 2026.
    expect(at('2027-03-10', back(200, { summerSuspension: true }), 'yes')).toBe('2026-07-22');
    // 150 days back is Sunday 11 October 2026, after 31 August 2026: no jump, the last working day Friday 9.
    expect(at('2027-03-10', back(150, { summerSuspension: true }), 'yes')).toBe('2026-10-09');
  });
});

describe('what the template cannot count', () => {
  it('a quantity that is no whole number, or a day that is not one', () => {
    expect(at('2027-03-10', rule(-1))).toBeNull();
    expect(at('2027-03-10', rule(1.5))).toBeNull();
    expect(at('not a day', rule(1))).toBeNull();
  });
});
