import type { Prisma } from '../lib/db';

/**
 * A seam for what hangs on a dossier outside the online schema. The trash deletes a dossier's row after copying it, so
 * anything that refers to the dossier with a foreign key (the desktop app's Work practices, G-630) would make that
 * delete fail with a generic 500. The desktop app's local mode registers a guard here, which runs in the deleting
 * transaction before the row goes and either refuses (an `AppError` with a clear message) or clears what refers to it.
 * Online nothing registers one and nothing changes.
 */
export type DossierDeleteGuard = (tx: Prisma.TransactionClient, userId: string, dossierId: string) => Promise<void>;

let guard: DossierDeleteGuard | null = null;

export function setDossierDeleteGuard(next: DossierDeleteGuard | null): void {
  guard = next;
}

export async function runDossierDeleteGuard(tx: Prisma.TransactionClient, userId: string, dossierId: string): Promise<void> {
  if (guard) await guard(tx, userId, dossierId);
}
