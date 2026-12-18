import { z } from 'zod';
import type { WorkInsolvency } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import type { Insolvency } from '../contract';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { liveProceeding } from './read';

/**
 * An insolvency proceeding's own data (spec docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md §2.6):
 * the kind of procedure, the claim's rank and state, notes. One per proceeding, written whole by `PUT`, which makes it
 * the first time. The debtor and the curator are parties of the proceeding, the credit its value, the dates its events:
 * none of them is here. It follows its proceeding: a proceeding in the trash has none to read or write, and has it back
 * when it is restored. `PUT` writes all four fields (one left out is emptied). `DELETE` puts it in the trash; a later
 * `PUT` with version 0 brings the row back, written whole.
 */

const fields = {
  procedureType: v.optionalText(120),
  rank: v.optionalText(300),
  claimStatus: v.closed(v.CLAIM_STATUSES, 'Stato della domanda non previsto.').nullable(),
  notes: v.optionalText(2000),
};
/** `version` is the row's, or 0 when the proceeding has none yet. */
export const putInsolvencySchema = z.object({ ...fields, version: z.number().int().min(0, { message: 'Versione non valida.' }) }).partial().required({ version: true }).strict();

const iso = (date: Date): string => date.toISOString();

export function serializeInsolvency(row: WorkInsolvency, proceedingCode: string): Insolvency {
  return {
    proceeding: { code: proceedingCode },
    version: row.version,
    procedureType: row.procedureType,
    rank: row.rank,
    claimStatus: row.claimStatus as Insolvency['claimStatus'],
    notes: row.notes,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** The proceeding's insolvency data, or null when it has none (none written, or emptied). */
export function getInsolvency(userId: string, code: string): Promise<Insolvency | null> {
  return inWork(userId, async (tx, registerId) => {
    const proceeding = await liveProceeding(tx, registerId, code);
    const row = await tx.workInsolvency.findUnique({ where: { proceedingId: proceeding.id } });
    return row === null || row.deletedAt !== null ? null : serializeInsolvency(row, proceeding.code);
  });
}

export function putInsolvency(userId: string, code: string, input: z.infer<typeof putInsolvencySchema>): Promise<Insolvency> {
  return inWork(userId, (tx, registerId) => putInsolvencyIn(tx, registerId, code, input));
}

/** `putInsolvency` inside the caller's transaction (the import writes them too). */
export async function putInsolvencyIn(tx: WorkTx, registerId: string, code: string, input: z.infer<typeof putInsolvencySchema>): Promise<Insolvency> {
  {
    const proceeding = await liveProceeding(tx, registerId, code);
    // Written whole: a field the body leaves out is emptied.
    const { version, ...given } = input;
    const patch = { procedureType: given.procedureType ?? null, rank: given.rank ?? null, claimStatus: given.claimStatus ?? null, notes: given.notes ?? null };
    const row = await tx.workInsolvency.findUnique({ where: { proceedingId: proceeding.id } });
    const practiceCode = (await tx.workPractice.findUniqueOrThrow({ where: { id: proceeding.practiceId }, select: { code: true } })).code;
    if (row === null) {
      if (version !== 0) throw new AppError(409, 'I dati sono cambiati: ricaricare la pagina.', 'version_conflict');
      const data = patch;
      const created = await tx.workInsolvency.create({ data: { ...data, registerId, proceedingId: proceeding.id } });
      await logChanges(tx, registerId, 'insolvency', practiceCode, null, { ...data, proceeding: proceeding.code });
      return serializeInsolvency(created, proceeding.code);
    }
    // A row emptied before is the one the proceeding gets back: its version goes on.
    assertVersion(row.deletedAt === null ? row.version : 0, version);
    const diff = changedFields(row, patch);
    const back = row.deletedAt !== null ? { deletedAt: null } : {};
    if (Object.keys(diff).length === 0 && row.deletedAt === null) return serializeInsolvency(row, proceeding.code);
    assertUpdated((await tx.workInsolvency.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, ...back, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'insolvency', practiceCode, row, { ...diff, ...back });
    return serializeInsolvency(await tx.workInsolvency.findUniqueOrThrow({ where: { id: row.id } }), proceeding.code);
  }
}

export function trashInsolvency(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const proceeding = await liveProceeding(tx, registerId, code);
    const row = await tx.workInsolvency.findFirst({ where: { proceedingId: proceeding.id, deletedAt: null } });
    if (!row) throw new AppError(404, 'Dati della procedura non trovati.');
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workInsolvency.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    const practiceCode = (await tx.workPractice.findUniqueOrThrow({ where: { id: proceeding.practiceId }, select: { code: true } })).code;
    await logChanges(tx, registerId, 'insolvency', practiceCode, row, { deletedAt });
    return { version: row.version + 1 };
  });
}
