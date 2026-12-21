import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { BY_THE_USER, trashDossierItems } from '../../trash/trash';
import { assertDossierRoom } from '../../utils/dossierCaps';
import { normBody } from '../folder/merge';
import { inWork, STALE_COPY, type WorkTx } from './common';
import { livePractice } from './read';

/**
 * The free notes of a practice's dossier, for the practice folder's read-back (spec §8.2): the same rows and the same
 * limits as the dossier routes' `POST /dossiers/:id/items/note` and `PATCH …/items/:itemId` (a note is a dossier entry of
 * type `note` whose content is its text), reached through the practice, so a file of the folder can only name a note of
 * its own practice. Messages are fixed Italian text, never an echo of what was written.
 */

export const NOTE_MAX = 4000;
// Plain text: new lines and tabs, nothing else below U+0020.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const noteTextSchema = z
  .string()
  .trim()
  .min(1, { message: 'Il testo della nota è vuoto.' })
  // In UTF-16 units, as the dossier routes count a note.
  .refine((value) => value.length <= NOTE_MAX, { message: 'La nota è troppo lunga (al massimo 4000 caratteri).' })
  .refine((text) => !CONTROL.test(text), { message: 'Il testo della nota contiene caratteri di controllo non ammessi.' });
export const noteTitleSchema = z.string().trim().min(1).max(200);

async function dossierOf(tx: WorkTx, registerId: string, practiceCode: string): Promise<string> {
  return (await livePractice(tx, registerId, practiceCode)).dossierId;
}

/** A new free note in the practice's dossier, after the last entry. */
export function createNote(userId: string, practiceCode: string, title: string, text: string): Promise<{ id: string }> {
  return inWork(userId, async (tx, registerId) => {
    const dossierId = await dossierOf(tx, registerId, practiceCode);
    // The local client's transaction has the online client's shape for these tables: the one cap check takes either.
    await assertDossierRoom(tx as never, userId, { items: 1, into: { dossierId, items: 1 } });
    const last = await tx.dossierItem.aggregate({ where: { dossierId }, _max: { position: true } });
    const row = await tx.dossierItem.create({ data: { dossierId, itemType: 'note', title, content: text, position: (last._max.position ?? -1) + 1 }, select: { id: true } });
    return { id: row.id };
  });
}

/**
 * The text of a note of the practice. A note an assistant wrote keeps its own path (the app's switch and review). `expected` is
 * the text the caller read (its body, as `normBody` makes it): a note that is not that any more was written meanwhile, and the
 * write is refused as a `version_conflict` (a note has no version), inside the same transaction.
 */
export function updateNoteText(userId: string, practiceCode: string, id: string, text: string, expected: string): Promise<void> {
  return inWork(userId, async (tx, registerId) => {
    const dossierId = await dossierOf(tx, registerId, practiceCode);
    const row = await tx.dossierItem.findFirst({ where: { id, dossierId, itemType: 'note' }, select: { id: true, noteState: true, content: true } });
    if (!row) throw new AppError(404, 'Nota non trovata.');
    if (normBody(typeof row.content === 'string' ? row.content : '') !== expected) throw new AppError(409, STALE_COPY, 'version_conflict');
    if (row.noteState !== null) throw new AppError(409, 'È una nota dell’assistente: il suo testo si modifica dall’app, non dal file.');
    await tx.dossierItem.update({ where: { id: row.id }, data: { content: text } });
  });
}

/** A note to the dossier's trash (30 days, as a deletion from the page). */
export async function trashNote(userId: string, practiceCode: string, id: string): Promise<void> {
  const dossierId = await inWork(userId, (tx, registerId) => dossierOf(tx, registerId, practiceCode));
  await trashDossierItems(userId, dossierId, [id], BY_THE_USER);
}
