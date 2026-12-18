import { createHash, randomUUID } from 'node:crypto';
import { mkdir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { removeBlob, storeConfig, writeBlob } from '../../pratica/fileStore';
import { recordActivity, type ActivityData } from '../activity';
import { ensureCatalogue } from '../catalogueSeed';
import { chunks } from '../chunks';
import { workDb } from '../db';
import { removeVersionFile, workStore, writeVersionFile } from '../documents/store';
import { requestPickWithSaved } from '../excel/pick';
import { inWork, type WorkTx } from '../service/common';
import { AesZipReader, ZipFormatError, ZipIntegrityError, ZipPasswordError } from './aesZip';
import { adaptWork, WorkFormatError, type WorkArchive } from './format';
import { releaseArchiveLock, takeArchiveLock } from './lock';
import { archiveRefusal, archiveResultOf } from './refusals';
import { EXPORTED_MODELS, PROFILE, type ExportedModel } from './tables';

/**
 * «Importa tutto» (spec 2026-12-17-desktop-export-all-design.md, «Importa tutto»; plan 2026-12-18): an archive of
 * «Esporta tutto» brought into an app whose Work is empty.
 *
 * 1. The preview: the shell's «Open» dialog, the archive opened in strict mode (every entry encrypted, every name safe and
 *    given once), `lexcraft-work.json` read and brought to the current format (`format.ts`), every file read through and
 *    checked against the `sha256` its row holds. Nothing is written; what it found is held for 15 minutes.
 * 2. The apply: the files first, each encrypted again with this computer's keys under the id of its row, which no row
 *    points to yet; then ONE transaction that checks again that Work is empty, clears what first start made (the main
 *    register, the firm, the self member, the catalogue's rules and their log), writes every row as it was (ids kept,
 *    `"<profile>"` made this profile) and adds the catalogue's rules the archive lacks. If anything fails, the files
 *    written are removed and Work is as it was.
 *
 * «Empty» is strict (`isEmptyWork`): every Work table holds nothing but what first start made, unchanged since (version
 * 1). A letterhead, a template, a rule of the firm, a holiday, a member, an edit of the firm's data: anything the lawyer
 * did here refuses the import, which would otherwise replace it without a word.
 *
 * The one-time steps (`WorkUpgrade`) stay this computer's: they have run on an empty file, so the archive's rows must
 * be in the shape the steps leave. An archive of an app older than a step is brought up by a format adapter (`format.ts`).
 *
 * The password lives in the held preview only, never on disk or in a log. Messages are fixed Italian text.
 */

/** The password typed, or `useSaved`: the one the shell's keychain keeps for an archive of the chosen file's name. */
export const previewArchiveSchema = z
  .object({ password: z.string().min(1).max(4096).optional(), useSaved: z.literal(true).optional() })
  .strict()
  .refine((body) => (body.password === undefined) !== (body.useSaved === undefined), { message: 'Scrivere la password, o usare quella salvata.' });
export const applyArchiveSchema = z.object({}).strict();

const HOLD_MS = 15 * 60_000;
/** `lexcraft-work.json` past this is refused: far above any firm's Work (a register of 10,000 events is a few MB). */
const MAX_JSON_BYTES = 128 * 1024 * 1024;
/** The transaction of the apply: the whole of Work, written at once into an app nobody is using. */
const APPLY_TX = { timeout: 10 * 60_000, maxWait: 60_000 } as const;
/** Json columns that may hold null: Prisma writes those as `DbNull`, never as a JSON `null`. */
export const NULLABLE_JSON: Partial<Record<ExportedModel, readonly string[]>> = { DossierItem: ['content'] };

type Held = { id: string; userId: string; path: string; size: number; mtimeMs: number; password: string; work: WorkArchive; until: number };
let held: Held | null = null;

/** What the page shows before the import: counts by kind, never a name. */
export type ImportPreview = {
  previewId: string;
  exportedAt: string;
  appVersion: string | null;
  formatVersion: number;
  counts: Record<string, number>;
  badFiles: number;
  canApply: boolean;
};

const live = (rows: Array<Record<string, unknown>>) => rows.filter((row) => row.deletedAt == null).length;

export function countsOf(work: WorkArchive): Record<string, number> {
  const t = work.tables;
  return {
    practices: live(t.WorkPractice.rows),
    proceedings: live(t.WorkProceeding.rows),
    events: live(t.WorkEvent.rows),
    subjects: live(t.WorkSubject.rows),
    documents: work.files.filter((file) => file.kind === 'document').length,
    attiFiles: work.files.filter((file) => file.kind === 'atto').length,
    feeDocuments: live(t.WorkFeeDocument.rows),
    entries: live(t.WorkEntry.rows),
    quotes: live(t.WorkQuote.rows),
    tasks: t.Task.rows.filter((row) => row.deletedAt == null).length,
    trashed: EXPORTED_MODELS.reduce((sum, model) => sum + t[model].rows.filter((row) => row.deletedAt != null).length, 0),
  };
}

/** What first start makes, untouched: one main register, one firm, its self member, the catalogue's rules (and the log). */
const FIRST_START: Partial<Record<ExportedModel, (tx: WorkTx, userId: string) => Promise<number>>> = {
  WorkRegister: (tx, userId) => tx.workRegister.count({ where: { NOT: { userId, kind: 'main', parentId: null, deletedAt: null } } }),
  WorkOrganisation: (tx) => tx.workOrganisation.count({ where: { version: { not: 1 } } }).then(async (edited) => edited + Math.max(0, (await tx.workOrganisation.count()) - 1)),
  WorkMember: (tx, userId) => tx.workMember.count({ where: { OR: [{ userId: { not: userId } }, { userId: null }, { version: { not: 1 } }] } }),
  WorkRule: (tx) => tx.workRule.count({ where: { OR: [{ origin: { notIn: ['lexcraft', 'example'] } }, { version: { not: 1 } }] } }),
  WorkChange: async () => 0,
};

const WORK_TABLES = EXPORTED_MODELS.filter((model) => model.startsWith('Work'));

/** Whether Work holds anything but what first start made (`FIRST_START`), in any of its tables. */
export async function isEmptyWork(tx: WorkTx, userId: string): Promise<boolean> {
  for (const model of WORK_TABLES) {
    const beyond = FIRST_START[model];
    const count = beyond ? await beyond(tx, userId) : await (tx as unknown as Record<string, { count: () => Promise<number> }>)[model.charAt(0).toLowerCase() + model.slice(1)].count();
    if (count > 0) return false;
  }
  return true;
}

const NOT_EMPTY = 'Si importa solo in un’app appena installata: questa ha già pratiche, soggetti, contabilità o impostazioni dello studio.';

async function assertEmpty(userId: string): Promise<void> {
  if (!(await inWork(userId, (tx) => isEmptyWork(tx, userId)))) throw archiveRefusal('archive_not_empty', NOT_EMPTY);
}

const NOT_ARCHIVE = 'Il file scelto non è un archivio di «Esporta tutto», o è danneggiato.';
const WRONG_PASSWORD = 'La password non apre l’archivio.';

async function openArchive(path: string, password: string): Promise<AesZipReader> {
  let reader: AesZipReader;
  try {
    reader = await AesZipReader.open(path, password, { strict: true });
  } catch (error) {
    if (error instanceof ZipFormatError) throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
    throw archiveRefusal('archive_unreadable', 'Il file scelto non si legge.');
  }
  if (!(await reader.checkPassword().catch(() => false))) {
    await reader.close();
    throw archiveRefusal('archive_wrong_password', WRONG_PASSWORD, 400);
  }
  return reader;
}

async function readWork(reader: AesZipReader, localMigration: string | null): Promise<WorkArchive> {
  const entry = reader.entry('lexcraft-work.json');
  if (!entry) throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
  let text: string;
  try {
    text = (await reader.read(entry, MAX_JSON_BYTES)).toString('utf8');
  } catch (error) {
    if (error instanceof ZipPasswordError) throw archiveRefusal('archive_wrong_password', WRONG_PASSWORD, 400);
    throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
  }
  try {
    return adaptWork(JSON.parse(text), localMigration);
  } catch (error) {
    if (error instanceof WorkFormatError) throw archiveRefusal(error.code, error.message);
    throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
  }
}

/** A file of the archive, whole and checked: its MAC by the reader, its size and its `sha256` against the index. */
async function readChecked(reader: AesZipReader, file: WorkArchive['files'][number]): Promise<Buffer | null> {
  const entry = reader.entry(file.entry);
  if (!entry || entry.size !== file.size) return null;
  try {
    const data = await reader.read(entry, file.size);
    return createHash('sha256').update(data).digest('hex') === file.sha256.toLowerCase() ? data : null;
  } catch (error) {
    // An entry another password opens (an archive put together again elsewhere) is a file that does not match.
    if (error instanceof ZipIntegrityError || error instanceof ZipFormatError || error instanceof ZipPasswordError) return null;
    throw error;
  }
}

async function lastLocalMigration(): Promise<string | null> {
  try {
    const rows = await workDb.$queryRawUnsafe<Array<{ name: string | null }>>('SELECT max("name") AS "name" FROM "_lexcraft_migrations"');
    return rows[0]?.name ?? null;
  } catch {
    return null;
  }
}

type ImportEvent = ActivityData<'archive_imported'>;
const emptyEvent = (step: ImportEvent['step']): ImportEvent => ({ step, result: 'failed', formatVersion: 0, practices: 0, documents: 0, attiFiles: 0, rows: 0, badFiles: 0, ms: 0 });

async function record(userId: string, event: ImportEvent): Promise<void> {
  const register = await workDb.workRegister.findFirst({ where: { userId, kind: 'main' }, select: { id: true } }).catch(() => null);
  if (register) await recordActivity(workDb, register.id, 'archive_imported', event);
}

export async function previewArchiveImport(userId: string, input: z.infer<typeof previewArchiveSchema>): Promise<ImportPreview> {
  takeArchiveLock();
  const event = emptyEvent('preview');
  const started = performance.now();
  try {
    held = null;
    await assertEmpty(userId);
    // A name for the dialog to propose (the shell reads only a plain .zip name); it may preselect it or not.
    const picked = await requestPickWithSaved({ mode: 'open', name: 'LexCraft-tutto.zip', ext: 'zip', cancelled: 'Importazione annullata.' });
    const chosen = picked.path;
    const password = input.password ?? picked.saved;
    if (!password) throw archiveRefusal('archive_no_saved_password', 'Nel portachiavi di questo computer non c’è una password per un archivio con questo nome: scriverla.', 400);
    const reader = await openArchive(chosen, password);
    try {
      const work = await readWork(reader, await lastLocalMigration());
      let badFiles = 0;
      for (const file of work.files) if ((await readChecked(reader, file)) === null) badFiles += 1;
      const counts = countsOf(work);
      const info = await stat(chosen);
      const id = randomUUID();
      held = { id, userId, path: chosen, size: info.size, mtimeMs: info.mtimeMs, password, work, until: Date.now() + HOLD_MS };
      Object.assign(event, { result: 'done', formatVersion: work.version, practices: counts.practices, documents: counts.documents, attiFiles: counts.attiFiles, rows: rowCount(work), badFiles });
      return { previewId: id, exportedAt: work.exportedAt, appVersion: work.appVersion, formatVersion: work.version, counts, badFiles, canApply: badFiles === 0 };
    } finally {
      await reader.close();
    }
  } catch (error) {
    event.result = archiveResultOf(error);
    throw error;
  } finally {
    event.ms = Math.round(performance.now() - started);
    await record(userId, event);
    releaseArchiveLock();
  }
}

const rowCount = (work: WorkArchive): number => EXPORTED_MODELS.reduce((sum, model) => sum + work.tables[model].rows.length, 0);

/** A row of the archive as the database takes it: instants and bytes revived, the profile made this one, null JSON as `DbNull`. */
export function revive(model: ExportedModel, row: Record<string, unknown>, dates: readonly string[], bytes: readonly string[], userId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const jsonNulls = NULLABLE_JSON[model] ?? [];
  for (const [column, value] of Object.entries(row)) {
    if (value === PROFILE) out[column] = userId;
    else if (value !== null && typeof value === 'object') out[column] = profileAt(value, userId);
    else if (value === null) out[column] = jsonNulls.includes(column) ? Prisma.DbNull : null;
    else if (dates.includes(column) && typeof value === 'string') out[column] = new Date(value);
    else if (bytes.includes(column) && typeof value === 'string') out[column] = Buffer.from(value, 'base64');
    else out[column] = value;
  }
  return out;
}

/** A JSON column's value with every `"<profile>"`, at any depth, made this profile's id. */
function profileAt(value: unknown, userId: string): unknown {
  if (value === PROFILE) return userId;
  if (Array.isArray(value)) return value.map((item) => profileAt(item, userId));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, profileAt(item, userId)]));
  return value;
}


type Delegate = { createMany: (args: { data: unknown[] }) => Promise<unknown>; deleteMany: (args?: unknown) => Promise<unknown> };
const delegate = (tx: WorkTx, model: ExportedModel): Delegate => (tx as unknown as Record<string, Delegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

/** Writes every row, in one transaction, after clearing what first start made. */
async function writeRows(userId: string, work: WorkArchive, keys: Map<string, Buffer>): Promise<void> {
  await workDb.$transaction(async (tx) => {
    // Again, in the transaction: while the files were written, an AI application or another window could have written.
    if (!(await isEmptyWork(tx as WorkTx, userId))) throw archiveRefusal('archive_not_empty', NOT_EMPTY);
    // Rows go in table by table; a table that points to itself (a branch register, an event's origin) needs the check at
    // the commit, which SQLite does when asked (and forgets at the commit or the rollback).
    await tx.$executeRawUnsafe('PRAGMA defer_foreign_keys = ON');
    // What first start made, and nothing else (`isEmptyWork` has just said so).
    for (const model of [...WORK_TABLES].reverse()) await delegate(tx, model).deleteMany({});
    for (const model of EXPORTED_MODELS) {
      const table = work.tables[model];
      const rows = table.rows.map((row) => {
        const revived = revive(model, row, table.dates, table.bytes, userId);
        if (model === 'WorkDocumentVersion') revived.wrappedKey = keys.get(String(row.id));
        if (model === 'PraticaFile') revived.chiaveCifrata = keys.get(String(row.id));
        return revived;
      });
      for (const part of chunks(rows, 200)) await delegate(tx, model).createMany({ data: part });
    }
    await ensureCatalogue(tx as WorkTx);
  }, APPLY_TX);
}

export async function applyArchiveImport(userId: string, previewId: string): Promise<{ imported: true; counts: Record<string, number> }> {
  takeArchiveLock();
  const event = emptyEvent('apply');
  const started = performance.now();
  const written: Array<() => Promise<void>> = [];
  try {
    const current = held;
    if (current && current.until < Date.now()) held = null;
    if (!current || current.id !== previewId || current.userId !== userId || current.until < Date.now()) {
      throw archiveRefusal('archive_preview_gone', 'L’anteprima non c’è più: sceglierne di nuovo l’archivio.');
    }
    const info = await stat(current.path).catch(() => null);
    if (!info || info.size !== current.size || info.mtimeMs !== current.mtimeMs) {
      throw archiveRefusal('archive_preview_gone', 'L’archivio è cambiato dopo l’anteprima: sceglierlo di nuovo.');
    }
    await assertEmpty(userId);
    const work = current.work;
    Object.assign(event, { formatVersion: work.version, ...pick(countsOf(work)), rows: rowCount(work) });
    const documentStore = workStore();
    const attiStore = storeConfig();
    if ((work.files.some((file) => file.kind === 'document') && !documentStore) || (work.files.some((file) => file.kind === 'atto') && !attiStore)) {
      throw archiveRefusal('archive_no_store', 'L’archivio dei documenti di questo computer non è disponibile.', 503);
    }
    // The files' room, before the first is written: what the index declares, and a tenth more for the encryption and the disk.
    const needed = work.files.reduce((sum, file) => sum + file.size, 0) * 1.1;
    for (const store of [documentStore?.dir, attiStore?.dir]) {
      if (!store || needed === 0) continue;
      await mkdir(store, { recursive: true, mode: 0o700 });
      const room = await statfs(store).then((info) => info.bavail * info.bsize).catch(() => Number.POSITIVE_INFINITY);
      if (room < needed) throw archiveRefusal('archive_no_room', "Non c'è spazio sufficiente sul disco per i documenti dell’archivio.", 507);
    }
    const attoRows = new Map(work.tables.PraticaFile.rows.map((row) => [String(row.id), row]));
    const keys = new Map<string, Buffer>();
    const reader = await openArchive(current.path, current.password);
    try {
      for (const file of work.files) {
        const data = await readChecked(reader, file);
        if (data === null) throw archiveRefusal('archive_file_missing', 'Un documento dell’archivio non corrisponde a quello esportato: l’importazione non è stata fatta.');
        // A file already in a store under that id is not this archive's to replace (an archive made up to overwrite one).
        if (await stored(file, userId, documentStore?.dir, attoRows)) throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
        if (file.kind === 'document' && documentStore) {
          keys.set(file.id, await writeVersionFile(documentStore, file.id, data));
          written.push(() => removeVersionFile(documentStore, file.id));
        } else if (file.kind === 'atto' && attiStore) {
          const row = attoRows.get(file.id);
          if (!row) throw archiveRefusal('archive_not_archive', NOT_ARCHIVE);
          const ids = { userId, dossierId: String(row.dossierId), fileId: file.id };
          keys.set(file.id, await writeBlob(attiStore, ids, data));
          written.push(() => removeBlob(attiStore.dir, { id: file.id, userId, dossierId: ids.dossierId }));
        }
      }
    } finally {
      await reader.close();
    }
    await writeRows(userId, work, keys);
    written.length = 0;
    held = null;
    event.result = 'done';
    return { imported: true, counts: countsOf(work) };
  } catch (error) {
    for (const remove of written.reverse()) await remove().catch(() => undefined);
    event.result = archiveResultOf(error);
    if (error instanceof AppError) throw error;
    throw archiveRefusal('archive_import_failed', 'L’importazione non è riuscita: Work è rimasto com’era.', 500);
  } finally {
    event.ms = Math.round(performance.now() - started);
    await record(userId, event);
    releaseArchiveLock();
  }
}

/** Whether a file with that id is in this computer's store already. */
async function stored(file: WorkArchive['files'][number], userId: string, documents: string | undefined, attoRows: Map<string, Record<string, unknown>>): Promise<boolean> {
  const config = storeConfig();
  const where =
    file.kind === 'document'
      ? documents && path.join(documents, file.id)
      : config && attoRows.get(file.id) && path.join(config.dir, userId, String(attoRows.get(file.id)?.dossierId), file.id);
  return where ? stat(where).then(() => true, () => false) : false;
}

const pick = (counts: Record<string, number>) => ({ practices: counts.practices, documents: counts.documents, attiFiles: counts.attiFiles });
