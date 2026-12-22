/**
 * The limit of D.M. 7 agosto 2023, n. 110 on the size of a civil act (editor spec 2026-12-14-work-document-editor-design
 * §7, G-819). Pure: the kind of act the lawyer chose and the value of the proceeding the document is linked to give the
 * number of characters (spaces not counted, art. 3 c. 2) and whether the decree's limits apply. The app never blocks
 * anything with it and never guesses the kind from a name: the count and the exclusions of art. 4 are the page's and the
 * lawyer's.
 */

export const ACT_TYPES = ['atto-introduttivo', 'memoria', 'note-127-ter'] as const;
export type ActType = (typeof ACT_TYPES)[number];

/** Art. 3 c. 1: a) 80,000 (acts that introduce or conclude), b) 50,000 (memoranda and the other acts), c) 10,000 (notes in place of the hearing). */
const CHARACTERS = { 'atto-introduttivo': 80_000, memoria: 50_000, 'note-127-ter': 10_000 } as const;

/** Art. 1 c. 1: the limits apply only to «cause di valore inferiore a euro 500.000», in cents. */
const THRESHOLD_CENTS = 50_000_000;

export type Limit = { actType: ActType; characters: 80000 | 50000 | 10000; applies: 'yes' | 'no' | 'unknown' };

/**
 * `proceeding` is the one the document is linked to; none, no value or an indeterminable one is «unknown»: the count is
 * shown and the limit is a reference only. Null when no kind of act is chosen.
 */
export function limitOf(actType: string | null, proceeding: { valueCents: number | null; valueIndeterminable: boolean } | null): Limit | null {
  if (actType === null || !(ACT_TYPES as readonly string[]).includes(actType)) return null;
  const kind = actType as ActType;
  let applies: Limit['applies'] = 'unknown';
  if (proceeding && !proceeding.valueIndeterminable && proceeding.valueCents !== null) applies = proceeding.valueCents < THRESHOLD_CENTS ? 'yes' : 'no';
  return { actType: kind, characters: CHARACTERS[kind], applies };
}
