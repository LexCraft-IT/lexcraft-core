import { workDb } from '../db';
import { ANCHORED_DIR, APP_DIR, PRACTICE_SUBDIRS, PRACTICES_DIR, PREEXISTING_DIR, SCADENZARIO, SCHEMA_DIR } from './layout';
import { REMOVED_DIR, REPLACED_DIR, SOURCES_CHANGED_DIR } from './writer';

/**
 * What «Cancella anche le cartelle delle pratiche» may remove from the practices' folder (T201, spec
 * 2026-12-17-desktop-wipe-local-data-design), paths relative to the root, `/`-separated:
 * - `files`: the files the writer recorded as its own (`WorkFolderFile`);
 * - `dirs`, removed whole: the folders under `_lexcraft/` where it keeps what it set aside (`rimossi/`) and its copies of
 *   files the lawyer edited;
 * - `empty`: the folders the layout makes (the fixed ones, and each practice's folder with its sub-folders, whose names
 *   carry the practice's title): removed only when empty, with the empty folders inside them.
 * Nothing else: a folder the lawyer chose may hold a `Pratiche/` or a `README.md` of their own, and the files they added
 * to a practice's folder stay. Never `_lexcraft/preesistenti/`, the lawyer's own files set aside before the writer first
 * wrote there.
 */
export type WipeManifest = { version: 1; files: string[]; dirs: string[]; empty: string[] };

const kept = (path: string): boolean => path === PREEXISTING_DIR || path.startsWith(`${PREEXISTING_DIR}/`);

export function wipeManifestOf(paths: readonly string[]): WipeManifest {
  const files = [...new Set(paths)].filter((path) => !kept(path)).sort();
  const practices = new Set<string>();
  for (const path of files) {
    const [top, folder, ...rest] = path.split('/');
    if (top === PRACTICES_DIR && folder && rest.length > 0) practices.add(`${PRACTICES_DIR}/${folder}`);
  }
  const empty = [APP_DIR, SCHEMA_DIR, SCADENZARIO, PRACTICES_DIR, ANCHORED_DIR];
  for (const folder of [...practices].sort()) empty.push(folder, ...PRACTICE_SUBDIRS.map((sub) => `${folder}/${sub}`));
  return { version: 1, files, dirs: [REMOVED_DIR, SOURCES_CHANGED_DIR, REPLACED_DIR], empty };
}

/** The manifest of every register's recorded files, from the local file. */
export async function folderWipeManifest(): Promise<WipeManifest> {
  const rows = await workDb.workFolderFile.findMany({ select: { path: true } });
  return wipeManifestOf(rows.map((row) => row.path));
}
