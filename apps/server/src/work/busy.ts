import type { RequestHandler } from 'express';
import { AppError } from '../middleware/errorHandler';

/**
 * Whether a long transaction of Work is running (the import of a workbook, `excel/import.ts`), so that a request is answered 503 at once
 * instead of queueing.
 *
 * The file has one connection and one FIFO lock without a time limit (`local/database.ts`): a request that arrives while an import holds
 * it waits in the queue, in the session or the limiters long before it asks for a transaction, so no `maxWait` can answer it. The page
 * gives up on a request after 30 s, and a write that had been waiting would then commit all the same, to be retried by the lawyer: a
 * duplicate. So the gate below, mounted first on `/api/work`, answers 503 `work_busy` while an import is inside its transaction.
 */
let running = 0;

export const BUSY_COPY = 'Importazione in corso: riprovare tra poco.';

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
 * The gate `app.ts` mounts first on `/api/work` in the desktop app (`local/work.ts`), ahead of the session, the limiters and every other
 * middleware that reads the database: while an import is inside its transaction a request of Work is answered 503 `work_busy` at once,
 * and nothing of it is written.
 */
export const busyGate: RequestHandler = (_req, _res, next) => {
  if (longTransactionRunning()) throw new AppError(503, BUSY_COPY, 'work_busy');
  next();
};
