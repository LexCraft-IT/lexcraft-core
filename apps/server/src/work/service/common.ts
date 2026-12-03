import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { romeDay } from '../../lingo/studyDay';
import { workDb } from '../db';
import { ensureWorkReady } from '../registers';

export type WorkTx = Prisma.TransactionClient;

/** An interactive transaction of Work: a holiday that moves a hundred events is one transaction, not five seconds. */
export const TX_OPTIONS = { timeout: 30_000, maxWait: 30_000 } as const;

/**
 * Runs `fn` in one transaction, on the profile's main register (the catalogue and the register made at first use).
 * Everything a request writes, its change log and the dates it recomputes included, happens inside it.
 */
export function inWork<T>(userId: string, fn: (tx: WorkTx, registerId: string) => Promise<T>): Promise<T> {
  return workDb.$transaction(async (tx) => fn(tx, (await ensureWorkReady(tx, userId)).id), TX_OPTIONS);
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

/** Where a write comes from, for the change log (spec §2.6): the app unless the code running says otherwise (an import). */
export type LogSource = 'app' | 'import';
const logSource = new AsyncLocalStorage<LogSource>();

/** Runs `fn` with every change log row it writes (through `logChanges`, whatever the service) marked with `source`. */
export const withLogSource = <T>(source: LogSource, fn: () => Promise<T>): Promise<T> => logSource.run(source, fn);

/** Whether a field's value changed, as the change log would see it. */
export const changed = (before: unknown, after: unknown): boolean => loggedValue(before) !== loggedValue(after);

/** The fields of `patch` (undefined ones left out) whose value is not the row's. */
export function changedFields(row: Row, patch: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(patch)) if (value !== undefined && changed(row[key], value)) out[key] = value;
  return out;
}

/**
 * One WorkChange row per field written (spec §2.6), source `app` (or the one `withLogSource` sets). `before` is null for a row just created: every field
 * it was given is logged (so its code stays in the log for good, see `codes.ts`). Fields that did not change are not.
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
  const data = Object.entries(after)
    .filter(([field, value]) => (before === null ? value !== null && value !== undefined : changed(before[field], value)))
    .map(([field, value]) => ({
      registerId,
      at,
      author: null,
      entity,
      code,
      field,
      before: before === null ? null : loggedValue(before[field]),
      after: loggedValue(value),
      source: logSource.getStore() ?? 'app',
    }));
  if (data.length > 0) await tx.workChange.createMany({ data });
}

/** An update that names the version it read: no row, or another version, is a conflict. */
export function assertUpdated(count: number): void {
  if (count !== 1) throw new AppError(409, STALE_COPY, 'version_conflict');
}

/** Today's civil day in Rome: the day a diary entry, a validation or a view counts from. */
export const todayRome = (): string => romeDay(new Date());
