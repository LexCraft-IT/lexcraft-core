/**
 * The arithmetic of time and fees (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §2.2), pure: nothing
 * here reads the database. A duration is whole minutes and an amount whole cents, always.
 */

/**
 * What a time entry of these minutes is worth at this hourly rate: `minutes × rate ÷ 60`, rounded half up to the cent,
 * in whole numbers. Rounded once, on the entry: a total is a sum of entries already rounded, so a document's amount is
 * the sum of the lines the lawyer sees.
 */
export function timeValue(minutes: number, rateCents: number): number {
  return Math.floor((minutes * rateCents + 30) / 60);
}

/**
 * The rate that applies to a time entry (G-690): its own, else its practice's, else its member's; null with none. The
 * entry wins, since it is what the lawyer said of that piece of work; the practice comes before the member, since a
 * rate written on a practice is what was agreed for that matter, whoever works on it. A rate of zero is a rate.
 *
 * `billed`: the entry is on an issued document. It follows neither the practice's rate nor the member's then: the
 * issue wrote on it the rate that applied, and one that had none is worth nothing while its document is issued,
 * whatever rate comes later. Reopened, it follows the rates again.
 */
export function appliedRate(entry: { rateCents: number | null }, practiceRate: number | null, memberRate: number | null, billed = false): number | null {
  return billed ? entry.rateCents : (entry.rateCents ?? practiceRate ?? memberRate ?? null);
}
