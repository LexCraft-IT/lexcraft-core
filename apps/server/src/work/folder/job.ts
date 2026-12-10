import path from 'node:path';
import { recordActivity } from '../activity';
import { workDb } from '../db';
import { inWork } from '../service/common';
import { onWorkWrite } from '../notifier';
import { layoutFolder, type NameStyle } from './layout';
import { loadFolderModel } from './load';
import { writeFolder, type WriteReport } from './writer';

/**
 * The practice folder's writer as a job of the desktop app's server (spec §8, G-629), as the alert job is: started by the
 * local entry when the shell passes `LEXCRAFT_FOLDER_DIR`, it writes the whole folder at start-up and again, debounced,
 * after each Work write (the signal of `notifier.ts`), and stops with the server.
 *
 * - **Never in the way.** A Work write is answered before the folder is touched; a failure of the folder is logged by its
 *   kind (never a path, a name or a value) and kept in `state()`, and the write it followed is not undone or refused.
 * - **One run at a time.** Calls that overlap are folded into one run and one rerun.
 * - **No path comes from a request.** The root is the shell's, fixed at start-up; the routes only read the state and ask for a
 *   rewrite (`router.ts`).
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
    };

export type FolderJob = {
  /** Writes now (a rewrite the lawyer asked for: files that were removed come back). Resolves when the run ends. */
  rewrite: () => Promise<FolderState>;
  /** Asks for a run soon (debounced). */
  schedule: () => void;
  /** Resolves when no run is pending. */
  idle: () => Promise<void>;
  state: () => FolderState;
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
  const status = { lastWrittenAt: null as string | null, lastRunAt: null as string | null, lastReport: null as Omit<WriteReport, 'errors'> | null, errors: [] as Array<{ path: string; code: string }>, failure: null as string | null };

  /**
   * What went wrong in the last pass (the failure, the error codes and how many): a trouble that stays the same is told
   * once, in the log and as an event, not once a minute for as long as it lasts.
   */
  let lastTrouble = '||0';

  async function once(recreateMissing: boolean): Promise<void> {
    const started = Date.now();
    let registerId: string | null = null;
    let practices = 0;
    let counts: Omit<WriteReport, 'errors'> | null = null;
    let errorCodes: string[] = [];
    let errorCount = 0;
    try {
      registerId = await inWork(userId, async (_tx, id) => id);
      const model = await loadFolderModel(userId);
      practices = model.practices.length;
      const { errors, ...written } = await writeFolder((pins) => layoutFolder(model, names, pins), { db: workDb, registerId, root, names, now, recreateMissing });
      counts = written;
      status.lastReport = written;
      status.errors = errors.slice(0, 20);
      status.failure = null;
      errorCount = errors.length;
      errorCodes = [...new Set(errors.map((e) => e.code))];
      if (written.written > 0) status.lastWrittenAt = now().toISOString();
    } catch (error) {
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
    const quiet = !recreateMissing && !newTrouble && (counts === null || (counts.written === 0 && counts.restored === 0));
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
        do {
          again = false;
          const wanted = recreate;
          recreate = false;
          await once(wanted);
        } while (again && !stopped);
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

  const state = (): FolderState => ({ enabled: true, root, names, running: running !== null, ...status, lastReport: status.lastReport });
  return {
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
