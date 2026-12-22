import type { WorkTx } from './service/common';
import { CATALOGUE } from './terms/catalogue';

/** Who the catalogue's rules were validated by (spec §4.0, G-633): the owner, before they entered LexCraft. */
export const CATALOGUE_VALIDATED_BY = 'LexCraft (G-633)';

/**
 * The catalogue of rules (spec §3, «The rule catalogue is data the app brings, not a migration»): the rules of
 * `terms/catalogue.ts` inserted at first use, with their origin and validated. A rule that is already there, even one
 * the firm changed or put in the trash, is never overwritten: a later release shows the difference instead.
 * Returns how many rules it inserted.
 */
export async function ensureCatalogue(tx: WorkTx): Promise<number> {
  const codes = CATALOGUE.map((rule) => rule.code);
  const present = new Set((await tx.workRule.findMany({ where: { code: { in: codes } }, select: { code: true } })).map((rule) => rule.code));
  const missing = CATALOGUE.filter((rule) => !present.has(rule.code));
  if (missing.length === 0) return 0;
  const now = new Date();
  await tx.workRule.createMany({
    data: missing.map((rule) => ({
      code: rule.code,
      description: rule.description,
      reference: rule.reference,
      direction: rule.direction,
      quantity: rule.quantity,
      unit: rule.unit,
      summerSuspension: rule.summerSuspension,
      holidayPolicy: rule.holidayPolicy,
      saturdayIsHoliday: rule.saturdayIsHoliday,
      followsPostponement: rule.followsPostponement ?? false,
      validatedAt: now,
      validatedBy: CATALOGUE_VALIDATED_BY,
      notes: rule.note,
      origin: rule.origin,
    })),
  });
  return missing.length;
}
