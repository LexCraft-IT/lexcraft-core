import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { WorkDocument, WorkDocumentDraft, WorkDocumentVersion } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import type { DocumentDetail, DraftHold, DraftSaved, Editing } from '../contract';
import { editorOf, typeOf, type DocumentPreviewKind } from '../documents/files';
import { assertTurn, takeTurn } from '../documents/draftOrder';
import { limitOf } from '../documents/limit';
import { recorded, versionFacts, type DocumentFacts } from '../documents/record';
import { MissingFile, readVersionFile, removeVersionFile } from '../documents/store';
import * as v from '../validation';
import { assertUpdated, assertVersion, inWork, STALE_COPY, todayRome, type WorkTx } from './common';
import {
  around, detail, dropFile, fileFacts, iso, liveDocument, logDocument, NOT_FOUND, practiceCodeOf, requireWorkStore, seenFile, storeFile, versionUploadSchema, type Upload,
} from './documents';
import { selfOf } from './people';

/**
 * The document editor's drafts, versions and annotated copies (editor spec docs/superpowers/specs/2026-12-14-work-document-editor-design.md
 * §2, §4, §5, §7; PR 3). Local only, as all of Work, and a client's own papers.
 *
 * - **A draft is stored as a version is**: encrypted with a key of its own, in the store (`../documents/store.ts`), under
 *   its row's id; a new id at every save, so the file is written first, the row moves after, and the old file goes last.
 *   It is never mirrored and a save of it is not a change of the document: nothing is logged, no event is recorded.
 * - **One editor at a time** (§2.4): a draft is held by a session for two minutes, renewed at every save and by the hold.
 *   Another session gets it read-only, and may take it only after the hold expired.
 * - **A commit** turns the draft into a new version under the version's own id (the store binds a file to its id); the
 *   version's rows and the draft's removal are one transaction, the draft's file goes after.
 * - **A PDF that was filed or received is never written by the editor** (§5): it is annotated in a copy that is a document of
 *   its own, whose version 1 is the original version's exact bytes.
 * - No message names a file, a folder or a note, and no log line or event key holds one.
 */

/** A draft is held for two minutes from its last save or hold. */
export const HOLD_MS = 2 * 60 * 1000;
/** The note of a version a launch made from a draft nobody committed. */
export const RECOVERED_NOTE = "Salvata alla riapertura dell'app";
/** The note of a version made of a draft another window, or a file of another kind, was about to put aside. */
export const KEPT_NOTE = 'Bozza salvata prima di una modifica successiva';

/** The order of the session's writes on the draft (`../documents/draftOrder.ts`): a count, or the time in milliseconds. */
const seq = z.coerce.number().int().min(1, { message: 'Ordine non valido.' }).max(Number.MAX_SAFE_INTEGER, { message: 'Ordine non valido.' });
const sessionId = v.uuid.transform((value) => value.toLowerCase());

/** The fields of `PUT /documents/:id/draft`, as multipart text beside the part `file`. */
export const putDraftSchema = z.object({ session: sessionId, seq, draft: v.uuid.optional(), base: z.coerce.number().int().min(1, { message: 'Versione non valida.' }).max(1_000_000, { message: 'Versione non valida.' }) }).strict();
export const holdDraftSchema = z.object({ session: sessionId }).strict();
/** `session` is the editor's own, when it opens the document again (the page reloaded): its own hold does not lock it out. */
export const editingQuerySchema = z.object({ session: sessionId.optional() }).strict();
export const discardDraftQuerySchema = z.object({ session: sessionId, seq, draft: v.uuid.optional() }).strict();
export const commitDraftSchema = z
  .object({
    session: sessionId,
    seq,
    version: v.version,
    // The same note as a version's, refused past 300 characters; null is none.
    note: z.preprocess((value) => (value === null ? undefined : value), versionUploadSchema.shape.note),
    source: z.enum(['editor-close', 'editor-manual'], { error: 'Origine non prevista.' }),
  })
  .strict();
export const annotatedCopySchema = z.object({ number: z.number().int().min(1, { message: 'Versione non valida.' }).max(1_000_000, { message: 'Versione non valida.' }) }).strict();

const NO_SUCH_VERSION = 'Il documento non ha questa versione.';
const NOT_EDITABLE = "Questo documento non si apre nell'editor: si scarica e si apre con il suo programma.";
const ORIGINAL = "L'originale non si modifica: le annotazioni vanno nella sua copia.";
const OTHER_KIND = 'Il file salvato non è del tipo di questo documento.';
const HELD = "La bozza è aperta in un'altra finestra.";
const DRAFT_MISSING = 'Non c\'è una bozza da salvare come versione.';
const COPY_TRASHED = 'La copia annotata di questa versione è nel cestino: ripristinarla.';
const NOT_A_COPY_SOURCE = 'Una copia annotata si annota direttamente.';
const STORE_FILE_MISSING = "Il file di questo documento non è nell'archivio, o non si apre.";

/**
 * A refusal that names a copy (`copy`: its id, the version it was made from and whether it is in the trash), which the route
 * answers beside `detail` and `error`: a 409 `document_original` names the copy of the original, if there is one, and a 409
 * `document_copy_trashed` the one in the trash.
 */
export class CopyRefusal extends AppError {
  constructor(
    statusCode: number,
    message: string,
    code: string,
    public copy: { id: string; number: number; trashed: boolean } | null,
  ) {
    super(statusCode, message, code);
  }
}

// --- What a document is for the editor ------------------------------------------------------------------------------

const lastVersion = async (tx: WorkTx, documentId: string): Promise<WorkDocumentVersion> => {
  const last = await tx.workDocumentVersion.findFirst({ where: { documentId }, orderBy: { number: 'desc' } });
  if (!last) throw new AppError(404, NOT_FOUND);
  return last;
};

const editorOfVersion = (version: Pick<WorkDocumentVersion, 'fileName' | 'preview'>) => editorOf(version.fileName, version.preview as DocumentPreviewKind | null);

/** The annotated copy of a version of an original, live or in the trash. */
async function copyOfVersion(tx: WorkTx, registerId: string, originalId: string, number: number): Promise<{ id: string; number: number; trashed: boolean } | null> {
  const copy = await tx.workDocument.findFirst({ where: { registerId, copyOfId: originalId, copyOfNumber: number, madeBy: 'annotations' }, select: { id: true, deletedAt: true } });
  return copy ? { id: copy.id, number, trashed: copy.deletedAt !== null } : null;
}

/** An original PDF is a PDF that is not itself an annotated copy: the editor never writes it (§5). */
const isOriginal = (row: Pick<WorkDocument, 'madeBy'>, editor: 'wordcraft' | 'pdfcraft' | null): boolean => editor === 'pdfcraft' && row.madeBy !== 'annotations';

/** Refuses what the editor may not write: a document it does not open (§4), an original PDF (§5). */
async function assertEditable(tx: WorkTx, row: WorkDocument, current: WorkDocumentVersion): Promise<void> {
  const editor = editorOfVersion(current);
  if (editor === null) throw new AppError(409, NOT_EDITABLE, 'document_not_editable');
  if (isOriginal(row, editor)) throw new CopyRefusal(409, ORIGINAL, 'document_original', await copyOfVersion(tx, row.registerId, row.id, current.number));
}

/** Whose a draft is, for a session: its own, another's still holding it, or one whose hold has expired. */
function holdOf(draft: Pick<WorkDocumentDraft, 'session' | 'heldUntil'>, session: string | null, now: Date): 'mine' | 'other' | 'free' {
  if (session !== null && draft.session === session) return 'mine';
  // A hold further off than two minutes was written before the clock went back: it holds nothing.
  const left = draft.heldUntil.getTime() - now.getTime();
  return left > 0 && left <= HOLD_MS ? 'other' : 'free';
}

const heldUntil = (now: Date): Date => new Date(now.getTime() + HOLD_MS);

const draftOf = (tx: WorkTx, documentId: string): Promise<WorkDocumentDraft | null> => tx.workDocumentDraft.findUnique({ where: { documentId } });

const missingStoreFile = (error: unknown): never => {
  if (error instanceof MissingFile) throw new AppError(503, STORE_FILE_MISSING, error.gone ? 'document_file_missing' : 'document_store_unavailable');
  throw error;
};

// --- What the editor opens (§2.3, §5, §7) ---------------------------------------------------------------------------------

/**
 * `GET /documents/:id/editing`: the draft if there is one (the editing goes on where it stopped), else the current version;
 * which editor opens it; whether it is read-only and why; for an original PDF its annotated copy; the limit of D.M. 110/2023.
 * A document in the trash is not opened (404): it keeps its draft until it is restored (§2.5).
 */
export function editing(userId: string, id: string, session?: string): Promise<Editing> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const current = await lastVersion(tx, row.id);
    const editor = editorOfVersion(current);
    const original = isOriginal(row, editor);
    // What the editor cannot write has no draft that counts: it opens the version, read-only (the draft stays, to be discarded).
    const kept = await draftOf(tx, row.id);
    const draft = editor === null || original ? null : kept;
    const held = draft !== null && holdOf(draft, session ?? null, new Date()) === 'other';
    const proceeding = row.proceedingId === null ? null : await tx.workProceeding.findUnique({ where: { id: row.proceedingId }, select: { valueCents: true, valueIndeterminable: true } });
    return {
      document: await detail(tx, row),
      from: draft ? 'draft' : 'version',
      draft: kept?.id ?? null,
      number: draft ? draft.baseNumber : current.number,
      readOnly: editor === null || original || held,
      heldBy: held ? 'other-session' : null,
      editor,
      copy: original ? await copyOfVersion(tx, registerId, row.id, current.number) : null,
      limit: limitOf(row.actType, proceeding),
    } satisfies Editing;
  });
}

/**
 * `GET /documents/:id/editing/content`: the bytes the editor opens, a download as every file: the draft's, or the current
 * version's. Read after the transaction, as a version's is.
 */
export function editingContent(userId: string, id: string): Promise<{ name: string; content: Buffer }> {
  return recorded(userId, 'document_opened', { fileType: null, preview: null, bytes: 0, current: false }, async (seen) => {
    const store = requireWorkStore();
    const find = () => inWork(userId, async (tx, registerId) => {
      const row = await liveDocument(tx, registerId, id);
      const current = await lastVersion(tx, row.id);
      const editor = editorOfVersion(current);
      const draft = editor === null || isOriginal(row, editor) ? null : await draftOf(tx, row.id);
      const source = draft ?? current;
      Object.assign(seen, { fileType: typeOf(source.fileName), preview: draft ? null : (current.preview as DocumentPreviewKind | null), bytes: source.size, current: true });
      // A draft the editor converted is no longer what the document's name says (`.doc` saved as `.docx`).
      return { name: draft ? (swapExtension(row.name, current.fileName, draft.fileName) ?? row.name) : row.name, id: source.id, wrappedKey: source.wrappedKey };
    });
    const found = await find();
    try {
      return { name: found.name, content: await readVersionFile(store, found.id, found.wrappedKey) };
    } catch (error) {
      // A save may have moved the draft to a new file between the row and the file: read once more, where it is now.
      const now = await find();
      if (now.id === found.id) return missingStoreFile(error);
      return { name: now.name, content: await readVersionFile(store, now.id, now.wrappedKey).catch(missingStoreFile) };
    }
  });
}

// --- A draft: save, hold, discard -------------------------------------------------------------------------------------

/**
 * What a save checks, before and after the file is written: the document is one the editor writes (§4, §5), the file is one
 * the same editor opens again (never another kind under a draft: it would lock the document out of its editor), the version
 * it started from is one the document has, no other session holds the draft, and no later write of its own overtook it.
 */
async function checkSave(tx: WorkTx, row: WorkDocument, input: z.infer<typeof putDraftSchema>, facts: ReturnType<typeof fileFacts>, now: Date): Promise<WorkDocumentDraft | null> {
  assertTurn(row.id, input.session, input.seq);
  const current = await lastVersion(tx, row.id);
  await assertEditable(tx, row, current);
  if (editorOf(facts.fileName, facts.preview) !== editorOfVersion(current)) throw new AppError(409, OTHER_KIND, 'document_not_editable');
  if (!(await tx.workDocumentVersion.findFirst({ where: { documentId: row.id, number: input.base }, select: { id: true } }))) throw new AppError(400, NO_SUCH_VERSION);
  const draft = await draftOf(tx, row.id);
  if (draft && holdOf(draft, input.session, now) === 'other') throw new AppError(409, HELD, 'document_held');
  return draft;
}

/** A unique violation: two saves that created the draft at once, the second of which is another session's. */
const isUnique = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'P2002';

/**
 * `PUT /documents/:id/draft`: creates or overwrites the document's draft with the bytes the editor handed over. Refused
 * before a byte is encrypted when the document is not one the editor writes or another session holds the draft. The new
 * file is written under a new id first, the row moves after in one transaction, and the old file goes last: a file with no
 * row is the sweep's, a row never lacks its file. A save by a session whose hold expired and was taken answers
 * `document_held`.
 */
export async function putDraft(userId: string, id: string, input: z.infer<typeof putDraftSchema>, upload: Upload | undefined): Promise<DraftSaved> {
  if (!upload) throw new AppError(400, 'Manca il file.', 'document_empty');
  const store = requireWorkStore();
  const facts = fileFacts(upload);
  takeTurn(id, input.session, input.seq);
  const left = await inWork(userId, async (tx, registerId) => {
    const draft = await checkSave(tx, await liveDocument(tx, registerId, id), input, facts, new Date());
    return draft && draft.session !== input.session && draft.id !== input.draft ? draft.id : null;
  });
  // Another session's text, its hold expired, that this one never opened: a version of its own before it is replaced.
  if (left) {
    await commitFromDraft(userId, id, { session: null, version: null, source: 'editor-recovered', note: KEPT_NOTE, draftId: left }).catch((error: unknown) => {
      // Its file is gone: there is no text to keep. Anything else keeps the draft, and refuses the save.
      if (!(error instanceof AppError && error.code === 'document_file_missing')) throw error;
    });
  }
  const draftId = randomUUID();
  const wrappedKey = await storeFile(store, draftId, upload.buffer);
  try {
    const { saved, replaced } = await inWork(userId, async (tx, registerId, selfMemberId) => {
      const row = await liveDocument(tx, registerId, id);
      const now = new Date();
      const draft = await checkSave(tx, row, input, facts, now);
      // Taken by a third session in between: its text is not this one's to replace.
      if (draft && draft.session !== input.session && draft.id !== input.draft && draft.id !== left) throw new AppError(409, HELD, 'document_held');
      const memberId = selfOf(selfMemberId);
      const data = { memberId, fileName: facts.fileName, size: facts.size, sha256: facts.sha256, wrappedKey, session: input.session, heldUntil: heldUntil(now) };
      if (draft) {
        // The row's id is the file's name, and it moves with every save (the base it started from stays).
        assertUpdated((await tx.workDocumentDraft.updateMany({ where: { id: draft.id, version: draft.version }, data: { ...data, id: draftId, version: { increment: 1 } } })).count);
      } else {
        await tx.workDocumentDraft.create({ data: { ...data, id: draftId, registerId, documentId: row.id, baseNumber: input.base } });
      }
      const written = await tx.workDocumentDraft.findUniqueOrThrow({ where: { id: draftId }, select: { size: true, updatedAt: true } });
      return { replaced: draft?.id ?? null, saved: { draft: { id: draftId, size: written.size, updatedAt: iso(written.updatedAt) }, document: await detail(tx, row) } };
    });
    if (replaced) await dropFile(store, replaced);
    return saved;
  } catch (error) {
    await removeVersionFile(store, draftId).catch(() => undefined);
    if (isUnique(error)) throw new AppError(409, HELD, 'document_held');
    throw error;
  }
}

/**
 * `POST /documents/:id/draft/hold`: renews the hold of the session that has it, for two more minutes. No draft yet (the
 * editor was opened and nothing changed) holds nothing: `heldUntil` is null. A hold changes hands only by a save after it
 * expired, never by this: another session gets `document_held`.
 */
export function holdDraft(userId: string, id: string, input: z.infer<typeof holdDraftSchema>): Promise<DraftHold> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const draft = await draftOf(tx, row.id);
    if (!draft) return { heldUntil: null };
    if (draft.session !== input.session) throw new AppError(409, HELD, 'document_held');
    const until = heldUntil(new Date());
    assertUpdated((await tx.workDocumentDraft.updateMany({ where: { id: draft.id, version: draft.version }, data: { heldUntil: until, version: { increment: 1 } } })).count);
    return { heldUntil: iso(until) };
  });
}

/**
 * `DELETE /documents/:id/draft?session=`, «Scarta le modifiche»: the draft and its file go, nothing else changes. Without a
 * draft there is nothing to discard. Another session's draft is discarded only after its hold expired, and only naming it
 * (`draft`, as `GET …/editing` gave it): nobody throws away a text they did not open.
 */
export async function discardDraft(userId: string, id: string, input: z.infer<typeof discardDraftQuerySchema>): Promise<void> {
  const store = requireWorkStore();
  takeTurn(id, input.session, input.seq);
  const gone = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const draft = await draftOf(tx, row.id);
    if (!draft) return null;
    const hold = holdOf(draft, input.session, new Date());
    if (hold === 'other' || (hold === 'free' && draft.id !== input.draft)) throw new AppError(409, HELD, 'document_held');
    assertUpdated((await tx.workDocumentDraft.deleteMany({ where: { id: draft.id, version: draft.version } })).count);
    return draft.id;
  });
  if (gone) await dropFile(store, gone);
}

// --- A draft becomes a version (§2.1, §2.2) ----------------------------------------------------------------------------

/** How a version made from a draft came to be, and from whom. `session` null: no session survives a launch (recovery). */
export interface DraftCommit {
  session: string | null;
  /** The document row's version the page read, for the optimistic check; null at launch. */
  version: number | null;
  source: 'editor-close' | 'editor-manual' | 'editor-recovered';
  note: string | null;
  /** At launch: the draft as the recovery listed it. One saved since is a live session's, and is left to it. */
  draftId?: string;
}

const extensionOf = (name: string): string => (name.includes('.') ? (name.toLowerCase().split('.').pop() ?? '') : '');

/** The document's name with the extension the editor gave the file, its label kept (§4); null when nothing changes. */
function swapExtension(name: string, from: string, to: string): string | null {
  const was = extensionOf(from);
  const now = extensionOf(to);
  if (was === '' || now === '' || was === now || !name.toLowerCase().endsWith(`.${was}`)) return null;
  const swapped = `${name.slice(0, name.length - was.length)}${now}`;
  return swapped !== name && [...swapped].length <= 255 ? swapped : null;
}

/** The note of a version made from a draft: «Da v3» first when the document moved while it was edited. */
function noteOf(moved: boolean, base: number, note: string | null): string | null {
  if (!moved) return note;
  return note === null ? `Da v${base}` : `Da v${base}: ${note}`;
}

/**
 * `POST /documents/:id/draft/commit`: the draft becomes a version, `editor-close` or `editor-manual`, with the lawyer's note.
 * The version is a new one on top: if the document moved while it was edited (a version was uploaded by hand), the note
 * begins «Da v3» and nothing is overwritten. Recorded as a version added.
 */
export function commitDraft(userId: string, id: string, input: z.infer<typeof commitDraftSchema>): Promise<DocumentDetail> {
  return recorded(userId, 'document_version_added', { ...versionFacts(), note: Boolean(input.note) }, async (seen) => {
    takeTurn(id, input.session, input.seq);
    return commitFromDraft(userId, id, { session: input.session, version: input.version, source: input.source, note: input.note ?? null }, seen);
  });
}

/**
 * The commit's work, also what the launch's recovery calls for each draft of a live document (`../documents/recoverDrafts.ts`).
 * The draft is read and decrypted, its bytes sealed again under the new version's id with their facts, the rows and the
 * draft's removal written in one transaction, and the draft's file removed after.
 */
export async function commitFromDraft(userId: string, id: string, options: DraftCommit, seen?: DocumentFacts<'document_version_added'>): Promise<DocumentDetail> {
  const store = requireWorkStore();
  const draft = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    if (options.version !== null) assertVersion(row.version, options.version);
    const found = await draftOf(tx, row.id);
    if (!found) throw new AppError(409, DRAFT_MISSING, 'document_draft_missing');
    if (options.draftId !== undefined && found.id !== options.draftId) throw new AppError(409, STALE_COPY, 'version_conflict');
    if (options.session !== null && holdOf(found, options.session, new Date()) !== 'mine') throw new AppError(409, HELD, 'document_held');
    await assertEditable(tx, row, await lastVersion(tx, row.id));
    return found;
  });
  let plain: Buffer;
  try {
    plain = await readVersionFile(store, draft.id, draft.wrappedKey);
  } catch (error) {
    return missingStoreFile(error);
  }
  const facts = fileFacts({ buffer: plain, originalname: draft.fileName, size: plain.length });
  if (seen) Object.assign(seen, seenFile(facts));
  const versionId = randomUUID();
  const wrappedKey = await storeFile(store, versionId, plain);
  let made: DocumentDetail;
  try {
    made = await inWork(userId, async (tx, registerId) => {
      const row = await liveDocument(tx, registerId, id);
      if (options.version !== null) assertVersion(row.version, options.version);
      const again = await draftOf(tx, row.id);
      // The draft was saved again (its id moves at every save: a hold's renewal does not move it), or discarded, while its file
      // was read: nothing is made from what was not asked.
      if (!again || again.id !== draft.id) throw new AppError(409, STALE_COPY, 'version_conflict');
      const last = await lastVersion(tx, row.id);
      const number = last.number + 1;
      if (seen) Object.assign(seen, { number, typeChanged: typeOf(last.fileName) !== seen.fileType });
      // `.doc`, `.odt` and `.rtf` come back as `.docx`: the document takes the new extension, its label kept (§4).
      const swapped = swapExtension(row.name, last.fileName, facts.fileName);
      const renamed = swapped === null ? {} : { name: swapped };
      if (seen) seen.renamed = 'name' in renamed;
      await tx.workDocumentVersion.create({
        data: {
          id: versionId, registerId, documentId: row.id, number, fileName: facts.fileName, size: facts.size, sha256: facts.sha256, wrappedKey, memberId: draft.memberId,
          note: noteOf(last.number > draft.baseNumber, draft.baseNumber, options.note), preview: facts.preview, pixels: facts.pixels, source: options.source, baseNumber: draft.baseNumber,
        },
      });
      assertUpdated((await tx.workDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...renamed, version: { increment: 1 } } })).count);
      assertUpdated((await tx.workDocumentDraft.deleteMany({ where: { id: draft.id } })).count);
      await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), { ...row, fileVersion: number - 1 }, { ...renamed, fileVersion: number });
      return detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: row.id } }));
    });
  } catch (error) {
    await removeVersionFile(store, versionId).catch(() => undefined);
    throw error;
  }
  // A draft's file that cannot be removed now is the orphans' sweep's at a later launch.
  await dropFile(store, draft.id);
  return made;
}

// --- A PDF's annotated copy (§5) -----------------------------------------------------------------------------------------

const ANNOTATED = ' (annotato).pdf';

/** «<name> (annotato).pdf»: the original's name without its `.pdf`, cut so that the whole stays within 255 characters. */
function copyName(name: string): string {
  const base = [...name.replace(/\.pdf$/i, '')].slice(0, 255 - [...ANNOTATED].length).join('').trimEnd();
  return `${base}${ANNOTATED}`;
}

/**
 * `POST /documents/:id/annotated-copy`: a new document in the same practice, folder, proceeding and event, `madeBy =
 * annotations`, whose version 1 is the exact bytes of version `number` of the original, sealed again under its own id.
 * Unique by original, version and kind: a second request, from another window, answers the copy already made (`created`
 * false). A copy of that version in the trash is not replaced by a new one: 409 `document_copy_trashed`, naming it.
 */
export async function annotatedCopy(userId: string, id: string, number: number): Promise<{ document: DocumentDetail; created: boolean }> {
  const store = requireWorkStore();
  const first = await inWork(userId, async (tx, registerId) => {
    const row = await liveDocument(tx, registerId, id);
    const version = await tx.workDocumentVersion.findFirst({ where: { documentId: row.id, number } });
    if (!version) throw new AppError(400, NO_SUCH_VERSION);
    if (row.madeBy === 'annotations') throw new AppError(409, NOT_A_COPY_SOURCE, 'document_not_editable');
    if (editorOfVersion(version) !== 'pdfcraft') throw new AppError(409, NOT_EDITABLE, 'document_not_editable');
    const existing = await copyOfVersion(tx, registerId, row.id, number);
    if (existing?.trashed) throw new CopyRefusal(409, COPY_TRASHED, 'document_copy_trashed', existing);
    if (existing) return { existing: await detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: existing.id } })) };
    return { existing: null, versionId: version.id, wrappedKey: version.wrappedKey, name: row.name };
  });
  if (first.existing) return { document: first.existing, created: false };
  let plain: Buffer;
  try {
    plain = await readVersionFile(store, first.versionId, first.wrappedKey);
  } catch (error) {
    return missingStoreFile(error);
  }
  const name = copyName(first.name);
  const facts = fileFacts({ buffer: plain, originalname: name, size: plain.length });
  const versionId = randomUUID();
  const wrappedKey = await storeFile(store, versionId, plain);
  try {
    const made = await inWork(userId, async (tx, registerId, selfMemberId) => {
      const row = await liveDocument(tx, registerId, id);
      // The original's version is still the one that was read (nothing deletes a version, but a document is deleted for good).
      if (!(await tx.workDocumentVersion.findFirst({ where: { id: first.versionId, documentId: row.id }, select: { id: true } }))) throw new AppError(400, NO_SUCH_VERSION);
      const existing = await copyOfVersion(tx, registerId, row.id, number);
      if (existing?.trashed) throw new CopyRefusal(409, COPY_TRASHED, 'document_copy_trashed', existing);
      if (existing) return { document: await detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: existing.id } })), created: false };
      const data = { name, folder: row.folder, date: todayRome(), proceedingId: row.proceedingId, eventId: row.eventId };
      const copy = await tx.workDocument.create({ data: { ...data, registerId, practiceId: row.practiceId, copyOfId: row.id, copyOfNumber: number, madeBy: 'annotations' } });
      await tx.workDocumentVersion.create({
        data: {
          id: versionId, registerId, documentId: copy.id, number: 1, fileName: name, size: facts.size, sha256: facts.sha256, wrappedKey, memberId: selfMemberId,
          preview: facts.preview, pixels: facts.pixels, source: 'copy', baseNumber: number,
        },
      });
      const where = await around(tx, [row]);
      const { proceedingId: _p, eventId: _e, ...logged } = data;
      await logDocument(tx, registerId, await practiceCodeOf(tx, row.practiceId), null, {
        ...logged,
        madeBy: 'annotations',
        proceeding: row.proceedingId === null ? null : (where.proceedings.get(row.proceedingId) ?? null),
        event: row.eventId === null ? null : (where.events.get(row.eventId) ?? null),
        fileVersion: 1,
      });
      return { document: await detail(tx, copy), created: true };
    });
    if (!made.created) await removeVersionFile(store, versionId).catch(() => undefined);
    return made;
  } catch (error) {
    await removeVersionFile(store, versionId).catch(() => undefined);
    // Two requests at once: the other made the copy between the check and the write.
    if (isUnique(error)) {
      return inWork(userId, async (tx, registerId) => {
        const row = await liveDocument(tx, registerId, id);
        const existing = await copyOfVersion(tx, registerId, row.id, number);
        if (!existing) throw error;
        if (existing.trashed) throw new CopyRefusal(409, COPY_TRASHED, 'document_copy_trashed', existing);
        return { document: await detail(tx, await tx.workDocument.findUniqueOrThrow({ where: { id: existing.id } })), created: false };
      });
    }
    throw error;
  }
}

