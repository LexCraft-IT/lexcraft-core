import { createHash } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { accountExportData } from '../../controllers/authController';
import { AppError } from '../../middleware/errorHandler';
import { readBlob, storeConfig } from '../../pratica/fileStore';
import { recordActivity, type ActivityData } from '../activity';
import { workDb } from '../db';
import { readVersionFile, workStore } from '../documents/store';
import { placeFile, tempBeside, writeRefusal } from '../excel/file';
import { requestPick, tellShell } from '../excel/pick';
import { WorkbookTooLargeError, writeWorkbook } from '../excel/xlsx';
import { inWork, todayRome } from '../service/common';
import { AesZipWriter } from './aesZip';
import { collectArchive, type ArchiveFile, type Collected } from './collect';
import { noticeText } from './leggimi';
import { passwordProblem } from './passwords';
import { takeArchiveLock, releaseArchiveLock } from './lock';
import { archiveRefusal, archiveResultOf } from './refusals';
import { EXPORTED_MODELS } from './tables';

/**
 * «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md; plan 2026-12-18-desktop-export-all.md): one encrypted
 * zip, written where the lawyer chose in the shell's dialog, with all of Work (`lexcraft-work.json`), the documents
 * decrypted, the register as a workbook, the notice and the profile's own data.
 *
 * - The password is checked before the dialog opens (`passwords.ts`) and lives only in this request; after the archive is
 *   in place it goes to the shell's keychain if, and only if, the lawyer asked (`LEXCRAFT_ARCHIVE_PASSWORD`).
 * - The rows are read in one transaction, then the files one at a time, each checked against its `sha256`: a file that
 *   does not read or does not match refuses the whole export, never an archive without it.
 * - The archive is written under a temporary name beside the target and put in place when complete; any failure removes it.
 * - One export at a time. Messages are fixed Italian text; the typed event holds counts only.
 */

export const exportArchiveSchema = z.object({ password: z.string().max(4096), savePassword: z.boolean().optional() }).strict();
export const checkPasswordSchema = z.object({ password: z.string().max(4096) }).strict();

/** The name the dialog proposes: a date and nothing of the firm or a client. */
export const archiveName = (today: string): string => `LexCraft-tutto-${today}.zip`;

/** Files that are compressed already: stored as they are, not deflated again. */
const COMPRESSED = new Set(['pdf', 'p7m', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'zip', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'mp3', 'm4a', 'mp4', 'mov', 'eml', 'msg']);

declare const __LEXCRAFT_CORE_VERSION__: string | undefined;
const APP_VERSION = typeof __LEXCRAFT_CORE_VERSION__ === 'string' ? __LEXCRAFT_CORE_VERSION__ : null;

/** The line that asks the shell to keep the password (`src/local/main.ts` documents it). */
export const keychainLine = (name: string, password: string): string =>
  `LEXCRAFT_ARCHIVE_PASSWORD name=${Buffer.from(name, 'utf8').toString('base64')} secret=${Buffer.from(password, 'utf8').toString('base64')}\n`;

/** `lexcraft-work.json`, a table at a time. */
function* workJson(collected: Collected, exportedAt: Date): Generator<string> {
  // Where each file is in the archive, by the id of its row: the import reads them by this, never by working the names out.
  const files = collected.files.map((file) => ({ kind: file.kind, id: file.id, entry: file.entry, sha256: file.sha256, size: file.size }));
  const head = { format: 'lexcraft-work', version: 1, exportedAt: exportedAt.toISOString(), appVersion: APP_VERSION, migration: collected.migration, files };
  yield `${JSON.stringify(head).slice(0, -1)},"tables":{`;
  let first = true;
  for (const model of EXPORTED_MODELS) {
    yield `${first ? '' : ','}${JSON.stringify(model)}:${JSON.stringify(collected.tables[model])}`;
    first = false;
  }
  yield '}}';
}

const textChunks = (parts: Iterable<string>): Iterable<Uint8Array> => ({
  *[Symbol.iterator]() {
    for (const part of parts) yield Buffer.from(part, 'utf8');
  },
});

const FILE_UNREADABLE = 'Un documento delle pratiche non si legge su questo computer: l’archivio non è stato scritto.';

/** A file of the archive, decrypted from this computer's store and checked against the `sha256` its row holds. */
async function readFile(file: ArchiveFile): Promise<Buffer> {
  let plain: Buffer;
  try {
    if (file.kind === 'document') {
      const store = workStore();
      if (!store) throw archiveRefusal('archive_no_store', 'L’archivio dei documenti di questo computer non è disponibile.', 503);
      plain = await readVersionFile(store, file.id, file.wrappedKey);
    } else {
      const config = storeConfig();
      if (!config) throw archiveRefusal('archive_no_store', 'L’archivio dei documenti di questo computer non è disponibile.', 503);
      plain = await readBlob(config, { id: file.id, userId: file.userId, dossierId: file.dossierId, chiaveCifrata: file.chiaveCifrata });
    }
  } catch (error) {
    if (error instanceof AppError && error.code === 'archive_no_store') throw error;
    throw archiveRefusal('archive_file_missing', FILE_UNREADABLE);
  }
  if (createHash('sha256').update(plain).digest('hex') !== file.sha256.toLowerCase()) throw archiveRefusal('archive_file_missing', FILE_UNREADABLE);
  return plain;
}

export async function exportArchive(userId: string, input: z.infer<typeof exportArchiveSchema>): Promise<{ written: true; name: string; practices: number; documents: number; attiFiles: number; keychain: boolean }> {
  const problem = passwordProblem(input.password);
  if (problem) throw archiveRefusal('archive_password', problem, 400);
  takeArchiveLock();
  const event: ActivityData<'archive_exported'> = { result: 'failed', rows: 0, practices: 0, documents: 0, attiFiles: 0, kilobytes: 0, workbook: false, keychain: false, ms: 0 };
  let chosenAt: number | null = null;
  let registerId: string | null = null;
  let temp: string | null = null;
  let writer: AesZipWriter | null = null;
  try {
    // Work answers before the dialog: a file not ready is said before the lawyer picks a place.
    registerId = await inWork(userId, async (_tx, id) => id);
    const target = await requestPick({ mode: 'save', name: archiveName(todayRome()), ext: 'zip', cancelled: 'Esportazione annullata.' });
    chosenAt = performance.now();
    const exportedAt = new Date();
    const collected = await collectArchive(userId, todayRome());
    event.rows = EXPORTED_MODELS.reduce((sum, model) => sum + collected.tables[model].rows.length, 0);
    event.practices = collected.tables.WorkPractice.rows.length;
    event.documents = collected.files.filter((file) => file.kind === 'document').length;
    event.attiFiles = collected.files.length - event.documents;

    let workbook: Uint8Array | null = null;
    try {
      workbook = writeWorkbook(collected.workbook);
    } catch (error) {
      if (!(error instanceof WorkbookTooLargeError)) throw error;
    }
    event.workbook = workbook !== null;
    const user = await workDb.user.findUnique({ where: { id: userId }, select: { id: true, username: true, email: true } });
    const personal = user ? await accountExportData(user) : null;

    temp = tempBeside(target);
    try {
      writer = await AesZipWriter.create(temp, input.password);
    } catch (error) {
      temp = null; // nothing was created: never remove what another made
      throw writeRefusal(error);
    }
    try {
      await writer.add('LEGGIMI.txt', noticeText({ exportedAt, appVersion: APP_VERSION, practices: collected.practices, files: collected.files, workbook: workbook !== null }), { modified: exportedAt });
      await writer.add('lexcraft-work.json', textChunks(workJson(collected, exportedAt)), { modified: exportedAt });
      if (workbook) await writer.add('scadenzario.xlsx', workbook, { compress: false, modified: exportedAt });
      if (personal) await writer.add('dati-personali.json', JSON.stringify(personal, null, 2), { modified: exportedAt });
      for (const file of collected.files) {
        const plain = await readFile(file);
        await writer.add(file.entry, plain, { compress: !COMPRESSED.has(path.extname(file.entry).slice(1)), modified: file.at });
      }
      await writer.close();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw writeRefusal(error);
    }
    writer = null;
    placeFile(temp, target);
    temp = null;
    event.kilobytes = Math.ceil((await stat(target)).size / 1024);
    if (input.savePassword === true) event.keychain = tellShell(keychainLine(path.basename(target), input.password));
    event.result = 'done';
    return { written: true, name: path.basename(target), practices: event.practices, documents: event.documents, attiFiles: event.attiFiles, keychain: event.keychain };
  } catch (error) {
    event.result = archiveResultOf(error);
    throw error;
  } finally {
    const open = writer as AesZipWriter | null;
    if (open) await open.abort().catch(() => undefined);
    else if (temp) await rm(temp, { force: true }).catch(() => undefined);
    event.ms = chosenAt === null ? 0 : Math.round(performance.now() - chosenAt);
    if (registerId) await recordActivity(workDb, registerId, 'archive_exported', event);
    releaseArchiveLock();
  }
}
