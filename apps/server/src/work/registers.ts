import { AppError } from '../middleware/errorHandler';
import { ensureCatalogue } from './catalogueSeed';
import type { WorkTx } from './service/common';

/** The name of the register made at first use. */
export const MAIN_REGISTER_NAME = 'Registro principale';

/**
 * A register (spec §2.1). At most one `main` per profile: Prisma cannot declare a partial unique index, so the check is
 * here, and it runs in the caller's transaction, on the one connection of the local file.
 */
export async function createRegister(
  tx: WorkTx,
  userId: string,
  input: { kind: 'main' | 'branch' | 'excel'; name: string; parentId?: string | null },
) {
  if (input.kind === 'main' && (await tx.workRegister.count({ where: { userId, kind: 'main' } })) > 0) {
    throw new AppError(409, 'Esiste già il registro principale.');
  }
  return tx.workRegister.create({ data: { userId, kind: input.kind, name: input.name, parentId: input.parentId ?? null } });
}

/** The profile's main register, made on first use. */
export async function ensureMainRegister(tx: WorkTx, userId: string) {
  const main = await tx.workRegister.findFirst({ where: { userId, kind: 'main', deletedAt: null }, orderBy: { createdAt: 'asc' } });
  return main ?? createRegister(tx, userId, { kind: 'main', name: MAIN_REGISTER_NAME });
}

/** What every request of Work starts from: the catalogue seeded, the main register there. */
export async function ensureWorkReady(tx: WorkTx, userId: string) {
  await ensureCatalogue(tx);
  return ensureMainRegister(tx, userId);
}

export async function listRegisters(tx: WorkTx, userId: string) {
  return tx.workRegister.findMany({ where: { userId, deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}
