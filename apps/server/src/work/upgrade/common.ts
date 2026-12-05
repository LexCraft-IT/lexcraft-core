import type { WorkTx } from '../service/common';

/** Who a step runs for: the profile, and its main register, where the changes of the firm's own rows are logged. */
export type UpgradeContext = { userId: string; registerId: string };
/** What a step did, in numbers only. */
export type UpgradeCounts = Record<string, number>;

/** One row of the change log, as a step writes it. */
export type ImportChange = { registerId: string; entity: string; code: string; field: string; before: string | null; after: string | null };

/**
 * How many rows, or ids, one call names. Prisma gives SQLite 999 bound values a statement: it splits a `createMany`
 * and a top-level `in` list by itself, but not the list of a nested relation's load, which fails outright past that
 * (P2029). So a step never selects through a relation: it reads each table plainly and joins in memory, and it names
 * ids in lists of this size. A firm with more than a thousand practices is the case, and `tests/work/upgrades.test.ts`
 * holds it.
 */
export const CHUNK = 200;

export function chunks<T>(list: readonly T[], size: number = CHUNK): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}

/**
 * The change log of a step (spec §3.3, §4): one row per field moved, with source `import` and no author, since no
 * member wrote it. A row without a code (a subject, a member, the organisation) logs an empty `code`, never its id or
 * its name; `before` and `after` are never mirrored and may hold either.
 */
export async function logImport(tx: WorkTx, at: Date, changes: readonly ImportChange[]): Promise<void> {
  for (const part of chunks(changes)) {
    await tx.workChange.createMany({ data: part.map((change) => ({ ...change, at, author: null, authorMemberId: null, source: 'import' })) });
  }
}
