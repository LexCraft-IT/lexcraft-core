import type { RequestHandler } from 'express';
import { AppError } from '../middleware/errorHandler';

/**
 * Whether a long transaction of Work is running (the import of a workbook, `excel/import.ts`), so that a request is answered 503 at once
 * instead of queueing.
 *
 * The file has one connection and one FIFO lock without a time limit (`local/database.ts`): a request that arrives while an import holds
 * it waits in the queue, in the session or the limiters long before it asks for a transaction, so no `maxWait` can answer it. The page
 * gives up on a request after 30 s, and a write that had been waiting would then commit all the same, to be retried by the lawyer: a
 * duplicate. So the gate below, mounted first on `/api`, answers 503 `work_busy` while an import is inside its transaction.
 */
let running = 0;

export const BUSY_COPY = 'Importazione in corso: riprovare tra poco.';
/** Behind another long transaction than an import: the same answer, `work_busy`, said without naming the import. */
export const STORE_BUSY_COPY = "L'archivio è occupato: riprovare tra poco.";

/** Runs `work` marking a long transaction as running for as long as it lasts, whatever the way it ends. */
export async function whileBusy<T>(work: () => Promise<T>): Promise<T> {
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
  }
}

export const longTransactionRunning = (): boolean => running > 0;

/**
 * What the gate lets through while an import runs: the routes that never read the local database. The sources (norms, decisions) are not
 * here at all: the page asks the Python API for them directly. The online sections and the sign-in routes are answered before the gate
 * (`local/online.ts`). `/api/features` and `/api/health/detailed` read the database and are held.
 */
const WITHOUT_DATABASE: ReadonlySet<string> = new Set(['/api/health']);

/**
 * The gate `app.ts` mounts first on `/api` in the desktop app (`local/work.ts`), after the sections that never reach the database and
 * ahead of the session, the limiters and every route that reads it: while an import is inside its transaction a request that would queue
 * (Work, tasks, dossiers, notes, highlights, notifications: all of them wait on the file's one lock, with no limit, until the page has given
 * up on them and then write all the same) is answered 503 `work_busy` at once, and nothing of it is written.
 */
export const busyGate: RequestHandler = (req, _res, next) => {
  if (longTransactionRunning() && !WITHOUT_DATABASE.has(req.originalUrl.split('?')[0].replace(/\/+$/, ''))) throw new AppError(503, BUSY_COPY, 'work_busy');
  next();
};
