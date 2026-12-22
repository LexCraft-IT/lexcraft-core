import { AppError } from '../../middleware/errorHandler';

/**
 * Every way an action on a document can end other than done, as a closed list of names, for the typed events
 * (`record.ts`). The first ones are the codes the page is answered as `error`; `not_found` and `invalid` stand for a
 * 404 and a 400 without a code. Never a message: one may quote what was sent.
 */
export const DOCUMENT_REFUSALS = [
  'document_empty',
  'document_too_large',
  'document_store_unavailable',
  'document_live',
  'document_no_preview',
  'document_preview_failed',
  'document_original',
  'document_not_editable',
  'document_held',
  'document_draft_missing',
  'document_copy_trashed',
  'document_draft_superseded',
  'document_file_missing',
  'version_conflict',
  'not_found',
  'invalid',
] as const;

export type DocumentRefusal = (typeof DOCUMENT_REFUSALS)[number];

const KNOWN: ReadonlySet<string> = new Set(DOCUMENT_REFUSALS);

/** How an action that threw ended: its refusal's name, or `failed` for anything the code did not foresee. */
export function resultOf(error: unknown): DocumentRefusal | 'failed' {
  if (!(error instanceof AppError)) return 'failed';
  if (error.code !== undefined && KNOWN.has(error.code)) return error.code as DocumentRefusal;
  if (error.statusCode === 404) return 'not_found';
  return error.statusCode === 400 ? 'invalid' : 'failed';
}
