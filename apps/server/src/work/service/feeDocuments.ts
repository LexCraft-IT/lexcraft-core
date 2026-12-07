import { z } from 'zod';
import type { Prisma, WorkEntry, WorkFeeDocument } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { FeeDocument, FeeDocumentDetail, FeeDocumentKind, FeeDocumentMissing, FeeDocumentRef, FeeDocumentState, FeeDocumentsPage } from '../contract';
import { appliedRate, timeValue } from '../money';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { serializeCollection } from './collections';
import { entriesOf, serializeEntries } from './entries';
import { livePractice } from './read';

/**
 * Fee documents (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §4, §8): a request for money, as a
 * record. A proforma or an invoice, with its recipient, its reason, one amount, the day it was issued and the entries
 * it covers. Records only (G-687): no tax, no page, no fiscal number (an invoice's is typed by the lawyer), no payment
 * deadline. Local only, as all of Work.
 *
 * - **A draft follows its entries**: its amount is their sum until the lawyer writes his own. **Issued**, the amount is
 *   written on it and the rate that applied on each of its time entries: neither moves again. Reopened, it is a draft
 *   with what it was issued with.
 * - **A proforma and its invoice are two records of one request** (G-689). An invoice made from a proforma starts as
 *   its copy and has no entries of its own; once it is issued the proforma is `invoiced` and counts no more; what was
 *   collected on the proforma is collected on the invoice.
 * - What was collected is never stored on a document: it is read from the collections (`collections.ts`).
 * - The number is the practice's code and a counter never given twice, the trash included: a label, not a fiscal number.
 * - A reason and a note are free text and may name anybody: no message here repeats one. The change log names a
 *   document by its practice's code.
 * - No query takes a list of ids that grows with the register without going through `chunks`.
 */

const iso = (date: Date): string => date.toISOString();

const kind = v.closed(v.FEE_DOCUMENT_KINDS, 'Tipo di documento non previsto.');
const fields = {
  entryIds: z.array(v.uuid).max(5000, { message: 'Troppe voci.' }),
  recipientSubjectId: v.uuid.nullable(),
  reason: v.optionalText(300),
  amountCents: v.money.nullable(),
  invoiceNumber: v.optionalText(50),
  invoicedOn: v.day.nullable(),
  notes: v.optionalText(2000),
};
export const createFeeDocumentSchema = z
  .object({ practice: v.practiceCode, kind, proformaId: v.uuid, take: z.boolean(), ...fields })
  .partial()
  .required({ practice: true, kind: true })
  .strict();
export const updateFeeDocumentSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const issueFeeDocumentSchema = z.object({ version: v.version, issuedOn: v.day }).strict();
export const feeDocumentVersionSchema = z.object({ version: v.version }).strict();
export const feeDocumentQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  kind: kind.optional(),
  state: v.closed(v.FEE_DOCUMENT_STATES, 'Stato non previsto.').optional(),
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  cursor: v.uuid.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

/** The documents' page. */
const PAGE = 50;

// --- What a document is, read from the rows around it ------------------------------------------------------------

type Collected = { cents: number; on: string | null };

/** Where a document stands (spec §4.2): what was collected is read, never stored. */
export function stateOf(document: Pick<WorkFeeDocument, 'status' | 'kind' | 'amountCents'>, collected: number, invoiceIssued: boolean): FeeDocumentState {
  if (document.status !== 'issued') return 'draft';
  if (document.kind === 'proforma' && invoiceIssued) return 'invoiced';
  if (collected <= 0) return 'issued';
  return collected >= (document.amountCents ?? 0) ? 'collected' : 'part_collected';
}

/** What an entry is worth with the rates around it: time by the rate that applies, an expense by its amount. */
function worth(entry: WorkEntry, practiceRate: number | null, memberRates: ReadonlyMap<string, number | null>): number {
  if (entry.kind !== 'time') return entry.amountCents ?? 0;
  const rate = appliedRate(entry, practiceRate, entry.memberId === null ? null : (memberRates.get(entry.memberId) ?? null));
  return rate === null ? 0 : timeValue(entry.minutes ?? 0, rate);
}

type Described = { document: FeeDocument; entries: WorkEntry[] };

/**
 * These documents as they are answered, with the entries each covers. A proforma and its invoice are read together:
 * an invoice that follows a proforma covers the proforma's entries and counts what was collected on it.
 */
async function describe(tx: WorkTx, rows: readonly WorkFeeDocument[]): Promise<Map<string, Described>> {
  const out = new Map<string, Described>();
  if (rows.length === 0) return out;
  // The other half of each pair: the proforma of an invoice, the live invoice of a proforma.
  const all = new Map(rows.map((row) => [row.id, row]));
  const proformaIds = [...new Set(rows.flatMap((row) => (row.proformaId === null || all.has(row.proformaId) ? [] : [row.proformaId])))];
  for (const part of chunks(proformaIds)) for (const row of await tx.workFeeDocument.findMany({ where: { id: { in: part } } })) all.set(row.id, row);
  const invoiceOf = new Map<string, WorkFeeDocument>();
  for (const part of chunks([...all.keys()])) {
    for (const row of await tx.workFeeDocument.findMany({ where: { proformaId: { in: part }, deletedAt: null } })) {
      invoiceOf.set(row.proformaId as string, row);
      if (!all.has(row.id)) all.set(row.id, row);
    }
  }
  const ids = [...all.keys()];
  // What was collected on each, and the day of its latest collection.
  const collected = new Map<string, Collected>();
  for (const part of chunks(ids)) {
    for (const row of await tx.workCollection.groupBy({ by: ['feeDocumentId'], where: { feeDocumentId: { in: part }, deletedAt: null }, _sum: { amountCents: true }, _max: { date: true } })) {
      collected.set(row.feeDocumentId as string, { cents: row._sum.amountCents ?? 0, on: row._max.date ?? null });
    }
  }
  /** On the document itself and, for an invoice, on its proforma. */
  const collectedOn = (row: WorkFeeDocument): Collected => {
    const own = collected.get(row.id) ?? { cents: 0, on: null };
    const before = row.proformaId === null ? { cents: 0, on: null } : (collected.get(row.proformaId) ?? { cents: 0, on: null });
    return { cents: own.cents + before.cents, on: [own.on, before.on].filter((day): day is string => day !== null).sort().pop() ?? null };
  };
  const state = (row: WorkFeeDocument): FeeDocumentState => stateOf(row, collectedOn(row).cents, invoiceOf.get(row.id)?.status === 'issued');
  const refOf = (row: WorkFeeDocument | undefined): FeeDocumentRef | null => (row ? { id: row.id, number: row.number, kind: row.kind as FeeDocumentKind, state: state(row) } : null);

  // The entries each covers: its own, or its proforma's.
  const sourceOf = (row: WorkFeeDocument): string => row.proformaId ?? row.id;
  const entries = new Map<string, WorkEntry[]>();
  for (const part of chunks([...new Set(rows.map(sourceOf))])) {
    for (const entry of await entriesOf(tx, part)) {
      const list = entries.get(entry.feeDocumentId as string) ?? [];
      list.push(entry);
      entries.set(entry.feeDocumentId as string, list);
    }
  }
  const practices = new Map<string, { code: string; hourlyRateCents: number | null }>();
  for (const part of chunks([...new Set(rows.map((row) => row.practiceId))])) {
    for (const practice of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true, hourlyRateCents: true } })) practices.set(practice.id, practice);
  }
  const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
  const recipients = new Map<string, { id: string; name: string; deletedAt: Date | null }>();
  for (const part of chunks([...new Set(rows.flatMap((row) => (row.recipientSubjectId === null ? [] : [row.recipientSubjectId])))])) {
    for (const subject of await tx.workSubject.findMany({ where: { id: { in: part } }, select: { id: true, name: true, deletedAt: true } })) recipients.set(subject.id, subject);
  }

  for (const row of rows) {
    const practice = practices.get(row.practiceId);
    const covered = entries.get(sourceOf(row)) ?? [];
    const entriesCents = covered.reduce((sum, entry) => sum + worth(entry, practice?.hourlyRateCents ?? null, rates), 0);
    const issued = row.status === 'issued';
    const amount = issued ? (row.amountCents ?? 0) : (row.amountCents ?? entriesCents);
    const got = collectedOn(row);
    const where = state(row);
    const recipient = row.recipientSubjectId === null ? undefined : recipients.get(row.recipientSubjectId);
    const missing: FeeDocumentMissing[] = [];
    if (!issued) {
      if (!recipient || recipient.deletedAt !== null) missing.push('recipient');
      if (row.reason === null) missing.push('reason');
      if (amount <= 0) missing.push('amount');
      if (row.kind === 'invoice' && (row.invoiceNumber === null || row.invoicedOn === null)) missing.push('invoiceNumber');
    }
    out.set(row.id, {
      entries: covered,
      document: {
        id: row.id,
        version: row.version,
        kind: row.kind as FeeDocumentKind,
        status: issued ? 'issued' : 'draft',
        state: where,
        number: row.number,
        practice: { code: practice?.code ?? '' },
        proforma: row.proformaId === null ? null : refOf(all.get(row.proformaId)),
        invoice: refOf(invoiceOf.get(row.id)),
        invoiceNumber: row.invoiceNumber,
        invoicedOn: row.invoicedOn,
        recipient: recipient ? { id: recipient.id, name: recipient.name } : null,
        reason: row.reason,
        amountCents: amount,
        amountSet: issued || row.amountCents !== null,
        entriesCents,
        entriesMinutes: covered.reduce((sum, entry) => sum + (entry.kind === 'time' ? (entry.minutes ?? 0) : 0), 0),
        entriesCount: covered.length,
        issuedOn: row.issuedOn,
        collectedCents: got.cents,
        collectedOn: got.on,
        outstandingCents: where === 'draft' || where === 'invoiced' ? 0 : Math.max(0, amount - got.cents),
        missing,
        notes: row.notes,
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
      },
    });
  }
  return out;
}

/** The documents of these ids as other rows name them (an entry, a collection), by id; one in the trash is left out. */
export async function feeDocumentRefs(tx: WorkTx, ids: readonly string[]): Promise<Map<string, FeeDocumentRef>> {
  const rows = [];
  for (const part of chunks([...new Set(ids)])) rows.push(...(await tx.workFeeDocument.findMany({ where: { id: { in: part }, deletedAt: null } })));
  const described = await describe(tx, rows);
  return new Map(rows.map((row) => {
    const { id, number, kind: documentKind, state } = (described.get(row.id) as Described).document;
    return [row.id, { id, number, kind: documentKind, state }];
  }));
}

/** A document with its entries and its collections, an invoice's read through its proforma. */
async function detail(tx: WorkTx, row: WorkFeeDocument): Promise<FeeDocumentDetail> {
  const { document, entries } = (await describe(tx, [row])).get(row.id) as Described;
  const collections = await tx.workCollection.findMany({ where: { feeDocumentId: { in: row.proformaId === null ? [row.id] : [row.id, row.proformaId] }, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });
  // The entries and the collections of the card are on this document or on its proforma: both are known already.
  const refs = new Map<string, FeeDocumentRef>([[document.id, { id: document.id, number: document.number, kind: document.kind, state: document.state }]]);
  if (document.proforma) refs.set(document.proforma.id, document.proforma);
  return { ...document, entries: await serializeEntries(tx, entries, refs), collections: collections.map((collection) => serializeCollection(collection, document.practice.code, refs)) };
}

/** The live document of an id, in a live practice of the register (404 otherwise). */
export async function liveFeeDocument(tx: WorkTx, registerId: string, id: string): Promise<WorkFeeDocument> {
  const row = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Documento non trovato.');
  return row;
}

const practiceCodeOf = async (tx: WorkTx, practiceId: string): Promise<string> => (await tx.workPractice.findUniqueOrThrow({ where: { id: practiceId }, select: { code: true } })).code;

// --- The list and the card ---------------------------------------------------------------------------------------

/**
 * A page of documents: the drafts first, then the newest issued. `scope=mine` is the practices the session's member
 * is responsible or collaborator of. `state` is read, not stored: it filters the page's own rows, so a page may hold
 * fewer than 50 while more follow.
 */
export function listFeeDocuments(userId: string, query: z.infer<typeof feeDocumentQuerySchema>): Promise<FeeDocumentsPage> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const mine = query.scope === 'mine';
    const practice: Prisma.WorkPracticeWhereInput = {
      deletedAt: null,
      ...(query.practice ? { code: query.practice } : {}),
      ...(mine ? (selfMemberId === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: selfMemberId }, { collaboratorMemberId: selfMemberId }] }) : {}),
    };
    const where: Prisma.WorkFeeDocumentWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null, practice };
    if (query.kind) where.kind = query.kind;
    if (query.state === 'draft') where.status = 'draft';
    else if (query.state) where.status = 'issued';
    if (query.cursor) {
      // The cursor is a row of this register: another account's id is no page of this list.
      const last = await tx.workFeeDocument.findFirst({ where: { id: query.cursor, registerId }, select: { id: true, status: true, createdAt: true } });
      if (!last) throw new AppError(400, "Pagina non trovata: ricaricare l'elenco.");
      // «draft» sorts before «issued»; then the newest first.
      where.AND = [{ OR: [{ status: { gt: last.status } }, { status: last.status, createdAt: { lt: last.createdAt } }, { status: last.status, createdAt: last.createdAt, id: { lt: last.id } }] }];
    }
    const rows = await tx.workFeeDocument.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const described = await describe(tx, page);
    const documents = page.map((row) => (described.get(row.id) as Described).document).filter((document) => query.state === undefined || document.state === query.state);
    return { documents, nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

export function getFeeDocument(userId: string, id: string): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => detail(tx, await liveFeeDocument(tx, registerId, id)));
}

// --- Writes ------------------------------------------------------------------------------------------------------

/** A recipient a write gives a document: a live subject of the address book. */
async function assertRecipient(tx: WorkTx, id: string | null | undefined, current: string | null): Promise<void> {
  if (id === undefined || id === null || id === current) return;
  if (!(await tx.workSubject.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))) throw new AppError(400, 'Il soggetto indicato non esiste.');
}

/** The entries of a practice that are to bill: to be charged, live, on no live document. */
function toBillWhere(practiceId: string): Prisma.WorkEntryWhereInput {
  return { practiceId, deletedAt: null, billable: true, OR: [{ feeDocumentId: null }, { feeDocument: { deletedAt: { not: null } } }] };
}

/**
 * Puts these entries on a draft, and no other: each is live, of the document's practice, to be charged, and on no other
 * live document. The ones the draft had and the set leaves out are to bill again.
 */
async function setEntries(tx: WorkTx, document: WorkFeeDocument, entryIds: readonly string[]): Promise<void> {
  const wanted = [...new Set(entryIds)];
  const found = [];
  for (const part of chunks(wanted)) found.push(...(await tx.workEntry.findMany({ where: { id: { in: part }, practiceId: document.practiceId, deletedAt: null, billable: true }, select: { id: true, feeDocumentId: true } })));
  if (found.length !== wanted.length) throw new AppError(400, 'Una voce indicata non è di questa pratica, o non è da addebitare.');
  const elsewhere = found.flatMap((entry) => (entry.feeDocumentId !== null && entry.feeDocumentId !== document.id ? [entry.feeDocumentId] : []));
  for (const part of chunks([...new Set(elsewhere)])) {
    if ((await tx.workFeeDocument.findMany({ where: { id: { in: part }, deletedAt: null }, select: { id: true } })).length > 0) throw new AppError(400, 'Una voce indicata è già in un altro documento.');
  }
  const keep = new Set(wanted);
  const had = (await tx.workEntry.findMany({ where: { feeDocumentId: document.id }, select: { id: true } })).map((entry) => entry.id);
  for (const part of chunks(had.filter((id) => !keep.has(id)))) await tx.workEntry.updateMany({ where: { id: { in: part } }, data: { feeDocumentId: null, version: { increment: 1 } } });
  const hadSet = new Set(had);
  for (const part of chunks(wanted.filter((id) => !hadSet.has(id)))) await tx.workEntry.updateMany({ where: { id: { in: part } }, data: { feeDocumentId: document.id, version: { increment: 1 } } });
}

/** A proforma an invoice is made from: live, of the practice, issued, and with no other live invoice following it. */
async function proformaFor(tx: WorkTx, practiceId: string, id: string, exceptInvoiceId?: string): Promise<WorkFeeDocument> {
  const proforma = await tx.workFeeDocument.findFirst({ where: { id, practiceId, kind: 'proforma', deletedAt: null } });
  if (!proforma) throw new AppError(400, 'Il proforma indicato non è di questa pratica.');
  if (proforma.status !== 'issued') throw new AppError(409, 'Il proforma è ancora una bozza: emetterlo prima di registrarne la parcella.', 'fee_document_draft');
  const other = await tx.workFeeDocument.findFirst({ where: { proformaId: proforma.id, deletedAt: null, ...(exceptInvoiceId ? { id: { not: exceptInvoiceId } } : {}) }, select: { id: true } });
  if (other) throw new AppError(409, 'Questo proforma ha già la sua parcella.', 'proforma_invoiced');
  return proforma;
}

export function createFeeDocument(userId: string, input: z.infer<typeof createFeeDocumentSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, input.practice);
    if (input.take && input.entryIds !== undefined) throw new AppError(400, 'Le voci si indicano una per una, oppure si prendono tutte quelle da fatturare.');
    let proforma: WorkFeeDocument | null = null;
    if (input.proformaId !== undefined) {
      if (input.kind !== 'invoice') throw new AppError(400, 'Solo una parcella segue un proforma.');
      if (input.take || input.entryIds !== undefined) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
      proforma = await proformaFor(tx, practice.id, input.proformaId);
    }
    // An invoice from a proforma starts as its copy: each field is the lawyer's to change.
    const data = {
      kind: input.kind,
      proformaId: proforma?.id ?? null,
      recipientSubjectId: input.recipientSubjectId !== undefined ? input.recipientSubjectId : (proforma?.recipientSubjectId ?? null),
      reason: input.reason !== undefined ? input.reason : (proforma?.reason ?? null),
      amountCents: input.amountCents !== undefined ? input.amountCents : (proforma?.amountCents ?? null),
      invoiceNumber: input.invoiceNumber ?? null,
      invoicedOn: input.invoicedOn ?? null,
      notes: input.notes ?? null,
    };
    await assertRecipient(tx, data.recipientSubjectId, proforma?.recipientSubjectId ?? null);
    // The number: the practice's code and its counter, which counts every document ever made for it, the trash included.
    const last = await tx.workFeeDocument.aggregate({ where: { practiceId: practice.id }, _max: { seq: true } });
    const seq = (last._max.seq ?? 0) + 1;
    const number = `${practice.code}/${String(seq).padStart(2, '0')}`;
    const row = await tx.workFeeDocument.create({ data: { ...data, registerId, practiceId: practice.id, seq, number } });
    if (input.take) await tx.workEntry.updateMany({ where: toBillWhere(practice.id), data: { feeDocumentId: row.id, version: { increment: 1 } } });
    else if (input.entryIds !== undefined) await setEntries(tx, row, input.entryIds);
    await logChanges(tx, registerId, 'feeDocument', practice.code, null, { ...data, number, proforma: proforma?.number ?? null, proformaId: undefined });
    return detail(tx, row);
  });
}

const ISSUED = 'Il documento è emesso: riaprirlo prima di cambiarlo.';
const INCOMPLETE = 'Al documento manca qualcosa per essere emesso.';

/** What an issued document still takes: its notes and, for an invoice, the number and the date its program gave it. */
const AFTER_ISSUE = ['notes', 'invoiceNumber', 'invoicedOn'] as const;

export function updateFeeDocument(userId: string, id: string, input: z.infer<typeof updateFeeDocumentSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    const { version: _version, entryIds, ...patch } = input;
    const diff = changedFields(row, patch);
    const issued = row.status === 'issued';
    if (issued && (entryIds !== undefined || Object.keys(diff).some((field) => !(AFTER_ISSUE as readonly string[]).includes(field)))) throw new AppError(409, ISSUED, 'fee_document_issued');
    if (issued && row.kind === 'invoice' && (('invoiceNumber' in diff && diff.invoiceNumber === null) || ('invoicedOn' in diff && diff.invoicedOn === null))) {
      throw new AppError(409, 'Una parcella emessa ha il suo numero e la sua data.', 'fee_document_incomplete');
    }
    if (entryIds !== undefined && row.proformaId !== null) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
    await assertRecipient(tx, patch.recipientSubjectId, row.recipientSubjectId);
    if (entryIds !== undefined) await setEntries(tx, row, entryIds);
    if (Object.keys(diff).length > 0 || entryIds !== undefined) {
      // The set of its entries is another version of it too: a page that read the old one is told.
      assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, diff);
    }
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/** «Prepara il proforma dai tempi», on a draft that is there: every entry of its practice that is to bill joins it. */
export function takeEntries(userId: string, id: string, input: z.infer<typeof feeDocumentVersionSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'issued') throw new AppError(409, ISSUED, 'fee_document_issued');
    if (row.proformaId !== null) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
    const { count } = await tx.workEntry.updateMany({ where: toBillWhere(row.practiceId), data: { feeDocumentId: row.id, version: { increment: 1 } } });
    if (count > 0) assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { version: { increment: 1 } } })).count);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * Issues a draft: the amount is written on it, and on each of its time entries the rate that applied (zero when there
 * was none), so that neither moves again. With something missing nothing is written, and the answer says what.
 */
export function issueFeeDocument(userId: string, id: string, input: z.infer<typeof issueFeeDocumentSchema>): Promise<FeeDocumentDetail | { missing: FeeDocumentMissing[] }> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'issued') throw new AppError(409, ISSUED, 'fee_document_issued');
    if (row.proformaId !== null) await proformaFor(tx, row.practiceId, row.proformaId, row.id);
    const { document, entries } = (await describe(tx, [row])).get(row.id) as Described;
    if (document.missing.length > 0) return { missing: document.missing };
    if (row.proformaId === null) {
      // The rate that applied to each time entry that had none of its own, written once, member by member.
      const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { hourlyRateCents: true } });
      const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
      const members = new Set(entries.filter((entry) => entry.kind === 'time' && entry.rateCents === null).map((entry) => entry.memberId));
      for (const memberId of members) {
        const rate = appliedRate({ rateCents: null }, practice.hourlyRateCents, memberId === null ? null : (rates.get(memberId) ?? null)) ?? 0;
        await tx.workEntry.updateMany({ where: { feeDocumentId: row.id, deletedAt: null, kind: 'time', rateCents: null, memberId }, data: { rateCents: rate, version: { increment: 1 } } });
      }
    }
    const data = { status: 'issued', issuedOn: input.issuedOn, amountCents: document.amountCents };
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', document.practice.code, row, data);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

export const FEE_DOCUMENT_INCOMPLETE = { detail: INCOMPLETE, error: 'fee_document_incomplete' } as const;

/** An issued document is a draft again, with the amount and the rates it was issued with, for the lawyer to correct. */
export function reopenFeeDocument(userId: string, id: string, input: z.infer<typeof feeDocumentVersionSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status !== 'issued') return detail(tx, row);
    // The pair first: a proforma is not reopened from under its invoice, whatever was collected on it.
    if (await tx.workFeeDocument.findFirst({ where: { proformaId: row.id, deletedAt: null }, select: { id: true } })) {
      throw new AppError(409, 'Questo proforma ha la sua parcella: eliminare prima la parcella.', 'proforma_invoiced');
    }
    if ((await tx.workCollection.count({ where: { feeDocumentId: row.id, deletedAt: null } })) > 0) {
      throw new AppError(409, 'Sul documento è registrato un incasso: toglierlo prima di riaprire il documento.', 'fee_document_collected');
    }
    const data = { status: 'draft', issuedOn: null };
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, data);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/** A draft goes to the trash. Its entries are to bill again while it is there (a document in the trash holds nothing). */
export function trashFeeDocument(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, version);
    if (row.status === 'issued') throw new AppError(409, 'Il documento è emesso: riaprirlo prima di eliminarlo.', 'fee_document_issued');
    const deletedAt = new Date();
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/** A draft comes back with the entries no other document took meanwhile; an invoice only if its proforma has no other. */
export function restoreFeeDocument(userId: string, id: string, version: number): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, 'Documento non trovato.');
    assertVersion(row.version, version);
    if (row.proformaId !== null) await proformaFor(tx, row.practiceId, row.proformaId, row.id);
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, { deletedAt: null });
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}
