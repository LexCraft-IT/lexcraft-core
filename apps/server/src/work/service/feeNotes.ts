import type { WorkFeeDocument } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { assertUpdated, changedFields, logChanges, type WorkTx } from './common';
import { assertAssignable } from './people';
import { livePractice } from './read';

/**
 * A fee note as the firm's workbook has it (spec docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md §2.5), written by the
 * import: one row of «Preventivi e parcelle» with the type «Parcella». It is a record of an amount the lawyer wrote, as a document
 * issued before the lines is (spec 2026-12-13 §3.5): the amount is the total, with no tax lines of its own, no entries and no
 * deductions, because the firm's template does no tax. So it is written whole here, in the state the file says, and not through the
 * draft's lines and the issue that compute them (`feeDocuments.ts`).
 *
 * - **The number is the firm's own code** («PP-001»), kept when it is free in the register: a second import finds the same document by it.
 * - **A proforma, or an invoice once «N. fattura» is written** (the kind is decided when the note is made).
 * - **The recipient** is the practice's first live client, as the app proposes one when a document is drawn.
 * - **States an update takes**: a draft issued (the day is the file's), an issued note cancelled (not while it holds a collection).
 *   Any other change of state is the app's own act (reopen, issue with lines) and is refused here.
 * - **Only a note of the file's own kind is stated or amounted here** (`ownsAmounts`): no lines of its own, no entries, no advance, no
 *   proforma it follows or is followed by, nothing deducted. A document made in the app is issued, cancelled and amounted there, where
 *   its entries, its lines and its advances say what it is worth: an issue here would write its amount without them, and a cancellation
 *   would leave an advance it deducted from marked settled. A cancelled note is changed by nothing (the app forbids it); an issued
 *   invoice keeps its number, its amount and its reason; an issued or cancelled note has an amount and a day.
 */

export type FeeNoteState = 'draft' | 'issued' | 'cancelled';

export type FeeNoteFields = {
  proceeding: string | null;
  reason: string | null;
  amountCents: number | null;
  invoiceNumber: string | null;
  dueOn: string | null;
  responsibleMemberId: string | null;
  notes: string | null;
};

const NOT_THE_FILES = "Il documento ha voci, righe o acconti fatti nell'app: lo stato e gli importi di questo documento si cambiano nell'app.";
const INCOMPLETE = 'Una parcella emessa o annullata ha un importo e una data.';

/** Whether a fee note is the file's own kind of record: an amount the lawyer wrote, nothing the app computes on it. */
export async function ownsAmounts(tx: WorkTx, row: Pick<WorkFeeDocument, 'id' | 'linesJson' | 'deductionsJson' | 'advance' | 'proformaId'>): Promise<boolean> {
  if (row.linesJson !== null || row.deductionsJson !== null || row.advance || row.proformaId !== null) return false;
  if (await tx.workEntry.findFirst({ where: { feeDocumentId: row.id }, select: { id: true } })) return false;
  if (await tx.workFeeDocument.findFirst({ where: { proformaId: row.id }, select: { id: true } })) return false;
  return true;
}

/** The practice's first live client, by the parties' order: whom a document is addressed to by default. */
async function firstClient(tx: WorkTx, practiceId: string): Promise<string | null> {
  const rows = await tx.workParty.findMany({ where: { practiceId, role: 'client', deletedAt: null }, select: { subjectId: true, position: true, createdAt: true, id: true } });
  rows.sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  return rows[0]?.subjectId ?? null;
}

async function proceedingIdOf(tx: WorkTx, practiceId: string, code: string | null): Promise<string | null> {
  if (code === null) return null;
  const row = await tx.workProceeding.findFirst({ where: { code, practiceId, deletedAt: null }, select: { id: true } });
  if (!row) throw new AppError(400, 'Il procedimento indicato non è di questa pratica.');
  return row.id;
}

/** Makes the fee note, in the state the file gives it; answers the row. */
export async function createFeeNoteIn(
  tx: WorkTx,
  registerId: string,
  input: { practice: string; number: string; state: FeeNoteState; issuedOn: string | null; fields: FeeNoteFields },
): Promise<WorkFeeDocument> {
  const practice = await livePractice(tx, registerId, input.practice);
  const { fields } = input;
  if (input.state !== 'draft' && (fields.amountCents === null || fields.amountCents <= 0 || input.issuedOn === null)) throw new AppError(409, INCOMPLETE, 'fee_document_incomplete');
  if (await tx.workFeeDocument.findFirst({ where: { registerId, number: input.number }, select: { id: true } })) throw new AppError(409, 'Il numero del documento è già usato.', 'fee_document_number_taken');
  await assertAssignable(tx, fields.responsibleMemberId, null);
  const last = await tx.workFeeDocument.aggregate({ where: { practiceId: practice.id }, _max: { seq: true } });
  const seq = (last._max.seq ?? 0) + 1;
  const data = {
    kind: fields.invoiceNumber === null ? 'proforma' : 'invoice',
    status: input.state,
    issuedOn: input.state === 'draft' ? null : input.issuedOn,
    recipientSubjectId: await firstClient(tx, practice.id),
    reason: fields.reason,
    amountCents: fields.amountCents,
    invoiceNumber: fields.invoiceNumber,
    invoicedOn: fields.invoiceNumber === null ? null : input.issuedOn,
    notes: fields.notes,
    proceedingId: await proceedingIdOf(tx, practice.id, fields.proceeding),
    dueOn: fields.dueOn,
    responsibleMemberId: fields.responsibleMemberId,
  };
  const row = await tx.workFeeDocument.create({ data: { ...data, registerId, practiceId: practice.id, seq, number: input.number } });
  await logChanges(tx, registerId, 'feeDocument', practice.code, null, { ...data, number: input.number, proforma: null });
  return row;
}

/** Changes a fee note the import already knows: its fields, and its state when the file moves it one of the two ways it may. */
export async function updateFeeNoteIn(
  tx: WorkTx,
  registerId: string,
  id: string,
  change: { state?: FeeNoteState; issuedOn?: string | null; fields: Partial<FeeNoteFields> },
): Promise<WorkFeeDocument> {
  const row = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Documento non trovato.');
  const { proceeding, ...rest } = change.fields;
  const patch: Record<string, unknown> = { ...rest };
  if (proceeding !== undefined) patch.proceedingId = await proceedingIdOf(tx, row.practiceId, proceeding);
  await assertAssignable(tx, rest.responsibleMemberId, row.responsibleMemberId);
  if (change.state !== undefined && change.state !== row.status) {
    if (row.status === 'draft' && change.state === 'issued') {
      patch.status = 'issued';
      patch.issuedOn = change.issuedOn ?? null;
      const amount = 'amountCents' in rest ? rest.amountCents : row.amountCents;
      if (patch.issuedOn === null || amount === null || amount === undefined || amount <= 0) throw new AppError(409, INCOMPLETE, 'fee_document_incomplete');
    } else if (row.status === 'issued' && change.state === 'cancelled') {
      if (await tx.workCollection.count({ where: { feeDocumentId: row.id, deletedAt: null } })) throw new AppError(409, 'Sul documento è registrato un incasso: toglierlo prima di annullare il documento.', 'fee_document_collected');
      if (await tx.workFeeDocument.findFirst({ where: { proformaId: row.id, deletedAt: null, status: { not: 'cancelled' } }, select: { id: true } })) throw new AppError(409, 'Questo proforma ha la sua parcella.', 'proforma_invoiced');
      patch.status = 'cancelled';
    } else {
      throw new AppError(409, "Lo stato del documento si cambia nell'app.", 'fee_document_state');
    }
  }
  // A number written makes the note an invoice, dated as the file dates it (as a note made with a number is).
  if (typeof rest.invoiceNumber === 'string') {
    if (row.kind !== 'invoice') patch.kind = 'invoice';
    if (row.invoicedOn === null) patch.invoicedOn = change.issuedOn ?? row.issuedOn ?? null;
  }
  const diff = changedFields(row, patch);
  if (Object.keys(diff).length === 0) return row;
  if (row.status === 'cancelled') throw new AppError(409, 'Il documento è annullato: riaprirlo prima di cambiarlo.', 'fee_document_cancelled');
  if (!(await ownsAmounts(tx, row))) throw new AppError(409, NOT_THE_FILES, 'fee_document_state');
  if (row.status === 'issued' && ('amountCents' in diff || 'reason' in diff)) throw new AppError(409, 'Il documento è emesso: riaprirlo prima di cambiarlo.', 'fee_document_issued');
  if (row.status === 'issued' && row.kind === 'invoice' && 'invoiceNumber' in diff && diff.invoiceNumber === null) throw new AppError(409, 'Una parcella emessa ha il suo numero e la sua data.', 'fee_document_incomplete');
  assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
  const code = (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code;
  await logChanges(tx, registerId, 'feeDocument', code, row, diff);
  return tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } });
}
