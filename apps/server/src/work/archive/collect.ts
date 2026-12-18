import { chunks } from '../chunks';
import { collectWorkbookRows } from '../excel/data';
import type { SheetId } from '../excel/layout';
import type { Row as WorkbookRow } from '../excel/xlsx';
import { wireKeyOfEntry } from '../folder/load';
import { inWork, type WorkTx } from '../service/common';
import { EXPORTED, EXPORTED_MODELS, PROFILE, type ExportedModel, type ExportedTable } from './tables';

/**
 * What «Esporta tutto» reads (spec 2026-12-17-desktop-export-all-design.md; plan 2026-12-18 «One read transaction for the
 * rows, the files after it»): every row it writes, in one transaction, so the archive is one moment, and the list of the
 * files to read after it, by their ids. A document's version and an atto's file are written once and never change, so
 * reading them after the transaction reads that moment too. Pure of files: `files.ts` reads them.
 */

/** A row as `lexcraft-work.json` holds it: dates as ISO text, bytes as base64, the profile as `"<profile>"`. */
export type JsonRow = Record<string, unknown>;

export type ArchiveTable = {
  /** The columns holding an instant (ISO text) and those holding bytes (base64), for the import to read them back. */
  dates: string[];
  bytes: string[];
  rows: JsonRow[];
};

/** A file the archive will hold, decrypted from this computer's store after the transaction. */
export type ArchiveFile =
  | { kind: 'document'; entry: string; id: string; wrappedKey: Uint8Array; sha256: string; size: number; practice: string; name: string; version: number; at: Date }
  | { kind: 'atto'; entry: string; id: string; userId: string; dossierId: string; chiaveCifrata: Uint8Array; sha256: string; size: number; practice: string; name: string; version: number; at: Date };

export type Collected = {
  profileId: string;
  migration: string | null;
  tables: Record<ExportedModel, ArchiveTable>;
  files: ArchiveFile[];
  workbook: Partial<Record<SheetId, WorkbookRow[]>>;
  /** The practices' codes and clients, for the notice (`LEGGIMI.txt`). */
  practices: Array<{ code: string; client: string | null }>;
};

type AnyRow = Record<string, unknown> & { id?: string };
type Delegate = { findMany: (args?: unknown) => Promise<AnyRow[]> };

const delegate = (tx: WorkTx, model: ExportedModel): Delegate => (tx as unknown as Record<string, Delegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

async function inChunks(ids: readonly string[], read: (part: string[]) => Promise<AnyRow[]>): Promise<AnyRow[]> {
  return (await Promise.all(chunks([...new Set(ids)]).map((part) => read(part)))).flat();
}

/**
 * The tasks of Work: those of the practices' dossiers and those made from events, with every task linked to them by
 * `parentId` either way, so that no exported task points to one left out.
 */
export function practiceTasks(all: readonly AnyRow[], dossierIds: ReadonlySet<string>): AnyRow[] {
  const byId = new Map(all.map((task) => [task.id as string, task]));
  const kept = new Set(all.filter((task) => dossierIds.has(task.dossierId as string) || task.workEventId != null).map((task) => task.id as string));
  for (let grew = true; grew; ) {
    grew = false;
    for (const task of all) {
      const id = task.id as string;
      const parent = task.parentId as string | null;
      if (!kept.has(id) && parent && kept.has(parent)) kept.add(id), (grew = true);
      if (kept.has(id) && parent && !kept.has(parent) && byId.has(parent)) kept.add(parent), (grew = true);
    }
  }
  return all.filter((task) => kept.has(task.id as string));
}

/** Reads the rows of every exported table, as stored. */
async function readRows(tx: WorkTx): Promise<Record<ExportedModel, AnyRow[]>> {
  const out = {} as Record<ExportedModel, AnyRow[]>;
  const practices = await tx.workPractice.findMany({ select: { dossierId: true } });
  const dossierIds = [...new Set(practices.map((practice) => practice.dossierId))];
  const inDossiers = (model: ExportedModel) => inChunks(dossierIds, (part) => delegate(tx, model).findMany({ where: { dossierId: { in: part } } }));
  for (const model of EXPORTED_MODELS) {
    switch (model) {
      case 'Dossier':
        out[model] = await inChunks(dossierIds, (part) => tx.dossier.findMany({ where: { id: { in: part } } }) as Promise<AnyRow[]>);
        break;
      case 'DossierItem':
      case 'DossierSnapshot':
      case 'Atto':
      case 'PraticaIstruzioni':
      case 'PraticaFile':
        out[model] = await inDossiers(model);
        break;
      case 'Task':
        out[model] = practiceTasks((await tx.task.findMany()) as AnyRow[], new Set(dossierIds));
        break;
      case 'Annotation':
      case 'Highlight': {
        const items = (out.DossierItem ?? []) as Array<{ itemType: string; content: unknown }>;
        const keys = [...new Set(items.map((item) => wireKeyOfEntry(item.itemType, item.content)).filter((key): key is string => key !== null))];
        out[model] = await inChunks(keys, (part) => delegate(tx, model).findMany({ where: { normaKey: { in: part } } }));
        break;
      }
      default:
        out[model] = await delegate(tx, model).findMany();
    }
  }
  return out;
}

/**
 * A row as the archive holds it. The columns bound to this computer leave; the links to a table not in the archive become
 * null; a link to a user is the profile (`"<profile>"`) or, another user's, null; and any other text that is exactly the
 * profile's id is written as `"<profile>"` too, so the archive never holds it.
 */
export function archiveRow(model: ExportedModel, row: AnyRow, profileId: string, dates: Set<string>, bytes: Set<string>): JsonRow {
  const table: ExportedTable = EXPORTED[model];
  const out: JsonRow = {};
  for (const [column, value] of Object.entries(row)) {
    if (table.omit?.includes(column)) continue;
    if (table.nulled?.includes(column)) out[column] = null;
    else if (table.users?.includes(column)) out[column] = value === profileId ? PROFILE : null;
    else if (value instanceof Date) {
      dates.add(column);
      out[column] = value.toISOString();
    } else if (value instanceof Uint8Array) {
      bytes.add(column);
      out[column] = Buffer.from(value).toString('base64');
    } else if (typeof value === 'bigint') out[column] = Number(value);
    else out[column] = value === profileId ? PROFILE : value;
  }
  return out;
}

const NUMBER = (n: number): string => String(n).padStart(3, '0');
/** A file's extension for its entry: a few letters or digits of its own name, lower case, or `bin`. */
export function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return match ? match[1].toLowerCase() : 'bin';
}

/**
 * The files of the archive and their entries: `documenti/<practice>/D-<n>-v<version>.<ext>` for a document, numbered in
 * the order the practice's documents were made; `documenti/<practice>/atti/F-<n>-v<version>.<ext>` for an atto's file,
 * numbered by its original. Only codes and numbers: the names of a zip's entries are read without the password.
 */
export function listFiles(rows: Record<ExportedModel, AnyRow[]>): ArchiveFile[] {
  const registerKind = new Map(rows.WorkRegister.map((register) => [register.id as string, register.kind as string]));
  // A practice's folder: its code, or its code and a mark when another register has a practice of the same code.
  const seen = new Map<string, number>();
  const folderOf = new Map<string, string>();
  const practices = [...rows.WorkPractice].sort((a, b) => Number(registerKind.get(a.registerId as string) !== 'main') - Number(registerKind.get(b.registerId as string) !== 'main') || String(a.code).localeCompare(String(b.code)) || String(a.id).localeCompare(String(b.id)));
  for (const practice of practices) {
    const code = String(practice.code);
    const count = (seen.get(code) ?? 0) + 1;
    seen.set(code, count);
    folderOf.set(practice.id as string, count === 1 ? code : `${code}~${count}`);
  }
  const practiceOfDossier = new Map<string, string>();
  for (const practice of practices) if (!practiceOfDossier.has(practice.dossierId as string)) practiceOfDossier.set(practice.dossierId as string, practice.id as string);

  const byMade = (a: AnyRow, b: AnyRow) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime() || String(a.id).localeCompare(String(b.id));
  const files: ArchiveFile[] = [];

  const documentNumber = new Map<string, number>();
  const perPractice = new Map<string, number>();
  for (const document of [...rows.WorkDocument].sort(byMade)) {
    const n = (perPractice.get(document.practiceId as string) ?? 0) + 1;
    perPractice.set(document.practiceId as string, n);
    documentNumber.set(document.id as string, n);
  }
  const documents = new Map(rows.WorkDocument.map((document) => [document.id as string, document]));
  for (const version of [...rows.WorkDocumentVersion].sort((a, b) => String(a.documentId).localeCompare(String(b.documentId)) || (a.number as number) - (b.number as number))) {
    const document = documents.get(version.documentId as string);
    if (!document) continue;
    const practice = folderOf.get(document.practiceId as string) as string;
    files.push({
      kind: 'document',
      entry: `documenti/${practice}/D-${NUMBER(documentNumber.get(document.id as string) as number)}-v${version.number}.${extensionOf(String(version.fileName))}`,
      id: version.id as string,
      wrappedKey: version.wrappedKey as Uint8Array,
      sha256: String(version.sha256),
      size: version.size as number,
      practice,
      name: String(version.fileName),
      version: version.number as number,
      at: version.createdAt as Date,
    });
  }

  const originals = new Map<string, number>();
  const perDossier = new Map<string, number>();
  for (const file of [...rows.PraticaFile].filter((file) => file.versioneDi == null).sort(byMade)) {
    const n = (perDossier.get(file.dossierId as string) ?? 0) + 1;
    perDossier.set(file.dossierId as string, n);
    originals.set(file.id as string, n);
  }
  for (const file of [...rows.PraticaFile].sort(byMade)) {
    const practiceId = practiceOfDossier.get(file.dossierId as string);
    const n = originals.get((file.versioneDi as string | null) ?? (file.id as string));
    if (!practiceId || n === undefined) continue;
    const practice = folderOf.get(practiceId) as string;
    files.push({
      kind: 'atto',
      entry: `documenti/${practice}/atti/F-${NUMBER(n)}-v${file.versione}.${extensionOf(String(file.nome))}`,
      id: file.id as string,
      userId: file.userId as string,
      dossierId: file.dossierId as string,
      chiaveCifrata: file.chiaveCifrata as Uint8Array,
      sha256: String(file.sha256),
      size: file.peso as number,
      practice,
      name: String(file.nome),
      version: file.versione as number,
      at: file.createdAt as Date,
    });
  }
  return files;
}

async function lastMigration(tx: WorkTx): Promise<string | null> {
  try {
    const rows = await tx.$queryRawUnsafe<Array<{ name: string | null }>>('SELECT max("name") AS "name" FROM "_lexcraft_migrations"');
    return rows[0]?.name ?? null;
  } catch {
    return null;
  }
}

/** Everything the archive holds of the database, read in one transaction. */
export function collectArchive(userId: string, today: string): Promise<Collected> {
  return inWork(userId, async (tx, registerId) => {
    const rows = await readRows(tx);
    const files = listFiles(rows);
    const workbook = await collectWorkbookRows(tx, registerId, today, true);
    const migration = await lastMigration(tx);
    const tables = {} as Record<ExportedModel, ArchiveTable>;
    for (const model of EXPORTED_MODELS) {
      const dates = new Set<string>();
      const bytes = new Set<string>();
      const out = rows[model].map((row) => archiveRow(model, row, userId, dates, bytes));
      tables[model] = { dates: [...dates].sort(), bytes: [...bytes].sort(), rows: out };
    }
    const practices = rows.WorkPractice.filter((practice) => practice.deletedAt == null)
      .map((practice) => ({ code: String(practice.code), client: (practice.client as string | null) ?? null }))
      .sort((a, b) => a.code.localeCompare(b.code));
    return { profileId: userId, migration, tables, files, workbook, practices };
  });
}
