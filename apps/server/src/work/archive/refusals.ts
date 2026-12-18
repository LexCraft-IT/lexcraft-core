import { AppError } from '../../middleware/errorHandler';
import { EXCEL_REFUSALS } from '../excel/refusals';

/**
 * Every way «Esporta tutto» and «Importa tutto» can end other than done, beyond the file dialog's and the disk's own
 * (`excel/refusals.ts`, which the shell's dialog shares): stable names with fixed Italian text, for the page (`error`) and
 * the typed event. Never a path, a name or a value.
 */
export const ARCHIVE_REFUSALS = [
  'archive_busy',
  'archive_password',
  'archive_no_store',
  'archive_file_missing',
  // «Importa tutto».
  'archive_not_empty',
  'archive_not_archive',
  'archive_unreadable',
  'archive_wrong_password',
  'archive_newer',
  'archive_preview_gone',
  'archive_import_failed',
  'archive_no_room',
  'archive_no_saved_password',
] as const;

export type ArchiveRefusal = (typeof ARCHIVE_REFUSALS)[number];

export const archiveRefusal = (code: ArchiveRefusal, message: string, status = 409): AppError => new AppError(status, message, code);

/** Every result an archive's operation can record. */
export const ARCHIVE_RESULTS = ['done', ...EXCEL_REFUSALS, ...ARCHIVE_REFUSALS, 'failed'] as const;
export type ArchiveResult = (typeof ARCHIVE_RESULTS)[number];

const KNOWN: ReadonlySet<string> = new Set([...EXCEL_REFUSALS, ...ARCHIVE_REFUSALS]);

export function archiveResultOf(error: unknown): ArchiveResult {
  const code = error instanceof AppError ? error.code : undefined;
  return code !== undefined && KNOWN.has(code) ? (code as ArchiveResult) : 'failed';
}
