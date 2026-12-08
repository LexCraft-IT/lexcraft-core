import type { WorkTx } from './service/common';

/**
 * The codes of Work (spec §2): P-001 for a practice, P-001-A for its proceedings, E-0001 for an event. Unique per
 * register, and never reused once given: the next code is the highest ever given plus one, counted over the live rows,
 * the trashed ones, and the change log, which keeps the code of any row deleted outside the trash (a code is the identity
 * a workbook's row is matched by).
 */

const PRACTICE = /^P-(\d+)$/;
const PROCEEDING = /^P-\d+-([A-Z]+)$/;
const EVENT = /^E-(\d+)$/;

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** A, B … Z, AA, AB … : 1 is A, 26 is Z, 27 is AA. */
export function letterOf(index: number): string {
  let letters = '';
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

/** The inverse of `letterOf`. */
export function indexOfLetters(letters: string): number {
  return [...letters].reduce((n, letter) => n * 26 + (letter.charCodeAt(0) - 64), 0);
}

const highest = (codes: readonly string[], pattern: RegExp, read: (match: string) => number): number =>
  codes.reduce((max, code) => {
    const match = pattern.exec(code);
    return match ? Math.max(max, read(match[1])) : max;
  }, 0);

/** The next practice code after `codes`: three digits at least, more past 999. */
export const nextPracticeCodeAfter = (codes: readonly string[]): string => `P-${pad(highest(codes, PRACTICE, Number) + 1, 3)}`;
/** The next proceeding code of the practice `practiceCode`: its code, a dash and the next letter. */
export const nextProceedingCodeAfter = (practiceCode: string, codes: readonly string[]): string =>
  `${practiceCode}-${letterOf(highest(codes.filter((code) => code.startsWith(`${practiceCode}-`)), PROCEEDING, indexOfLetters) + 1)}`;
/** The next event code after `codes`: four digits at least, more past 9999. */
export const nextEventCodeAfter = (codes: readonly string[]): string => `E-${pad(highest(codes, EVENT, Number) + 1, 4)}`;

type Entity = 'practice' | 'proceeding' | 'event';

/** Every code of the register ever given to an entity: its rows, trashed ones included, and the log. */
export async function givenCodes(tx: WorkTx, registerId: string, entity: Entity): Promise<string[]> {
  const where = { registerId };
  const rows =
    entity === 'practice' ? await tx.workPractice.findMany({ where, select: { code: true } })
    : entity === 'proceeding' ? await tx.workProceeding.findMany({ where, select: { code: true } })
    : await tx.workEvent.findMany({ where, select: { code: true } });
  const logged = await tx.workChange.findMany({ where: { registerId, entity }, distinct: ['code'], select: { code: true } });
  return [...new Set([...rows, ...logged].map((row) => row.code))];
}

export async function nextPracticeCode(tx: WorkTx, registerId: string): Promise<string> {
  return nextPracticeCodeAfter(await givenCodes(tx, registerId, 'practice'));
}

export async function nextProceedingCode(tx: WorkTx, registerId: string, practiceCode: string): Promise<string> {
  return nextProceedingCodeAfter(practiceCode, await givenCodes(tx, registerId, 'proceeding'));
}

export async function nextEventCode(tx: WorkTx, registerId: string): Promise<string> {
  return nextEventCodeAfter(await givenCodes(tx, registerId, 'event'));
}

/**
 * Whether a code of that entity was ever given in the register: a row (live or trashed) or a change log row names it. Two
 * lookups on the indexes that exist for it (`@@unique([registerId, code])`, `@@index([registerId, entity, code])`), not a read
 * of every code: an import asks it once per row it creates.
 */
export async function codeWasGiven(tx: WorkTx, registerId: string, entity: Entity, code: string): Promise<boolean> {
  const where = { registerId, code };
  const row =
    entity === 'practice' ? await tx.workPractice.findFirst({ where, select: { id: true } })
    : entity === 'proceeding' ? await tx.workProceeding.findFirst({ where, select: { id: true } })
    : await tx.workEvent.findFirst({ where, select: { id: true } });
  if (row) return true;
  return (await tx.workChange.findFirst({ where: { registerId, entity, code }, select: { id: true } })) !== null;
}
