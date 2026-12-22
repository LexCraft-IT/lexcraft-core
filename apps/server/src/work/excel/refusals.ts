import { AppError } from '../../middleware/errorHandler';

/**
 * Every way an export or an import of the workbook can end other than done, as a closed list of stable names. A name goes
 * with the refusal's fixed Italian text: the page is answered it as `error` (`AppError.code`), and the typed event of the
 * operation (`recordExcel`) carries it. Never a path, a name or a value.
 */
export const EXCEL_REFUSALS = [
  // The dialog and the path it answers.
  'excel_cancelled',
  'excel_no_choice',
  'excel_choice_pending',
  'excel_no_shell',
  'excel_path',
  // The file on disk.
  'excel_missing',
  'excel_link',
  'excel_denied',
  'excel_in_use',
  'excel_no_space',
  'excel_changed_while_read',
  'excel_read_failed',
  'excel_write_failed',
  // What the file is (`REFUSALS` of `read.ts`).
  'excel_empty',
  'excel_too_big',
  'excel_not_workbook',
  'excel_macro',
  'excel_binary',
  'excel_entries',
  'excel_inflated',
  'excel_dtd',
  'excel_encoding',
  'excel_cells',
  'excel_sheets',
  'excel_disorder',
  'excel_no_sheets',
  'excel_no_known_sheet',
  'excel_unknown_format',
  // The register and the preview.
  'excel_register_too_big',
  'excel_import_too_big',
  'excel_preview_gone',
  'excel_preview_stale',
  'excel_blocked',
  'excel_row_refused',
  // The choices a firm's workbook leaves to the lawyer (spec 2026-12-17 §3, §4): missing at the apply, or not allowed.
  'excel_choices_missing',
  'excel_choices_invalid',
  // The export into the firm's template: not the firm's file, a template that cannot be lengthened, the template as the target.
  'excel_template',
  'excel_template_lengthen',
  'excel_template_target',
] as const;

export type ExcelRefusal = (typeof EXCEL_REFUSALS)[number];

export const excelRefusal = (code: ExcelRefusal, message: string, status = 409): AppError => new AppError(status, message, code);

const KNOWN: ReadonlySet<string> = new Set(EXCEL_REFUSALS);

/** How an operation that threw ended: the refusal's name, or `failed` for anything the code did not foresee. */
export function resultOf(error: unknown): ExcelRefusal | 'failed' {
  const code = error instanceof AppError ? error.code : undefined;
  return code !== undefined && KNOWN.has(code) ? (code as ExcelRefusal) : 'failed';
}
