import { z } from 'zod';
import { hasNoNul } from '../../lingo/noNul';
import { AppError } from '../../middleware/errorHandler';
import { inWork } from './common';

/**
 * The text of an anchored note (an `Annotation`), for the practice folder's read-back (spec §8.5): the same limits as
 * `PUT /api/annotations/:id`, and the same single write. Only the text is ever written: the anchor (`textContext`, `position`,
 * the article's key) lives in the database alone and no file of the folder reaches it (root rule 23). Messages are fixed
 * Italian text, never an echo of what was written.
 */

export const ANCHORED_TEXT_MAX = 50_000;

export const anchoredTextSchema = z
  .string()
  .min(1, { message: 'Il testo della nota è vuoto.' })
  .max(ANCHORED_TEXT_MAX, { message: 'La nota è troppo lunga (al massimo 50000 caratteri).' })
  .refine(hasNoNul, { message: 'Il testo della nota contiene un carattere non valido.' });

export function updateAnchoredNoteText(userId: string, id: string, text: string): Promise<void> {
  return inWork(userId, async (tx) => {
    const row = await tx.annotation.findFirst({ where: { id, userId }, select: { id: true } });
    if (!row) throw new AppError(404, 'Nota non trovata.');
    await tx.annotation.update({ where: { id: row.id }, data: { content: text } });
  });
}
