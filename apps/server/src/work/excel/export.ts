import path from 'node:path';
import { z } from 'zod';
import type { ActivityData } from '../activity';
import { inWork, todayRome } from '../service/common';
import { collectWorkbookRows } from './data';
import { writeFileAtomic } from './file';
import type { SheetId } from './layout';
import { requestPick } from './pick';
import { recordExcel } from './record';
import { excelRefusal, resultOf } from './refusals';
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
  const includeLog = input.includeLog === true;
  let chosenAt: number | null = null;
  let counted: Partial<Record<SheetId, number>> = {};
  let size = 0;
  const record = (result: ActivityData<'excel_exported'>['result']) =>
    recordExcel(userId, 'excel_exported', { result, includeLog, rows: counted, bytes: size, ms: chosenAt === null ? 0 : Math.round(performance.now() - chosenAt) });
  try {
    // Work answers before the dialog opens: a file not ready (its one-time steps) is said before the lawyer picks a file.
    await inWork(userId, async () => undefined);
    const target = await requestPick({ mode: 'save', name: suggestedName(todayRome()), ext: 'xlsx', cancelled: 'Esportazione annullata.' });
    chosenAt = performance.now();
    const today = todayRome();
    const rows = await inWork(userId, (tx, registerId) => collectWorkbookRows(tx, registerId, today, includeLog));
    counted = Object.fromEntries(Object.entries(rows).map(([id, list]) => [id, list.length]));
    let bytes: Uint8Array;
    try {
      bytes = writeWorkbook(rows);
    } catch (error) {
      if (error instanceof WorkbookTooLargeError) throw excelRefusal('excel_register_too_big', 'Il registro è troppo grande per un file di Excel.');
      throw error;
    }
    size = bytes.length;
    writeFileAtomic(target, bytes);
    await record('done');
    return { written: true, name: path.basename(target) };
  } catch (error) {
    await record(resultOf(error));
    throw error;
  }
}
