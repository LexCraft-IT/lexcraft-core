/**
 * The lines of a fee document (spec docs/superpowers/specs/2026-12-13-work-contabilita-design.md §3.3), pure: nothing
 * here reads the database. Amounts are whole cents, percentages whole basis points (1500 = 15%). Each line is rounded
 * to the cent half up (art. 5 Reg. CE 1103/97) and every sum is of lines already rounded, as mcp-legal-it's
 * `fattura_avvocato` and `nota_spese` do: the engine gives their figures to the cent (`tests/work/taxLines.test.ts`).
 *
 * Sources, one per line:
 * - general expenses: art. 2 co. 2 D.M. 55/2014 («di regola» 15% of the fee: a default the lawyer may change);
 * - CPA: art. 11 l. 576/1980, on every fee in the VAT turnover (fee, general expenses, taxable expenses);
 * - VAT: art. 16 d.P.R. 633/1972, on the fee, general and taxable expenses and CPA (art. 13);
 * - expenses advanced in the client's name: outside VAT, CPA and withholding (art. 15 co. 1 n. 3 d.P.R. 633/1972);
 * - stamp duty: 2 € when the amount outside VAT passes 77,47 € (d.P.R. 642/1972, all. A, tariffa parte I, art. 13);
 * - withholding: art. 25 d.P.R. 600/1973, only by a client who is a withholding agent;
 * - flat-rate regime: no VAT (l. 190/2014 art. 1 co. 58) and no withholding (co. 67); CPA and stamp still apply.
 *
 * The withholding's base (fee, general and taxable expenses) is wider than `fattura_avvocato`'s (the fee alone): it is
 * the spec's reading of art. 25 («compensi comunque denominati»), chosen by the owner on 14 December (C7, G-798, §3.3).
 */

export type TaxRegime = 'ordinary' | 'flat_rate';

export interface TaxInput {
  regime: TaxRegime;
  /** The fee: the time's value and the fixed fees, or the lawyer's own amount. */
  feeCents: number;
  /** Expenses recharged that are part of the fee for VAT (travel, copies). */
  taxableExpensesCents: number;
  /** Expenses advanced in the client's name (art. 15): contributo unificato, marca, notifications. */
  exemptExpensesCents: number;
  generalExpensesBp: number;
  cpaBp: number;
  vatBp: number;
  withholdingBp: number;
  /** The recipient withholds (a withholding agent). Ignored in the flat-rate regime. */
  withholding: boolean;
  /** The stamp duty is charged on the document when due. */
  stamp: boolean;
}

export interface TaxLines {
  feeCents: number;
  generalExpensesCents: number;
  taxableExpensesCents: number;
  cpaCents: number;
  /** Fee, general and taxable expenses and CPA; zero in the flat-rate regime. */
  vatBaseCents: number;
  vatCents: number;
  exemptExpensesCents: number;
  stampCents: number;
  /** What the document amounts to: every line above. */
  totalCents: number;
  withholdingCents: number;
  /** What the client pays: the total less the withholding he pays to the State. */
  netCents: number;
}

/** The stamp duty in cents, and the amount outside VAT it is due above (d.P.R. 642/1972). */
export const STAMP_CENTS = 200;
export const STAMP_THRESHOLD_CENTS = 7747;

/** `bp` basis points of `cents`, rounded half up to the cent, in whole numbers. Both are never negative. */
export function percentOf(cents: number, bp: number): number {
  return Math.floor((cents * bp + 5000) / 10000);
}

export function taxLines(input: TaxInput): TaxLines {
  const flat = input.regime === 'flat_rate';
  const generalExpensesCents = percentOf(input.feeCents, input.generalExpensesBp);
  const feeBase = input.feeCents + generalExpensesCents + input.taxableExpensesCents;
  const cpaCents = percentOf(feeBase, input.cpaBp);
  const vatBaseCents = flat ? 0 : feeBase + cpaCents;
  const vatCents = flat ? 0 : percentOf(vatBaseCents, input.vatBp);
  const outsideVat = flat ? feeBase + cpaCents + input.exemptExpensesCents : input.exemptExpensesCents;
  const stampCents = input.stamp && outsideVat > STAMP_THRESHOLD_CENTS ? STAMP_CENTS : 0;
  const totalCents = feeBase + cpaCents + vatCents + input.exemptExpensesCents + stampCents;
  const withholdingCents = !flat && input.withholding ? percentOf(feeBase, input.withholdingBp) : 0;
  return {
    feeCents: input.feeCents,
    generalExpensesCents,
    taxableExpensesCents: input.taxableExpensesCents,
    cpaCents,
    vatBaseCents,
    vatCents,
    exemptExpensesCents: input.exemptExpensesCents,
    stampCents,
    totalCents,
    withholdingCents,
    netCents: totalCents - withholdingCents,
  };
}
