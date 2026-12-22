import { archiveRefusal } from './refusals';

/** One export or import at a time (spec, «Limits»): both hold the dialog, the stores and, for the import, all of Work. */
let held = false;
let waiting: Array<() => void> = [];

export function takeArchiveLock(): void {
  if (held) throw archiveRefusal('archive_busy', 'Un’esportazione o un’importazione è già in corso.');
  held = true;
}

export function releaseArchiveLock(): void {
  held = false;
  const run = waiting;
  waiting = [];
  for (const task of run) task();
}

/**
 * Runs `task` now, or when the export or import in progress ends. An export reads its rows in one moment and the files after
 * it; an editor's draft is the one file that is replaced while Work goes on, so its old file is removed only once no export
 * may still be reading it. If the app stops first, the file is an orphan of the sweep's (`../documents/sweep.ts`).
 */
export function afterArchive(task: () => void): void {
  if (held) waiting.push(task);
  else task();
}
