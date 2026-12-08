import { createHash } from 'node:crypto';
import { renderDocument } from './frontMatter';

/**
 * What the read-back of the practice folder (spec §8.2, §8.4) found and did not apply: conflicts, invalid files, files
 * deleted outside, and edits that were ignored. Plain data, no database and no disk, so `layout.ts` can write
 * `_lexcraft/conflitti.md` from it and the routes can serve it.
 *
 * - **Addressed by id.** An id is a hash of the kind, the file's relative path and its text (or «deleted»): no route
 *   takes a path, and an id stops naming anything once the file changes.
 * - **No client data in the list for an agent.** `_lexcraft/conflitti.md` names the file (its path is already in the
 *   folder), the fields by their labels and a fixed reason, never a value. The values of a conflict travel only in the
 *   answer of the route, to the signed-in lawyer.
 */

export type ConflictValue = { field: string; file: string | null; database: string | null };
export type Conflict = { id: string; entity: string; code: string | null; path: string; fields: ConflictValue[] };
export type InvalidFile = { id: string; entity: string | null; code: string | null; path: string; reason: string };
/** `actions`: what the lawyer may answer: send the entry to the trash, or keep it (the file comes back). A diary, a documents list: keep only. */
export type DeletedFile = { id: string; entity: string; code: string | null; path: string; actions: Array<'trash' | 'keep'> };
export type IgnoredEdit = { id: string; entity: string; code: string | null; path: string; keys: string[]; at: string };

export type FolderReview = {
  scannedAt: string | null;
  conflicts: Conflict[];
  invalid: InvalidFile[];
  deletions: DeletedFile[];
  ignored: IgnoredEdit[];
};

export const EMPTY_REVIEW: FolderReview = { scannedAt: null, conflicts: [], invalid: [], deletions: [], ignored: [] };

export type ReviewKind = 'conflict' | 'invalid' | 'deleted' | 'ignored';

/** The id of a finding: stable while the file is as it was found. `text` is the file's text, or null for a deleted file. */
export function reviewId(kind: ReviewKind, path: string, text: string | null): string {
  return createHash('sha256').update(`${kind}\u0000${path}\u0000${text === null ? '\u0000deleted' : text}`, 'utf8').digest('hex').slice(0, 24);
}

export const REVIEW_ID = /^[0-9a-f]{24}$/;

/** A value as the lawyer reads it in the list of conflicts: text, cut to a screenful. */
export function shown(value: unknown, max = 2000): string | null {
  if (value === null || value === undefined || value === '') return null;
  const text = Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// A name may hold anything a filesystem allows (a new line on macOS): in the list an agent reads, it stays one code span.
const code = (text: string): string => `\`${text.replace(/`/g, "'").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '�')}\``;

/** The count of what waits for the lawyer. */
export const pending = (review: FolderReview): number => review.conflicts.length + review.invalid.length + review.deletions.length;

/** `_lexcraft/conflitti.md`: what waits for the lawyer, for the person and for an agent (spec §8.1, §8.4). */
export function conflictsDocument(review: FolderReview = EMPTY_REVIEW): string {
  const sections: string[] = ['# Conflitti e file da correggere'];
  if (pending(review) === 0 && review.ignored.length === 0) {
    sections.push('Nessun conflitto in attesa.');
    return renderDocument({ tipo: 'conflitti' }, sections.join('\n\n'));
  }
  sections.push('L’app non applica ciò che non è valido e non sovrascrive mai un file. Si sceglie nell’app (sezione della cartella): tenere la versione dell’app o quella del file.');
  if (review.conflicts.length > 0) {
    sections.push(['## Conflitti', '', 'Il file e l’app hanno cambiato lo stesso campo in modo diverso. Il file resta com’è e l’app tiene il suo valore.', '', ...review.conflicts.map((conflict) => `- ${code(conflict.path)} · campi: ${conflict.fields.map((field) => field.field).join(', ')}`)].join('\n'));
  }
  if (review.invalid.length > 0) {
    sections.push(['## File non validi', '', 'Non sono stati applicati e l’app non li tocca finché non sono corretti, oppure finché non si ripristina la versione dell’app.', '', ...review.invalid.map((file) => `- ${code(file.path)} · ${file.reason}`)].join('\n'));
  }
  if (review.deletions.length > 0) {
    sections.push(['## File eliminati', '', 'Un file cancellato non cancella nulla nell’app: si conferma nell’app se la scheda va nel cestino o se il file va rimesso.', '', ...review.deletions.map((file) => `- ${code(file.path)}`)].join('\n'));
  }
  if (review.ignored.length > 0) {
    sections.push(['## Modifiche ignorate', '', 'Campi calcolati o in sola lettura: li scrive l’app, la modifica è stata ignorata e il file riscritto.', '', ...review.ignored.map((edit) => `- ${code(edit.path)} · ${edit.keys.join(', ')}`)].join('\n'));
  }
  return renderDocument({ tipo: 'conflitti' }, sections.join('\n\n'));
}
