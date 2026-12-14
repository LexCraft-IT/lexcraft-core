import type { WorkTx } from '../service/common';
import { logImport, type ImportChange, type UpgradeContext, type UpgradeCounts } from './common';

/** The local migration after which a fee document's `amountCents` is its fee alone (T169, the document's lines). */
export const LINES_MIGRATION = '20261213121916_work_document_lines';

/**
 * The step `draft_fees_without_expenses` (K6, review of core #936; Alfred, 14 December 2026). Before the lines, the
 * amount a lawyer wrote on a draft was the whole request, expenses included; since them it is the fee, and the
 * expenses are lines of their own, so such a draft would ask for its expenses twice. Its amount becomes that amount
 * less the expenses of the entries it bills (its own, or its proforma's for an invoice), never below nought: a
 * reduction the lawyer wrote stays. Issued documents are read as they were issued (`legacyFee` in
 * `service/feeDocuments.ts` reads one that is reopened or followed by an invoice).
 *
 * Which drafts: a draft with an amount, not changed since the migration was applied to this file. The migration
 * copied `updated_at` as it was, and any write since gives the draft a later one, this step's too: a draft written
 * after the migration, or already set right, is never touched, so a second run changes nothing. A file made after the
 * migration records it at its making and holds no draft from before. Every register, the trash included.
 */
export async function draftFeesWithoutExpenses(tx: WorkTx, context: UpgradeContext & { at: Date }): Promise<UpgradeCounts> {
  const applied = await tx.$queryRaw<{ applied_at: string }[]>`SELECT "applied_at" FROM "_lexcraft_migrations" WHERE "name" = ${LINES_MIGRATION}`;
  const since = applied.length === 1 ? new Date(applied[0].applied_at) : null;
  if (since === null || Number.isNaN(since.getTime())) return { drafts: 0 };
  const drafts = await tx.workFeeDocument.findMany({ where: { status: 'draft', amountCents: { not: null }, updatedAt: { lt: since } } });
  const changes: ImportChange[] = [];
  for (const draft of drafts) {
    const source = draft.proformaId ?? draft.id;
    const expenses = await tx.workEntry.aggregate({ where: { feeDocumentId: source, kind: 'expense', deletedAt: null }, _sum: { amountCents: true } });
    const fee = Math.max(0, (draft.amountCents ?? 0) - (expenses._sum.amountCents ?? 0));
    if (fee === draft.amountCents) continue;
    await tx.workFeeDocument.update({ where: { id: draft.id }, data: { amountCents: fee, version: { increment: 1 }, updatedAt: context.at } });
    const practice = await tx.workPractice.findUnique({ where: { id: draft.practiceId }, select: { code: true } });
    changes.push({ registerId: draft.registerId, entity: 'feeDocument', code: practice?.code ?? '', field: 'amountCents', before: String(draft.amountCents), after: String(fee) });
  }
  await logImport(tx, context.at, changes);
  return { drafts: changes.length };
}
