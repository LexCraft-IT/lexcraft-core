import { z } from 'zod';
import * as v from '../validation';
import { inWork, logChanges, todayRome, type WorkTx } from './common';
import { livePractice } from './read';
import { serializeDiaryEntry } from './serialize';

/** The diary of a practice (spec §2.5): notes and outcomes the lawyer writes; the rule validations are written by the service. */

export const createDiarySchema = z
  .object({
    practice: v.practiceCode,
    text: v.longText.refine((value) => value.trim().length > 0, { message: 'Il testo è obbligatorio.' }),
    date: v.day.optional(),
    author: v.name.optional(),
    kind: v.closed(v.DIARY_KINDS, 'Tipo non previsto.').default('note'),
  })
  .strict();
export const diaryQuerySchema = z.object({ practice: v.practiceCode });

export function listDiary(userId: string, practiceCode: string) {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, practiceCode);
    const rows = await tx.workDiaryEntry.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }] });
    return rows.map((row) => serializeDiaryEntry(row, practice.code));
  });
}

export function createDiaryEntry(userId: string, input: z.infer<typeof createDiarySchema>) {
  return inWork(userId, (tx, registerId) => createDiaryEntryIn(tx, registerId, input));
}

/** `createDiaryEntry` inside the caller's transaction. */
export async function createDiaryEntryIn(tx: WorkTx, registerId: string, input: z.infer<typeof createDiarySchema>) {
  const practice = await livePractice(tx, registerId, input.practice);
  const row = await tx.workDiaryEntry.create({
    data: { registerId, practiceId: practice.id, date: input.date ?? todayRome(), author: input.author ?? null, text: input.text, kind: input.kind },
  });
  await logChanges(tx, registerId, 'diary', practice.code, null, { date: row.date, author: row.author, text: row.text, kind: row.kind });
  return serializeDiaryEntry(row, practice.code);
}
