import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { DocumentTextResult } from './textParse';

/**
 * Reads a document's text in a thread that is stopped when it takes too long or too much memory: a file from a
 * counterparty can hang a parser, and the server's own thread serves the window. One file at a time.
 */
export const TEXT_DEADLINE_MS = 30_000;
const TEXT_MEMORY_MB = 512;

/** The worker's bundle, beside the server's (`npm run build:local`). Not there in development and in the tests. */
export const TEXT_WORKER = path.join(__dirname, 'document-text.cjs');

const TOO_HEAVY: DocumentTextResult = { text: null, reason: 'Il testo non si estrae: il file è troppo pesante o complesso.' };

function inWorker(worker: string, file: Buffer, plainText: boolean, deadlineMs: number): Promise<DocumentTextResult> {
  return new Promise((resolve) => {
    const thread = new Worker(worker, {
      workerData: { file, plainText },
      resourceLimits: { maxOldGenerationSizeMb: TEXT_MEMORY_MB },
      // Nothing of the server's settings (the database's and the store's keys are among them) reaches the parser.
      env: {},
      stdout: true,
      stderr: true,
    });
    const done = (result: DocumentTextResult) => {
      clearTimeout(timer);
      resolve(result);
      void thread.terminate();
    };
    const timer = setTimeout(() => done(TOO_HEAVY), deadlineMs);
    thread.once('message', (result: DocumentTextResult) => done(result));
    // Out of memory, or a parser's own crash: no detail of the file is kept or told.
    thread.once('error', () => done(TOO_HEAVY));
    thread.once('exit', () => done(TOO_HEAVY));
  });
}

let last: Promise<unknown> = Promise.resolve();

export function readDocumentText(file: Buffer, plainText: boolean, { worker = TEXT_WORKER, deadlineMs = TEXT_DEADLINE_MS } = {}): Promise<DocumentTextResult> {
  const turn = last.then(async () => {
    if (fs.existsSync(worker)) return inWorker(worker, file, plainText, deadlineMs);
    // Only outside the app's build (`tsx`, the tests), which has no bundle: the packaged server always has it.
    const { parseDocumentText } = await import('./textParse');
    return parseDocumentText(file, plainText);
  });
  last = turn.catch(() => undefined);
  return turn;
}
