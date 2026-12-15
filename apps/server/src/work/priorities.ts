/**
 * The priority an impegno is born with when nobody names one (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md):
 * one table, so that a change of mind is one line. The planner's scale: 1 is the highest, 4 the lowest.
 *
 * A hearing and a peremptory term cannot be missed, so they are born «Alta» (2); another term matters less, a check is
 * the lawyer's own look. «Urgente» (1) is nobody's default: it is the lawyer's own choice (G-805, the owner on 14 Dec
 * 2026 — born urgent, every hearing was, and the word said nothing). What was born before keeps the priority it has.
 */
export const STARTING_PRIORITY = { hearing: 2, peremptoryTerm: 2, term: 3, check: 4 } as const;

/** The starting priority of an event's own task, by the event's type (`hearing`, `deadline`, `check`) and whether it is peremptory. */
export function startingPriority(type: string, peremptory: boolean): number {
  if (type === 'hearing') return STARTING_PRIORITY.hearing;
  if (type === 'deadline') return peremptory ? STARTING_PRIORITY.peremptoryTerm : STARTING_PRIORITY.term;
  return STARTING_PRIORITY.check;
}
