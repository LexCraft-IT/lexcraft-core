import path from 'node:path';
import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { inWork, todayRome } from '../service/common';
import { collectWorkbookRows } from './data';
import { writeFileAtomic } from './file';
import { requestPick } from './pick';
import { WorkbookTooLargeError, writeWorkbook } from './xlsx';

/**
 * The export (spec §5.10): a new workbook in LexCraft's own layout, written where the lawyer chose through the shell's dialog
 * (`pick.ts`), never to a path the page names. The body may hold `includeLog` and nothing else: any other key, a path
 * above all, is a 400 (strict schema). Rows are read after the dialog closes, so the file holds the data of the moment it
 * is written, and no transaction waits on a dialog.
 */

export const exportSchema = z.object({ includeLog: z.boolean().optional() }).strict();
export const noBodySchema = z.object({}).strict();

/** The name the dialog proposes: a date and nothing of the client or the firm. */
export const suggestedName = (today: string): string => `LexCraft-registro-${today}.xlsx`;

export async function exportWorkbook(userId: string, input: z.infer<typeof exportSchema>): Promise<{ written: true; name: string }> {
  // Work answers before the dialog opens: a file not ready (its one-time steps) is said before the lawyer picks a file.
  await inWork(userId, async () => undefined);
  const target = await requestPick({ mode: 'save', name: suggestedName(todayRome()), ext: 'xlsx', cancelled: 'Esportazione annullata.' });
  const today = todayRome();
  const rows = await inWork(userId, (tx, registerId) => collectWorkbookRows(tx, registerId, today, input.includeLog === true));
  let bytes: Uint8Array;
  try {
    bytes = writeWorkbook(rows);
  } catch (error) {
    if (error instanceof WorkbookTooLargeError) throw new AppError(409, 'Il registro è troppo grande per un file di Excel.');
    throw error;
  }
  writeFileAtomic(target, bytes);
  return { written: true, name: path.basename(target) };
}
