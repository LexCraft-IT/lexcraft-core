import { z } from 'zod';
import { EXPORTED_MODELS, type ExportedModel } from './tables';

/**
 * The format of `lexcraft-work.json` and the adapters that bring an older one up to date (spec, «Importa tutto», step 4).
 * `CURRENT` is what `export.ts` writes. An archive of a later version, or written by an app whose local schema is later
 * than this one's (its last migration), is refused with words: this app would not know its columns. An older version
 * goes through `ADAPTERS`, one per version, each turning version n into n + 1, each with its test
 * (`tests/work/archiveImport.test.ts`). Version 2 (T189) added the document editor's drafts. A new one-time step of Work
 * (`src/work/upgrade/`) that changes rows needs a version and its adapter too: the import keeps the steps of the computer
 * it runs on, which have run on an empty file.
 */

export const CURRENT = 2;

export class WorkFormatError extends Error {
  constructor(
    readonly code: 'archive_not_archive' | 'archive_newer',
    message: string,
  ) {
    super(message);
    this.name = 'WorkFormatError';
  }
}

const NEWER = 'L’archivio viene da una versione di LexCraft più recente di questa: aggiornare l’app e riprovare.';
const NOT_ARCHIVE = 'Il file scelto non è un archivio di «Esporta tutto», o è danneggiato.';

const column = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/);
const table = z.object({ dates: z.array(column), bytes: z.array(column), rows: z.array(z.record(column, z.unknown())) }).strict();
const file = z
  .object({ kind: z.enum(['document', 'draft', 'atto']), id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/), entry: z.string().min(1).max(1024), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/), size: z.number().int().min(0) })
  .strict();
const tables = z.object(Object.fromEntries(EXPORTED_MODELS.map((model) => [model, table])) as Record<ExportedModel, typeof table>).strict();

/** The archive as the current version describes it. */
const current = z
  .object({
    format: z.literal('lexcraft-work'),
    version: z.literal(CURRENT),
    exportedAt: z.string(),
    appVersion: z.string().nullable(),
    migration: z.string().nullable(),
    files: z.array(file),
    tables,
  })
  .strict();

export type WorkArchive = z.infer<typeof current>;
export type ArchiveTableData = z.infer<typeof table>;

/** From version n to n + 1, by n. */
export const ADAPTERS: Record<number, (archive: Record<string, unknown>) => Record<string, unknown>> = {
  // Before the document editor there were no drafts, and no table of them.
  1: (archive) => ({ ...archive, version: 2, tables: { ...(archive.tables as Record<string, unknown> | undefined), WorkDocumentDraft: { dates: [], bytes: [], rows: [] } } }),
};

/** The archive read, brought to the current version, checked; or a `WorkFormatError`. */
export function adaptWork(raw: unknown, localMigration: string | null): WorkArchive {
  const parsed = current.safeParse(upgrade(raw, localMigration));
  if (!parsed.success) throw new WorkFormatError('archive_not_archive', NOT_ARCHIVE);
  // Every file's row is in the archive, once, in the table of its kind: the import encrypts it under its row's id.
  const documents = new Set(parsed.data.tables.WorkDocumentVersion.rows.map((row) => String(row.id)));
  const drafts = new Set(parsed.data.tables.WorkDocumentDraft.rows.map((row) => String(row.id)));
  const atti = new Set(parsed.data.tables.PraticaFile.rows.map((row) => String(row.id)));
  const fileIds = parsed.data.files.map((entry) => entry.id);
  const inItsTable = parsed.data.files.every((entry) => ({ document: documents, draft: drafts, atto: atti })[entry.kind].has(entry.id));
  if (new Set(fileIds).size !== fileIds.length || !inItsTable || documents.size + drafts.size + atti.size !== fileIds.length) throw new WorkFormatError('archive_not_archive', NOT_ARCHIVE);
  return parsed.data;
}

/** The archive brought to version `latest` through `adapters`, one version at a time; unchecked beyond its version. */
export function upgrade(raw: unknown, localMigration: string | null, adapters = ADAPTERS, latest = CURRENT): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || (raw as { format?: unknown }).format !== 'lexcraft-work') throw new WorkFormatError('archive_not_archive', NOT_ARCHIVE);
  let archive = raw as Record<string, unknown>;
  let version = archive.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new WorkFormatError('archive_not_archive', NOT_ARCHIVE);
  if (version > latest) throw new WorkFormatError('archive_newer', NEWER);
  const migration = archive.migration;
  if (typeof migration === 'string' && localMigration !== null && migration > localMigration) throw new WorkFormatError('archive_newer', NEWER);
  while (version < latest) {
    const adapter = adapters[version];
    if (!adapter) throw new WorkFormatError('archive_not_archive', NOT_ARCHIVE);
    archive = adapter(archive);
    version += 1;
    if (archive.version !== version) throw new Error(`the adapter from version ${version - 1} did not write version ${version}`);
  }
  return archive;
}
