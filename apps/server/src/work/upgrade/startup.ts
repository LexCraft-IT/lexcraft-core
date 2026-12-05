import { AppError, describeUnexpectedError } from '../../middleware/errorHandler';
import { workDb } from '../db';
import { ensureWorkReady } from '../registers';
import { ENABLED_UPGRADES, reportUpgrades, runUpgrades, type UpgradeName, type UpgradeRun } from './index';

/**
 * When the one-time steps of Work run (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §4): once
 * per launch, **behind a gate the page's first `/api` request opens**, in a transaction of their own.
 *
 * Why there, and nowhere else:
 * - Not inside a request's transaction. A request has 30 seconds (`TX_OPTIONS`), a large firm's file takes a good part
 *   of them, and the file has one connection behind one lock: a step that ran out of time would hold the whole app
 *   that long, roll back, and do it again at every request after it.
 * - Not before the server says it is ready. The app's shell waits 30 seconds for the READY line and then kills the
 *   process (lexcraft-app, `READY_TIMEOUT`): a step killed half-way rolls back, and the app would never start again.
 * - Not right after READY. The shell then opens the window's session, which reads and writes the database, and gives
 *   that answer 10 seconds. Behind a step that holds the lock it would not come.
 * - So: the server is ready, the shell has its session, the window loads the page, and the page's first request to
 *   `/api` starts the steps. That request and every one after it wait for them, before they reach the database; the
 *   page itself, which is files, is already there. On a file with nothing to do it costs one small read, once.
 *
 * A step that fails leaves the file as it was (one transaction) and the gate open: the rest of the app works, every
 * Work route answers 503 until the next launch tries again, and one line on stderr says what kind of error it was
 * (the server's own `describeUnexpectedError`: a class, a code, a model), never its message, which may carry what a
 * row holds.
 */

/** The steps' own transaction: half an hour, against a request's 30 seconds. Nothing else runs meanwhile (the gate). */
export const UPGRADE_TX = { timeout: 30 * 60_000, maxWait: 60_000 } as const;

export const WORK_UPGRADE_FAILED = "L'archivio dello studio non è stato aggiornato a questa versione: chiudere e riaprire LexCraft. Non è stato perso nulla.";

type Report = (message: string) => void;
const toStderr: Report = (message) => void process.stderr.write(`[lexcraft] ${message}\n`);

let failed = false;

/** For the Work router, first of all: after a step failed at this launch, no Work route answers anything else. */
export function assertWorkUpgraded(): void {
  if (failed) throw new AppError(503, WORK_UPGRADE_FAILED, 'work_upgrade_failed');
}

/** For the tests, which share one process: the mark of a failed step, put back. */
export function setWorkUpgradeFailed(value: boolean): void {
  failed = value;
}

/**
 * Runs the enabled steps this file has not run, in one transaction of their own, and reports them once it has
 * committed. With nothing enabled it reads nothing; with nothing left to run, one small read outside any transaction.
 */
export async function upgradeWork(userId: string, enabled: readonly UpgradeName[] = ENABLED_UPGRADES, report: Report = toStderr): Promise<UpgradeRun[]> {
  if (enabled.length === 0) return [];
  const done = new Set((await workDb.workUpgrade.findMany({ select: { name: true } })).map((row) => row.name));
  if (enabled.every((name) => done.has(name))) return [];
  const runs = await workDb.$transaction(
    async (tx) => runUpgrades(tx, { userId, registerId: (await ensureWorkReady(tx, userId)).id }, enabled),
    UPGRADE_TX,
  );
  reportUpgrades(runs, report);
  return runs;
}

export type UpgradeGate = {
  /** Opens the gate: the first call starts the steps, every call resolves when they are over. It never rejects. */
  pass: () => Promise<void>;
  /** Resolves when the gate has been passed, without opening it: what must not run before the steps waits on this. */
  passed: Promise<void>;
};

/** The gate of a launch (see above). With nothing enabled it is open from the start. */
export function upgradeGate(userId: string, enabled: readonly UpgradeName[] = ENABLED_UPGRADES, report: Report = toStderr): UpgradeGate {
  if (enabled.length === 0) return { pass: () => Promise.resolve(), passed: Promise.resolve() };
  let open!: () => void;
  const passed = new Promise<void>((resolve) => (open = resolve));
  let running: Promise<void> | null = null;
  const pass = (): Promise<void> => (running ??= upgradeWork(userId, enabled, report)
    .then(() => undefined, (error: unknown) => {
      failed = true;
      // Its first line: the kind, the code and the model, without the frames.
      report(`work upgrade failed: ${describeUnexpectedError(error).split('\n')[0]}`);
    })
    .finally(open));
  return { pass, passed };
}
