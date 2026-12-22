import { z } from 'zod';
import type { WorkDb } from './db';
import type { WorkTx } from './service/common';
import { DOCUMENT_TYPES } from './documents/files';
import { DOCUMENT_REFUSALS } from './documents/refusals';
import { ARCHIVE_RESULTS } from './archive/refusals';
import { EXCEL_REFUSALS } from './excel/refusals';
import { isTemplateField } from './templates/fields';

/**
 * Typed, versioned events of what the app does with the firm's data on its own (the practice folder, the workbook) and of what the lawyer does with a practice's documents:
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
  z.object({ practices: value, proceedings: value, events: value, diary: value, rules: value, holidays: value, lists: value, log: value, accounting: value, insolvency: value }).partial().strict();
const excelRows = z.object({ create: count, update: count, unchanged: count, conflict: count, invalid: count }).strict();
/** A field of a Work model, as the code names it (`event.status`). */
const fieldName = z.string().regex(/^(?:rule|holiday|list|practice|proceeding|event|quote|feeNote)\.[A-Za-z]{1,40}$/);

/** How an action on a document ended: done, one of its refusals (`documents/refusals.ts`), or `failed`. */
const documentResult = z.enum(['done', ...DOCUMENT_REFUSALS, 'failed']);
/** Null when the action ended before the file was known, and for a file of which nothing is drawn (`preview`). */
const documentType = z.enum(DOCUMENT_TYPES).nullable();
const documentPreview = z.enum(['pdf', 'image', 'docx']).nullable();

/** A field of the templates' closed list (`templates/fields.ts`): it says nothing about anybody. */
const templateField = z.string().refine(isTemplateField);
/** One of the app's own templates, by its key, or one of the firm's, which is not named. */
const templateName = z.union([z.literal('firm'), z.string().regex(/^lexcraft\.[a-z-]{1,60}$/)]);
const templateUse = {
  template: templateName,
  proceeding: z.boolean(),
  eventType: z.enum(['hearing', 'deadline', 'check']).nullable(),
  signer: z.boolean(),
  filled: z.array(templateField).max(100),
  missing: z.array(templateField).max(100),
  asksAnswered: count,
  asksLeft: count,
  clients: count,
  counterparties: count,
};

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
    schema: z
      .object({
        result: excelResult,
        includeLog: z.boolean(),
        rows: excelSheets(count),
        bytes: count,
        ms: count,
        // The export into the firm's template (spec 2026-12-17 §6): which format, the rows its template was given and the events whose date the template computes otherwise.
        format: z.enum(['lexcraft', 'firm']).optional(),
        lengthened: count.optional(),
        differentDates: count.optional(),
      })
      .strict(),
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
  /** A file brought into a practice (documents spec §6), or why it was not. `named`: the lawyer gave a name of their own. */
  document_imported: {
    version: 1,
    schema: z.object({
      result: documentResult,
      fileType: documentType,
      preview: documentPreview,
      bytes: count,
      named: z.boolean(),
      folderDepth: count,
      proceeding: z.boolean(),
      event: z.boolean(),
      ms: count,
    }).strict(),
  },
  /** A new file over a document: the number it took, whether it is of another type, has a note, gave its name to the document. */
  document_version_added: {
    version: 1,
    schema: z.object({
      result: documentResult,
      fileType: documentType,
      typeChanged: z.boolean(),
      preview: documentPreview,
      bytes: count,
      number: count,
      note: z.boolean(),
      renamed: z.boolean(),
      ms: count,
    }).strict(),
  },
  /** A document renamed, moved, dated or linked: which fields changed, never their values. `sorted`: it left «Da smistare». */
  document_updated: {
    version: 1,
    schema: z.object({
      result: documentResult,
      fields: z.array(z.enum(['name', 'folder', 'date', 'proceeding', 'event', 'actType'])).max(6),
      folderDepth: count,
      sorted: z.boolean(),
      ms: count,
    }).strict(),
  },
  document_trashed: {
    version: 1,
    schema: z.object({ result: documentResult, versions: count, ageDays: count, ms: count }).strict(),
  },
  document_restored: {
    version: 1,
    schema: z.object({ result: documentResult, versions: count, trashedDays: count, ms: count }).strict(),
  },
  /** A document deleted for good (G-699): how much went with it, nothing of what it was. */
  document_deleted: {
    version: 1,
    schema: z.object({ result: documentResult, versions: count, bytes: count, trashedDays: count, ms: count }).strict(),
  },
  /** A version's file asked whole: a download, or a PDF or an image the page draws (the server cannot tell them apart). */
  document_opened: {
    version: 1,
    schema: z.object({ result: documentResult, fileType: documentType, preview: documentPreview, bytes: count, current: z.boolean(), ms: count }).strict(),
  },
  /** A Word file prepared as a preview. */
  document_previewed: {
    version: 1,
    schema: z.object({ result: documentResult, bytes: count, current: z.boolean(), ms: count }).strict(),
  },
  /** A document's text asked, a part at a time (G-716): how much was given, or that there was none. */
  document_text_read: {
    version: 1,
    schema: z.object({ result: documentResult, fileType: documentType, bytes: count, current: z.boolean(), part: count, parts: count, chars: count, hasText: z.boolean(), ms: count }).strict(),
  },
  /** A template written or changed in the editor (templates spec §11): how large it is and the list's fields it uses. */
  template_saved: {
    version: 1,
    schema: z.object({
      how: z.enum(['new', 'copy', 'version']),
      /** The key of one of the app's own templates, for a copy of it. */
      copiedFrom: z.string().regex(/^lexcraft\.[a-z-]{1,60}$/).nullable(),
      blocks: count,
      tables: count,
      lists: count,
      asks: count,
      fields: z.array(templateField).max(100),
      letterhead: z.boolean(),
    }).strict(),
  },
  /** A template tried on a practice: which of the app's or «firm», what was chosen, which fields of the list had a value. */
  template_previewed: {
    version: 1,
    schema: z.object({ result: documentResult, ...templateUse, ms: count }).strict(),
  },
  /** A document made from one, however it ended. */
  document_generated: {
    version: 1,
    schema: z.object({ result: z.enum(['done', 'template_changed', ...DOCUMENT_REFUSALS, 'failed']), ...templateUse, bytes: count, nameChanged: z.boolean(), folderChanged: z.boolean(), ms: count }).strict(),
  },
  /** An export, or its refusal: how many places held something known, by kind. */
  template_exported: {
    version: 1,
    schema: z.object({ result: z.enum(['done', 'refused']), template: templateName, name: count, code: count, contact: count, address: count }).strict(),
  },
  template_removed: { version: 1, schema: z.object({ how: z.enum(['trashed', 'restored', 'deleted']) }).strict() },
  /**
   * «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md), however it ended: how many rows, practices and files the
   * archive holds, its size in KB (an archive may pass 1 GB), whether the workbook fitted and whether the password went to the keychain. `ms` is the work
   * after the dialog.
   */
  archive_exported: {
    version: 1,
    schema: z
      .object({ result: z.enum(ARCHIVE_RESULTS), rows: count, practices: count, documents: count, attiFiles: count, kilobytes: count, workbook: z.boolean(), keychain: z.boolean(), ms: count })
      .strict(),
  },
  /** «Importa tutto», its preview or its apply, however it ended: what the archive holds, in counts, and the files that did not match. */
  archive_imported: {
    version: 1,
    schema: z
      .object({ step: z.enum(['preview', 'apply']), result: z.enum(ARCHIVE_RESULTS), formatVersion: count, rows: count, practices: count, documents: count, attiFiles: count, badFiles: count, ms: count })
      .strict(),
  },
  letterhead_saved: {
    version: 1,
    schema: z.object({ logo: z.boolean(), above: count, below: count, font: z.enum(['Times New Roman', 'Garamond', 'Georgia', 'Arial', 'Calibri']), size: count, pageNumbers: z.boolean() }).strict(),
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
