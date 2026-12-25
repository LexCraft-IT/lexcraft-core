import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { AppError } from '../middleware/errorHandler';
import { PDF_READING_MS, readText, type FileText } from './docText';

/**
 * Reads the text of an uploaded file away from the server's own thread, which answers everyone: a thread of its own,
 * stopped when it takes too long or too much memory. At most `SLOTS` at a time, and a short queue: past it the caller
 * is told to try again, so that files waiting to be read cost nothing to the rest. One person has at most `PER_PERSON`
 * files being read or waiting, so nobody takes every place.
 */
/** Well past the PDF reader's own time: it stops between two pages and gives what it read, which must not be lost. */
export const DEADLINE_MS = PDF_READING_MS + 25_000;
const MEMORY_MB = 512;
const SLOTS = 2;
const MAX_WAITING = 20;
const PER_PERSON = 3;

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
const perPerson = new Map<string, number>();
let missingToldOnce = false;

const BUSY = 'Troppi file in lettura in questo momento: riprova tra poco.';

/**
 * The text of one of `person`'s files. `load` gives the file's bytes, and is called when its turn comes: a file that
 * waits is not held in memory.
 */
export async function readFileText(person: string, load: () => Promise<Buffer>, mime: string, { worker = TEXT_WORKER, deadlineMs = DEADLINE_MS } = {}): Promise<FileText> {
  if (!fs.existsSync(worker)) {
    if (process.env.NODE_ENV === 'production' && process.env.LEXCRAFT_MODE !== 'local' && !missingToldOnce) {
      missingToldOnce = true;
      console.error('[pratica-files] the text worker is missing: files are read on the server\'s own thread');
    }
    return readText(await load(), mime);
  }
  const mine = perPerson.get(person) ?? 0;
  if (mine >= PER_PERSON) throw new AppError(503, BUSY);
  perPerson.set(person, mine + 1);
  try {
    return await inTurn(async () => inThread(worker, await load(), mime, deadlineMs));
  } finally {
    const left = (perPerson.get(person) ?? 1) - 1;
    if (left > 0) perPerson.set(person, left);
    else perPerson.delete(person);
  }
}

/** Runs `read` when one of the slots is free, first come first served. */
async function inTurn(read: () => Promise<FileText>): Promise<FileText> {
  if (reading >= SLOTS) {
    if (waiting.length >= MAX_WAITING) throw new AppError(503, BUSY);
    // The slot is handed over by the reading that ends, so the count does not change.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else reading += 1;
  try {
    return await read();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else reading -= 1;
  }
}
