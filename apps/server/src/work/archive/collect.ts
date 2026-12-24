import { chunks } from '../chunks';
import { collectWorkbookRows } from '../excel/data';
import type { SheetId } from '../excel/layout';
import type { Row as WorkbookRow } from '../excel/xlsx';
import { wireKeyOfEntry } from '../folder/load';
import { inWork, type WorkTx } from '../service/common';
import { archiveRow, listFiles, practiceTasks, type ArchiveFile, type ArchiveTable } from './rows';
import { EXPORTED_MODELS, type ExportedModel } from './tables';

export type { ArchiveFile, ArchiveTable, JsonRow } from './rows';

/**
 * What «Esporta tutto» reads (spec 2026-12-17-desktop-export-all-design.md; plan 2026-12-18 «One read transaction for the
 * rows, the files after it»): every row it writes, in one transaction, so the archive is one moment, and the list of the
 * files to read after it, by their ids. A document's version and an atto's file are written once and never change, and the
 * file of an editor's draft replaced meanwhile stays until the export ends (`lock.ts`, `afterArchive`), so reading them
 * after the transaction reads that moment too. Pure of files: `files.ts` reads them.
 */

export type Collected = {
  profileId: string;
  migration: string | null;
  tables: Record<ExportedModel, ArchiveTable>;
  files: ArchiveFile[];
  workbook: Partial<Record<SheetId, WorkbookRow[]>>;
  /** The practices' codes, clients (from their parties) and whether in the trash, for the notice (`LEGGIMI.txt`). */
  practices: Array<{ code: string; client: string | null; trashed: boolean }>;
};

type AnyRow = Record<string, unknown> & { id?: string };
type Delegate = { findMany: (args?: unknown) => Promise<AnyRow[]> };

const delegate = (tx: WorkTx, model: ExportedModel): Delegate => (tx as unknown as Record<string, Delegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

async function inChunks(ids: readonly string[], read: (part: string[]) => Promise<AnyRow[]>): Promise<AnyRow[]> {
  return (await Promise.all(chunks([...new Set(ids)]).map((part) => read(part)))).flat();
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
      case 'TrashEntry':
        out[model] = await inChunks(dossierIds, (part) => tx.trashEntry.findMany({ where: { dossierId: { in: part } } }) as Promise<AnyRow[]>);
        break;
      case 'AssistantNoteVersion': {
        const highlights = out.Highlight.map((row) => row.id as string);
        const items = out.DossierItem.map((row) => row.id as string);
        const byHighlight = await inChunks(highlights, (part) => tx.assistantNoteVersion.findMany({ where: { highlightId: { in: part } } }) as Promise<AnyRow[]>);
        const byItem = await inChunks(items, (part) => tx.assistantNoteVersion.findMany({ where: { dossierItemId: { in: part } } }) as Promise<AnyRow[]>);
        out[model] = [...new Map([...byHighlight, ...byItem].map((row) => [row.id as string, row])).values()];
        break;
      }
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
    const subjects = new Map(rows.WorkSubject.map((subject) => [subject.id as string, String(subject.name)]));
    const clientsOf = (practiceId: string) =>
      rows.WorkParty.filter((party) => party.practiceId === practiceId && party.proceedingId == null && party.role === 'client' && party.deletedAt == null)
        .map((party) => subjects.get(party.subjectId as string))
        .filter((name): name is string => !!name);
    const practices = rows.WorkPractice.map((practice) => {
      const clients = clientsOf(practice.id as string);
      return { code: String(practice.code), client: clients.length > 0 ? clients.join('; ') : ((practice.client as string | null) ?? null), trashed: practice.deletedAt != null };
    }).sort((a, b) => a.code.localeCompare(b.code));
    return { profileId: userId, migration, tables, files, workbook, practices };
  });
}
