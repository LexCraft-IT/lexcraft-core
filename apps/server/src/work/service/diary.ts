import { z } from 'zod';
import * as v from '../validation';
import { inWork, logChanges, todayRome, type WorkTx } from './common';
import { assertAssignable, loadPeople } from './people';
import { livePractice } from './read';
import { serializeDiaryEntry } from './serialize';

/**
 * The diary of a practice (spec §2.5): notes and outcomes the lawyer writes; the rule validations are written by the
 * service. An entry's author is a member: the session's, unless another is named (spec 2026-12-03 §3.3). The text
 * column stays for an author that came as a written name, the workbook's or an import's; no route writes it.
 */

export const createDiarySchema = z
  .object({
    practice: v.practiceCode,
    text: v.longText.refine((value) => value.trim().length > 0, { message: 'Il testo è obbligatorio.' }),
    date: v.day.optional(),
    authorMemberId: v.uuid.optional(),
    kind: v.closed(v.DIARY_KINDS, 'Tipo non previsto.').default('note'),
  })
  .strict();
export const diaryQuerySchema = z.object({ practice: v.practiceCode });

export function listDiary(userId: string, practiceCode: string) {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, practiceCode);
    const rows = await tx.workDiaryEntry.findMany({ where: { practiceId: practice.id, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }] });
    const people = await loadPeople(tx);
    return rows.map((row) => serializeDiaryEntry(row, practice.code, people));
  });
}

/**
 * Several entries of one practice in one transaction (the folder's read-back: a diary file appended with three entries is
 * three entries or none, never the first two again on the next pass).
 */
export function createDiaryEntries(userId: string, inputs: ReadonlyArray<z.infer<typeof createDiarySchema>>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    for (const input of inputs) {
      const practice = await livePractice(tx, registerId, input.practice);
      await assertAssignable(tx, input.authorMemberId, null);
      const row = await tx.workDiaryEntry.create({
        data: { registerId, practiceId: practice.id, date: input.date ?? todayRome(), authorMemberId: input.authorMemberId ?? selfMemberId, text: input.text, kind: input.kind },
      });
      await logChanges(tx, registerId, 'diary', practice.code, null, { date: row.date, authorMemberId: row.authorMemberId, text: row.text, kind: row.kind });
    }
  });
}

export function createDiaryEntry(userId: string, input: z.infer<typeof createDiarySchema>) {
  return inWork(userId, (tx, registerId, selfMemberId) => createDiaryEntryIn(tx, registerId, selfMemberId, input));
}

/**
 * `createDiaryEntry` inside the caller's transaction. Without an author in the input the session's member writes it; the
 * import says `authorMemberId: null` for an entry whose file names nobody, and then it has no author at all.
 */
export async function createDiaryEntryIn(tx: WorkTx, registerId: string, selfMemberId: string | null, input: Omit<z.infer<typeof createDiarySchema>, 'authorMemberId'> & { authorMemberId?: string | null }) {
  const practice = await livePractice(tx, registerId, input.practice);
  await assertAssignable(tx, input.authorMemberId, null);
  const row = await tx.workDiaryEntry.create({
    data: { registerId, practiceId: practice.id, date: input.date ?? todayRome(), authorMemberId: input.authorMemberId === undefined ? selfMemberId : input.authorMemberId, text: input.text, kind: input.kind },
  });
  await logChanges(tx, registerId, 'diary', practice.code, null, { date: row.date, authorMemberId: row.authorMemberId, text: row.text, kind: row.kind });
  return serializeDiaryEntry(row, practice.code, await loadPeople(tx));
}
