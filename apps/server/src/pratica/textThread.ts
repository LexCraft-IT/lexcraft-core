import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { AppError } from '../middleware/errorHandler';
import { readText, type FileText } from './docText';

/**
 * Reads the text of an uploaded file away from the server's own thread, which answers everyone: a thread of its own,
 * stopped when it takes too long or too much memory. At most `SLOTS` at a time, and a short queue: past it the caller
 * is told to try again, so that files waiting to be read cost nothing to the rest.
 */
const DEADLINE_MS = 20_000;
const MEMORY_MB = 512;
const SLOTS = 2;
const MAX_WAITING = 20;

const TOO_HEAVY: FileText = { text: null, motivo: 'Il testo non si estrae: il file è troppo pesante o complesso.' };

/** The compiled worker beside this file (`dist/pratica/`). Not there under `tsx` and in the tests. */
const TEXT_WORKER = path.join(__dirname, 'textWorker.js');

function inThread(worker: string, content: Buffer, mime: string, deadlineMs: number): Promise<FileText> {
  return new Promise((resolve) => {
    const thread = new Worker(worker, {
      workerData: { content, mime },
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
      // Nothing of the server's settings (the database's and the store's keys are among them) reaches the parser.
      env: {},
      stdout: true,
      stderr: true,
    });
    const done = (result: FileText) => {
      clearTimeout(timer);
      resolve(result);
      void thread.terminate();
    };
    const timer = setTimeout(() => done(TOO_HEAVY), deadlineMs);
    thread.once('message', (result: FileText) => done(result));
    // Out of memory, or a parser's own crash: nothing of the file is kept or told.
    thread.once('error', () => done(TOO_HEAVY));
    thread.once('exit', () => done(TOO_HEAVY));
  });
}

let reading = 0;
const waiting: Array<() => void> = [];

export async function readFileText(content: Buffer, mime: string, { worker = TEXT_WORKER, deadlineMs = DEADLINE_MS } = {}): Promise<FileText> {
  if (!fs.existsSync(worker)) return readText(content, mime);
  if (reading >= SLOTS) {
    if (waiting.length >= MAX_WAITING) throw new AppError(503, 'Troppi file in lettura in questo momento: riprova tra poco.');
    // The slot is handed over by the reading that ends, so the count does not change.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else reading += 1;
  try {
    return await inThread(worker, content, mime, deadlineMs);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else reading -= 1;
  }
}
