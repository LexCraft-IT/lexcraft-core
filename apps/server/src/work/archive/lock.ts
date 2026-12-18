import { archiveRefusal } from './refusals';

/** One export or import at a time (spec, «Limits»): both hold the dialog, the stores and, for the import, all of Work. */
let held = false;

export function takeArchiveLock(): void {
  if (held) throw archiveRefusal('archive_busy', 'Un’esportazione o un’importazione è già in corso.');
  held = true;
}

export function releaseArchiveLock(): void {
  held = false;
}
