import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkDb } from '../db';
import { ANCHORED_DIR, anchoredCodeName, noteCodeName, PRACTICES_DIR, type FolderFile, type FolderPlan, type NameStyle, type Pins } from './layout';
import { carryObsidianKeys, sameDocument } from './merge';
import { resolveInside } from './names';
import { MAX_FILE_BYTES, readRegular } from './safeRead';

/**
 * Writes a plan to disk (spec §8.1, §8.2 «Writing back», §8.5): the files whose content changed, nothing else.
 *
 * - **Atomic.** A file is written to a temporary file in its own folder and renamed over the target, so an editor, a sync
 *   client or an agent never reads half of it.
 * - **Never rewritten for nothing.** A file whose text on disk is the plan's is not touched (not its mtime either), and an
 *   editor that has it open is not disturbed.
 * - **What a person edited stays.** An `editable` file whose text on disk is neither the plan's nor the last the app wrote
 *   (`WorkFolderFile`) was changed outside: the app does not write over it. The read-back (`readback.ts`) applies what it can
 *   and makes the file's text the base, after which the file is the app's to rewrite again; a file it could not apply (a
 *   conflict, an invalid file) stays as it is. A file that is gone is written again only when `recreateMissing` says so, or
 *   when the lawyer answered «keep» for it (`force`), never by itself.
 * - **Never rewritten only to reformat.** An editable file that says what the plan says (the same fields and body, whatever
 *   the quoting, the order or the line ends) is not touched; the text on disk becomes the base. When a file is rewritten, the
 *   keys Obsidian added (`tags`, `aliases`, `cssclasses`) are carried over.
 * - **No second file for one identity.** A planned editable file whose record sits at another path where a file still is (moved
 *   by the person, or left by a conflict) is not written anew: the one that exists is the one.
 * - **What was there before stays.** A file of the app's own (guides, views, schemas) that is already in the folder with
 *   other content, and that the app did not write, is copied to `_lexcraft/preesistenti/` before the first write over it:
 *   the folder may be an Obsidian vault the lawyer already had.
 * - **What is in the app's trash leaves the practices** (G-727). A file whose practice, proceeding, event, task, note or source
 *   the plan has no more is moved, as it is, to `_lexcraft/rimossi/` under the path it had (`setAside`): renamed, never
 *   rewritten, so an edit made by hand goes with it. Its record follows with its base, so when the thing is restored the file
 *   goes back to its place (`moveRecorded`), and an edit it carries meets the read-back like any other (applied, or a
 *   conflict). A name already taken, there or here, is never written over. The files the app did not write stay where they are.
 * - **The sources are the app's.** A `source` is the stored text of a norm, read-only on disk (`0o444`: no write permission
 *   on macOS, the read-only attribute on Windows). If one was changed outside (its text is not the last the app wrote) it is
 *   put back from the database and the changed copy is kept in `_lexcraft/fonti-modificate/` (spec §8.5); an update of the
 *   stored text is not a tampering and keeps no copy.
 * - **Inside the root.** Every path is resolved under the root; the real path of the deepest folder that exists is checked
 *   before a folder is made and again before a file is written; a target that is a link, or not a regular file, is never
 *   read, changed or replaced (`ELINK`). Neither a name nor a link inside the folder can send a write elsewhere.
 * - **A name that stays, in the style in force.** A practice's folder, and a note's or a source's file, keep the name they
 *   were first written under (`pinsFrom`), so a renamed dossier does not leave two folders behind, but only a name of the
 *   current style: with `codes` no title of the lawyer's is ever carried over. When the style changes, the files the app
 *   wrote and nobody touched are moved to their new names (`moveRecorded`); a file somebody edited stays where it is.
 *
 * A failure on one file is recorded by its error code and never stops the others. Nothing here logs a path or a value.
 */

export const SOURCES_CHANGED_DIR = '_lexcraft/fonti-modificate';
/** The text of an editable file the lawyer chose to replace with the app's version, kept as it was. */
export const REPLACED_DIR = '_lexcraft/versioni-sostituite';
export const PREEXISTING_DIR = '_lexcraft/preesistenti';
/** The files of what is in the app's trash, each under the path it had (`copia-<n>/` before it when that name is taken). */
export const REMOVED_DIR = '_lexcraft/rimossi';

const REMOVED_PATH = new RegExp(`^${REMOVED_DIR}/(?:copia-\\d+/)?((?:${PRACTICES_DIR}|${ANCHORED_DIR})/.+)$`);
/** The path a file set aside had, or null for a file that is not in `REMOVED_DIR`. */
export const pathBeforeRemoval = (file: string): string | null => REMOVED_PATH.exec(file)?.[1] ?? null;

export type FolderRecord = { path: string; entity: string; code: string | null; fingerprint: string; content: string };

export type WriteOptions = {
  db: WorkDb;
  registerId: string;
  /** The folder's root, absolute. */
  root: string;
  /** The naming style in force: the names pinned from an earlier run are kept only if they have this style. */
  names: NameStyle;
  now?: () => Date;
  /** Write again the editable files that are gone (the lawyer asked for a full rewrite). */
  recreateMissing?: boolean;
  /** Paths the lawyer settled for the app's version: written from the plan whatever is there (a changed file is kept in `REPLACED_DIR`), and made again when gone. */
  force?: ReadonlySet<string>;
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
  /** Files of what went to the app's trash, moved to `REMOVED_DIR`. */
  setAside: number;
  /** Files of what was restored, moved back to their place. */
  broughtBack: number;
  /** Failures, by error code and relative path. */
  errors: Array<{ path: string; code: string }>;
};

export const fingerprintOf = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');

const practiceFolderOf = (file: string): string | null => /^Pratiche\/([^/]+)/.exec(file)?.[1] ?? null;
const stemOf = (file: string): string => path.posix.basename(file).replace(/\.md$/, '');
const practiceCodeOf = (file: string): string => /^Pratiche\/(P-\d+)/.exec(file)?.[1] ?? 'x';

/**
 * The names already in the folder that the layout keeps, from what the app wrote: only names of the style in force. A
 * `codes` folder is exactly the code and a note `N-<id>`; a `titles` one is anything else, so switching style never leaves a
 * client's name in a path (or a code where the lawyer asked for titles).
 */
export function pinsFrom(records: readonly FolderRecord[], names: NameStyle): Pins {
  const folders = new Map<string, string>();
  const stems = new Map<string, string>();
  for (const record of records) {
    if (!record.code) continue;
    // A file set aside keeps its name for the day it comes back.
    const at = pathBeforeRemoval(record.path) ?? record.path;
    if (record.entity === 'practice') {
      const folder = practiceFolderOf(at);
      if (folder !== null && (folder === record.code) === (names === 'codes')) folders.set(record.code, folder);
    } else if (record.entity === 'note' || record.entity === 'source' || (record.entity === 'anchored-note' && at.startsWith(`${ANCHORED_DIR}/`))) {
      // An anchored note counts only where it lives now (the common folder), not in the per-practice copies of an earlier layout.
      const stem = stemOf(at);
      const codeName = record.entity === 'note' ? noteCodeName(record.code) : anchoredCodeName(record.code);
      const codeStyle = record.entity !== 'source' && (stem === codeName || stem.startsWith(`${codeName} `));
      if (record.entity === 'source' || codeStyle === (names === 'codes')) stems.set(`${record.entity}:${record.code}`, stem);
    }
  }
  return { folders, stems };
}

const exists = (target: string): Promise<boolean> => fs.lstat(target).then(() => true, () => false);

type Seen = { kind: 'missing' } | { kind: 'file' } | { kind: 'other' };

/** What is at a path, without following a link: nothing, a regular file, or anything else (a link, a folder…). */
async function seen(target: string): Promise<Seen> {
  try {
    const stat = await fs.lstat(target);
    return stat.isFile() ? { kind: 'file' } : { kind: 'other' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
}

const fail = (code: string): Error => Object.assign(new Error(code), { code });

function isInside(rootReal: string, real: string): boolean {
  return real === rootReal || real.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep);
}

async function assertRealInside(rootReal: string, folder: string): Promise<void> {
  if (!isInside(rootReal, await fs.realpath(folder))) throw fail('EOUTSIDE');
}

/** Makes a folder, after checking where the deepest part of it that already exists really is: no link takes it outside. */
/**
 * A path's folder, when it is there, is the root or inside it once every link is resolved: `seen` looks at the last
 * part only, so a folder of the path that is a link to elsewhere would let a file outside be read (or made read-only).
 */
async function assertParentInside(rootReal: string, target: string): Promise<void> {
  let real: string;
  try {
    real = await fs.realpath(path.dirname(target));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!isInside(rootReal, real)) throw fail('EOUTSIDE');
}

async function mkdirInside(rootReal: string, folder: string): Promise<void> {
  let ancestor = folder;
  for (;;) {
    try {
      await fs.lstat(ancestor);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw fail('EOUTSIDE');
      ancestor = parent;
    }
  }
  await assertRealInside(rootReal, ancestor);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await assertRealInside(rootReal, folder);
}

/** A file's text, or null when it is not there. The caller has seen that it is a regular file. */
const readFile = (file: string, maxBytes?: number): Promise<string> => readRegular(file, { maxBytes });

/** What tells a file that changed from the one read: its size and its last change. Null when it is not there. */
type Stamp = { size: number; mtimeMs: number } | null;
async function stampOf(file: string): Promise<Stamp> {
  try {
    const stat = await fs.lstat(file);
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Writes `content` to `target` through a temporary file beside it. The caller has seen that `target` is not a link.
 * With `expected`, the file must still be the one read (same size and last change) right before the rename; otherwise
 * nothing is written and the answer is false.
 */
async function writeAtomic(target: string, content: string, readOnly: boolean, expected: Stamp = null): Promise<boolean> {
  const folder = path.dirname(target);
  const temp = path.join(folder, `.${path.basename(target).slice(0, 40)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.writeFile(temp, content, { encoding: 'utf8', mode: readOnly ? 0o444 : 0o600, flag: 'wx' });
    if (expected !== null) {
      const now = await stampOf(target);
      if (now === null || now.size !== expected.size || now.mtimeMs !== expected.mtimeMs) {
        await fs.rm(temp, { force: true });
        return false;
      }
    }
    // A read-only target cannot be replaced on Windows: make it writable first (a no-op elsewhere, and never a link).
    if ((await seen(target)).kind === 'file') await fs.chmod(target, 0o600).catch(() => undefined);
    await fs.rename(temp, target);
    if (readOnly) await fs.chmod(target, 0o444);
    return true;
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** A name for a copy kept in `_lexcraft/`: the day, the practice, a random part (two copies never share one), the file. */
const copyName = (dir: string, stamp: string, file: string): string =>
  `${dir}/${stamp}-${practiceCodeOf(file)}-${randomBytes(3).toString('hex')}-${file.replace(/^Pratiche\/[^/]+\//, '').replace(/\//g, '__')}`.slice(0, 200);

/**
 * Keeps `text` (what a file held) in one of the app's folders (`dir`, under `_lexcraft/`) under a name made of the day, the
 * practice and the file: for a file the lawyer chose to replace with the app's version (`resolve.ts`). Inside the root, as
 * every write is.
 */
export async function keepCopy(root: string, dir: string, relative: string, text: string, at: Date): Promise<void> {
  const rootReal = await fs.realpath(path.resolve(root));
  const copy = resolveInside(root, copyName(dir, at.toISOString().replace(/[:.]/g, '-'), relative));
  await mkdirInside(rootReal, path.dirname(copy));
  await writeAtomic(copy, text, false);
}

/** Removes the empty folders under `dir` and `dir` itself if nothing is left in it. Never follows a link. */
async function pruneEmpty(dir: string): Promise<void> {
  try {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) if (entry.isDirectory()) await pruneEmpty(path.join(dir, entry.name));
    await fs.rmdir(dir);
  } catch {
    // Not empty, or not there: left as it is.
  }
}

/**
 * The files the app wrote under another name (the style changed, a title or a code did) and nobody touched, moved to their
 * new name. A file edited since, or one whose new name is taken, stays where it is (it is then `stale`). A file set aside
 * (`REMOVED_DIR`) whose practice or event is live again goes back to its place, edited or not: it is moved, never rewritten.
 * Updates the rows in place, and returns how many files came back from `REMOVED_DIR`.
 */
async function moveRecorded(db: WorkDb, registerId: string, root: string, rootReal: string, plan: FolderPlan, rows: Array<FolderRecord & { id: string }>, removed: Set<string>): Promise<number> {
  let broughtBack = 0;
  const planned = new Map<string, FolderFile[]>();
  for (const file of plan.files) if (file.code) planned.set(`${file.entity}:${file.code}`, [...(planned.get(`${file.entity}:${file.code}`) ?? []), file]);
  const recorded = new Map<string, Array<FolderRecord & { id: string }>>();
  for (const row of rows) if (row.code) recorded.set(`${row.entity}:${row.code}`, [...(recorded.get(`${row.entity}:${row.code}`) ?? []), row]);
  const paths = new Set(plan.files.map((file) => file.path));
  const left = new Set<string>();
  for (const [key, wanted] of planned) {
    const had = recorded.get(key) ?? [];
    // Only one file and one record of that identity (the copies of an anchored note an earlier layout wrote in each practice are several: the stale step handles them).
    // A file set aside is the identity's when no other is (those copies do not count).
    const aside = had.filter((row) => pathBeforeRemoval(row.path) !== null);
    const others = had.filter((row) => !aside.includes(row) && !(row.entity === 'anchored-note' && row.path.startsWith(`${PRACTICES_DIR}/`)));
    const returning = aside.length === 1 && others.length === 0;
    if (wanted.length !== 1 || (had.length !== 1 && !returning)) continue;
    const [file] = wanted;
    const [row] = returning ? aside : had;
    if (row.path === file.path || paths.has(row.path)) continue;
    try {
      const from = resolveInside(root, row.path);
      const to = resolveInside(root, file.path);
      await assertRealInside(rootReal, path.dirname(from));
      await assertParentInside(rootReal, to);
      const [now, there] = [await seen(from), await seen(to)];
      if (now.kind !== 'file' || there.kind !== 'missing') continue;
      if (!returning && fingerprintOf(await readFile(from, 16 * MAX_FILE_BYTES)) !== row.fingerprint) continue;
      await mkdirInside(rootReal, path.dirname(to));
      await fs.rename(from, to);
      // A row left at the new path by an earlier life of it would make the new one a duplicate.
      const twins = await db.workFolderFile.findMany({ where: { registerId, path: file.path, NOT: { id: row.id } }, select: { id: true } });
      await db.workFolderFile.deleteMany({ where: { id: { in: twins.map((twin) => twin.id) } } });
      for (const twin of twins) removed.add(twin.id);
      await db.workFolderFile.update({ where: { id: row.id }, data: { path: file.path } });
      row.path = file.path;
      if (returning) broughtBack += 1;
      left.add(practiceFolderOf(from.slice(root.length + 1).split(path.sep).join('/')) ?? '');
    } catch {
      // The file stays where it was; the run goes on.
    }
  }
  // The practice folders the files left: their empty folders go (a folder that still holds a person's file stays).
  for (const folder of left) if (folder !== '') await pruneEmpty(path.join(root, 'Pratiche', folder));
  if (broughtBack > 0) await pruneRemoved(root, rootReal);
  return broughtBack;
}

/** The empty folders under `REMOVED_DIR`, and it: never through a link that leads outside. */
async function pruneRemoved(root: string, rootReal: string): Promise<void> {
  const dir = resolveInside(root, REMOVED_DIR);
  try {
    await assertRealInside(rootReal, dir);
  } catch {
    return;
  }
  await pruneEmpty(dir);
}

/**
 * Moves the file of something that is in the app's trash to `REMOVED_DIR`, as it is, and its record with it. The record keeps
 * its base (what the app last wrote), so an edit made by hand is still an edit when the file comes back. Answers false when
 * there is no file to move.
 */
async function setAside(db: WorkDb, root: string, rootReal: string, row: FolderRecord & { id: string }): Promise<boolean> {
  const had = pathBeforeRemoval(row.path);
  // Already there; or a person put it back where it was while its practice or event is still in the trash.
  if (had !== null && (await seen(resolveInside(root, row.path))).kind !== 'missing') return false;
  const place = had ?? row.path;
  const from = resolveInside(root, place);
  await assertParentInside(rootReal, from);
  const found = await seen(from);
  if (found.kind === 'missing') return false;
  if (found.kind === 'other') throw fail('ELINK');
  let target = `${REMOVED_DIR}/${place}`;
  for (let n = 2; (await seen(resolveInside(root, target))).kind !== 'missing'; n += 1) {
    if (n > 1000) throw fail('EEXIST');
    target = `${REMOVED_DIR}/copia-${n}/${place}`;
  }
  const to = resolveInside(root, target);
  await mkdirInside(rootReal, path.dirname(to));
  await fs.rename(from, to);
  await db.workFolderFile.update({ where: { id: row.id }, data: { path: target } });
  row.path = target;
  return true;
}

/** Writes what changed; returns what was done. */
export async function writeFolder(layout: (pins: Pins) => FolderPlan, options: WriteOptions): Promise<WriteReport> {
  const { db, registerId, names, now = () => new Date(), recreateMissing = false, force = new Set<string>() } = options;
  const root = path.resolve(options.root);
  await fs.mkdir(root, { recursive: true });
  const rootReal = await fs.realpath(root);

  const rows = await db.workFolderFile.findMany({ where: { registerId }, orderBy: [{ writtenAt: 'asc' }, { path: 'asc' }] });
  // A root with no `_lexcraft/` is a new folder (the shell was given another, or it was emptied): what the app wrote
  // elsewhere says nothing about it, so no name is kept, no file counts as «deleted», no row is a base.
  const fresh = !(await exists(path.join(root, '_lexcraft')));
  const known = fresh ? [] : rows;
  const plan = layout(pinsFrom(known, names));
  // The rows a move deleted (an earlier life left at the new path) are no record any more.
  const removed = new Set<string>();
  const broughtBack = fresh ? 0 : await moveRecorded(db, registerId, root, rootReal, plan, known, removed);
  // What is in the trash leaves the practices before anything is written: its name may be another's now.
  const live = new Map(plan.files.flatMap((file) => (file.code ? [[`${file.entity}:${file.code}`, file.path] as const] : [])));
  const asideErrors: WriteReport['errors'] = [];
  let asideCount = 0;
  const emptied = new Set<string>();
  const liveFolders = new Set(plan.files.map((file) => practiceFolderOf(file.path)));
  for (const row of known) {
    // (Not the copies of an anchored note in a practice's folder, which an earlier layout wrote: the last step has them.)
    if (!row.code || removed.has(row.id) || live.has(`${row.entity}:${row.code}`) || (row.entity === 'anchored-note' && row.path.startsWith(`${PRACTICES_DIR}/`))) continue;
    const folder = practiceFolderOf(pathBeforeRemoval(row.path) ?? row.path);
    try {
      if (!(await setAside(db, root, rootReal, row))) continue;
      asideCount += 1;
      if (folder !== null && !liveFolders.has(folder)) emptied.add(folder);
    } catch (error) {
      asideErrors.push({ path: row.path, code: (error as NodeJS.ErrnoException).code ?? 'EFAIL' });
    }
  }
  // The folder of a practice in the trash goes once it is empty; what the person put in it stays, and the folder with it.
  for (const folder of emptied) await pruneEmpty(path.join(root, PRACTICES_DIR, folder));
  const records = new Map(rows.filter((row) => !removed.has(row.id)).map((row) => [row.path, row]));
  const report: WriteReport = { files: plan.files.length, written: 0, unchanged: 0, heldBack: 0, restored: 0, stale: 0, setAside: asideCount, broughtBack, errors: asideErrors };

  const record = async (file: FolderFile, fingerprint: string, content: string = file.content): Promise<void> => {
    const data = { entity: file.entity, code: file.code, fingerprint, content, writtenAt: now() };
    const existing = records.get(file.path);
    if (existing) await db.workFolderFile.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } });
    else await db.workFolderFile.create({ data: { registerId, path: file.path, ...data } });
  };
  // A row by identity, for the files whose record is at another path (see «No second file for one identity»).
  const atOtherPath = new Map<string, FolderRecord[]>();
  // (Not the copies of an anchored note in a practice's folder, which an earlier layout wrote: they are several for one note, and left to the stale step.)
  for (const row of known) if (row.code && !(row.entity === 'anchored-note' && row.path.startsWith(`${PRACTICES_DIR}/`))) atOtherPath.set(`${row.entity}:${row.code}`, [...(atOtherPath.get(`${row.entity}:${row.code}`) ?? []), row]);
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  /** Keeps what is at `target` (its text read by the caller) in a folder of the app's, before the app writes over it. */
  const keep = async (dir: string, file: FolderFile, text: string): Promise<void> => {
    const copy = resolveInside(root, copyName(dir, stamp, file.path));
    await mkdirInside(rootReal, path.dirname(copy));
    await writeAtomic(copy, text, false);
  };

  // The folders, empty ones too (Note/, Compiti/…): a person drops a file into them.
  for (const dir of plan.dirs) {
    try {
      await mkdirInside(rootReal, resolveInside(root, dir));
    } catch (error) {
      report.errors.push({ path: dir, code: (error as NodeJS.ErrnoException).code ?? 'EFAIL' });
    }
  }

  for (const file of plan.files) {
    try {
      const target = resolveInside(root, file.path);
      const fingerprint = fingerprintOf(file.content);
      const previous = fresh ? undefined : records.get(file.path);
      const readOnly = file.owner === 'source';
      // Never through a link, never over a folder: only a regular file is read, changed or replaced, in a folder that is
      // the root's.
      await assertParentInside(rootReal, target);
      const found = await seen(target);
      if (found.kind === 'other') throw fail('ELINK');
      const before = found.kind === 'file' ? await stampOf(target) : null;
      // A file far larger than what the app writes there is not the app's: left as it is, and said by its code.
      const onDisk = found.kind === 'file' ? await readFile(target, Math.max(MAX_FILE_BYTES, Buffer.byteLength(file.content, 'utf8') * 2)) : null;
      // What is there is the app's own last version: not a person's, not a stranger's.
      const ours = onDisk !== null && previous !== undefined && fingerprintOf(onDisk) === previous.fingerprint;

      if (onDisk === file.content) {
        // The text is right. A source must also be read-only (a copy restored from a backup may not be).
        if (readOnly && ((await fs.stat(target)).mode & 0o222) !== 0) await fs.chmod(target, 0o444);
        if (!previous || previous.fingerprint !== fingerprint) await record(file, fingerprint);
        report.unchanged += 1;
        continue;
      }

      const forced = file.owner === 'editable' && force.has(file.path);
      if (onDisk !== null && file.owner === 'editable' && sameDocument(onDisk, file.content)) {
        // The same document in other words (quoting, order, line ends, Obsidian's own keys): nothing to write; what is there is the base.
        if (!previous || previous.fingerprint !== fingerprintOf(onDisk)) await record(file, fingerprintOf(onDisk), onDisk);
        report.unchanged += 1;
        continue;
      }
      if (onDisk !== null && file.owner === 'editable' && !ours && !forced) {
        // Changed outside the app (or never written by it): not ours to overwrite.
        report.heldBack += 1;
        continue;
      }
      if (onDisk === null && file.owner === 'editable' && previous && !recreateMissing && !forced) {
        report.heldBack += 1;
        continue;
      }
      if (onDisk === null && file.owner === 'editable' && !previous && !forced && (atOtherPath.get(`${file.entity}:${file.code}`) ?? []).some((other) => other.path !== file.path)) {
        // One identity, one file: the one the person moved (or the conflict left) is where it is.
        const there = (atOtherPath.get(`${file.entity}:${file.code}`) ?? []).filter((other) => other.path !== file.path);
        let elsewhere = false;
        for (const other of there) elsewhere ||= await exists(resolveInside(root, other.path));
        if (elsewhere) {
          report.heldBack += 1;
          continue;
        }
      }

      await mkdirInside(rootReal, path.dirname(target));
      let content = file.content;
      if (onDisk !== null && file.owner === 'editable') {
        content = carryObsidianKeys(file.content, onDisk);
        // The app's version over a changed file (the lawyer's choice): the changed one is kept.
        if (forced && !ours) await keep(REPLACED_DIR, file, onDisk);
      }
      if (onDisk !== null && !ours) {
        // A source changed outside, or a file of the app's that was in the folder before the app (a vault's README): kept.
        if (file.owner === 'source') {
          await keep(SOURCES_CHANGED_DIR, file, onDisk);
          report.restored += 1;
        } else if (file.owner === 'app') {
          await keep(PREEXISTING_DIR, file, onDisk);
        }
      }
      // An editable file the app is about to replace is still the one it read, or a person saved it meanwhile: left (§5.7).
      if (!(await writeAtomic(target, content, readOnly, file.owner === 'editable' ? before : null))) {
        report.heldBack += 1;
        continue;
      }
      await record(file, content === file.content ? fingerprint : fingerprintOf(content), content);
      report.written += 1;
    } catch (error) {
      report.errors.push({ path: file.path, code: (error as NodeJS.ErrnoException).code ?? 'EFAIL' });
    }
  }

  // What the app wrote and the plan no longer has: a row whose file is gone goes with it; a file still there is left alone
  // (what is in the trash was set aside above).
  // (A new folder has no past: the rows of another one are not its to count or to drop.)
  if (!fresh) {
    const planned = new Set(plan.files.map((file) => file.path));
    const [gone, left] = [[] as string[], [] as string[]];
    for (const row of rows) {
      if (planned.has(row.path) || removed.has(row.id)) continue;
      try {
        const target = resolveInside(root, row.path);
        // An anchored note's copy in a practice's folder (the layout before the common folder): removed when nobody touched it,
        // kept (stale) when it was edited; the read-back lists it, so the edit is not lost.
        if (row.entity === 'anchored-note' && row.path.startsWith(`${PRACTICES_DIR}/`) && (await seen(target)).kind === 'file' && fingerprintOf(await readFile(target)) === row.fingerprint) {
          await fs.rm(target, { force: true });
          await pruneEmpty(path.dirname(target));
          gone.push(row.id);
          continue;
        }
        // Live again with a file of its own at its place: the one set aside is only a copy, kept without a record.
        const aside = pathBeforeRemoval(row.path) !== null;
        const place = live.get(`${row.entity}:${row.code}`);
        if (aside && place !== undefined && (await db.workFolderFile.count({ where: { registerId, path: place } })) > 0) {
          gone.push(row.id);
          continue;
        }
        if (!(await exists(target))) gone.push(row.id);
        // What was set aside is where it belongs: not left over.
        else if (!aside || place !== undefined) left.push(row.id);
      } catch {
        left.push(row.id);
      }
    }
    if (gone.length > 0) await db.workFolderFile.deleteMany({ where: { id: { in: gone } } });
    report.stale = left.length;
  }
  return report;
}
