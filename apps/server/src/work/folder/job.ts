import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../../middleware/errorHandler';
import { recordActivity } from '../activity';
import { workDb } from '../db';
import { inWork } from '../service/common';
import { announceWorkWrite, onWorkWrite } from '../notifier';
import { layoutFolder, type NameStyle } from './layout';
import { loadFolderModel } from './load';
import { applyScan, reviewOf, scanFolder, type ReadbackInput, type Refusals, type Scan } from './readback';
import { settleConflict, settleDeletion, settleInvalid, type Settled } from './resolve';
import { EMPTY_REVIEW, type FolderReview, type IgnoredEdit } from './review';
import { pinsFrom, writeFolder, type WriteReport } from './writer';

/** The kinds of file a finding of the lists may be about, as the typed events name them. */
const FILE_KINDS = ['practice', 'proceeding', 'event', 'task', 'diary', 'note', 'anchored-note', 'documents'] as const;

/**
 * The practice folder's writer as a job of the desktop app's server (spec §8, G-629), as the alert job is: started by the
 * local entry when the shell passes `LEXCRAFT_FOLDER_DIR`, it writes the whole folder at start-up and again, debounced,
 * after each Work write (the signal of `notifier.ts`), and stops with the server.
 *
 * - **Never in the way.** A Work write is answered before the folder is touched; a failure of the folder is logged by its
 *   kind (never a path, a name or a value) and kept in `state()`, and the write it followed is not undone or refused.
 * - **One run at a time.** Calls that overlap are folded into one run and one rerun.
 * - **Read before write.** Each run first reads the folder back (`readback.ts`): what a person or an agent changed is applied
 *   through the services, what cannot be applied is listed (`review()`, `_lexcraft/conflitti.md`), and only then does the
 *   writer rewrite the files that are the app's to rewrite. The scan, the answers to it (`resolve.ts`) and the writer take
 *   turns under one lock, so a run never sees half of another.
 * - **No path comes from a request.** The root is the shell's, fixed at start-up; the routes only read the state, ask for a
 *   rewrite and answer the lists by id (`router.ts`).
 */

export const FOLDER_DEBOUNCE_MS = 1500;
/** The folder is also rewritten every minute, as the alert job checks: a write outside `/api/work` (a task, a dossier entry, a note, the MCP server) reaches it within that time. */
export const FOLDER_EVERY_MS = 60_000;

export type FolderState =
  | { enabled: false }
  | {
      enabled: true;
      root: string;
      names: NameStyle;
      running: boolean;
      lastWrittenAt: string | null;
      lastRunAt: string | null;
      lastReport: Omit<WriteReport, 'errors'> | null;
      /** The files that failed in the last run, by error code (at most 20). */
      errors: Array<{ path: string; code: string }>;
      /** A failure of the run as a whole, by kind. */
      failure: string | null;
      /** What waits for the lawyer, by list. */
      pending: { conflicts: number; invalid: number; deletions: number };
    };

export type FolderJob = {
  /** Writes now (a rewrite the lawyer asked for: files that were removed come back). Resolves when the run ends. */
  rewrite: () => Promise<FolderState>;
  /** Asks for a run soon (debounced). */
  schedule: () => void;
  /** Resolves when no run is pending. */
  idle: () => Promise<void>;
  state: () => FolderState;
  /** What the last run found and left for the lawyer (the lists of spec §8.4). */
  review: () => FolderReview;
  /** Answers a conflict: keep the app's version or the file's. Throws `AppError` (404 when the list is out of date). */
  resolveConflict: (id: string, keep: 'database' | 'file') => Promise<void>;
  /** Restores the app's version of an invalid file. */
  restoreInvalid: (id: string) => Promise<void>;
  /** Answers a deleted file: send what it stood for to the trash, or keep it (the file comes back). */
  resolveDeletion: (id: string, action: 'trash' | 'keep') => Promise<void>;
  stop: () => void;
};

export type FolderJobOptions = {
  userId: string;
  root: string;
  names?: NameStyle;
  debounceMs?: number;
  intervalMs?: number;
  now?: () => Date;
  report?: (message: string) => void;
};

export function startFolderJob(options: FolderJobOptions): FolderJob {
  const { userId, names = 'titles', debounceMs = FOLDER_DEBOUNCE_MS, intervalMs = FOLDER_EVERY_MS, now = () => new Date(), report = (message) => process.stderr.write(`[lexcraft] ${message}\n`) } = options;
  const root = path.resolve(options.root);
  let stopped = false;
  let running: Promise<void> | null = null;
  let again = false;
  let recreate = false;
  let timer: NodeJS.Timeout | null = null;
  // One lock for the scan, the answers to it and the write.
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = chain.then(fn);
    chain = result.then(() => undefined, () => undefined);
    return result;
  };
  const pendingForce = new Set<string>();
  let review: FolderReview = EMPTY_REVIEW;
  const ignored = new Map<string, IgnoredEdit>();
  const status = { lastWrittenAt: null as string | null, lastRunAt: null as string | null, lastReport: null as Omit<WriteReport, 'errors'> | null, errors: [] as Array<{ path: string; code: string }>, failure: null as string | null };

  /** The input of a read-back: the model, the records and what the app would write now. Null on a folder the app has not written in yet. */
  async function readbackInput(): Promise<ReadbackInput | null> {
    if (!(await fs.stat(path.join(root, '_lexcraft')).then((stat) => stat.isDirectory(), () => false))) return null;
    const model = await loadFolderModel(userId);
    const registerId = await inWork(userId, async (_tx, id) => id);
    const rows = await workDb.workFolderFile.findMany({ where: { registerId } });
    const members = await workDb.workMember.findMany({ where: { deletedAt: null }, select: { id: true, name: true, shortName: true, state: true } });
    return { userId, root, registerId, model, plan: layoutFolder(model, names, pinsFrom(rows, names)), rows, members, now };
  }

  /** A fresh scan under the lock, for an answer by id. */
  async function answer(settle: (input: ReadbackInput, scan: Scan) => Promise<Settled>): Promise<void> {
    const settled = await exclusive(async () => {
      const input = await readbackInput();
      if (input === null) throw new AppError(404, 'La cartella delle pratiche non è ancora stata scritta.');
      return settle(input, await scanFolder(input));
    });
    for (const target of settled.force) pendingForce.add(target);
    if (settled.changed) announceWorkWrite();
    // One run writes what was settled, a second reads the folder as it is now: the lists the answer returns are the second's.
    await run();
    await run();
  }

  /** The lawyer's answer to a finding, as a typed event: its kind, the choice and the kind of file, nothing else. */
  async function settled(finding: 'conflict' | 'invalid' | 'deletion', choice: 'database' | 'file' | 'restore' | 'trash' | 'keep', entity: string | null): Promise<void> {
    const registerId = await inWork(userId, async (_tx, id) => id).catch(() => null);
    if (registerId === null) return;
    const kind = entity !== null && (FILE_KINDS as readonly string[]).includes(entity) ? (entity as (typeof FILE_KINDS)[number]) : 'other';
    await recordActivity(workDb, registerId, 'folder_settled', { finding, choice, entity: kind }, now());
  }

  /** The last lists recorded, so that a finding waiting run after run is one event, not one a minute. */
  let lastLists = '';
  /** How many files the last pass could not apply for an internal error: told again only when it changes. */
  let lastFailed = 0;
  /** The texts a service refused, not sent to it again while they stay the same. */
  const refusals: Refusals = new Map();

  /**
   * What went wrong in the last pass (the failure, the error codes and how many): a trouble that stays the same is told
   * once, in the log and as an event, not once a minute for as long as it lasts.
   */
  let lastTrouble = '||0';

  async function once(recreateMissing: boolean): Promise<void> {
    await exclusive(async () => {
      await oneRun(recreateMissing);
    });
  }

  async function oneRun(recreateMissing: boolean): Promise<void> {
    const force = new Set(pendingForce);
    pendingForce.clear();
    const started = Date.now();
    let registerId: string | null = null;
    let practices = 0;
    let counts: Omit<WriteReport, 'errors'> | null = null;
    let errorCodes: string[] = [];
    let errorCount = 0;
    try {
      registerId = await inWork(userId, async (_tx, id) => id);
      const input = await readbackInput();
      let model = input !== null ? input.model : await loadFolderModel(userId);
      if (input !== null) {
        try {
          const readStarted = Date.now();
          const scan = await scanFolder(input);
          const budgetOut = scan.budgetExhausted === true;
          const applied = await applyScan(scan.outcomes, refusals);
          const found = reviewOf(scan.outcomes, scan.at);
          // What the read-back did, as counts (src/work/activity.ts): never a path, a key's value or a name.
          // The lists by their findings' ids: a refusal or a conflict that waits pass after pass is one event, a new one another.
          // The ignored edits too: one on a file that waits with a conflict comes back on every pass.
          const lists = [...found.review.conflicts, ...found.review.invalid, ...found.review.deletions, ...found.ignored].map((item) => item.id).sort().join(' ') + (budgetOut ? ' budget' : '');
          const acted = Object.values(applied.applied).some((n) => n > 0) || applied.moved > 0 || (applied.failed > 0 && applied.failed !== lastFailed);
          if (acted || lists !== lastLists) {
            lastLists = lists;
            await recordActivity(workDb, registerId, 'folder_read', {
              scanned: scan.outcomes.length,
              applied: applied.applied,
              created: applied.created,
              moved: applied.moved,
              refusedByService: applied.refused,
              conflicts: found.review.conflicts.length,
              conflictFields: found.review.conflicts.reduce((sum, item) => sum + item.fields.length, 0),
              invalid: found.review.invalid.length,
              deletions: found.review.deletions.length,
              ignoredKeys: found.ignored.reduce((sum, item) => sum + item.keys.length, 0),
              budgetExhausted: budgetOut,
              failed: applied.failed,
              retry: applied.retry,
              ms: Math.max(0, Date.now() - readStarted),
            }, now());
          }
          for (const edit of found.ignored) ignored.set(edit.id, edit);
          // The newest twenty: a list that only grows is noise.
          const recent = [...ignored.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20);
          ignored.clear();
          for (const edit of recent) ignored.set(edit.id, edit);
          review = { ...found.review, ignored: recent };
          if (applied.failed > 0 && applied.failed !== lastFailed) report(`folder: ${applied.failed} file(s) not applied (internal error)`);
          lastFailed = applied.failed;
          if (applied.changed) {
            // The database moved: the writer writes from what it is now, and the sidecar's alerts are told as for any write.
            model = await loadFolderModel(userId);
            announceWorkWrite();
          }
          if (applied.retry) again = true;
        } catch (error) {
          // The read-back failing never stops the writer: a file it could not settle is not the base, so the writer leaves it.
          report(`folder read-back failed: ${error instanceof Error ? error.name : typeof error}`);
          model = await loadFolderModel(userId);
        }
      }
      practices = model.practices.length;
      const shown = review;
      const { errors, ...written } = await writeFolder((pins) => layoutFolder(model, names, pins, shown), { db: workDb, registerId, root, names, now, recreateMissing, force });
      counts = written;
      status.lastReport = written;
      status.errors = errors.slice(0, 20);
      status.failure = null;
      errorCount = errors.length;
      errorCodes = [...new Set(errors.map((e) => e.code))];
      // A file that came back may carry an edit made by hand: it is read now, not at the next interval.
      if (written.broughtBack > 0) again = true;
      if (written.written > 0) status.lastWrittenAt = now().toISOString();
    } catch (error) {
      for (const target of force) pendingForce.add(target);
      status.failure = error instanceof Error ? error.name : typeof error;
    } finally {
      status.lastRunAt = now().toISOString();
    }
    const trouble = `${status.failure ?? ''}|${[...errorCodes].sort().join(',')}|${errorCount}`;
    const newTrouble = trouble !== lastTrouble;
    lastTrouble = trouble;
    if (newTrouble && status.failure !== null) report(`folder write failed: ${status.failure}`);
    if (newTrouble && errorCount > 0) report(`folder: ${errorCount} file(s) not written (${errorCodes.join(', ')})`);
    // What the pass did, as counts and codes (src/work/activity.ts): never a path or a name. A periodic pass that found
    // nothing to write or put back, and no trouble other than the last one's, is not an event (a file held back stays held
    // back, and a folder that cannot be written stays so, pass after pass).
    const quiet = !recreateMissing && !newTrouble && (counts === null || (counts.written === 0 && counts.restored === 0 && counts.setAside === 0 && counts.broughtBack === 0));
    if (registerId !== null && !quiet) {
      await recordActivity(workDb, registerId, 'folder_written', {
        trigger: recreateMissing ? 'rewrite' : 'run',
        names,
        practices,
        files: counts?.files ?? 0,
        written: counts?.written ?? 0,
        unchanged: counts?.unchanged ?? 0,
        heldBack: counts?.heldBack ?? 0,
        sourcesRestored: counts?.restored ?? 0,
        stale: counts?.stale ?? 0,
        setAside: counts?.setAside ?? 0,
        broughtBack: counts?.broughtBack ?? 0,
        errors: errorCount,
        errorCodes: errorCodes.filter((c) => /^[A-Za-z0-9_]{1,40}$/.test(c)).slice(0, 20),
        failed: status.failure !== null,
        ms: Math.max(0, Date.now() - started),
      }, now());
    }
  }

  function run(recreateMissing = false): Promise<void> {
    if (stopped) return Promise.resolve();
    recreate ||= recreateMissing;
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        // A run asks for another when a row moved under it; three in a row are enough, the next interval tries again.
        let rounds = 0;
        do {
          again = false;
          const wanted = recreate;
          recreate = false;
          await once(wanted);
          rounds += 1;
        } while (again && !stopped && rounds < 4);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  function schedule(): void {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, debounceMs);
    timer.unref();
  }

  const unsubscribe = onWorkWrite(schedule);
  // The same run, folded into any that is under way: the signal above only covers writes through `/api/work`.
  // A tick that finds a pass under way is skipped, not queued: a pass longer than the interval (a large folder, a slow
  // disk) would otherwise be followed by another at once, for ever.
  const every = setInterval(() => {
    if (!running) void run();
  }, intervalMs);
  every.unref();
  void run();

  const state = (): FolderState => ({
    enabled: true, root, names, running: running !== null, ...status, lastReport: status.lastReport,
    pending: { conflicts: review.conflicts.length, invalid: review.invalid.length, deletions: review.deletions.length },
  });
  return {
    review: () => review,
    resolveConflict: async (id, keep) => {
      const entity = review.conflicts.find((item) => item.id === id)?.entity ?? null;
      await answer((input, scan) => settleConflict(input, scan, id, keep));
      await settled('conflict', keep, entity);
    },
    restoreInvalid: async (id) => {
      const entity = review.invalid.find((item) => item.id === id)?.entity ?? null;
      await answer((input, scan) => settleInvalid(input, scan, id));
      await settled('invalid', 'restore', entity);
    },
    resolveDeletion: async (id, action) => {
      const entity = review.deletions.find((item) => item.id === id)?.entity ?? null;
      await answer((input, scan) => settleDeletion(input, scan, id, action));
      await settled('deletion', action, entity);
    },
    rewrite: async () => {
      await run(true);
      return state();
    },
    schedule,
    idle: async () => {
      while (timer || running) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
          void run();
        }
        await running;
      }
    },
    state,
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      clearInterval(every);
      unsubscribe();
    },
  };
}

/** The running job, if the shell gave a folder: the routes' only way to it. */
let current: FolderJob | null = null;
export const folderJob = (): FolderJob | null => current;
export function setFolderJob(job: FolderJob | null): void {
  current = job;
}

/** The job as the local entry starts it: registered for the routes, and stopped with the server. */
export function startRegisteredFolderJob(options: FolderJobOptions): { stop: () => void } {
  const job = startFolderJob(options);
  current = job;
  return {
    stop: () => {
      job.stop();
      if (current === job) current = null;
    },
  };
}
