import { z } from 'zod';
import type { WorkDb } from './db';
import type { WorkTx } from './service/common';
import { EXCEL_REFUSALS } from './excel/refusals';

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

/** How an export or an import of the workbook ended: done, one of its refusals (`excel/refusals.ts`), or `failed`. */
const excelResult = z.enum(['done', ...EXCEL_REFUSALS, 'failed']);
const excelSheets = <T extends z.ZodType>(value: T) =>
  z.object({ practices: value, proceedings: value, events: value, diary: value, rules: value, holidays: value, lists: value, log: value }).partial().strict();
const excelRows = z.object({ create: count, update: count, unchanged: count, conflict: count, invalid: count }).strict();
/** A field of a Work model, as the code names it (`event.status`). */
const fieldName = z.string().regex(/^(?:rule|holiday|list|practice|proceeding|event)\.[A-Za-z]{1,40}$/);

export const ACTIVITY = {
  /**
   * A pass of the practice folder's writer (spec §8): what it wrote, what it left, what it put back. Version 2 (G-727) adds the
   * files moved to `_lexcraft/rimossi/` with what went to the trash, and the ones that came back with what was restored.
   */
  folder_written: {
    version: 2,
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
      setAside: count,
      broughtBack: count,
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
  /** An export to a workbook (spec §5.10), however it ended. `ms` is the work after the dialog, not the wait for a choice: 0 when no file was chosen. */
  excel_exported: {
    version: 1,
    schema: z.object({ result: excelResult, includeLog: z.boolean(), rows: excelSheets(count), bytes: count, ms: count }).strict(),
  },
  /**
   * A file chosen for an import and what it would do (spec §5.10), or why it was refused. `preview` is the random id its
   * apply carries too, so that the two can be read together; it names nothing else.
   */
  excel_import_previewed: {
    version: 1,
    schema: z.object({
      result: excelResult,
      preview: z.uuid().nullable(),
      canApply: z.boolean(),
      bytes: count,
      sheets: excelSheets(excelRows),
      unreadableSheets: count,
      ignoredSheets: count,
      warnings: count,
      blocking: count,
      fieldsChanged: z.record(fieldName, count),
      indirectDates: count,
      nextChecks: count,
      ms: count,
    }).strict(),
  },
  /** An import applied, or refused with nothing written. `preview` is null when the id was of no held preview. */
  excel_imported: {
    version: 1,
    schema: z.object({
      result: excelResult,
      preview: z.uuid().nullable(),
      created: count,
      updated: count,
      unchanged: count,
      conflict: count,
      invalid: count,
      nextChecks: count,
      /** From the preview shown to the apply asked, a day at most. */
      heldMs: count,
      ms: count,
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
