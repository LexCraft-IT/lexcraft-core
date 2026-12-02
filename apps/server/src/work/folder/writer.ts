import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkDb } from '../db';
import type { FolderFile, FolderPlan } from './layout';
import { resolveInside } from './names';

/**
 * Writes a plan to disk (spec §8.1, §8.2 «Writing back», §8.5): the files whose content changed, nothing else.
 *
 * - **Atomic.** A file is written to a temporary file in its own folder and renamed over the target, so an editor, a sync
 *   client or an agent never reads half of it.
 * - **Never rewritten for nothing.** A file whose text on disk is the plan's is not touched (not its mtime either), and an
 *   editor that has it open is not disturbed.
 * - **What a person edited stays.** An `editable` file whose text on disk is neither the plan's nor the last the app wrote
 *   (`WorkFolderFile`) was changed outside: the app does not write over it (reading it back is the next pull request). A
 *   file that is gone is written again only when `recreateMissing` says so, never by itself.
 * - **The sources are the app's.** A `source` is the stored text of a norm, read-only on disk (`0o444`: no write permission
 *   on macOS, the read-only attribute on Windows). If one changed anyway it is restored from the database and the changed
 *   copy is kept in `_lexcraft/fonti-modificate/` with its date (spec §8.5).
 * - **Inside the root.** Every path is resolved under the root and its folder's real path is checked, so neither a name nor
 *   a symbolic link inside the folder can send a write elsewhere.
 * - **A name that stays.** A practice's folder, and a note's or a source's file, keep the name they were first written
 *   under, whatever the title says later, so a renamed dossier does not leave two folders behind (`pinPlan`).
 *
 * A failure on one file is recorded by its error code and never stops the others. Nothing here logs a path or a value.
 */

export const SOURCES_CHANGED_DIR = '_lexcraft/fonti-modificate';

export type FolderRecord = { path: string; entity: string; code: string | null; fingerprint: string; content: string };

export type WriteOptions = {
  db: WorkDb;
  registerId: string;
  /** The folder's root, absolute. */
  root: string;
  now?: () => Date;
  /** Write again the editable files that are gone (the lawyer asked for a full rewrite). */
  recreateMissing?: boolean;
};

export type WriteReport = {
  files: number;
  written: number;
  unchanged: number;
  /** Editable files changed or removed outside: left as they are. */
  heldBack: number;
  /** Sources found changed on disk and put back. */
  restored: number;
  /** Files the app wrote before and the plan no longer has: left in place. */
  stale: number;
  /** Failures, by error code and relative path. */
  errors: Array<{ path: string; code: string }>;
};

export const fingerprintOf = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');

/** The plan with every practice folder, note and source at the path the app first wrote it under. */
export function pinPlan(plan: FolderPlan, records: readonly FolderRecord[]): FolderPlan {
  const folderOf = (file: string): string | null => /^Pratiche\/[^/]+/.exec(file)?.[0] ?? null;
  // A practice's folder by its code, from the practice file already written.
  const known = new Map<string, string>();
  for (const record of records) if (record.entity === 'practice' && record.code) known.set(record.code, folderOf(record.path) as string);
  const move = new Map<string, string>();
  for (const file of plan.files) {
    if (file.entity !== 'practice' || !file.code) continue;
    const old = known.get(file.code);
    const now = folderOf(file.path);
    if (old && now && old !== now) move.set(now, old);
  }
  const remap = (p: string): string => {
    const folder = folderOf(p);
    const old = folder ? move.get(folder) : undefined;
    return old ? old + p.slice((folder as string).length) : p;
  };
  const byKey = new Map(records.filter((r) => (r.entity === 'note' || r.entity === 'source') && r.code).map((r) => [`${r.entity}:${r.code}`, r.path]));
  const files = plan.files.map((file) => {
    let target = remap(file.path);
    const pinned = file.code ? byKey.get(`${file.entity}:${file.code}`) : undefined;
    // Only inside the same practice folder: an item that moved to another dossier takes its new place.
    if (pinned && (file.entity === 'note' || file.entity === 'source') && folderOf(pinned) === folderOf(target) && path.posix.dirname(pinned) === path.posix.dirname(target)) target = pinned;
    return target === file.path ? file : { ...file, path: target };
  });
  const dirs = [...new Set(plan.dirs.map(remap))];
  return { files, dirs };
}

const exists = (target: string): Promise<boolean> => fs.stat(target).then(() => true, () => false);

const readOrNull = async (file: string): Promise<string | null> => {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

async function assertRealInside(rootReal: string, folder: string): Promise<void> {
  const real = await fs.realpath(folder);
  if (real !== rootReal && !real.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep)) throw Object.assign(new Error('outside'), { code: 'EOUTSIDE' });
}

/** Writes `content` to `target` through a temporary file beside it. */
async function writeAtomic(target: string, content: string, readOnly: boolean): Promise<void> {
  const folder = path.dirname(target);
  const temp = path.join(folder, `.${path.basename(target).slice(0, 40)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.writeFile(temp, content, { encoding: 'utf8', mode: readOnly ? 0o444 : 0o600, flag: 'wx' });
    // A read-only target cannot be replaced on Windows: make it writable first (a no-op elsewhere).
    await fs.chmod(target, 0o600).catch(() => undefined);
    await fs.rename(temp, target);
    if (readOnly) await fs.chmod(target, 0o444);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Writes what changed; returns what was done. */
export async function writeFolder(plan: FolderPlan, options: WriteOptions): Promise<WriteReport> {
  const { db, registerId, now = () => new Date(), recreateMissing = false } = options;
  const root = path.resolve(options.root);
  await fs.mkdir(root, { recursive: true });
  const rootReal = await fs.realpath(root);

  const rows = await db.workFolderFile.findMany({ where: { registerId } });
  const records = new Map(rows.map((row) => [row.path, row]));
  // A root with no `_lexcraft/` is a new folder (the shell was given another, or it was emptied): what the app wrote
  // elsewhere says nothing about it, so no name is kept and no file counts as «deleted».
  const fresh = !(await exists(path.join(root, '_lexcraft')));
  const known = fresh ? [] : rows;
  const pinned = pinPlan(plan, known);
  const report: WriteReport = { files: pinned.files.length, written: 0, unchanged: 0, heldBack: 0, restored: 0, stale: 0, errors: [] };

  const record = async (file: FolderFile, fingerprint: string): Promise<void> => {
    const at = now();
    const data = { entity: file.entity, code: file.code, fingerprint, content: file.content, writtenAt: at };
    const existing = records.get(file.path);
    if (existing) await db.workFolderFile.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } });
    else await db.workFolderFile.create({ data: { registerId, path: file.path, ...data } });
  };

  // The folders, empty ones too (Note/, Compiti/…): a person drops a file into them.
  for (const dir of pinned.dirs) {
    try {
      const target = resolveInside(root, dir);
      await fs.mkdir(target, { recursive: true, mode: 0o700 });
      await assertRealInside(rootReal, target);
    } catch (error) {
      report.errors.push({ path: dir, code: (error as NodeJS.ErrnoException).code ?? 'EFAIL' });
    }
  }

  for (const file of pinned.files) {
    try {
      const target = resolveInside(root, file.path);
      const fingerprint = fingerprintOf(file.content);
      const previous = fresh ? undefined : records.get(file.path);
      const onDisk = await readOrNull(target);
      const readOnly = file.owner === 'source';

      if (onDisk === file.content) {
        // The text is right. A source must also be read-only (a copy restored from a backup may not be).
        if (readOnly) {
          const mode = (await fs.stat(target)).mode & 0o222;
          if (mode !== 0) await fs.chmod(target, 0o444);
        }
        if (!previous || previous.fingerprint !== fingerprint) await record(file, fingerprint);
        report.unchanged += 1;
        continue;
      }

      if (onDisk !== null && file.owner === 'editable' && !(previous && fingerprintOf(onDisk) === previous.fingerprint)) {
        // Changed outside the app (or never written by it): not ours to overwrite.
        report.heldBack += 1;
        continue;
      }
      if (onDisk === null && file.owner === 'editable' && previous && !recreateMissing) {
        report.heldBack += 1;
        continue;
      }

      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await assertRealInside(rootReal, path.dirname(target));
      if (onDisk !== null && file.owner === 'source') {
        const stamp = now().toISOString().replace(/[:.]/g, '-');
        const copy = resolveInside(root, `${SOURCES_CHANGED_DIR}/${stamp}-${path.posix.basename(file.path)}`);
        await fs.mkdir(path.dirname(copy), { recursive: true, mode: 0o700 });
        await assertRealInside(rootReal, path.dirname(copy));
        await writeAtomic(copy, onDisk, false);
        report.restored += 1;
      }
      await writeAtomic(target, file.content, readOnly);
      await record(file, fingerprint);
      report.written += 1;
    } catch (error) {
      report.errors.push({ path: file.path, code: (error as NodeJS.ErrnoException).code ?? 'EFAIL' });
    }
  }
  const planned = new Set(pinned.files.map((file) => file.path));
  report.stale = rows.filter((row) => !planned.has(row.path)).length;
  return report;
}
