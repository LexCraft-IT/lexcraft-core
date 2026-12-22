import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, WorkDocument, WorkDocumentVersion } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { afterArchive } from '../archive/lock';
import { chunks } from '../chunks';
import type { ActType, Document, DocumentDetail, DocumentPreview, DocumentsPage, DocumentsSummary, DocumentText, DocumentType, DocumentVersion } from '../contract';
import { daysSince, folderDepth, importFacts, recorded, versionFacts, type DocumentFacts } from '../documents/record';
import { cleanFileName, cleanFolder, DOCUMENT_TYPES, editorOf, previewOf, typeOf, type DocumentPreviewKind } from '../documents/files';
import { ACT_TYPES } from '../documents/limit';
import { readDocumentText, TEXT_PART, textPart } from '../documents/text';
import { WordPreviewError, wordPreview } from '../documents/wordPreview';
import { hasVersionFile, MissingFile, readVersionFile, removeVersionFile, workStore, writeVersionFile, type WorkStore } from '../documents/store';
import { builtinTemplate } from '../templates/builtin';
import * as v from '../validation';
import { assertUpdated, assertVersion, STALE_COPY, changedFields, inWork, logChanges, todayRome, type WorkTx } from './common';
import { placeOf } from './entries';
import { loadPeople, memberRef, type People } from './people';
import { livePractice } from './read';

/**
 * A practice's documents (B2, spec docs/superpowers/specs/2026-12-07-work-documents-design.md): what the practice
 * holds, where it is filed, what it is linked to, and its versions. Local only, as all of Work, and more than the rest:
 * these are the client's own papers.
 *
 * - **The bytes are in the encrypted store** (`../documents/store.ts`), never in the database and never in the practice
 *   folder (G-697). A file is written before its rows, inside no transaction (the one connection is not held while 100
 *   MB are encrypted); when the rows are not written, the file is removed.
 * - **A document is always answered as a download** (`router.ts`): the app's pages and this server share an origin.
 * - **A name and a folder are labels**, cleaned of separators and control characters; nothing on the disk is named
 *   after them. No message here repeats one, and the change log names a document by its practice's code and says
 *   that its name or folder changed, never what they say (`logDocument`).
 * - A document of a practice in the trash is neither listed nor read, and is there again when the practice comes back.
 * - **Each action is recorded** as a typed event (`../documents/record.ts`), however it ends, after its transaction:
 *   counts and closed names only.
 * - No query takes a list of ids that grows with the register: the list is paged, 100 at a time.
 */

export const iso = (date: Date): string => date.toISOString();

/** The largest file a document takes (G-698). */
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

export const STORE_UNAVAILABLE = "L'archivio dei documenti non è disponibile su questo computer.";
export const NOT_FOUND = 'Documento non trovato.';

/** A file's name, as a form sends it: cleaned, or refused. */
const fileName = z
  .string()
  .max(2000, { message: 'Il nome è troppo lungo.' })
  .transform((raw, ctx) => {
    // A name the lawyer writes is refused past 255 characters, never cut (a file's own name is cut at import).
    const name = cleanFileName(raw, Infinity);
    if (name === null) ctx.addIssue({ code: 'custom', message: 'Il nome del documento è vuoto.' });
    else if ([...name].length > 255) ctx.addIssue({ code: 'custom', message: 'Il nome supera 255 caratteri.' });
    return name ?? '';
  });
const folder = z
  .string()
  .max(2000, { message: 'La cartella è troppo lunga.' })
  .transform((raw, ctx) => {
    const cleaned = cleanFolder(raw);
    if (cleaned === null) ctx.addIssue({ code: 'custom', message: 'Cartella non valida: al più quattro livelli di 1-60 caratteri, 200 in tutto.' });
    return cleaned ?? '';
  });
/** A multipart field is text: an empty one is «none». */
const optionalCode = <T extends z.ZodType<string>>(code: T) => z.preprocess((value) => (value === '' ? null : value), code.nullable());

/** The fields of an import, as multipart text beside the part `file`. */
export const importDocumentSchema = z
  .object({
    practice: v.practiceCode,
    folder: folder.optional(),
    proceeding: optionalCode(v.proceedingCode).optional(),
    event: optionalCode(v.eventCode).optional(),
    name: fileName.optional(),
    date: v.day.optional(),
  })
  .strict();
export const updateDocumentSchema = z
  .object({
    name: fileName,
    folder,
    proceeding: v.proceedingCode.nullable(),
    event: v.eventCode.nullable(),
    date: v.day,
    // The kind of act, for the limit of D.M. 110/2023 (editor spec §7); null: none chosen.
    actType: v.closed(ACT_TYPES, 'Tipo di atto non previsto.').nullable(),
    version: v.version,
  })
  .partial()
  .required({ version: true })
  .strict();
export const documentQuerySchema = z
  .object({
    practice: v.practiceCode.optional(),
    proceeding: v.proceedingCode.optional(),
    event: v.eventCode.optional(),
    folder: z.string().max(2000).optional(),
    type: v.closed(DOCUMENT_TYPES, 'Tipo non previsto.').optional(),
    scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
    cursor: v.uuid.optional(),
    trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
  })
  // A folder is a practice's, so it is asked with its practice; the empty one, «Da smistare», is every practice's: the
  // app's «Documenti» lists what is still to be filed across them (rifinitura 2, G-792).
  .refine((query) => query.folder === undefined || query.folder.trim() === '' || query.practice !== undefined, { message: 'La cartella si chiede insieme alla pratica.', path: ['folder'] });
export const contentQuerySchema = z.object({ number: z.coerce.number().int().min(1, { message: 'Versione non valida.' }).max(1_000_000).optional() });

export const textQuerySchema = contentQuerySchema.extend({ part: z.coerce.number().int().min(1, { message: 'Parte non valida.' }).max(10_000).default(1) });

/** The documents' page. */
const PAGE = 100;

/** The store, or 503: the app always has one; a server without it says so instead of losing a file. */
export function requireWorkStore(): WorkStore {
  const store = workStore();
  if (!store) throw new AppError(503, STORE_UNAVAILABLE, 'document_store_unavailable');
  return store;
}

// --- How a document is answered ---------------------------------------------------------------------------------

export type Around = {
  practices: Map<string, string>;
  proceedings: Map<string, string>;
  events: Map<string, string>;
  /** Every version of the documents asked, the newest first. */
  versions: Map<string, WorkDocumentVersion[]>;
  /** Whether the current version's file is in the store, by version id. */
  present: Map<string, boolean>;
  /** The documents the rows were made from, by id: in the trash or live; one deleted for good is not there. */
  originals: Map<string, 'live' | 'trashed'>;
  people: People;
};

export async function around(tx: WorkTx, rows: readonly WorkDocument[]): Promise<Around> {
  const ids = (pick: (row: WorkDocument) => string | null): string[] => [...new Set(rows.flatMap((row) => (pick(row) === null ? [] : [pick(row) as string])))];
  const practices = new Map<string, string>();
  for (const part of chunks(ids((row) => row.practiceId))) {
    for (const row of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) practices.set(row.id, row.code);
  }
  const proceedings = new Map<string, string>();
  for (const part of chunks(ids((row) => row.proceedingId))) {
    for (const row of await tx.workProceeding.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) proceedings.set(row.id, row.code);
  }
  const events = new Map<string, string>();
  for (const part of chunks(ids((row) => row.eventId))) {
    for (const row of await tx.workEvent.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) events.set(row.id, row.code);
  }
  const versions = new Map<string, WorkDocumentVersion[]>();
  for (const part of chunks(ids((row) => row.id))) {
    for (const row of await tx.workDocumentVersion.findMany({ where: { documentId: { in: part } } })) {
      const list = versions.get(row.documentId) ?? [];
      list.push(row);
      versions.set(row.documentId, list);
    }
  }
  for (const list of versions.values()) list.sort((a, b) => b.number - a.number);
  const store = workStore();
  const present = new Map<string, boolean>();
  for (const list of versions.values()) {
    const current = list[0];
    present.set(current.id, store ? await hasVersionFile(store, current.id) : false);
  }
  const originals = new Map<string, 'live' | 'trashed'>();
  for (const part of chunks(ids((row) => row.copyOfId))) {
    for (const row of await tx.workDocument.findMany({ where: { id: { in: part } }, select: { id: true, deletedAt: true } })) originals.set(row.id, row.deletedAt === null ? 'live' : 'trashed');
  }
  return { practices, proceedings, events, versions, present, originals, people: await loadPeople(tx) };
}

function serializeDocument(row: WorkDocument, context: Around): Document {
  const current = (context.versions.get(row.id) ?? [])[0];
  return {
    id: row.id,
    version: row.version,
    practice: { code: context.practices.get(row.practiceId) ?? '' },
    proceeding: row.proceedingId === null ? null : { code: context.proceedings.get(row.proceedingId) ?? '' },
    event: row.eventId === null ? null : { code: context.events.get(row.eventId) ?? '' },
    name: row.name,
    folder: row.folder,
    type: typeOf(current?.fileName ?? row.name),
    date: row.date,
    currentVersion: current?.number ?? 0,
    size: current?.size ?? 0,
    hasFile: current ? (context.present.get(current.id) ?? false) : false,
    preview: (current?.preview ?? null) as DocumentPreviewKind | null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    copyOf: row.copyOfId === null ? null : { id: row.copyOfId, number: row.copyOfNumber ?? 0, state: context.originals.get(row.copyOfId) ?? 'deleted' },
    madeBy: row.madeBy as Document['madeBy'],
    actType: row.actType as ActType | null,
  };
}

function serializeVersion(row: WorkDocumentVersion, people: People, templates: ReadonlyMap<string, string>): DocumentVersion {
  const from = row.templateId ?? row.templateKey;
  const name = from === null ? undefined : (templates.get(from) ?? builtinTemplate(from)?.name);
  return {
    template: from === null || name === undefined ? null : { id: from, name, number: row.templateNumber ?? 1 },
    number: row.number, fileName: row.fileName, size: row.size, addedBy: memberRef(people, row.memberId), note: row.note, createdAt: iso(row.createdAt),
    source: row.source as DocumentVersion['source'], baseNumber: row.baseNumber, signature: row.signature as DocumentVersion['signature'] };
}

export async function detail(tx: WorkTx, row: WorkDocument): Promise<DocumentDetail> {
  const context = await around(tx, [row]);
  const versions = context.versions.get(row.id) ?? [];
  const templates = new Map<string, string>();
  for (const part of chunks([...new Set(versions.flatMap((version) => version.templateId ?? []))])) {
    for (const template of await tx.workDocumentTemplate.findMany({ where: { id: { in: part } }, select: { id: true, name: true } })) templates.set(template.id, template.name);
  }
  // The documents made from this one, live and trashed: one deleted for good has no row to find.
  const made = await tx.workDocument.findMany({ where: { copyOfId: row.id, registerId: row.registerId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, copyOfNumber: true, madeBy: true, deletedAt: true } });
  const copies = made.flatMap((copy): DocumentDetail['copies'] =>
    copy.madeBy === 'annotations' || copy.madeBy === 'pdf' ? [{ id: copy.id, number: copy.copyOfNumber ?? 0, madeBy: copy.madeBy, trashed: copy.deletedAt !== null }] : []);
  return { ...serializeDocument(row, context), versions: versions.map((version) => serializeVersion(version, context.people, templates)), copies };
}

/** The live document of an id, in a live practice of the register (404 otherwise). */
export async function liveDocument(tx: WorkTx, registerId: string, id: string): Promise<WorkDocument> {
  const row = await tx.workDocument.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, NOT_FOUND);
  return row;
}

/** What the change log writes for a name or a folder that was set or changed: never its text. */
const LABEL_CHANGED = '(modificato)';

/**
 * A document's change log row (entity `document`, under its practice's code). A name and a folder are logged as
 * changed, never with their text: a document deleted for good (G-699) leaves nothing of them in the log, which has no
 * key to find a document's earlier rows by.
 */
export async function logDocument(tx: WorkTx, registerId: string, code: string, before: Record<string, unknown> | null, after: Record<string, unknown>): Promise<void> {
  const was = before === null ? null : { ...before };
  const now = { ...after };
  for (const key of ['name', 'folder']) {
    if (!(key in now)) continue;
    now[key] = now[key] === '' ? '' : LABEL_CHANGED;
    if (was) was[key] = null;
  }
  await logChanges(tx, registerId, 'document', code, was, now);
}

export const practiceCodeOf = async (tx: WorkTx, practiceId: string): Promise<string> => (await tx.workPractice.findUniqueOrThrow({ where: { id: practiceId }, select: { code: true } })).code;

// --- The list and the card -------------------------------------------------------------------------------------

/**
 * A page of documents, the newest date first. `folder` (with `practice`) is that folder and its subfolders. `type`
 * is read from each document's current file, not stored: it filters the page's own rows, so a page may hold fewer
 * than 100 while more follow. `scope=mine` is the practices the session's member is responsible or collaborator of.
 */
export function listDocuments(userId: string, query: z.infer<typeof documentQuerySchema>): Promise<DocumentsPage> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const mine = query.scope === 'mine';
    const practice: Prisma.WorkPracticeWhereInput = {
      deletedAt: null,
      ...(query.practice ? { code: query.practice } : {}),
      ...(mine ? (selfMemberId === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: selfMemberId }, { collaboratorMemberId: selfMemberId }] }) : {}),
    };
    const and: Prisma.WorkDocumentWhereInput[] = [];
    const where: Prisma.WorkDocumentWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null, practice, AND: and };
    if (query.proceeding) and.push({ proceeding: { code: query.proceeding, registerId } });
    if (query.event) and.push({ event: { code: query.event, registerId } });
    if (query.folder !== undefined) {
      const wanted = cleanFolder(query.folder);
      if (wanted === null) throw new AppError(400, 'Cartella non valida: al più quattro livelli di 1-60 caratteri, 200 in tutto.');
      // A folder is itself and its subfolders; the empty folder, «Da smistare», is only itself. The subfolders are a
      // range of the text, compared byte by byte: `startsWith` is a LIKE on SQLite, which ignores case and reads `_`
      // and `%` as wildcards. Every path under `X/` sorts between `X/` and `X0` ('0' follows '/').
      and.push(wanted === '' ? { folder: '' } : { OR: [{ folder: wanted }, { folder: { gte: `${wanted}/`, lt: `${wanted}0` } }] });
    }
    if (query.cursor) {
      // The cursor is a row of this register: another account's id is no page of this list.
      const last = await tx.workDocument.findFirst({ where: { id: query.cursor, registerId }, select: { id: true, date: true, createdAt: true } });
      if (!last) throw new AppError(400, "Pagina non trovata: ricaricare l'elenco.");
      and.push({ OR: [{ date: { lt: last.date } }, { date: last.date, createdAt: { lt: last.createdAt } }, { date: last.date, createdAt: last.createdAt, id: { lt: last.id } }] });
    }
    const rows = await tx.workDocument.findMany({ where, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const context = await around(tx, page);
    const documents = page.map((row) => serializeDocument(row, context)).filter((document) => query.type === undefined || document.type === query.type);
    return { documents, nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

export function getDocument(userId: string, id: string): Promise<DocumentDetail> {
  return inWork(userId, async (tx, registerId) => detail(tx, await liveDocument(tx, registerId, id)));
}

// --- Import ------------------------------------------------------------------------------------------------------

/** A file as the upload gives it. */
export type Upload = { buffer: Buffer; originalname: string; size: number };

/** What a version's row takes from its file, read before any transaction. */
export function fileFacts(upload: Upload) {
  if (upload.size === 0 || upload.buffer.length === 0) throw new AppError(400, 'Il file è vuoto.', 'document_empty');
  if (upload.buffer.length > MAX_DOCUMENT_BYTES) throw new AppError(413, 'Il file supera 100 MB.', 'document_too_large');
  return {
    fileName: cleanFileName(upload.originalname) ?? 'documento',
    size: upload.buffer.length,
    sha256: createHash('sha256').update(upload.buffer).digest('hex'),
    ...previewOf(upload.buffer),
  };
}

/** Writes a version's file to the store, or answers 503 with nothing written. */
export async function storeFile(store: WorkStore, versionId: string, buffer: Buffer): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return Uint8Array.from(await writeVersionFile(store, versionId, buffer));
  } catch {
    await removeVersionFile(store, versionId).catch(() => undefined);
    throw new AppError(503, STORE_UNAVAILABLE, 'document_store_unavailable');
  }
}

/**
 * «Importa»: a document of the practice with its first version. The file is encrypted and written first; the rows
 * after, in one transaction; if they are not written, the file goes too.
 */
export function importDocument(userId: string, input: z.infer<typeof importDocumentSchema>, upload: Upload | undefined): Promise<DocumentDetail> {
  const known = { ...importFacts(), named: input.name !== undefined, folderDepth: folderDepth(input.folder ?? '') };
  return recorded(userId, 'document_imported', known, (seen) => importFile(userId, input, upload, seen));
}

/** Which template a file was made from: one of the firm's, or the key of one of the app's. */
export interface MadeFrom {
  templateId: string | null;
  templateKey: string | null;
  templateNumber: number;
}

/** A document the app itself made from a template (B4), stored as an import is; its event is the template's. */
export function storeMadeDocument(userId: string, input: z.infer<typeof importDocumentSchema>, file: Buffer, from: MadeFrom): Promise<DocumentDetail> {
  return importFile(userId, input, { buffer: file, originalname: input.name ?? 'documento.docx', size: file.length }, importFacts(), from);
}

/**
 * Removes a file no row names any more. Not awaited by the answer when an export is reading the store (`afterArchive`: it
 * goes when the export ends); one that cannot be removed is the sweep's.
 */
export const dropFile = (store: WorkStore, id: string): Promise<void> =>
  new Promise((resolve) => {
    let ran = false;
    afterArchive(() => {
      ran = true;
      void removeVersionFile(store, id).catch(() => undefined).then(() => resolve());
    });
    if (!ran) resolve();
  });

/** What an event says of an upload. */
export const seenFile = (facts: ReturnType<typeof fileFacts>) => ({ fileType: typeOf(facts.fileName), preview: facts.preview, bytes: facts.size });

async function importFile(userId: string, input: z.infer<typeof importDocumentSchema>, upload: Upload | undefined, seen: DocumentFacts<'document_imported'>, from?: MadeFrom): Promise<DocumentDetail> {
  if (!upload) throw new AppError(400, 'Manca il file.', 'document_empty');
  const store = requireWorkStore();
  const facts = fileFacts(upload);
  Object.assign(seen, seenFile(facts));
  const versionId = randomUUID();
  const wrappedKey = await storeFile(store, versionId, upload.buffer);
  try {
    return await inWork(userId, async (tx, registerId, selfMemberId) => {
      const practice = await livePractice(tx, registerId, input.practice);
      const place = await placeOf(tx, practice.id, input.proceeding, input.event);
      Object.assign(seen, { proceeding: Boolean(place.proceedingId), event: Boolean(place.eventId) });
      const data = {
        name: input.name ?? facts.fileName,
        folder: input.folder ?? '',
        date: input.date ?? todayRome(),
        proceedingId: place.proceedingId ?? null,
        eventId: place.eventId ?? null,
      };
      const row = await tx.workDocument.create({ data: { ...data, registerId, practiceId: practice.id } });
      await tx.workDocumentVersion.create({
        data: { id: versionId, registerId, documentId: row.id, number: 1, fileName: facts.fileName, size: facts.size, sha256: facts.sha256, wrappedKey, memberId: selfMemberId, preview: facts.preview, pixels: facts.pixels, ...from },
      });
      const { proceedingId: _p, eventId: _e, ...logged } = data;
      await logDocument(tx, registerId, practice.code, null, { ...logged, proceeding: place.proceedingCode ?? null, event: place.eventCode ?? null, fileVersion: 1 });
      return detail(tx, row);
    });
  } catch (error) {
    await removeVersionFile(store, versionId).catch(() => undefined);
    throw error;
  }
}

/**
 * Where a file an AI application asks to add would go, read before the lawyer is asked (G-726): the practice, and for a
 * new version the document it goes over. Refuses as the write would, so that nothing is asked for a place that is not there.
 */
export function importDestination(userId: string, input: z.infer<typeof importDocumentSchema>): Promise<{ practice: string; practiceTitle: string; document: null }> {
  requireWorkStore();
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, input.practice);
    await placeOf(tx, practice.id, input.proceeding, input.event);
    const { name } = await tx.dossier.findUniqueOrThrow({ where: { id: practice.dossierId }, select: { name: true } });
    return { practice: practice.code, practiceTitle: name, document: null };
  });
}

export function versionDestination(userId: string, id: string, version: number): Promise<{ practice: string; practiceTitle: string; document: string }> {
  requireWorkStore();
  return inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    assertVersion(row.version, version);
    const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true, dossier: { select: { name: true } } } });
    return { practice: practice.code, practiceTitle: practice.dossier.name, document: row.name };
  });
}

// --- Changes, the trash ------------------------------------------------------------------------------------------

/** A document's columns that a change may touch, by the name its event gives them. */
const FIELDS = [['name', 'name'], ['folder', 'folder'], ['date', 'date'], ['proceedingId', 'proceeding'], ['eventId', 'event'], ['actType', 'actType']] as const;

const versionCount = (tx: WorkTx, documentId: string): Promise<number> => tx.workDocumentVersion.count({ where: { documentId } });

export function updateDocument(userId: string, id: string, input: z.infer<typeof updateDocumentSchema>): Promise<DocumentDetail> {
  return recorded(userId, 'document_updated', { fields: [], folderDepth: 0, sorted: false }, (seen) => inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    const place = await placeOf(tx, row.practiceId, input.proceeding, input.event);
    // A proceeding given by itself, while the document keeps its event: it is the event's, or the two would disagree.
    if (input.proceeding !== undefined && input.event === undefined && row.eventId !== null) {
      const event = await tx.workEvent.findUniqueOrThrow({ where: { id: row.eventId }, select: { proceedingId: true } });
      if (place.proceedingId !== event.proceedingId) throw new AppError(400, "Il procedimento indicato non è quello dell'evento: togliere anche l'evento.");
    }
    const patch = { name: input.name, folder: input.folder, date: input.date, proceedingId: place.proceedingId, eventId: place.eventId, actType: input.actType };
    const diff = changedFields(row, patch);
    const folderNow = input.folder ?? row.folder;
    seen.folderDepth = folderDepth(folderNow);
    if (Object.keys(diff).length === 0) return detail(tx, row);
    seen.fields = FIELDS.filter(([column]) => column in diff).map(([, field]) => field);
    seen.sorted = row.folder === '' && folderNow !== '';
    assertUpdated((await tx.workDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    // The log says the proceeding and the event by their codes, as the entries' does.
    const { proceedingId: _p, eventId: _e, ...logged } = diff;
    const before: Record<string, unknown> = { ...row, proceeding: null, event: null };
    if ('proceedingId' in diff || 'eventId' in diff) {
      const was = await around(tx, [row]);
      before.proceeding = row.proceedingId === null ? null : (was.proceedings.get(row.proceedingId) ?? null);
      before.event = row.eventId === null ? null : (was.events.get(row.eventId) ?? null);
    }
    await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), before, {
      ...logged,
      ...('proceedingId' in diff ? { proceeding: place.proceedingCode ?? null } : {}),
      ...('eventId' in diff ? { event: place.eventCode ?? null } : {}),
    });
    return detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: row.id } }));
  }));
}

/** A document goes to the trash with its versions; their files stay in the store until it is deleted for good. */
export function trashDocument(userId: string, id: string, version: number) {
  return recorded(userId, 'document_trashed', { versions: 0, ageDays: 0 }, (seen) => inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    Object.assign(seen, { versions: await versionCount(tx, row.id), ageDays: daysSince(row.createdAt) });
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  }));
}

export function restoreDocument(userId: string, id: string, version: number): Promise<DocumentDetail> {
  return recorded(userId, 'document_restored', { versions: 0, trashedDays: 0 }, (seen) => inWork(userId, async (tx, registerId) => {
    const row = await tx.workDocument.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, NOT_FOUND);
    Object.assign(seen, { versions: await versionCount(tx, row.id), trashedDays: row.deletedAt ? daysSince(row.deletedAt) : 0 });
    assertVersion(row.version, version);
    assertUpdated((await tx.workDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), row, { deletedAt: null });
    return detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: row.id } }));
  }));
}

// --- The file ----------------------------------------------------------------------------------------------------

/**
 * A version's file (the current one, or `number`), decrypted whole, its tags verified, with the name it is downloaded
 * as. The store is read after the transaction: the one connection is not held while 100 MB are decrypted.
 */
export function documentContent(userId: string, id: string, number?: number): Promise<{ name: string; content: Buffer }> {
  return recorded(userId, 'document_opened', { fileType: null, preview: null, bytes: 0, current: false }, (seen) => readContent(userId, id, number, seen));
}

/** The version asked of a document (the highest, or `number`), and whether it is its current one. */
export async function versionOf(tx: WorkTx, documentId: string, number?: number): Promise<{ version: WorkDocumentVersion; current: boolean }> {
  const last = await tx.workDocumentVersion.findFirst({ where: { documentId }, orderBy: { number: 'desc' } });
  const version = number === undefined || number === last?.number ? last : await tx.workDocumentVersion.findFirst({ where: { documentId, number } });
  if (!version) throw new AppError(400, 'Il documento non ha questa versione.');
  return { version, current: version.id === last?.id };
}

async function readContent(userId: string, id: string, number: number | undefined, seen: DocumentFacts<'document_opened'>): Promise<{ name: string; content: Buffer }> {
  const store = requireWorkStore();
  const found = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const { version, current } = await versionOf(tx, row.id, number);
    Object.assign(seen, { fileType: typeOf(version.fileName), preview: version.preview, bytes: version.size, current });
    return { name: row.name, versionId: version.id, wrappedKey: version.wrappedKey };
  });
  try {
    return { name: found.name, content: await readVersionFile(store, found.versionId, found.wrappedKey) };
  } catch (error) {
    if (error instanceof MissingFile) throw new AppError(503, 'Il file di questo documento non è nell\'archivio, o non si apre.', 'document_store_unavailable');
    throw error;
  }
}

// --- Versions, the summary, the deletion for good (B2, part 2) -------------------------------------------------------

/** The fields of a new version, as multipart text beside the part `file`. */
export const versionUploadSchema = z
  .object({
    version: z.coerce.number().int().min(1, { message: 'Versione non valida.' }),
    // What changed in this version: refused past 300 characters, never cut.
    note: z.string().max(2000).optional().transform((raw, ctx) => {
      const text = raw === undefined ? undefined : raw.normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
      if (text !== undefined && [...text].length > 300) ctx.addIssue({ code: 'custom', message: 'La nota supera 300 caratteri.' });
      return text === undefined ? undefined : text === '' ? null : text;
    }),
    rename: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).optional(),
  })
  .strict();

/**
 * «Carica una nuova versione»: a new file over the document, numbered after the highest it ever had, so a number is
 * never given twice. A write on the document: it gets a new `version`, and takes the new file's name when asked.
 */
export function addDocumentVersion(userId: string, id: string, input: z.infer<typeof versionUploadSchema>, upload: Upload | undefined): Promise<DocumentDetail> {
  return recorded(userId, 'document_version_added', { ...versionFacts(), note: Boolean(input.note) }, (seen) => addVersion(userId, id, input, upload, seen));
}

/**
 * A file of another kind over a document being edited (a signed envelope or a PDF over a Word file): the draft becomes a
 * version first, since no editor would open it again under the new file. Answers the document's version to go on from,
 * and the draft whose file is gone (`lost`), which holds no text to keep and does not stop the upload.
 */
async function keepDraft(userId: string, id: string, version: number, facts: ReturnType<typeof fileFacts>): Promise<{ version: number; lost: string | null }> {
  const draftId = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    assertVersion(row.version, version);
    return strandedBy(tx, row.id, facts);
  });
  if (draftId === null) return { version, lost: null };
  // Loaded here: that module takes this one's schemas as it loads.
  const { commitFromDraft, KEPT_NOTE } = await import('./documentDrafts');
  try {
    return { version: (await commitFromDraft(userId, id, { session: null, version, source: 'editor-recovered', note: KEPT_NOTE, draftId })).version, lost: null };
  } catch (error) {
    if (error instanceof AppError && error.code === 'document_file_missing') return { version, lost: draftId };
    throw error;
  }
}

/** The document's draft, when the new file is not one its editor opens. One no editor opens already is left as it is. */
async function strandedBy(tx: WorkTx, documentId: string, facts: ReturnType<typeof fileFacts>): Promise<string | null> {
  const draft = await tx.workDocumentDraft.findUnique({ where: { documentId }, select: { id: true } });
  if (!draft) return null;
  const last = await tx.workDocumentVersion.findFirst({ where: { documentId }, orderBy: { number: 'desc' }, select: { fileName: true, preview: true } });
  const { madeBy } = await tx.workDocument.findUniqueOrThrow({ where: { id: documentId }, select: { madeBy: true } });
  const now = last ? editorOf(last.fileName, last.preview as DocumentPreviewKind | null) : null;
  if (now === null || (now === 'pdfcraft' && madeBy !== 'annotations')) return null;
  return now === editorOf(facts.fileName, facts.preview) ? null : draft.id;
}

async function addVersion(userId: string, id: string, input: z.infer<typeof versionUploadSchema>, upload: Upload | undefined, seen: DocumentFacts<'document_version_added'>): Promise<DocumentDetail> {
  if (!upload) throw new AppError(400, 'Manca il file.', 'document_empty');
  const store = requireWorkStore();
  const facts = fileFacts(upload);
  Object.assign(seen, seenFile(facts));
  let kept = await keepDraft(userId, id, input.version, facts);
  const versionId = randomUUID();
  const wrappedKey = await storeFile(store, versionId, upload.buffer);
  /** The version's rows; null when a save came while the file was being written: that draft is kept first, and this done again. */
  const write = ({ version, lost }: typeof kept) =>
    inWork(userId, async (tx, registerId, selfMemberId) => {
      const row = await liveDocument(tx, registerId, id);
      assertVersion(row.version, version);
      const draft = await strandedBy(tx, row.id, facts);
      if (draft !== null && draft !== lost) return null;
      if (draft !== null) await tx.workDocumentDraft.deleteMany({ where: { id: draft } });
      const last = await tx.workDocumentVersion.findFirst({ where: { documentId: row.id }, orderBy: { number: 'desc' }, select: { number: true, fileName: true } });
      const number = (last?.number ?? 0) + 1;
      Object.assign(seen, { number, typeChanged: last !== null && typeOf(last.fileName) !== seen.fileType });
      await tx.workDocumentVersion.create({
        data: { id: versionId, registerId, documentId: row.id, number, fileName: facts.fileName, size: facts.size, sha256: facts.sha256, wrappedKey, memberId: selfMemberId, note: input.note ?? null, preview: facts.preview, pixels: facts.pixels },
      });
      const renamed = input.rename === 'true' && facts.fileName !== row.name ? { name: facts.fileName } : {};
      seen.renamed = 'name' in renamed;
      assertUpdated((await tx.workDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...renamed, version: { increment: 1 } } })).count);
      await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), { ...row, fileVersion: number - 1 }, { ...renamed, fileVersion: number });
      return detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: row.id } }));
    });
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const made = await write(kept);
      if (made) return made;
      kept = await keepDraft(userId, id, kept.version, facts);
    }
    throw new AppError(409, STALE_COPY, 'version_conflict');
  } catch (error) {
    await removeVersionFile(store, versionId).catch(() => undefined);
    throw error;
  }
}

/**
 * `GET /practices/:code/documents/summary` (spec §3): the practice's live documents, the space every version of them
 * takes, by type (of the current file), and the folders that hold one themselves.
 */
export function documentsSummary(userId: string, code: string): Promise<DocumentsSummary> {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, code);
    const rows = await tx.workDocument.findMany({ where: { practiceId: practice.id, deletedAt: null }, select: { id: true, folder: true, name: true } });
    const versions = new Map<string, { number: number; fileName: string; size: number }[]>();
    for (const part of chunks(rows.map((row) => row.id))) {
      for (const version of await tx.workDocumentVersion.findMany({ where: { documentId: { in: part } }, select: { documentId: true, number: true, fileName: true, size: true } })) {
        versions.set(version.documentId, [...(versions.get(version.documentId) ?? []), version]);
      }
    }
    const byType = new Map<DocumentType, { count: number; bytes: number }>();
    const folders = new Map<string, number>();
    let bytes = 0;
    for (const row of rows) {
      const list = versions.get(row.id) ?? [];
      const current = list.reduce<(typeof list)[number] | null>((best, version) => (best === null || version.number > best.number ? version : best), null);
      const size = list.reduce((sum, version) => sum + version.size, 0);
      bytes += size;
      const type = typeOf(current?.fileName ?? row.name);
      const entry = byType.get(type) ?? { count: 0, bytes: 0 };
      byType.set(type, { count: entry.count + 1, bytes: entry.bytes + size });
      folders.set(row.folder, (folders.get(row.folder) ?? 0) + 1);
    }
    return {
      practice: { code: practice.code },
      count: rows.length,
      bytes,
      byType: DOCUMENT_TYPES.filter((type) => byType.has(type)).map((type) => ({ type, ...(byType.get(type) as { count: number; bytes: number }) })),
      folders: [...folders.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([folder, count]) => ({ folder, count })),
    };
  });
}

/**
 * A document deleted for good (G-699): only from the trash. The rows go first, in one transaction; the files after,
 * outside it, and a file that cannot be removed now is the orphans' sweep's at a later launch. The change log keeps that
 * a document of the practice was deleted, and nothing of its name.
 */
export function deleteDocumentForGood(userId: string, id: string, version: number): Promise<void> {
  return recorded(userId, 'document_deleted', { versions: 0, bytes: 0, trashedDays: 0 }, (seen) => deleteForGood(userId, id, version, seen));
}

async function deleteForGood(userId: string, id: string, version: number, seen: DocumentFacts<'document_deleted'>): Promise<void> {
  const versionIds = await inWork(userId, async (tx, registerId) => {
    const row = await tx.workDocument.findFirst({ where: { id, registerId, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, NOT_FOUND);
    if (row.deletedAt === null) throw new AppError(409, 'Il documento non è nel cestino: metterlo nel cestino prima di eliminarlo per sempre.', 'document_live');
    assertVersion(row.version, version);
    const versions = await tx.workDocumentVersion.findMany({ where: { documentId: row.id }, select: { id: true, size: true } });
    const ids = versions.map((entry) => entry.id);
    // Its draft goes with the document too (a cascade of the table); its file with the versions' (editor spec §2.5).
    const drafts = await tx.workDocumentDraft.findMany({ where: { documentId: row.id }, select: { id: true } });
    // Within the count's bound: past a thousand million bytes the event says only that much.
    const bytes = Math.min(versions.reduce((sum, entry) => sum + entry.size, 0), 1_000_000_000);
    Object.assign(seen, { versions: ids.length, bytes, trashedDays: daysSince(row.deletedAt) });
    // The versions go with the document (a cascade of the table).
    const { count } = await tx.workDocument.deleteMany({ where: { id: row.id, version: row.version } });
    assertUpdated(count);
    await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), { deletedForGood: null }, { deletedForGood: 'true' });
    return [...ids, ...drafts.map((draft) => draft.id)];
  });
  const store = workStore();
  if (store) for (const versionId of versionIds) await dropFile(store, versionId);
}

// --- The preview of a Word file (B2, part 3; spec §8.3) ---------------------------------------------------------------

/**
 * `GET /documents/:id/preview`: a Word file (the current version, or `number`) as HTML the converter builds from its own
 * tags (`../documents/wordPreview.ts`). PDF and images are drawn by the page from the file itself: for them, 409. The
 * file is read and converted after the transaction; nothing of it is kept.
 */
export function documentPreview(userId: string, id: string, number?: number): Promise<DocumentPreview> {
  return recorded(userId, 'document_previewed', { bytes: 0, current: false }, (seen) => readPreview(userId, id, number, seen));
}

async function readPreview(userId: string, id: string, number: number | undefined, seen: DocumentFacts<'document_previewed'>): Promise<DocumentPreview> {
  const store = requireWorkStore();
  const found = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const { version, current } = await versionOf(tx, row.id, number);
    Object.assign(seen, { bytes: version.size, current });
    if (version.preview !== 'docx') throw new AppError(409, "Per questo file l'anteprima non viene dal server.", 'document_no_preview');
    return { versionId: version.id, wrappedKey: version.wrappedKey };
  });
  let content: Buffer;
  try {
    content = await readVersionFile(store, found.versionId, found.wrappedKey);
  } catch (error) {
    if (error instanceof MissingFile) throw new AppError(503, "Il file di questo documento non è nell'archivio, o non si apre.", 'document_store_unavailable');
    throw error;
  }
  try {
    return { html: wordPreview(content) };
  } catch (error) {
    if (error instanceof WordPreviewError) throw new AppError(422, "L'anteprima di questo file non si può preparare: aprirlo con il suo programma.", 'document_preview_failed');
    throw error;
  }
}

// --- A document's text, for the lawyer's AI application (G-716) --------------------------------------------------------

/**
 * `GET /documents/:id/text`: the text of a document's file (the current version, or `number`), a part at a time, read
 * from its bytes in a thread that is stopped when it takes too long (`../documents/text.ts`). Never the bytes, and
 * never kept: a scan, an image or a format without a reader answers `text: null` and says why.
 */
export function documentText(userId: string, id: string, query: z.infer<typeof textQuerySchema>): Promise<DocumentText> {
  const known = { fileType: null, bytes: 0, current: false, part: query.part, parts: 0, chars: 0, hasText: false };
  return recorded(userId, 'document_text_read', known, (seen) => readText(userId, id, query, seen));
}

async function readText(userId: string, id: string, query: z.infer<typeof textQuerySchema>, seen: DocumentFacts<'document_text_read'>): Promise<DocumentText> {
  const store = requireWorkStore();
  const found = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const { version, current } = await versionOf(tx, row.id, query.number);
    Object.assign(seen, { fileType: typeOf(version.fileName), bytes: version.size, current });
    return { name: row.name, version };
  });
  let content: Buffer;
  try {
    content = await readVersionFile(store, found.version.id, found.version.wrappedKey);
  } catch (error) {
    if (error instanceof MissingFile) throw new AppError(503, "Il file di questo documento non è nell'archivio, o non si apre.", 'document_store_unavailable');
    throw error;
  }
  const { text, reason } = await readDocumentText(content, /\.(?:txt|csv)$/i.test(found.version.fileName));
  const parts = Math.max(1, Math.ceil((text?.length ?? 0) / TEXT_PART));
  Object.assign(seen, { parts, hasText: text !== null });
  if (query.part > parts) throw new AppError(400, `Il testo ha ${parts} ${parts === 1 ? 'parte' : 'parti'}.`);
  const given = text === null ? null : textPart(text, query.part);
  seen.chars = given?.length ?? 0;
  return { id, name: found.name, number: found.version.number, part: query.part, parts, text: given, reason };
}
