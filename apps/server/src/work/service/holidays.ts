import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges } from './common';
import { computedEventsWhere, recomputeEvents } from './computation';
import { serializeHoliday } from './serialize';
import { chunks } from '../chunks';

/**
 * The firm's own non-working days (spec §2.5, §4.3): a court's patron saint, or a day for every court. The national
 * holidays are computed in code and never listed here. `PUT` replaces the list: an item with an `id` names the version
 * it read (409 when it is not the current one), one without is new, one left out goes to the trash. Every event whose
 * date a changed day can move is recomputed in the same transaction (spec §4.6).
 */

const holiday = z
  .object({ id: z.string().min(1).max(64).optional(), version: v.version.optional(), date: v.day, label: v.shortText.min(1, { message: "L'etichetta è obbligatoria." }), court: v.text(200).optional() })
  .strict()
  .refine((item) => (item.id === undefined) === (item.version === undefined), { message: 'Un giorno già salvato indica id e versione.' });
export const putHolidaysSchema = z.object({ items: z.array(holiday).max(2000, { message: 'Troppi giorni festivi.' }) }).strict();

const keyOf = (item: { date: string; court: string }) => `${item.court}|${item.date}`;

export function listHolidays(userId: string) {
  return inWork(userId, async (tx) => (await tx.workHoliday.findMany({ where: { deletedAt: null }, orderBy: [{ date: 'asc' }, { court: 'asc' }] })).map(serializeHoliday));
}

export function putHolidays(userId: string, input: z.infer<typeof putHolidaysSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const live = await tx.workHoliday.findMany({ where: { deletedAt: null } });
    const byId = new Map(live.map((row) => [row.id, row]));
    const wanted = input.items.map((item) => ({ ...item, court: item.court ?? '' }));
    const keys = wanted.map(keyOf);
    if (new Set(keys).size !== keys.length) throw new AppError(400, 'Un giorno festivo è indicato due volte.');
    // The courts whose events can move: both sides of every change; '' is every court.
    const courts = new Set<string>();
    const kept = new Set<string>();
    for (const item of wanted) {
      if (item.id === undefined) {
        const row = await tx.workHoliday.create({ data: { date: item.date, label: item.label, court: item.court } });
        await logChanges(tx, registerId, 'holiday', row.date, null, { date: row.date, label: row.label, court: row.court });
        courts.add(item.court);
        continue;
      }
      const row = byId.get(item.id);
      if (!row) throw new AppError(404, 'Giorno festivo non trovato.');
      assertVersion(row.version, item.version as number);
      kept.add(row.id);
      const diff = changedFields(row, { date: item.date, label: item.label, court: item.court });
      if (Object.keys(diff).length === 0) continue;
      assertUpdated((await tx.workHoliday.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'holiday', row.date, row, diff);
      if ('date' in diff || 'court' in diff) {
        courts.add(row.court);
        courts.add(item.court);
      }
    }
    for (const row of live) {
      if (kept.has(row.id)) continue;
      const deletedAt = new Date();
      assertUpdated((await tx.workHoliday.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'holiday', row.date, row, { deletedAt });
      courts.add(row.court);
    }
    if (courts.size > 0) {
      // A list of courts in a relation filter with an order is not split by Prisma: past 999 values SQLite refuses the
      // statement (P2029). The courts go in chunks, and the events found are recomputed once, in code order.
      const wheres = courts.has('') ? [{}] : chunks([...courts]).map((part) => ({ proceeding: { court: { in: part } } }));
      const found = new Map<string, Awaited<ReturnType<typeof computedEventsWhere>>[number]>();
      for (const where of wheres) for (const event of await computedEventsWhere(tx, userId, where)) found.set(event.id, event);
      await recomputeEvents(tx, [...found.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));
    }
    return (await tx.workHoliday.findMany({ where: { deletedAt: null }, orderBy: [{ date: 'asc' }, { court: 'asc' }] })).map(serializeHoliday);
  });
}
