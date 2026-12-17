import { workDb } from '../db';
import { PREEXISTING_DIR } from './layout';
import { REPLACED_DIR, SOURCES_CHANGED_DIR } from './writer';

/**
 * What «Cancella anche le cartelle delle pratiche» may remove from the practices' folder (T201, spec
 * 2026-12-17-desktop-wipe-local-data-design): the files the writer recorded as its own (`WorkFolderFile`, the files it
 * wrote and the ones it set aside in `_lexcraft/rimossi/`), and, whole, the folders under `_lexcraft/` where it keeps
 * copies of practice files the lawyer edited. Nothing else: a folder the lawyer chose may hold a `Pratiche/` or a
 * `README.md` of their own, and the files they added to a practice's folder stay. Never `_lexcraft/preesistenti/`, the
 * lawyer's own files set aside before the writer first wrote there. Paths relative to the root, `/`-separated.
 */
export type WipeManifest = { version: 1; files: string[]; dirs: string[] };

const kept = (path: string): boolean => path === PREEXISTING_DIR || path.startsWith(`${PREEXISTING_DIR}/`);

export function wipeManifestOf(paths: readonly string[]): WipeManifest {
  const files = [...new Set(paths)].filter((path) => !kept(path)).sort();
  return { version: 1, files, dirs: [SOURCES_CHANGED_DIR, REPLACED_DIR] };
}

/** The manifest of every register's recorded files, from the local file. */
export async function folderWipeManifest(): Promise<WipeManifest> {
  const rows = await workDb.workFolderFile.findMany({ select: { path: true } });
  return wipeManifestOf(rows.map((row) => row.path));
}
