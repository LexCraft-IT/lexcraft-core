import { Prisma } from '../../generated/prisma-local/client';
import { PROFILE, type ExportedModel } from './tables';

/** A row of `lexcraft-work.json` as the database takes it back (`import.ts`). Pure, so the server job tests it too. */

/** Json columns that may hold null: Prisma writes those as `DbNull`, never as a JSON `null`. */
export const NULLABLE_JSON: Partial<Record<ExportedModel, readonly string[]>> = { DossierItem: ['content'] };

/** A row of the archive as the database takes it: instants and bytes revived, the profile made this one, null JSON as `DbNull`. */
export function revive(model: ExportedModel, row: Record<string, unknown>, dates: readonly string[], bytes: readonly string[], userId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const jsonNulls = NULLABLE_JSON[model] ?? [];
  for (const [column, value] of Object.entries(row)) {
    if (value === PROFILE) out[column] = userId;
    else if (value !== null && typeof value === 'object') out[column] = profileAt(value, userId);
    else if (value === null) out[column] = jsonNulls.includes(column) ? Prisma.DbNull : null;
    else if (dates.includes(column) && typeof value === 'string') out[column] = new Date(value);
    else if (bytes.includes(column) && typeof value === 'string') out[column] = Buffer.from(value, 'base64');
    else out[column] = value;
  }
  return out;
}

/** A JSON column's value with every `"<profile>"`, at any depth, made this profile's id. */
function profileAt(value: unknown, userId: string): unknown {
  if (value === PROFILE) return userId;
  if (Array.isArray(value)) return value.map((item) => profileAt(item, userId));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, profileAt(item, userId)]));
  return value;
}
