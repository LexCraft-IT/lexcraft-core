import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { romeDay } from '../../lingo/studyDay';
import { currentRequestSource, currentWriter, writingAs, type Writer } from '../author';
import { workDb } from '../db';
import { BUSY_COPY, STORE_BUSY_COPY, longTransactionRunning } from '../busy';
import { ensureWorkReady } from '../registers';
import { ensureSelfMember } from '../self';

export type WorkTx = Prisma.TransactionClient;

/** Where the writes come from when it is not the app's own page (`withChangeSource`, below). */
const changeSource = new AsyncLocalStorage<'folder'>();

/**
 * An interactive transaction of Work: a holiday that moves a hundred events is one transaction, not five seconds. `maxWait` is how long
 * a request waits for the one connection of the file, behind a long import: 20 s, under the 30 s after which the page gives up on a
 * request (`api.ts` of the web app). The server counts from the request's arrival, so a longer wait would let the page time out first,
 * never see the 503 `work_busy`, and retry a write that then commits anyway: a duplicate. The import's own transactions keep 30 s.
 */
export const TX_OPTIONS = { timeout: 30_000, maxWait: 20_000 } as const;

/**
 * Runs `fn` in one transaction, on the profile's main register (the catalogue and the register made at first use).
 * Everything a request writes, its change log and the dates it recomputes included, happens inside it.
 *
 * The session's member is who writes: every change logged inside is the self member's (spec 2026-12-03 §3.3). `fn`
 * gets its id too, null on a file the members step has not been through. `options` are for the one request whose work grows
 * with its input, the import of a workbook (`excel/import.ts`): every other request has `TX_OPTIONS`.
 */
export function inWork<T>(userId: string, fn: (tx: WorkTx, registerId: string, selfMemberId: string | null) => Promise<T>, options: { timeout?: number; maxWait?: number } = {}): Promise<T> {
  // The folder's read-back says it is the folder, even when the write that woke it came from an AI application's request
  // (the async context follows the job's timer); every other write is of the request being answered.
  const named = changeSource.getStore();
  const writer: Writer = { memberId: null, ...(named ? { source: named, connectionId: null } : currentRequestSource()) };
  return writingAs(writer, () =>
    workDb
      .$transaction(async (tx) => {
        const register = await ensureWorkReady(tx, userId);
        writer.memberId = await ensureSelfMember(tx, userId);
        return fn(tx, register.id, writer.memberId);
      }, { ...TX_OPTIONS, ...(options.timeout === undefined ? {} : { timeout: options.timeout }), ...(options.maxWait === undefined ? {} : { maxWait: options.maxWait }) })
      .catch((error: unknown) => {
        throw isBusy(error) ? new AppError(503, longTransactionRunning() ? BUSY_COPY : STORE_BUSY_COPY, 'work_busy') : error;
      }),
  );
}

/**
 * Whether a transaction could not even start in `maxWait` (Prisma's P2028 «Unable to start a transaction in the given time»): the one
 * connection of the file is busy, in practice with a long import (`excel/import.ts`; the answer says so only while one runs, and «L'archivio è
 * occupato» when it is another transaction). Not the other P2028, a transaction that began and ran out of its time: that one is the work's own.
 */
export function isBusy(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'P2028' && typeof message === 'string' && /unable to start a transaction/i.test(message);
}

export const STALE_COPY = 'La scheda è stata modificata altrove: ricaricarla e riprovare.';

/** A write names the version it read: another one means someone wrote in between (spec §7.2). */
export function assertVersion(current: number, sent: number): void {
  if (current !== sent) throw new AppError(409, STALE_COPY, 'version_conflict');
}

/** What the change log keeps of a value: text, or null. */
export function loggedValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

type Row = Record<string, unknown>;

/** Whether a field's value changed, as the change log would see it. */
export const changed = (before: unknown, after: unknown): boolean => loggedValue(before) !== loggedValue(after);

/** The fields of `patch` (undefined ones left out) whose value is not the row's. */
export function changedFields(row: Row, patch: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(patch)) if (value !== undefined && changed(row[key], value)) out[key] = value;
  return out;
}


/**
 * Runs `fn` with every change it logs marked as made from the practice folder (spec §8.2, source `folder`) instead of the app:
 * the read-back goes through the same services as a request, and only the mark differs: `inWork` takes it as its
 * writer's source, and the session's member stays the author.
 */
export const withChangeSource = <T>(source: 'folder', fn: () => Promise<T>): Promise<T> => changeSource.run(source, fn);

/**
 * One WorkChange row per field written (spec §2.6), by who is writing (`author.ts`: inside `inWork`, the session's
 * member, source `app`). `before` is null for a row just created: every field it was given is logged (so its code
 * stays in the log for good, see `codes.ts`). Fields that did not change are not. A row without a code (a member, a
 * group, the organisation) logs an empty `code`, never its id or its name.
 */
export async function logChanges(
  tx: WorkTx,
  registerId: string,
  entity: string,
  code: string,
  before: Row | null,
  after: Row,
  at: Date = new Date(),
): Promise<void> {
  await logChangesOf(tx, registerId, entity, code, [[before, after]], at);
}

/**
 * `logChanges` for several rows of one entity under one code, in one write: the entries a document takes, leaves or
 * issues. One WorkChange row per field written of each, as if each had been logged by itself.
 */
export async function logChangesOf(
  tx: WorkTx,
  registerId: string,
  entity: string,
  code: string,
  changes: ReadonlyArray<readonly [before: Row | null, after: Row]>,
  at: Date = new Date(),
): Promise<void> {
  const writer = currentWriter();
  const data = changes.flatMap(([before, after]) =>
    Object.entries(after)
      .filter(([field, value]) => (before === null ? value !== null && value !== undefined : changed(before[field], value)))
      .map(([field, value]) => ({
        registerId,
        at,
        // Which AI application wrote, for a write through its channel (spec 2026-12-08-desktop-local-mcp §3): its
        // connection's id, never its name.
        author: writer.source === 'mcp' && writer.connectionId ? `mcp:${writer.connectionId}` : null,
        authorMemberId: writer.memberId,
        entity,
        code,
        field,
        before: before === null ? null : loggedValue(before[field]),
        after: loggedValue(value),
        source: writer.source,
      })),
  );
  // Ten values a row: a write of many is cut well below what one statement takes.
  for (let from = 0; from < data.length; from += 90) await tx.workChange.createMany({ data: data.slice(from, from + 90) });
}

/** An update that names the version it read: no row, or another version, is a conflict. */
export function assertUpdated(count: number): void {
  if (count !== 1) throw new AppError(409, STALE_COPY, 'version_conflict');
}

/** Today's civil day in Rome: the day a diary entry, a validation or a view counts from. */
export const todayRome = (): string => romeDay(new Date());
