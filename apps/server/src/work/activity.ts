import { z } from 'zod';
import type { WorkDb } from './db';
import type { WorkTx } from './service/common';

/**
 * Typed, versioned events of what the app does with the firm's data on its own (the practice folder, the workbook):
 * the granularity rule of 7 December 2026. Each type has a schema of counts, codes and closed values, and nothing else:
 * no name, no title, no path, no client's text, ever (professional secrecy; the change log is where values live). A
 * schema is strict, so a field that is not in it is refused rather than stored.
 *
 * Local only, like every table of Work. The rows describe what one lawyer did, so their data and their instant are
 * personal and leave the computer only if the lawyer confirms; whether and how they are ever shared is a decision of
 * both owners of its own. Recording never fails the work it describes: a refusal or a write error is swallowed and
 * reported by its kind only.
 *
 * A change to a type's fields bumps its `version`; a reader takes each row by its `type` and `schemaVersion`.
 */

const count = z.number().int().min(0).max(1_000_000_000);
/** An error's code, as Node gives it (`EACCES`, `ENOSPC`) or the app's own (`not_inside`): never its message. */
const code = z.string().regex(/^[A-Za-z0-9_]{1,40}$/);
const codes = z.array(code).max(20);

export const ACTIVITY = {
  /** A pass of the practice folder's writer (spec §8): what it wrote, what it left, what it put back. */
  folder_written: {
    version: 1,
    schema: z.object({
      trigger: z.enum(['run', 'rewrite']),
      names: z.enum(['titles', 'codes']),
      practices: count,
      files: count,
      written: count,
      unchanged: count,
      heldBack: count,
      sourcesRestored: count,
      stale: count,
      errors: count,
      errorCodes: codes,
      failed: z.boolean(),
      ms: count,
    }).strict(),
  },
  /**
   * A read-back of the practice folder (spec §8.2): what a person or an agent changed outside the app, as counts by kind of
   * file. Recorded when something was applied, moved, ignored or failed, or when the lists waiting for the lawyer changed.
   */
  folder_read: {
    version: 1,
    schema: z.object({
      scanned: count,
      applied: z.object({ practice: count, proceeding: count, event: count, task: count, diary: count, note: count, 'anchored-note': count }).strict(),
      created: count,
      moved: count,
      refusedByService: count,
      conflicts: count,
      conflictFields: count,
      invalid: count,
      deletions: count,
      ignoredKeys: count,
      budgetExhausted: z.boolean(),
      failed: count,
      retry: z.boolean(),
      ms: count,
    }).strict(),
  },
  /** The lawyer's answer to one finding of the folder's lists: which kind, which choice. */
  folder_settled: {
    version: 1,
    schema: z.object({
      finding: z.enum(['conflict', 'invalid', 'deletion']),
      choice: z.enum(['database', 'file', 'restore', 'trash', 'keep']),
      entity: z.enum(['practice', 'proceeding', 'event', 'task', 'diary', 'note', 'anchored-note', 'documents', 'other']),
    }).strict(),
  },
} as const;

export type ActivityType = keyof typeof ACTIVITY;
export type ActivityData<T extends ActivityType> = z.infer<(typeof ACTIVITY)[T]['schema']>;

/** Records one event in the register; never throws. Answers whether it was stored. */
export async function recordActivity<T extends ActivityType>(db: WorkDb | WorkTx, registerId: string, type: T, data: ActivityData<T>, at: Date = new Date()): Promise<boolean> {
  try {
    const parsed = ACTIVITY[type].schema.parse(data);
    await db.workActivity.create({ data: { registerId, type, schemaVersion: ACTIVITY[type].version, data: parsed as object, at } });
    return true;
  } catch (error) {
    process.stderr.write(`[lexcraft] activity ${type} not recorded: ${error instanceof z.ZodError ? 'invalid' : error instanceof Error ? error.name : typeof error}\n`);
    return false;
  }
}
