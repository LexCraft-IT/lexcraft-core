import fs from 'node:fs/promises';
import { AppError } from '../../middleware/errorHandler';
import { workDb } from '../db';
import { withChangeSource } from '../service/common';
import { applyScan, isLegacyAnchored, scanFolder, type Outcome, type ReadbackInput, type Scan } from './readback';
import { resolveInside } from './names';
import { reviewId } from './review';
import { REPLACED_DIR, keepCopy } from './writer';

/**
 * What the lawyer answers to the lists of the read-back (spec §8.4), by the id of a finding: never a path. Each function
 * takes a **fresh** scan, made under the job's lock, and names the finding in it: an id that no longer names anything (the
 * file changed since the list was read) is a 404 and nothing is done.
 *
 * - **Keep the app's version** (a conflict or an invalid file): the file is rewritten from the database; what it held is kept
 *   in `_lexcraft/versioni-sostituite/`. A file the person had moved is first brought to its place, so one identity is one file.
 * - **Keep the file's version** (a conflict): the file's fields are applied through the services, over the app's.
 * - **A deleted file:** «trash» sends what it stood for to the trash by the services (`trash`: 30 days, as a deletion from the
 *   page); «keep» puts the file back.
 *
 * Each returns the planned paths the writer must write from the database at once (`force`).
 */

const STALE = 'L’elenco non è più attuale: la cartella è cambiata. Ricaricare l’elenco.';

export type Settled = { force: string[]; changed: boolean };

const find = (scan: Scan, kind: 'conflict' | 'invalid' | 'deleted', id: string): Outcome => {
  const found = scan.outcomes.find((o) => {
    if (kind === 'deleted') return o.deleted !== null && reviewId('deleted', o.path, null) === id;
    if (kind === 'invalid') return o.invalid !== null && o.deleted === null && reviewId('invalid', o.path, o.text) === id;
    return o.invalid === null && o.deleted === null && o.conflicts.length > 0 && reviewId('conflict', o.path, o.text) === id;
  });
  if (!found) throw new AppError(404, STALE);
  return found;
};

/** Brings the file to the path the app would write it at, and makes that path the one to write from the database. */
async function toAppVersion(input: ReadbackInput, outcome: Outcome): Promise<string> {
  const planned = input.plan.files.find((file) => file.entity === outcome.entity && file.code === outcome.code && file.owner === 'editable');
  if (!planned || outcome.rowId === null) throw new AppError(409, 'Questo file non ha una versione dell’app da ripristinare: si corregge o si toglie.');
  if (outcome.path !== planned.path && outcome.text !== null) {
    // Away from its place: what it holds is kept, the file is removed, its record is the planned path's, and the writer writes it there.
    await keepCopy(input.root, REPLACED_DIR, outcome.path, outcome.text, input.now());
    await fs.rm(resolveInside(input.root, outcome.path), { force: true });
    await workDb.workFolderFile.deleteMany({ where: { registerId: input.registerId, path: planned.path, NOT: { id: outcome.rowId } } });
    await workDb.workFolderFile.update({ where: { id: outcome.rowId }, data: { path: planned.path } });
  }
  return planned.path;
}

export async function settleConflict(input: ReadbackInput, scan: Scan, id: string, keep: 'database' | 'file'): Promise<Settled> {
  const found = find(scan, 'conflict', id);
  if (keep === 'database') return { force: [await toAppVersion(input, found)], changed: false };
  // The diary is the practice's history: its entries are never replaced, only added to.
  if (found.entity === 'diary') throw new AppError(409, 'Il diario non si riscrive: una voce già scritta resta com’è. Si può solo tenere la versione dell’app.');
  const preferred = await scanFolder(input, new Set([found.path]));
  const mine = preferred.outcomes.filter((o) => o.path === found.path);
  if (mine.length !== 1) throw new AppError(404, STALE);
  const { changed, retry } = await applyScan(mine);
  if (mine[0].invalid) throw new AppError(409, mine[0].invalid);
  if (retry) throw new AppError(409, 'La scheda è stata modificata altrove: ricaricarla e riprovare.', 'version_conflict');
  return { force: [], changed };
}

export async function settleInvalid(input: ReadbackInput, scan: Scan, id: string): Promise<Settled> {
  const found = find(scan, 'invalid', id);
  // A copy of an anchored note in a practice's folder (an earlier layout): the note is the common file, which stays as it is, any
  // conflict on it included. Only the copy goes, kept first, with its record; nothing is written from the database.
  if (isLegacyAnchored(found)) {
    if (found.text !== null) await keepCopy(input.root, REPLACED_DIR, found.path, found.text, input.now());
    await fs.rm(resolveInside(input.root, found.path), { force: true });
    if (found.rowId !== null) await workDb.workFolderFile.delete({ where: { id: found.rowId } });
    return { force: [], changed: false };
  }
  return { force: [await toAppVersion(input, found)], changed: false };
}

export async function settleDeletion(input: ReadbackInput, scan: Scan, id: string, action: 'trash' | 'keep'): Promise<Settled> {
  const found = find(scan, 'deleted', id);
  if (!(found.deleted as { actions: string[] }).actions.includes(action)) throw new AppError(409, 'Questo file si può solo rimettere: non si elimina da solo.');
  if (action === 'trash') {
    if (!found.trash) throw new AppError(409, 'Non c’è nulla da mandare nel cestino.');
    await withChangeSource('folder', found.trash);
    return { force: [], changed: true };
  }
  const planned = input.plan.files.find((file) => file.entity === found.entity && file.code === found.code && file.owner === 'editable');
  if (!planned) throw new AppError(404, STALE);
  return { force: [planned.path], changed: false };
}
