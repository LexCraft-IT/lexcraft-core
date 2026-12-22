import type { RequestHandler } from 'express';

/**
 * Work in three levels, as `app.ts` mounts it in the desktop app's local mode (spec §7.1): `/api/work`. The router
 * lives in `src/work/`, which the online type check leaves out and the online server never loads, so it is reached with
 * a `require` typed loosely (as `lib/prisma.ts` reaches the local client), never an import: the online build needs
 * neither `src/work/` nor the local client.
 */
export function localWork(): RequestHandler {
  return (require('../work/router') as { workRouter: RequestHandler }).workRouter;
}

/** The gate that answers 503 `work_busy` while an import holds the file (`src/work/busy.ts`), mounted before everything else on `/api`. */
export function localBusyGate(): RequestHandler {
  return (require('../work/busy') as { busyGate: RequestHandler }).busyGate;
}

/** The gate of Work's one-time steps (`src/work/upgrade/startup.ts`), reached the same way. */
export type LocalUpgradeGate = { pass: () => Promise<void>; passed: Promise<boolean> };
export function localUpgradeGate(): (userId: string) => LocalUpgradeGate {
  return (require('../work/upgrade/startup') as { upgradeGate: (userId: string) => LocalUpgradeGate }).upgradeGate;
}

/** The documents' orphans' sweep (spec 2026-12-07-work-documents-design §4), reached the same way. */
export function localDocumentSweep(): () => Promise<number> {
  return (require('../work/documents/sweep') as { sweepOrphanDocuments: () => Promise<number> }).sweepOrphanDocuments;
}

/** The editor's drafts' recovery (editor spec 2026-12-14-work-document-editor-design §2.1), reached the same way. */
export function localDraftRecovery(): () => Promise<number> {
  return (require('../work/documents/recoverDrafts') as { recoverDrafts: () => Promise<number> }).recoverDrafts;
}

/** Work's alert job (spec §6.3), reached the same way: the online type check never follows it into `src/work/`. */
export function localNoticeJob(): (options: { userId: string; write: (line: string) => void }) => { stop: () => void } {
  return (require('../work/noticeJob') as { startNoticeJob: (options: { userId: string; write: (line: string) => void }) => { stop: () => void } })
    .startNoticeJob;
}

/**
 * The practice folder's writer (spec §8): started by the local entry only when the shell passes `LEXCRAFT_FOLDER_DIR`, and
 * reached the same way, so neither the online build nor `main.ts`'s own type check follows it into `src/work/`.
 */
export type FolderJobOptions = { userId: string; root: string; names?: 'titles' | 'codes' };
export function localFolderJob(): (options: FolderJobOptions) => { stop: () => void } {
  return (require('../work/folder/job') as { startRegisteredFolderJob: (options: FolderJobOptions) => { stop: () => void } }).startRegisteredFolderJob;
}

/**
 * The shell's pick channel (spec §5.8, `src/work/excel/pick.ts`), reached the same way: it gives the routes a way to ask the
 * shell's native dialog for a file, and returns what the entry feeds the shell's stdin lines to.
 */
export function localShellPicker(): (write: (line: string) => void) => { handleLine: (line: string) => boolean; close: () => void } {
  return (require('../work/excel/pick') as { attachShellPicker: (write: (line: string) => void) => { handleLine: (line: string) => boolean; close: () => void } })
    .attachShellPicker;
}

/** The AI applications' connections and events on the local file (`src/work/mcp.ts`), reached the same way. */
export function localMcpStore(): import('./mcp').McpStore {
  return (require('../work/mcp') as { mcpStore: () => import('./mcp').McpStore }).mcpStore();
}

/** Where a file the lawyer said yes to goes (`src/work/mcp.ts`), reached the same way. */
export function localMcpFileTarget(userId: string): import('./mcpFiles').FileTarget {
  return (require('../work/mcp') as { mcpFileTarget: (userId: string) => import('./mcpFiles').FileTarget }).mcpFileTarget(userId);
}

/**
 * What «Cancella anche le cartelle delle pratiche» may remove (T201, `src/work/folder/wipeManifest.ts`), reached the same
 * way: the files the folder writer recorded, never the lawyer's own.
 */
export type LocalWipeManifest = { version: 1; files: string[]; dirs: string[]; empty: string[] };
export function localFolderWipeManifest(): () => Promise<LocalWipeManifest> {
  return (require('../work/folder/wipeManifest') as { folderWipeManifest: () => Promise<LocalWipeManifest> }).folderWipeManifest;
}
