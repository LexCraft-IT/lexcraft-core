import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../middleware/errorHandler';
import { extensionRefusal, refusalCode } from './read';
import { excelRefusal } from './refusals';

/**
 * The only way Work writes a file the lawyer chose (spec §5.7, §5.8, §5.10). The path comes from the shell's native
 * dialog, never from the page (`pick.ts`); this module is where the server confines itself to it.
 *
 * - **The path** is absolute, has no `..` segment and ends in `.xlsx` (`assertWorkbookPath`).
 * - **One file is written, atomically**: a temporary sibling in the same folder (created exclusively, so nothing that is
 *   already there is written through), its content flushed to disk, then renamed over the target. A crash or a failure
 *   leaves the old file as it was, or none, never half of a new one; the temporary file is removed on any failure. It is
 *   private (0600) until complete; replacing a file keeps that file's permissions, a new file stays 0600 (POSIX).
 * - **A symbolic link at the target is refused**, and so is anything that is not a regular file. The rename replaces a link,
 *   it never follows it, so a link made between the check and the rename is not written through either; the check runs
 *   again just before the rename.
 * - **Every message is fixed text.** An error of the operating system names the path, and a folder's name may be a client's,
 *   so none of it is repeated or logged.
 */

export const PATH_COPY = 'Il file scelto non è utilizzabile: serve un percorso assoluto che termina con .xlsx.';

/** The path the shell chose, checked: absolute, no `..`, a name that ends in `.xlsx`. Anything else is a 409. */
export function assertWorkbookPath(target: unknown): string {
  if (typeof target !== 'string' || target === '' || target.length > 4096 || target.includes('\0')) throw excelRefusal('excel_path', PATH_COPY);
  if (!path.isAbsolute(target) || target.split(/[\\/]/).includes('..')) throw excelRefusal('excel_path', PATH_COPY);
  const base = path.basename(target);
  if (base.length <= '.xlsx'.length || !base.toLowerCase().endsWith('.xlsx')) throw excelRefusal('excel_path', PATH_COPY);
  return target;
}

export const ZIP_PATH_COPY = 'Il file scelto non è utilizzabile: serve un percorso assoluto che termina con .zip.';

/** A path the shell chose for an archive of «Esporta tutto» or «Importa tutto»: absolute, no `..`, a name that ends in `.zip`. */
export function assertZipPath(target: unknown): string {
  if (typeof target !== 'string' || target === '' || target.length > 4096 || target.includes('\0')) throw excelRefusal('excel_path', ZIP_PATH_COPY);
  if (!path.isAbsolute(target) || target.split(/[\\/]/).includes('..')) throw excelRefusal('excel_path', ZIP_PATH_COPY);
  const base = path.basename(target);
  if (base.length <= '.zip'.length || !base.toLowerCase().endsWith('.zip')) throw excelRefusal('excel_path', ZIP_PATH_COPY);
  return target;
}

/**
 * The path the shell chose to read, checked: absolute, no `..`, a name that ends in `.xlsx`. A macro or binary format
 * (`.xlsm`, `.xlsb`, `.xls`) is refused with its reason, which is what the lawyer needs to hear.
 */
export function assertOpenPath(target: unknown): string {
  if (typeof target !== 'string' || target === '' || target.length > 4096 || target.includes('\0')) throw excelRefusal('excel_path', PATH_COPY);
  if (!path.isAbsolute(target) || target.split(/[\\/]/).includes('..')) throw excelRefusal('excel_path', PATH_COPY);
  const base = path.basename(target);
  const reason = extensionRefusal(base);
  if (reason) throw excelRefusal(refusalCode(reason), reason);
  if (base.length <= '.xlsx'.length || !base.toLowerCase().endsWith('.xlsx')) throw excelRefusal('excel_path', PATH_COPY);
  return target;
}

/** The target as it is on disk: absent (null) or a regular file, whose stat is answered; a link or any other kind of entry is refused. */
function checkTarget(target: string): fs.Stats | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink()) throw excelRefusal('excel_link', 'Il file scelto è un collegamento: sceglierne uno vero.');
  if (!stat.isFile()) throw excelRefusal('excel_path', target.toLowerCase().endsWith('.zip') ? ZIP_PATH_COPY : PATH_COPY);
  return stat;
}

/** What the operating system's refusal means for the lawyer, in fixed words. */
function explain(error: unknown): AppError {
  if (error instanceof AppError) return error;
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return excelRefusal('excel_missing', 'La cartella scelta non esiste.');
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return excelRefusal('excel_denied', 'Non è possibile scrivere nella cartella o nel file scelto.');
    case 'EBUSY':
      return excelRefusal('excel_in_use', 'Il file è aperto in un altro programma: chiuderlo e riprovare.');
    case 'ENOSPC':
      return excelRefusal('excel_no_space', "Non c'è spazio sufficiente sul disco.");
    default:
      return excelRefusal('excel_write_failed', 'Scrittura del file non riuscita.', 500);
  }
}

/**
 * Writes `data` to `target`, which `assertWorkbookPath` has accepted, as the module's comment says. Replaces a regular file,
 * creates a missing one in an existing folder.
 */
export function writeFileAtomic(target: string, data: Uint8Array): void {
  const dir = path.dirname(target);
  let temp: string | null = null;
  try {
    if (!fs.statSync(dir).isDirectory()) throw excelRefusal('excel_missing', 'La cartella scelta non esiste.');
    const existing = checkTarget(target);
    temp = path.join(dir, `.lexcraft-${crypto.randomBytes(8).toString('hex')}.tmp`);
    // `wx`: created exclusively, so nothing already there (not even a link) is opened. Private until it is complete (0600).
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      // Replacing a file keeps its permissions (POSIX; Windows has no such mode). A new file stays 0600: the lawyer widens
      // it if he shares it, nobody else is given a client's register by default.
      if (existing && process.platform !== 'win32') fs.fchmodSync(fd, existing.mode & 0o7777);
      for (let written = 0; written < data.length; ) written += fs.writeSync(fd, data, written, data.length - written);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const replacing = checkTarget(target) !== null;
    renameReplacing(temp, target, replacing);
    temp = null;
    syncFolder(dir);
  } catch (error) {
    throw explain(error);
  } finally {
    if (temp !== null) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // Already gone, or not ours to remove any more: nothing else to do.
      }
    }
  }
}

/**
 * The rename that puts the file in place. On Windows a file open in Excel, or held a moment by OneDrive or the indexer,
 * refuses to be replaced with EPERM or EACCES as often as with EBUSY: the rename is tried again for about a second, then
 * said to be a file in use, which is what it nearly always is.
 */
function renameReplacing(temp: string, target: string, replacing: boolean): void {
  const held = new Set(['EPERM', 'EACCES', 'EBUSY']);
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (process.platform !== 'win32' || !replacing || !held.has(code)) throw error;
      if (attempt >= 9) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** Flushes the folder's entry so the rename itself survives a crash (not possible on Windows, where it is skipped). */
function syncFolder(dir: string): void {
  if (process.platform === 'win32') return;
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // The file is in place; only the folder's own flush failed.
  }
}

/**
 * For a file written as a stream (the archive of «Esporta tutto», `archive/export.ts`): a temporary name beside `target`,
 * in its folder, which must exist; the caller creates it exclusively, writes it whole, then calls `placeFile`. A link at
 * the target is refused before anything is written.
 */
export function tempBeside(target: string): string {
  const dir = path.dirname(target);
  try {
    if (!fs.statSync(dir).isDirectory()) throw excelRefusal('excel_missing', 'La cartella scelta non esiste.');
    checkTarget(target);
  } catch (error) {
    throw explain(error);
  }
  return path.join(dir, `.lexcraft-${crypto.randomBytes(8).toString('hex')}.tmp`);
}

/** Puts a complete temporary file in place of `target`, as `writeFileAtomic` does with its own. */
export function placeFile(temp: string, target: string): void {
  try {
    const existing = checkTarget(target);
    if (existing && process.platform !== 'win32') fs.chmodSync(temp, existing.mode & 0o7777);
    renameReplacing(temp, target, checkTarget(target) !== null);
    syncFolder(path.dirname(target));
  } catch (error) {
    throw explain(error);
  }
}

/** An error of writing such a file, in the lawyer's words. */
export const writeRefusal = (error: unknown): AppError => explain(error);
