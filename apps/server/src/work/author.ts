import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who is writing (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §3.3): the member of the
 * session and where the write comes from, for the change log. `inWork` sets it for the length of its transaction, and
 * `logChanges` reads it, so that the services that log a change need not carry it through every call.
 *
 * Outside any `inWork` (a one-time step, a test that writes by hand) nobody is writing: no member, source `app`.
 */
export type WorkSource = 'app' | 'workbook' | 'import' | 'merge' | 'mcp' | 'folder';
export type Writer = { memberId: string | null; source: WorkSource };

const storage = new AsyncLocalStorage<Writer>();

/** Runs `fn` with `writer` as who is writing. The object is read when a change is logged, so it may be filled in later. */
export const writingAs = <T>(writer: Writer, fn: () => Promise<T>): Promise<T> => storage.run(writer, fn);

export const currentWriter = (): Writer => storage.getStore() ?? { memberId: null, source: 'app' };

/** From here to the end of the transaction, the changes are this member's: the account has just become its own. */
export function writeFromNowAs(memberId: string): void {
  const writer = storage.getStore();
  if (writer) writer.memberId = memberId;
}

/**
 * Runs `fn` with the changes it logs coming from `source` (an import's, a merge's), whoever the member: the session's
 * writer is the one `inWork` set, and its source is put back when `fn` ends.
 */
export async function writingFrom<T>(source: WorkSource, fn: () => Promise<T>): Promise<T> {
  const writer = storage.getStore();
  if (!writer) return writingAs({ memberId: null, source }, fn);
  const before = writer.source;
  writer.source = source;
  try {
    return await fn();
  } finally {
    writer.source = before;
  }
}
