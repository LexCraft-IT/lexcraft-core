import { z } from 'zod';
import type { Prisma, WorkCollection, WorkFeeDocument } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import type { Collection, CollectionsPage, FeeDocumentRef } from '../contract';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { feeDocumentRefs } from './feeDocuments';
import { livePractice } from './read';

/**
 * Collections (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §5, §8): «incassi». Money that came in,
 * as a record (G-688): a date and an amount, on an issued document or as an advance on the practice. No money moves
 * through LexCraft (G-636). Local only.
 *
 * - A collection on a document is of the document's practice, and the document is issued (409 `fee_document_draft`).
 * - An advance can be given a document later, and taken off one.
 * - More may be collected than was asked: it is a record, and nothing is refused.
 * - What a proforma collected counts for the invoice that follows it: that is read by the documents
 *   (`feeDocuments.ts`), nothing is written here for it.
 * - A note is free text and may name anybody: no message here repeats one.
 */

const iso = (date: Date): string => date.toISOString();

const fields = {
  feeDocumentId: v.uuid.nullable(),
  practice: v.practiceCode,
  date: v.day,
  amountCents: v.money.min(1, { message: "L'importo deve essere maggiore di zero." }),
  note: v.optionalText(300),
};
export const createCollectionSchema = z.object(fields).partial({ feeDocumentId: true, practice: true, note: true }).strict();
export const updateCollectionSchema = z.object({ feeDocumentId: fields.feeDocumentId, date: fields.date, amountCents: fields.amountCents, note: fields.note, version: v.version }).partial().required({ version: true }).strict();
export const collectionQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  from: v.day.optional(),
  to: v.day.optional(),
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  cursor: v.uuid.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

/** The collections' page. */
const PAGE = 100;

export function serializeCollection(row: WorkCollection, practiceCode: string, documents: ReadonlyMap<string, FeeDocumentRef>): Collection {
  return {
    id: row.id,
    version: row.version,
    practice: { code: practiceCode },
    // A document in the trash is not named: the collection reads as an advance until it comes back.
    feeDocument: row.feeDocumentId === null ? null : (documents.get(row.feeDocumentId) ?? null),
    date: row.date,
    amountCents: row.amountCents,
    note: row.note,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function answer(tx: WorkTx, row: WorkCollection): Promise<Collection> {
  const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } });
  return serializeCollection(row, practice.code, await feeDocumentRefs(tx, row.feeDocumentId === null ? [] : [row.feeDocumentId]));
}

/** The live collection of an id, in a live practice of the register (404 otherwise). */
async function liveCollection(tx: WorkTx, registerId: string, id: string): Promise<WorkCollection> {
  const row = await tx.workCollection.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Incasso non trovato.');
  return row;
}

/** A document a collection is written on: live, of the register, and issued. With `practiceId`, of that practice. */
async function documentFor(tx: WorkTx, registerId: string, id: string, practiceId?: string): Promise<WorkFeeDocument> {
  const document = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null }, ...(practiceId ? { practiceId } : {}) } });
  if (!document) throw new AppError(400, practiceId ? 'Il documento indicato non è di questa pratica.' : 'Il documento indicato non esiste.');
  if (document.status !== 'issued') throw new AppError(409, 'Il documento è ancora una bozza: emetterlo prima di registrare un incasso.', 'fee_document_draft');
  return document;
}

/**
 * A page of collections, the newest day first, with the sum of all the ones the filter finds (not of the page alone).
 * `scope=mine` is the practices the session's member is responsible or collaborator of.
 */
export function listCollections(userId: string, query: z.infer<typeof collectionQuerySchema>): Promise<CollectionsPage> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const mine = query.scope === 'mine';
    const practice: Prisma.WorkPracticeWhereInput = {
      deletedAt: null,
      ...(query.practice ? { code: query.practice } : {}),
      ...(mine ? (selfMemberId === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: selfMemberId }, { collaboratorMemberId: selfMemberId }] }) : {}),
    };
    const where: Prisma.WorkCollectionWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null, practice };
    if (query.from || query.to) where.date = { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) };
    const total = await tx.workCollection.aggregate({ where, _sum: { amountCents: true } });
    const paged: Prisma.WorkCollectionWhereInput = { ...where };
    if (query.cursor) {
      const last = await tx.workCollection.findFirst({ where: { id: query.cursor, registerId }, select: { id: true, date: true, createdAt: true } });
      if (!last) throw new AppError(400, "Pagina non trovata: ricaricare l'elenco.");
      paged.AND = [{ OR: [{ date: { lt: last.date } }, { date: last.date, createdAt: { lt: last.createdAt } }, { date: last.date, createdAt: last.createdAt, id: { lt: last.id } }] }];
    }
    const rows = await tx.workCollection.findMany({ where: paged, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const codes = new Map((await tx.workPractice.findMany({ where: { id: { in: [...new Set(page.map((row) => row.practiceId))] } }, select: { id: true, code: true } })).map((row) => [row.id, row.code]));
    const documents = await feeDocumentRefs(tx, page.flatMap((row) => (row.feeDocumentId === null ? [] : [row.feeDocumentId])));
    return { collections: page.map((row) => serializeCollection(row, codes.get(row.practiceId) ?? '', documents)), totalCents: total._sum.amountCents ?? 0, nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

export function createCollection(userId: string, input: z.infer<typeof createCollectionSchema>): Promise<Collection> {
  return inWork(userId, async (tx, registerId) => answer(tx, await createCollectionIn(tx, registerId, input)));
}

/** A collection made inside the caller's transaction (the import makes them too): the row. */
export async function createCollectionIn(tx: WorkTx, registerId: string, input: z.infer<typeof createCollectionSchema>): Promise<WorkCollection> {
  {
    const onDocument = input.feeDocumentId !== undefined && input.feeDocumentId !== null;
    if (onDocument === (input.practice !== undefined)) throw new AppError(400, "Un incasso è di un documento, oppure è un acconto di una pratica: indicare l'uno o l'altra.");
    const document = onDocument ? await documentFor(tx, registerId, input.feeDocumentId as string) : null;
    const practice = document ? await tx.workPractice.findUniqueOrThrow({ where: { id: document.practiceId }, select: { id: true, code: true } }) : await livePractice(tx, registerId, input.practice as string);
    const data = { date: input.date, amountCents: input.amountCents, note: input.note ?? null };
    const row = await tx.workCollection.create({ data: { ...data, registerId, practiceId: practice.id, feeDocumentId: document?.id ?? null } });
    await logChanges(tx, registerId, 'collection', practice.code, null, { ...data, feeDocument: document?.number ?? null });
    return row;
  }
}

export function updateCollection(userId: string, id: string, input: z.infer<typeof updateCollectionSchema>): Promise<Collection> {
  return inWork(userId, async (tx, registerId) => answer(tx, await updateCollectionIn(tx, registerId, id, input)));
}

/** `updateCollection` inside the caller's transaction: the row as it is after the write. */
export async function updateCollectionIn(tx: WorkTx, registerId: string, id: string, input: z.infer<typeof updateCollectionSchema>): Promise<WorkCollection> {
  {
    const row = await liveCollection(tx, registerId, id);
    assertVersion(row.version, input.version);
    const { version: _version, ...patch } = input;
    const diff = changedFields(row, patch);
    if (Object.keys(diff).length === 0) return row;
    // An advance is given a document, or a collection taken off one: the document is of the same practice, and issued.
    const document = typeof diff.feeDocumentId === 'string' ? await documentFor(tx, registerId, diff.feeDocumentId, row.practiceId) : null;
    assertUpdated((await tx.workCollection.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } });
    // The log names the document by its number, as it does when the collection is made.
    const { feeDocumentId: _feeDocumentId, ...logged } = diff;
    const was = row.feeDocumentId === null ? null : ((await tx.workFeeDocument.findUnique({ where: { id: row.feeDocumentId }, select: { number: true } }))?.number ?? null);
    await logChanges(tx, registerId, 'collection', practice.code, { ...row, feeDocument: was }, 'feeDocumentId' in diff ? { ...logged, feeDocument: document?.number ?? null } : logged);
    return tx.workCollection.findUniqueOrThrow({ where: { id: row.id } });
  }
}

export function trashCollection(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveCollection(tx, registerId, id);
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workCollection.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'collection', (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code, row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/** A collection comes back; on a document that is no longer issued, or no longer there, it comes back as an advance. */
export function restoreCollection(userId: string, id: string, version: number): Promise<Collection> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workCollection.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, 'Incasso non trovato.');
    assertVersion(row.version, version);
    const document = row.feeDocumentId === null ? null : await tx.workFeeDocument.findUnique({ where: { id: row.feeDocumentId }, select: { number: true, deletedAt: true, status: true } });
    const advance = document !== null && (document.deletedAt !== null || document.status !== 'issued');
    const back = { deletedAt: null, ...(advance ? { feeDocumentId: null } : {}) };
    assertUpdated((await tx.workCollection.updateMany({ where: { id: row.id, version: row.version }, data: { ...back, version: { increment: 1 } } })).count);
    // The log says that it left its document, by the document's number, as a change of the collection does.
    const code = (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code;
    await logChanges(tx, registerId, 'collection', code, { ...row, feeDocument: document?.number ?? null }, { deletedAt: null, ...(advance ? { feeDocument: null } : {}) });
    return answer(tx, await tx.workCollection.findUniqueOrThrow({ where: { id: row.id } }));
  });
}
