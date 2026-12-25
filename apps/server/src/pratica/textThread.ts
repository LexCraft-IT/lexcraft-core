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
 *
 * A thread's own limit counts JavaScript's memory only, not the buffers a file is unpacked into: while files are read,
 * the memory of the whole process is watched, and past `MAX_GROWTH` the heaviest reading is stopped.
 */
/** Well past the PDF reader's own time: it stops between two pages and gives what it read, which must not be lost. */
export const DEADLINE_MS = PDF_READING_MS + 25_000;
const MEMORY_MB = 512;
const SLOTS = 2;
const MAX_WAITING = 20;
const PER_PERSON = 3;

/**
 * How much the process may grow while files are read, however many they are. Measured: two real PDFs of 22 and 27 MB,
 * 500 pages read of each, take 320 and 370 MB.
 */
export const MAX_GROWTH = 1024 * 1024 * 1024;
/** What earlier readings left with the process, not given back yet, that is not held against the next ones. */
const MAX_LEFT_OVER = 512 * 1024 * 1024;
const WATCH_MS = 50;

const TOO_HEAVY: FileText = { text: null, motivo: 'Il testo non si estrae: il file è troppo pesante o complesso.' };

/** The compiled worker beside this file (`dist/pratica/`). Not there under `tsx` and in the tests. */
const TEXT_WORKER = path.join(__dirname, 'textWorker.js');

interface Reading {
  thread: Worker;
  stop: () => void;
  maxGrowth: number;
  /** The most the thread has said it holds; undefined until it answers. */
  weight?: number;
  asked: boolean;
  /** Answered or stopped: its memory comes back when the thread is gone. */
  ending: boolean;
}

const readings = new Set<Reading>();
let watch: NodeJS.Timeout | undefined;
/** The process's memory with no file being read: the least ever seen, and what the present readings are measured from. */
let least = Infinity;
let before = 0;

/** Node 22.16 and 24 have it; the types installed here do not yet. */
type Weighed = Worker & { getHeapStatistics?: () => Promise<{ used_heap_size: number; external_memory: number }> };

function weigh(one: Reading): void {
  const thread = one.thread as Weighed;
  if (one.asked || one.ending || !thread.getHeapStatistics) return;
  one.asked = true;
  thread.getHeapStatistics().then(
    (held) => {
      one.asked = false;
      // Below zero for a moment when a buffer changes hands: no answer, then.
      if (held.external_memory >= 0) one.weight = Math.max(one.weight ?? 0, held.used_heap_size + held.external_memory);
    },
    // Refused while the thread starts, and once it has ended: asked again at the next check.
    () => { one.asked = false; },
  );
}

function checkMemory(): void {
  const all = [...readings];
  all.forEach(weigh);
  if (process.memoryUsage.rss() - before <= Math.min(...all.map((one) => one.maxGrowth))) return;
  // One at a time: what the last one held is given back before another is judged.
  if (all.some((one) => one.ending)) return;
  // Which one it is cannot be told until each has answered: then all of them.
  const known = all.every((one) => one.weight !== undefined);
  const heaviest = all.reduce((a, b) => ((b.weight ?? 0) > (a.weight ?? 0) ? b : a));
  const stopped = known ? [heaviest] : all;
  console.warn(`[pratica-files] reading stopped for memory: ${stopped.length} of ${all.length}, the process grew by ${Math.round((process.memoryUsage.rss() - before) / 1024 / 1024)} MB`);
  for (const one of stopped) one.stop();
}

function watched(one: Reading): void {
  if (!readings.size) {
    const now = process.memoryUsage.rss();
    least = Math.min(least, now);
    // However much the server itself has grown since, half the room is always there: one large file is read.
    before = Math.max(Math.min(now, least + MAX_LEFT_OVER), now - MAX_GROWTH / 2);
    watch = setInterval(checkMemory, WATCH_MS);
  }
  readings.add(one);
  one.thread.once('online', () => weigh(one));
  one.thread.once('exit', () => {
    readings.delete(one);
    if (!readings.size) return clearInterval(watch);
    // What it held and the system has not given back yet is not the others' doing.
    const theirs = [...readings].reduce((sum, other) => sum + (other.weight ?? 0), 0);
    before = Math.max(before, Math.min(process.memoryUsage.rss() - theirs, least + MAX_LEFT_OVER));
  });
}

function inThread(worker: string, content: Buffer, mime: string, deadlineMs: number, maxGrowth: number): Promise<FileText> {
  return new Promise((resolve) => {
    const thread = new Worker(worker, {
      workerData: { content, mime },
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
      // Nothing of the server's settings (the database's and the store's keys are among them) reaches the parser.
      env: {},
      stdout: true,
      stderr: true,
    });
    const one: Reading = { thread, stop: () => done(TOO_HEAVY), maxGrowth, asked: false, ending: false };
    const done = (result: FileText) => {
      clearTimeout(timer);
      one.ending = true;
      resolve(result);
      void thread.terminate();
    };
    const timer = setTimeout(() => done(TOO_HEAVY), deadlineMs);
    thread.once('message', (result: FileText) => done(result));
    // Out of memory, or a parser's own crash: nothing of the file is kept or told.
    thread.once('error', () => done(TOO_HEAVY));
    thread.once('exit', () => done(TOO_HEAVY));
    watched(one);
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
export async function readFileText(person: string, load: () => Promise<Buffer>, mime: string, { worker = TEXT_WORKER, deadlineMs = DEADLINE_MS, maxGrowth = MAX_GROWTH } = {}): Promise<FileText> {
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
    return await inTurn(async () => inThread(worker, await load(), mime, deadlineMs, maxGrowth));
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
