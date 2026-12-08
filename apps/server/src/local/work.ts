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

/** The gate of Work's one-time steps (`src/work/upgrade/startup.ts`), reached the same way. */
export type LocalUpgradeGate = { pass: () => Promise<void>; passed: Promise<boolean> };
export function localUpgradeGate(): (userId: string) => LocalUpgradeGate {
  return (require('../work/upgrade/startup') as { upgradeGate: (userId: string) => LocalUpgradeGate }).upgradeGate;
}

/** The documents' orphans' sweep (spec 2026-12-07-work-documents-design §4), reached the same way. */
export function localDocumentSweep(): () => Promise<number> {
  return (require('../work/documents/sweep') as { sweepOrphanDocuments: () => Promise<number> }).sweepOrphanDocuments;
}

/** Work's alert job (spec §6.3), reached the same way: the online type check never follows it into `src/work/`. */
export function localNoticeJob(): (options: { userId: string; write: (line: string) => void }) => { stop: () => void } {
  return (require('../work/noticeJob') as { startNoticeJob: (options: { userId: string; write: (line: string) => void }) => { stop: () => void } })
    .startNoticeJob;
}

