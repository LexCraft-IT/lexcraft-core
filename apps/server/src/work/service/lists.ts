import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { serializeListItem } from './serialize';

/**
 * The firm's lists (spec §2.5): persons, courts, proceeding types with their area, rites, client roles, hearing modes.
 * `PUT` replaces a list as `PUT /holidays` does: an item with an `id` names the version it read, one without is new,
 * one left out goes to the trash; the order of the array is the order of the list. The values are suggestions for the
 * fields that use them, not a constraint: a list that is still empty must not stop a lawyer from writing a practice.
 */

const item = z
  .object({
    id: z.string().min(1).max(64).optional(),
    version: v.version.optional(),
    // What a read answers, which a page may send back as it is: `list` and `position` are the path's and the array's.
    list: z.string().optional(),
    position: z.number().optional(),
    value: v.name,
    // A proceeding type's area; nothing else is kept in `extra`.
    extra: z.object({ area: v.closed(v.AREAS, 'Area non prevista.').optional() }).strict().optional(),
  })
  .strict()
  .refine((entry) => (entry.id === undefined) === (entry.version === undefined), { message: 'Una voce già salvata indica id e versione.' });
export const putListSchema = z.object({ items: z.array(item).max(500, { message: 'Troppe voci.' }) }).strict();
export const listNameSchema = v.closed(v.LISTS, 'Elenco non previsto.');

const orderBy = [{ position: 'asc' }, { value: 'asc' }] as const;

export function readList(userId: string, list: v.ListName) {
  return inWork(userId, async (tx) => (await tx.workListItem.findMany({ where: { list, deletedAt: null }, orderBy: [...orderBy] })).map(serializeListItem));
}

export function putList(userId: string, list: v.ListName, input: z.infer<typeof putListSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const values = input.items.map((entry) => entry.value);
    if (new Set(values).size !== values.length) throw new AppError(400, 'Un valore è indicato due volte.');
    if (list !== 'proceeding_types' && input.items.some((entry) => entry.extra?.area !== undefined)) throw new AppError(400, "L'area si indica solo per i tipi di procedimento.");
    const live = await tx.workListItem.findMany({ where: { list, deletedAt: null } });
    const byId = new Map(live.map((row) => [row.id, row]));
    const kept = new Set<string>();
    for (const [position, entry] of input.items.entries()) {
      const extra = entry.extra?.area === undefined ? {} : { area: entry.extra.area };
      if (entry.id === undefined) {
        const row = await tx.workListItem.create({ data: { list, value: entry.value, position, extra } });
        await logChanges(tx, registerId, 'list', list, null, { value: row.value, position: row.position, extra: row.extra });
        continue;
      }
      const row = byId.get(entry.id);
      if (!row) throw new AppError(404, 'Voce non trovata.');
      assertVersion(row.version, entry.version as number);
      kept.add(row.id);
      const diff = changedFields(row, { value: entry.value, position, extra });
      if (Object.keys(diff).length === 0) continue;
      assertUpdated((await tx.workListItem.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'list', list, row, diff);
    }
    for (const row of live) {
      if (kept.has(row.id)) continue;
      const deletedAt = new Date();
      assertUpdated((await tx.workListItem.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'list', list, row, { deletedAt });
    }
    return (await tx.workListItem.findMany({ where: { list, deletedAt: null }, orderBy: [...orderBy] })).map(serializeListItem);
  });
}

/** Each proceeding type's area, by the type's value: what the area filters and the hearing's outcome rule read. */
export async function areasByType(tx: WorkTx): Promise<Map<string, string>> {
  const rows = await tx.workListItem.findMany({ where: { list: 'proceeding_types', deletedAt: null }, select: { value: true, extra: true } });
  const out = new Map<string, string>();
  for (const row of rows) {
    const area = (row.extra as { area?: unknown } | null)?.area;
    if (typeof area === 'string') out.set(row.value, area);
  }
  return out;
}
