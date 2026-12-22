import { describe, expect, it } from 'vitest';
import { isItalianHoliday } from '../../src/tasks/italianHolidays';
import { CATALOGUE } from '../../src/work/terms/catalogue';
import { computeTerm } from '../../src/work/terms/engine';

/**
 * Parity with the firm's validated computation (spec §4.4, G-633): on every rule of the catalogue and every origin day
 * from 2026-01-01 to 2030-12-31, with the proceeding's suspension stated yes, no and not stated, the engine gives the
 * date the workbook gives.
 *
 * The transcription below is the workbook's computation as read on 28 November 2026, one Excel formula per function,
 * and it lives in this test only: the engine never reads it. It is written the way Excel computes (a day is a serial
 * number, YEAR, MONTH, DATE, EDATE and WORKDAY are Excel's), not the way the engine does, so that the two share no code
 * except the national holiday list, which both must read from `tasks/italianHolidays.ts`.
 *
 * Columns of an event row: Y the origin date, Z the quantity, AA the direction ('avanti' or 'indietro'), AB the unit,
 * AC the effective suspension ('Sì' or 'No').
 */

const MS_PER_DAY = 86_400_000;

// --- Excel's date functions, on serial numbers (days since 1970-01-01 here: only differences and weekdays matter) ---
const serialOf = (year: number, month: number, day: number): number => Date.UTC(year, month - 1, day) / MS_PER_DAY;
const YEAR = (serial: number): number => new Date(serial * MS_PER_DAY).getUTCFullYear();
const MONTH = (serial: number): number => new Date(serial * MS_PER_DAY).getUTCMonth() + 1;
const DAYOF = (serial: number): number => new Date(serial * MS_PER_DAY).getUTCDate();
const DATE = serialOf;

/** EDATE(start, months): the same day of the month, or the month's last day when it has none. */
function EDATE(start: number, months: number): number {
  const index = YEAR(start) * 12 + (MONTH(start) - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = DAYOF(serialOf(year, month + 1, 0));
  return serialOf(year, month, Math.min(DAYOF(start), last));
}

const isoOf = (serial: number): string => new Date(serial * MS_PER_DAY).toISOString().slice(0, 10);

/** WORKDAY(start, ±1, holidays): the next, or the previous, day that is not a Saturday, a Sunday or a holiday. */
function WORKDAY(start: number, step: 1 | -1): number {
  let serial = start;
  for (;;) {
    serial += step;
    const weekday = new Date(serial * MS_PER_DAY).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !isItalianHoliday(isoOf(serial))) return serial;
  }
}

type Yes = 'Sì' | 'No';

/** RFer: the effective suspension of a row. */
function RFer(ruleSuspension: Yes, proceeding: Yes | '', direction: 'avanti' | 'indietro'): Yes {
  if (ruleSuspension !== 'Sì') return 'No';
  if (proceeding === 'Sì') return 'Sì';
  if (proceeding === 'No') return 'No';
  return direction === 'indietro' ? 'Sì' : 'No';
}

/** The workbook's DataCalc for one row. */
function dataCalc(Y: number, Z: number, AA: 'avanti' | 'indietro', AB: 'giorni' | 'mesi', AC: Yes): number {
  // Base
  const Base = AC === 'Sì' && AA === 'avanti' && MONTH(Y) === 8 ? DATE(YEAR(Y), 8, 31) : AC === 'Sì' && AA === 'indietro' && MONTH(Y) === 8 ? DATE(YEAR(Y), 8, 1) : Y;
  // Grezza
  const Grezza = AA === 'indietro' ? Base - Z : AB === 'mesi' ? EDATE(Base, Z) : Base + Z;
  // ConFer
  let ConFer: number;
  if (AC !== 'Sì') {
    ConFer = Grezza;
  } else if (AA === 'indietro') {
    const afterAugust = Base > DATE(YEAR(Base), 8, 31) && Grezza <= DATE(YEAR(Base), 8, 31);
    const beforeAugust = Base < DATE(YEAR(Base), 8, 1) && Grezza <= DATE(YEAR(Base) - 1, 8, 31);
    ConFer = afterAugust || beforeAugust ? Grezza - 31 : Grezza;
  } else {
    ConFer = Base < DATE(YEAR(Base), 8, 1) && Grezza >= DATE(YEAR(Base), 8, 1) ? Grezza + 31 : Grezza;
  }
  // DataCalc
  return AA === 'indietro' ? WORKDAY(ConFer + 1, -1) : WORKDAY(ConFer - 1, 1);
}

describe('the engine against the transcribed workbook computation', () => {
  it('gives the same date on every catalogue rule, origin day 2026 to 2030, suspension yes, no and not stated', () => {
    const first = serialOf(2026, 1, 1);
    const last = serialOf(2030, 12, 31);
    const proceedings: Array<{ engine: 'yes' | 'no' | null; workbook: Yes | '' }> = [
      { engine: 'yes', workbook: 'Sì' },
      { engine: 'no', workbook: 'No' },
      { engine: null, workbook: '' },
    ];
    const mismatches: string[] = [];
    let compared = 0;
    for (const rule of CATALOGUE) {
      const AA = rule.direction === 'forward' ? 'avanti' : 'indietro';
      const AB = rule.unit === 'months' ? 'mesi' : 'giorni';
      for (let origin = first; origin <= last; origin += 1) {
        for (const proceeding of proceedings) {
          const expected = isoOf(dataCalc(origin, rule.quantity, AA, AB, RFer(rule.summerSuspension ? 'Sì' : 'No', proceeding.workbook, AA)));
          const result = computeTerm({ originDay: isoOf(origin), rule, suspension: proceeding.engine });
          compared += 1;
          const got = result.ok ? result.day : `refused: ${result.refused}`;
          if (got !== expected && mismatches.length < 20) mismatches.push(`${rule.code} from ${isoOf(origin)} suspension ${proceeding.engine}: engine ${got}, workbook ${expected}`);
        }
      }
    }
    expect(compared).toBe(CATALOGUE.length * 1826 * 3);
    expect(mismatches).toEqual([]);
  });

  it('leaves a national holiday that the planner\'s list knows, 4 October 2027, in both', () => {
    const rule = CATALOGUE.find((entry) => entry.code === 'NEGOZ-INVITO-30');
    if (!rule) throw new Error('missing rule');
    const origin = serialOf(2027, 9, 4);
    expect(isoOf(dataCalc(origin, 30, 'avanti', 'giorni', 'No'))).toBe('2027-10-05');
    expect(computeTerm({ originDay: isoOf(origin), rule, suspension: 'no' })).toEqual({ ok: true, day: '2027-10-05', marks: [] });
  });
});
