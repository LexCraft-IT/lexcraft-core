/**
 * The priority an impegno is born with when nobody names one (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md):
 * one table, so that a change of mind is one line. The planner's scale: 1 is the highest, 4 the lowest.
 *
 * These are defaults, pending the word of the Agenda's designer: a hearing and a peremptory term cannot be missed, another
 * term matters less, a check is the lawyer's own look.
 */
export const STARTING_PRIORITY = { hearing: 1, peremptoryTerm: 1, term: 3, check: 4 } as const;

/** The starting priority of an event's own task, by the event's type (`hearing`, `deadline`, `check`) and whether it is peremptory. */
export function startingPriority(type: string, peremptory: boolean): number {
  if (type === 'hearing') return STARTING_PRIORITY.hearing;
  if (type === 'deadline') return peremptory ? STARTING_PRIORITY.peremptoryTerm : STARTING_PRIORITY.term;
  return STARTING_PRIORITY.check;
}
