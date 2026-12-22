import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { chunks } from '../chunks';
import { workDb } from '../db';
import { removeVersionFile, storedFiles, workStore } from './store';

/**
 * The orphans' sweep (spec 2026-12-07-work-documents-design §4): a file of the store that no version and no draft names, older than
 * a day, is removed. Orphans are files written for an import whose rows were never written (the app stopped in
 * between), temporary files of a write cut short, and the files of an account deleted with its rows.
 *
 * Run once per launch, after Work's one-time steps (`src/local/main.ts`), outside any request. A day of margin: a file
 * written a moment ago, whose rows are being written, is never touched. Counted on stderr, never named.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const VERSION_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEMPORARY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

export async function sweepOrphanDocuments(report: (message: string) => void = (message) => void process.stderr.write(`[lexcraft] ${message}\n`), minAgeMs = DAY_MS): Promise<number> {
  const store = workStore();
  if (!store) return 0;
  const old = (await storedFiles(store)).filter((file) => file.ageMs >= minAgeMs);
  const temporary = old.filter((file) => TEMPORARY.test(file.name)).map((file) => file.name);
  const candidates = old.filter((file) => VERSION_FILE.test(file.name)).map((file) => file.name);
  const named = new Set<string>();
  for (const part of chunks(candidates)) {
    for (const row of await workDb.workDocumentVersion.findMany({ where: { id: { in: part } }, select: { id: true } })) named.add(row.id);
    // A draft's file is named by its row as a version's is: a draft older than a day is never an orphan (editor spec §2.1).
    for (const row of await workDb.workDocumentDraft.findMany({ where: { id: { in: part } }, select: { id: true } })) named.add(row.id);
  }
  const orphans = candidates.filter((id) => !named.has(id));
  let removed = 0;
  for (const id of orphans) {
    await removeVersionFile(store, id).then(() => (removed += 1), () => undefined);
  }
  // A temporary file is a write cut short: its version's own file, if there is one, is left alone.
  for (const name of temporary) await unlink(path.join(store.dir, name)).then(() => (removed += 1), () => undefined);
  if (removed > 0) report(`work documents: ${removed} orphan file(s) removed from the store`);
  return removed;
}
