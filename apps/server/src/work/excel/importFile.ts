import fs from 'node:fs';
import { AppError } from '../../middleware/errorHandler';
import { PATH_COPY } from './file';
import { MAX_FILE_BYTES, REFUSALS } from './read';
import { excelRefusal } from './refusals';

/**
 * Reads the file the lawyer chose, once (spec §5.2, §5.8, §5.9): never through a symbolic link, only a regular file, and a
 * file of no bytes is «not available», never an empty workbook. A file that a sync client keeps «online-only» shows as zero
 * bytes, and reading it as an empty workbook would look as if every row had been deleted. Every message is fixed text.
 */

export function readChosenFile(target: string): Buffer {
  let fd: number | null = null;
  try {
    const before = fs.lstatSync(target);
    if (before.isSymbolicLink()) throw excelRefusal('excel_link', 'Il file scelto è un collegamento: sceglierne uno vero.');
    if (!before.isFile()) throw excelRefusal('excel_path', PATH_COPY);
    // `O_NOFOLLOW` (where the system has it) closes the gap between the check above and this open.
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw excelRefusal('excel_path', PATH_COPY);
    if (stat.size === 0) throw excelRefusal('excel_empty', REFUSALS.empty);
    if (stat.size > MAX_FILE_BYTES) throw excelRefusal('excel_too_big', REFUSALS.tooBig);
    const bytes = Buffer.alloc(stat.size);
    let read = 0;
    while (read < bytes.length) {
      const n = fs.readSync(fd, bytes, read, bytes.length - read, null);
      if (n === 0) break;
      read += n;
    }
    // The file changed while it was read: not a file to trust.
    if (read !== bytes.length || fs.readSync(fd, Buffer.alloc(1), 0, 1, null) > 0) throw excelRefusal('excel_changed_while_read', 'Il file è cambiato mentre lo si leggeva: riprovare.');
    return bytes;
  } catch (error) {
    if (error instanceof AppError) throw error;
    switch ((error as NodeJS.ErrnoException).code) {
      case 'ENOENT':
      case 'ENOTDIR':
        throw excelRefusal('excel_missing', 'Il file scelto non esiste.');
      case 'ELOOP':
        throw excelRefusal('excel_link', 'Il file scelto è un collegamento: sceglierne uno vero.');
      case 'EACCES':
      case 'EPERM':
        throw excelRefusal('excel_denied', 'Non è possibile leggere il file scelto.');
      case 'EBUSY':
        throw excelRefusal('excel_in_use', 'Il file è aperto in un altro programma: chiuderlo e riprovare.');
      default:
        throw excelRefusal('excel_read_failed', 'Lettura del file non riuscita.', 500);
    }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Closed already; nothing to do.
      }
    }
  }
}
