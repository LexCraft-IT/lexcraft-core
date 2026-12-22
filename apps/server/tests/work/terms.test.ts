import { describe, expect, it } from 'vitest';
import { addDays, addMonths, isWorkingDay, weekday } from '../../src/work/terms/calendar';
import { CATALOGUE, catalogueRule } from '../../src/work/terms/catalogue';
import { computeTerm, type TermInput, type TermRule } from '../../src/work/terms/engine';

/** A rule of the test's own, so each case names the one setting it is about. */
function rule(overrides: Partial<TermRule> = {}): TermRule {
  return {
    code: 'TEST',
    direction: 'forward',
    quantity: 10,
    unit: 'days',
    summerSuspension: false,
    holidayPolicy: 'extend',
    saturdayIsHoliday: true,
    ...overrides,
  };
}

function compute(originDay: string, ruleOverrides: Partial<TermRule>, rest: Partial<TermInput> = {}) {
  return computeTerm({ originDay, rule: rule(ruleOverrides), suspension: 'no', ...rest });
}

function dayOf(result: ReturnType<typeof computeTerm>): string {
  if (!result.ok) throw new Error(`refused: ${result.refused}`);
  return result.day;
}

describe('the calendar', () => {
  it('adds days across a month and a year, and goes back', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('adds months as Excel does: the last day of the month when the day is missing', () => {
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-03-15', -4)).toBe('2025-11-15');
  });

  it('knows the weekday', () => {
    expect(weekday('2026-03-01')).toBe(0);
    expect(weekday('2026-03-07')).toBe(6);
    expect(weekday('2026-03-02')).toBe(1);
  });

  it('refuses a day the calendar does not have', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('26-02-01', 1)).toThrow(RangeError);
  });

  it('counts a Sunday, a national holiday and a court holiday as not working, a Saturday only on request', () => {
    expect(isWorkingDay('2026-03-01', { saturdayIsHoliday: false })).toBe(false);
    expect(isWorkingDay('2026-03-07', { saturdayIsHoliday: true })).toBe(false);
    expect(isWorkingDay('2026-03-07', { saturdayIsHoliday: false })).toBe(true);
    expect(isWorkingDay('2026-04-06', { saturdayIsHoliday: false })).toBe(false);
    expect(isWorkingDay('2026-06-29', { saturdayIsHoliday: true })).toBe(true);
    expect(isWorkingDay('2026-06-29', { saturdayIsHoliday: true, extraHolidays: ['2026-06-29'] })).toBe(false);
    expect(isWorkingDay('2026-06-29', { saturdayIsHoliday: true, extraHolidays: new Set(['2026-06-29']) })).toBe(false);
  });
});

describe('forward terms in days (art. 155 c.p.c.)', () => {
  it('excludes the first day and counts holidays inside the term', () => {
    // Monday 2 March 2026 + 2 days: Wednesday 4 March (the 2nd is not counted).
    expect(dayOf(compute('2026-03-02', { quantity: 2 }))).toBe('2026-03-04');
    // A Sunday inside the term counts: Tuesday 3 March + 6 = Monday 9 March.
    expect(dayOf(compute('2026-03-03', { quantity: 6 }))).toBe('2026-03-09');
  });

  it('extends an end on a Sunday to the Monday', () => {
    // Monday 2 March + 6 = Sunday 8 March.
    expect(dayOf(compute('2026-03-02', { quantity: 6 }))).toBe('2026-03-09');
  });

  it('extends an end on Easter Monday', () => {
    // Easter 2026 is 5 April, so Monday 6 April is a holiday: 30 March + 7.
    expect(dayOf(compute('2026-03-30', { quantity: 7 }))).toBe('2026-04-07');
  });

  it('extends an end on 4 October from 2026 on, and not before', () => {
    // 4 October 2027 is a Monday and a national holiday since l. 151/2025.
    expect(dayOf(compute('2027-09-24', { quantity: 10 }))).toBe('2027-10-05');
    // 4 October 2026 is a Sunday: the Monday, as for any Sunday.
    expect(dayOf(compute('2026-09-24', { quantity: 10 }))).toBe('2026-10-05');
    // 4 October 2024 is a Friday and was a working day.
    expect(dayOf(compute('2024-09-24', { quantity: 10 }))).toBe('2024-10-04');
  });

  it('moves an end on a Saturday to the Monday only where the rule counts a Saturday as a holiday', () => {
    // Monday 2 March + 5 = Saturday 7 March.
    expect(dayOf(compute('2026-03-02', { quantity: 5, saturdayIsHoliday: true }))).toBe('2026-03-09');
    expect(dayOf(compute('2026-03-02', { quantity: 5, saturdayIsHoliday: false }))).toBe('2026-03-07');
  });

  it('marks a date that a Saturday moved, and only that one', () => {
    const moved = compute('2026-03-02', { quantity: 5, saturdayIsHoliday: true });
    expect(moved.ok && moved.marks).toContain('saturday-moved');
    // Monday 2 March + 6 = Sunday 8 March: the Monday either way, so the Saturday moved nothing.
    const sunday = compute('2026-03-02', { quantity: 6, saturdayIsHoliday: true });
    expect(sunday.ok && sunday.marks).not.toContain('saturday-moved');
  });

  it('moves an end on one of the court\'s own holidays only when the court is given', () => {
    // Monday 22 June + 7 = Monday 29 June.
    expect(dayOf(compute('2026-06-22', { quantity: 7 }))).toBe('2026-06-29');
    expect(dayOf(compute('2026-06-22', { quantity: 7 }, { extraHolidays: ['2026-06-29'] }))).toBe('2026-06-30');
  });

  it('counts a month on the calendar and takes the last day of a shorter month', () => {
    // 31 March + 1 month: 30 April, a Thursday.
    expect(dayOf(compute('2026-03-31', { quantity: 1, unit: 'months' }))).toBe('2026-04-30');
    // 31 January 2028 + 1 month: 29 February 2028, a Tuesday.
    expect(dayOf(compute('2028-01-31', { quantity: 1, unit: 'months' }))).toBe('2028-02-29');
    // 31 January 2027 + 1 month: Sunday 28 February, extended to Monday 1 March.
    expect(dayOf(compute('2027-01-31', { quantity: 1, unit: 'months' }))).toBe('2027-03-01');
  });

  it('counts years on the calendar', () => {
    expect(dayOf(compute('2026-03-02', { quantity: 1, unit: 'years' }))).toBe('2027-03-02');
    // 29 February plus a year is the last day of February.
    expect(dayOf(compute('2028-02-29', { quantity: 1, unit: 'years' }))).toBe('2029-02-28');
  });
});

describe('the summer suspension (l. 742/1969, art. 1)', () => {
  const suspended = { summerSuspension: true, saturdayIsHoliday: false };

  it('defers a start on 15 August to the end of the period', () => {
    // The count begins on 1 September: day 10 is 10 September 2026, a Thursday.
    expect(dayOf(compute('2026-08-15', { ...suspended, quantity: 10 }, { suspension: 'yes' }))).toBe('2026-09-10');
    // The same start without suspension: 25 August.
    expect(dayOf(compute('2026-08-15', { ...suspended, quantity: 10 }, { suspension: 'no' }))).toBe('2026-08-25');
  });

  it('pauses a term from 20 July over August and resumes on 1 September', () => {
    // 11 days to 31 July, then 19 from 1 September: 19 September 2026, a Saturday (not a holiday here).
    expect(dayOf(compute('2026-07-20', { ...suspended, quantity: 30 }, { suspension: 'yes' }))).toBe('2026-09-19');
    expect(dayOf(compute('2026-07-20', { ...suspended, quantity: 30 }, { suspension: 'no' }))).toBe('2026-08-19');
  });

  it('does not suspend a term that ends on 31 July or starts after August', () => {
    expect(dayOf(compute('2026-07-20', { ...suspended, quantity: 11 }, { suspension: 'yes' }))).toBe('2026-07-31');
    expect(dayOf(compute('2026-09-01', { ...suspended, quantity: 30 }, { suspension: 'yes' }))).toBe('2026-10-01');
  });

  it('counts by days over two Augusts, not by one fixed addition', () => {
    // 11 days to 31 July 2026, 334 from 1 September 2026 to 31 July 2027, 55 from 1 September 2027: 25 October 2027.
    expect(dayOf(compute('2026-07-20', { ...suspended, quantity: 400 }, { suspension: 'yes' }))).toBe('2027-10-25');
    // One 31-day addition would give 24 September 2027: wrong, the second August is also suspended.
    expect(dayOf(compute('2026-07-20', { ...suspended, quantity: 400 }, { suspension: 'no' }))).toBe('2027-08-24');
  });

  it('counts a term in months on the calendar, then adds 31 days for the August it crosses', () => {
    // 5 March + 6 months = 5 September 2026, plus 31 days: 6 October 2026.
    expect(dayOf(compute('2026-03-05', { ...suspended, quantity: 6, unit: 'months' }, { suspension: 'yes' }))).toBe('2026-10-06');
    expect(dayOf(compute('2026-03-05', { ...suspended, quantity: 6, unit: 'months' }, { suspension: 'no' }))).toBe('2026-09-05');
    // No August inside: no addition.
    expect(dayOf(compute('2026-09-15', { ...suspended, quantity: 6, unit: 'months' }, { suspension: 'yes' }))).toBe('2027-03-15');
  });

  it('counts a term in months that starts inside August from 31 August', () => {
    // 31 August 2026 + 6 months: 28 February 2027, a Sunday: Monday 1 March.
    expect(dayOf(compute('2026-08-10', { ...suspended, quantity: 6, unit: 'months' }, { suspension: 'yes' }))).toBe('2027-03-01');
  });

  it('skips August going back from a hearing in September', () => {
    // 10 September 2026, 20 days back: 9 days in September, 11 more from 1 August: 21 July (a Tuesday).
    const back = { ...suspended, direction: 'backward' as const, holidayPolicy: 'anticipate' as const, quantity: 20 };
    expect(dayOf(compute('2026-09-10', back, { suspension: 'yes' }))).toBe('2026-07-21');
    expect(dayOf(compute('2026-09-10', back, { suspension: 'no' }))).toBe('2026-08-21');
  });

  it('counts back from 1 August for a hearing inside August', () => {
    const back = { ...suspended, direction: 'backward' as const, holidayPolicy: 'anticipate' as const, quantity: 10 };
    // 1 August minus 10: 22 July 2026, a Wednesday.
    expect(dayOf(compute('2026-08-20', back, { suspension: 'yes' }))).toBe('2026-07-22');
    expect(dayOf(compute('2026-08-20', back, { suspension: 'no' }))).toBe('2026-08-10');
  });

  it('skips two Augusts going back', () => {
    const back = { ...suspended, direction: 'backward' as const, holidayPolicy: 'anticipate' as const, quantity: 400 };
    // From 10 September 2027: 9 days in September 2027, 334 from 31 July 2027 back to 1 September 2026, then 57 more
    // from 31 July 2026: 5 June 2026.
    expect(dayOf(compute('2027-09-10', back, { suspension: 'yes' }))).toBe('2026-06-05');
  });

  it('applies only where the rule allows it and the proceeding says yes', () => {
    // The rule excludes it altogether: yes changes nothing, and not stating it raises no question.
    const never = { summerSuspension: false, saturdayIsHoliday: false, quantity: 30 };
    expect(dayOf(compute('2026-07-20', never, { suspension: 'yes' }))).toBe('2026-08-19');
    const result = compute('2026-07-20', never, { suspension: null });
    expect(result).toEqual({ ok: true, day: '2026-08-19', marks: [] });
  });

  it('gives no mark when the proceeding does not say but the suspension moves nothing (W10)', () => {
    // Ten days in March: August is far, both counts end on the same day.
    expect(compute('2026-03-02', { ...suspended, quantity: 10 }, { suspension: null })).toEqual({ ok: true, day: '2026-03-12', marks: [] });
    // Two ends that differ but come to the same working day: a day from Saturday 30 August 2025, Sunday 31 or Monday 1
    // September, both Monday.
    expect(compute('2025-08-30', { summerSuspension: true, saturdayIsHoliday: true, quantity: 1 }, { suspension: null })).toEqual({ ok: true, day: '2025-09-01', marks: [] });
  });

  it('gives the earlier date and a mark when the proceeding does not say', () => {
    // Forward: the earlier date is the one without the suspension.
    expect(compute('2026-07-20', { ...suspended, quantity: 30 }, { suspension: null })).toEqual({
      ok: true,
      day: '2026-08-19',
      marks: ['suspension-not-stated'],
    });
    // Backward: the earlier date is the one with the suspension.
    const back = { ...suspended, direction: 'backward' as const, holidayPolicy: 'anticipate' as const, quantity: 20 };
    expect(compute('2026-09-10', back, { suspension: null })).toEqual({
      ok: true,
      day: '2026-07-21',
      marks: ['suspension-not-stated'],
    });
  });
});

describe('backward terms (spec §4.2)', () => {
  const back = { direction: 'backward' as const, holidayPolicy: 'anticipate' as const, saturdayIsHoliday: true };

  it('goes back from the hearing, which is not counted', () => {
    // Wednesday 11 March 2026 minus 3: Sunday 8 March, anticipated to Friday 6 March.
    expect(dayOf(compute('2026-03-11', { ...back, quantity: 3 }))).toBe('2026-03-06');
    // Monday 16 March minus 4: Thursday 12 March.
    expect(dayOf(compute('2026-03-16', { ...back, quantity: 4 }))).toBe('2026-03-12');
  });

  it('anticipates an end on a holiday to the previous working day', () => {
    // Monday 4 May 2026 minus 3: Friday 1 May, a holiday: Thursday 30 April.
    expect(dayOf(compute('2026-05-04', { ...back, quantity: 3 }))).toBe('2026-04-30');
    // Easter Monday 2026 is 6 April: Tuesday 7 April minus 1 anticipates over the weekend to Friday 3 April.
    expect(dayOf(compute('2026-04-07', { ...back, quantity: 1 }))).toBe('2026-04-03');
  });

  it('anticipates a Saturday only where the rule counts it a holiday', () => {
    // Monday 16 March minus 2: Saturday 14 March.
    expect(dayOf(compute('2026-03-16', { ...back, quantity: 2 }))).toBe('2026-03-13');
    expect(dayOf(compute('2026-03-16', { ...back, quantity: 2, saturdayIsHoliday: false }))).toBe('2026-03-14');
  });

  it('refuses a term in months or years', () => {
    for (const unit of ['months', 'years'] as const) {
      const result = compute('2026-09-10', { ...back, quantity: 1, unit });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.refused).toContain('a ritroso');
    }
  });
});

describe('a notification by PEC (art. 147 c.p.c., co. 3)', () => {
  const days = { quantity: 3 };

  it('starts from the next day for a receipt generated from 21:00', () => {
    // Monday 2 March + 3 = Thursday 5 March; from the next day, Friday 6 March.
    expect(compute('2026-03-02', days, { viaPec: true, originTime: '21:30' })).toEqual({ ok: true, day: '2026-03-06', marks: ['pec-after-21'] });
    expect(dayOf(compute('2026-03-02', days, { viaPec: true, originTime: '21:00' }))).toBe('2026-03-06');
    expect(dayOf(compute('2026-03-02', days, { viaPec: true, originTime: '23:59' }))).toBe('2026-03-06');
  });

  it('leaves a receipt before 21:00, and one at 06:59, on its own day', () => {
    expect(compute('2026-03-02', days, { viaPec: true, originTime: '06:59' })).toEqual({ ok: true, day: '2026-03-05', marks: [] });
    expect(compute('2026-03-02', days, { viaPec: true, originTime: '20:59' })).toEqual({ ok: true, day: '2026-03-05', marks: [] });
  });

  it('ignores the time when the notification is not by PEC', () => {
    expect(compute('2026-03-02', days, { viaPec: false, originTime: '21:30' })).toEqual({ ok: true, day: '2026-03-05', marks: [] });
    expect(compute('2026-03-02', days, { originTime: '21:30' })).toEqual({ ok: true, day: '2026-03-05', marks: [] });
  });

  it('carries the next day into a month change and into the suspension', () => {
    // 31 July 21:30: the term starts on 1 August, deferred to 1 September: day 3 is 3 September 2026.
    const result = compute('2026-07-31', { ...days, summerSuspension: true }, { suspension: 'yes', viaPec: true, originTime: '21:30' });
    expect(result).toEqual({ ok: true, day: '2026-09-03', marks: ['pec-after-21'] });
  });
});

describe('inputs the engine refuses, in Italian', () => {
  it('refuses an origin that is not a day', () => {
    for (const originDay of ['2026-02-30', '2026-13-01', '5 marzo 2026', '', '2026-3-5']) {
      const result = compute(originDay, {});
      expect(result).toEqual({ ok: false, refused: expect.stringContaining('data di partenza') });
    }
  });

  it('refuses a time that is not HH:MM and a quantity that is not a whole number', () => {
    expect(compute('2026-03-02', {}, { viaPec: true, originTime: '9.30' }).ok).toBe(false);
    expect(compute('2026-03-02', {}, { viaPec: true, originTime: '24:00' }).ok).toBe(false);
    expect(compute('2026-03-02', { quantity: 2.5 }).ok).toBe(false);
    expect(compute('2026-03-02', { quantity: -1 }).ok).toBe(false);
  });

  it('refuses a court holiday that is not a day, and a year the holiday list does not cover', () => {
    expect(compute('2026-03-02', {}, { extraHolidays: ['29 giugno'] }).ok).toBe(false);
    expect(compute('1200-03-02', {}).ok).toBe(false);
  });
});

describe('the catalogue (spec §4.0)', () => {
  it('holds the 26 rules, each code once, all validated', () => {
    expect(CATALOGUE).toHaveLength(26);
    expect(new Set(CATALOGUE.map((entry) => entry.code)).size).toBe(26);
    for (const entry of CATALOGUE) {
      expect(entry.validated).toBe(true);
      expect(entry.saturdayIsHoliday).toBe(true);
      expect(entry.description.length).toBeGreaterThan(10);
      expect(entry.note.length).toBeGreaterThan(5);
    }
  });

  it('marks exactly the four internal rules as examples', () => {
    const examples = CATALOGUE.filter((entry) => entry.origin === 'example').map((entry) => entry.code);
    expect(examples.sort()).toEqual(['BOZZA-ATTI-10', 'BOZZA-BREVI-5', 'PREVENTIVO-7', 'SOLLECITO-15']);
  });

  it('follows a postponement everywhere but from the hearing in the writ, and says nothing for a forward term', () => {
    for (const entry of CATALOGUE) {
      if (entry.direction === 'forward') expect(entry.followsPostponement).toBeNull();
      else expect(entry.followsPostponement).toBe(entry.code !== 'COST-CONV-70');
    }
  });

  it('anticipates a backward rule and extends a forward one', () => {
    for (const entry of CATALOGUE) expect(entry.holidayPolicy).toBe(entry.direction === 'backward' ? 'anticipate' : 'extend');
  });

  it('carries the settings of the table in §4.0', () => {
    expect(catalogueRule('COST-CONV-70')).toMatchObject({ direction: 'backward', quantity: 70, unit: 'days', summerSuspension: true });
    expect(catalogueRule('MEM-171TER-2')).toMatchObject({ quantity: 20 });
    expect(catalogueRule('ART189-REPL')).toMatchObject({ quantity: 15 });
    expect(catalogueRule('IMPUGN-LUNGO-6M')).toMatchObject({ direction: 'forward', quantity: 6, unit: 'months', summerSuspension: true });
    expect(catalogueRule('PRECETTO-481-90')).toMatchObject({ quantity: 90, summerSuspension: false });
    expect(catalogueRule('ISCR-PIGN-TERZI-30')).toMatchObject({ quantity: 30, summerSuspension: true });
    expect(catalogueRule('MORA-1454-15')).toMatchObject({ quantity: 15, summerSuspension: false, reference: 'art. 1454 c.c.' });
    expect(catalogueRule('NOPE')).toBeUndefined();
  });

  it('computes a real term from a catalogue rule: appeal 30 days from service on 20 July 2026', () => {
    const entry = catalogueRule('IMPUGN-BREVE-30');
    if (!entry) throw new Error('missing rule');
    // 11 days to 31 July, 19 from 1 September: Saturday 19 September, extended to Monday 21 September.
    expect(computeTerm({ originDay: '2026-07-20', rule: entry, suspension: 'yes' })).toEqual({ ok: true, day: '2026-09-21', marks: ['saturday-moved'] });
  });
});
