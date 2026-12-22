import { describe, expect, it } from 'vitest';
import { percentOf, taxLines, type TaxInput } from '../../src/work/taxLines';

/**
 * A fee document's lines (spec 2026-12-13-work-contabilita-design §3.3, §3.4; `src/work/taxLines.ts`). The golden
 * figures below were produced by mcp-legal-it's own `fattura_avvocato` and `nota_spese` (vendor/mcp-legal-it,
 * src/tools/fatturazione_avvocati.py), called on these inputs; the engine must give them to the cent.
 */
const base: TaxInput = {
  regime: 'ordinary', feeCents: 0, taxableExpensesCents: 0, exemptExpensesCents: 0,
  generalExpensesBp: 1500, cpaBp: 400, vatBp: 2200, withholdingBp: 2000, withholding: true, stamp: true,
};

describe('a percentage of an amount', () => {
  it('is rounded half up to the cent, in whole numbers', () => {
    expect(percentOf(104025, 2200)).toBe(22886); // 228.855: up, where a binary float would go down
    expect(percentOf(1, 5000)).toBe(1); // half a cent: up
    expect(percentOf(1, 4999)).toBe(0);
    expect(percentOf(0, 2200)).toBe(0);
  });
});

describe('the same figures as mcp-legal-it, to the cent', () => {
  // [fee, regime, CPA, VAT, withholding, stamp, net] from `fattura_avvocato(fee, regime)`: no general expenses.
  const fattura: Array<[number, 'ordinario' | 'forfettario', number, number, number, number, number]> = [
    [0, 'ordinario', 0, 0, 0, 0, 0], [0, 'forfettario', 0, 0, 0, 0, 0],
    [7747, 'ordinario', 310, 1773, 1549, 0, 8281], [7747, 'forfettario', 310, 0, 0, 200, 8257],
    [10000, 'ordinario', 400, 2288, 2000, 0, 10688], [10000, 'forfettario', 400, 0, 0, 200, 10600],
    [37500, 'ordinario', 1500, 8580, 7500, 0, 40080], [37500, 'forfettario', 1500, 0, 0, 200, 39200],
    [104025, 'ordinario', 4161, 23801, 20805, 0, 111182], [104025, 'forfettario', 4161, 0, 0, 200, 108386],
    [123456, 'ordinario', 4938, 28247, 24691, 0, 131950], [123456, 'forfettario', 4938, 0, 0, 200, 128594],
    [99999, 'ordinario', 4000, 22880, 20000, 0, 106879], [99999, 'forfettario', 4000, 0, 0, 200, 104199],
    [1234567, 'ordinario', 49383, 282469, 246913, 0, 1319506], [1234567, 'forfettario', 49383, 0, 0, 200, 1284150],
  ];
  it.each(fattura)('fattura_avvocato(%i, %s)', (fee, regime, cpa, vat, withholding, stamp, net) => {
    const lines = taxLines({ ...base, regime: regime === 'ordinario' ? 'ordinary' : 'flat_rate', feeCents: fee, generalExpensesBp: 0 });
    expect({ cpa: lines.cpaCents, vat: lines.vatCents, withholding: lines.withholdingCents, stamp: lines.stampCents, net: lines.netCents })
      .toEqual({ cpa, vat, withholding, stamp, net });
  });

  // [fee, expenses advanced, general expenses, CPA, VAT, total] from `nota_spese`: no withholding, no stamp.
  const nota: Array<[number, number, number, number, number, number]> = [
    [37500, 54500, 5625, 1725, 9867, 109217], [104025, 0, 15604, 4785, 27371, 151785],
    [123456, 2700, 18518, 5679, 32484, 182837], [10000, 0, 1500, 460, 2631, 14591],
  ];
  it.each(nota)('nota_spese(compenso %i, spese vive %i)', (fee, exempt, general, cpa, vat, total) => {
    const lines = taxLines({ ...base, feeCents: fee, exemptExpensesCents: exempt, withholding: false, stamp: false });
    expect({ general: lines.generalExpensesCents, cpa: lines.cpaCents, vat: lines.vatCents, total: lines.totalCents })
      .toEqual({ general, cpa, vat, total });
  });
});

describe('the lines of §3.3', () => {
  it('the test case of 13 December: 2 h 30 at 150 € and a contributo unificato of 545 €', () => {
    const lines = taxLines({ ...base, feeCents: 37500, exemptExpensesCents: 54500 });
    expect(lines).toEqual({
      feeCents: 37500, generalExpensesCents: 5625, taxableExpensesCents: 0, cpaCents: 1725, vatBaseCents: 44850, vatCents: 9867,
      exemptExpensesCents: 54500, stampCents: 200, totalCents: 109417, withholdingCents: 8625, netCents: 100792,
    });
  });

  it('a taxable expense bears CPA, VAT and withholding; an advanced one none of them', () => {
    const taxable = taxLines({ ...base, feeCents: 10000, taxableExpensesCents: 5000, stamp: false });
    expect(taxable.cpaCents).toBe(percentOf(10000 + 1500 + 5000, 400));
    expect(taxable.withholdingCents).toBe(percentOf(16500, 2000));
    const advanced = taxLines({ ...base, feeCents: 10000, exemptExpensesCents: 5000, stamp: false });
    expect(advanced.cpaCents).toBe(percentOf(11500, 400));
    expect(advanced.withholdingCents).toBe(percentOf(11500, 2000));
    expect(advanced.totalCents - taxLines({ ...base, feeCents: 10000, stamp: false }).totalCents).toBe(5000);
  });

  it('the stamp is due above 77,47 € outside VAT, and only when charged', () => {
    expect(taxLines({ ...base, exemptExpensesCents: 7747 }).stampCents).toBe(0);
    expect(taxLines({ ...base, exemptExpensesCents: 7748 }).stampCents).toBe(200);
    expect(taxLines({ ...base, exemptExpensesCents: 7748, stamp: false }).stampCents).toBe(0);
    expect(taxLines({ ...base, feeCents: 100000 }).stampCents).toBe(0); // all of it bears VAT
  });

  it('no withholding without a withholding agent, and none in the flat-rate regime', () => {
    expect(taxLines({ ...base, feeCents: 10000, withholding: false }).withholdingCents).toBe(0);
    const flat = taxLines({ ...base, regime: 'flat_rate', feeCents: 10000 });
    expect({ vat: flat.vatCents, vatBase: flat.vatBaseCents, withholding: flat.withholdingCents }).toEqual({ vat: 0, vatBase: 0, withholding: 0 });
    expect(flat.cpaCents).toBe(percentOf(11500, 400));
  });

  it('the general expenses follow the document\'s own percentage', () => {
    expect(taxLines({ ...base, feeCents: 100000, generalExpensesBp: 1000 }).generalExpensesCents).toBe(10000);
    expect(taxLines({ ...base, feeCents: 100000, generalExpensesBp: 0 }).generalExpensesCents).toBe(0);
  });
});

describe('the withholding\'s base chosen on 14 December (C7, G-798): fee, general and taxable expenses', () => {
  // Round figures, worked by hand: general expenses 15%, CPA 4%, VAT 22%, withholding 20%.
  it('1.000 € of fee: withholding 230 € on 1.150 €, net 1.229,12 €', () => {
    const lines = taxLines({ ...base, feeCents: 100000 });
    expect(lines).toEqual({
      feeCents: 100000, generalExpensesCents: 15000, taxableExpensesCents: 0, cpaCents: 4600, vatBaseCents: 119600, vatCents: 26312,
      exemptExpensesCents: 0, stampCents: 0, totalCents: 145912, withholdingCents: 23000, netCents: 122912,
    });
  });

  it('1.000 € of fee, 200 € taxable, 500 € advanced: withholding 270 € on 1.350 €, not on CPA, VAT or the 500 €', () => {
    const lines = taxLines({ ...base, feeCents: 100000, taxableExpensesCents: 20000, exemptExpensesCents: 50000 });
    expect(lines).toEqual({
      feeCents: 100000, generalExpensesCents: 15000, taxableExpensesCents: 20000, cpaCents: 5400, vatBaseCents: 140400, vatCents: 30888,
      exemptExpensesCents: 50000, stampCents: 200, totalCents: 221488, withholdingCents: 27000, netCents: 194488,
    });
  });

  it('the same in the flat-rate regime: no VAT and no withholding, even with the switch on', () => {
    const lines = taxLines({ ...base, regime: 'flat_rate', feeCents: 100000, taxableExpensesCents: 20000, exemptExpensesCents: 50000 });
    expect(lines).toEqual({
      feeCents: 100000, generalExpensesCents: 15000, taxableExpensesCents: 20000, cpaCents: 5400, vatBaseCents: 0, vatCents: 0,
      exemptExpensesCents: 50000, stampCents: 200, totalCents: 190600, withholdingCents: 0, netCents: 190600,
    });
  });
});
