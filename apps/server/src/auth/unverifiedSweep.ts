import { prisma } from '../lib/prisma';
import { deleteUserAccount } from '../lingo/deleteUserAccount';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long an account whose address was never confirmed is kept (T196, the owners' decision of 16 December 2026,
 * written in the privacy notice): seven days from its sign-up, or from the last confirmation link it was sent.
 */
export const UNVERIFIED_ACCOUNT_DAYS = 7;

/**
 * Self-service sign-up began with the migration 20261213100000: an account made before it and still unconfirmed is one
 * waiting for an administrator's approval under the old flow (it confirms when approved), not an address nobody
 * confirmed. The sweep leaves those alone.
 */
export const SELF_SERVICE_SINCE = new Date('2026-12-13T00:00:00Z');

/**
 * Deletes the accounts nobody confirmed, each through `deleteUserAccount`, the one way an account goes. An unconfirmed
 * account cannot sign in, so it holds nothing of its own but the links it was mailed. Spared, whatever their age:
 * - a confirmed account, and one with a recorded sign-in (an administrator may take a confirmation back);
 * - an account made before self-service sign-up (`SELF_SERVICE_SINCE`);
 * - an account that was sent a confirmation link in the last seven days: signing up again with an unconfirmed address
 *   reuses the account, and its owner must have the whole week from that new link.
 * Returns how many accounts went.
 */
export async function sweepUnverifiedAccounts(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_ACCOUNT_DAYS * DAY_MS);
  const stale = await prisma.user.findMany({
    where: {
      isVerified: false,
      lastLoginAt: null,
      createdAt: { gte: SELF_SERVICE_SINCE, lt: cutoff },
      authTokens: { none: { purpose: 'email_verification', createdAt: { gte: cutoff } } },
    },
    select: { id: true },
  });
  for (const { id } of stale) await deleteUserAccount(id);
  return stale.length;
}

let lastSweep = 0;

/** Sweeps at most once a day; a failed sweep is tried again at the next check. */
export async function maybeSweepUnverifiedAccounts(): Promise<void> {
  const now = Date.now();
  if (now - lastSweep < DAY_MS) return;
  const previous = lastSweep;
  lastSweep = now;
  try {
    await sweepUnverifiedAccounts(new Date(now));
  } catch (err) {
    lastSweep = previous;
    throw err;
  }
}

const FIRST_SWEEP_MS = 60_000;
const SWEEP_CHECK_MS = 60 * 60 * 1000;

/**
 * The timer `index.ts` starts on the online server: a check a minute after boot, then every hour. The timers do not keep
 * the process alive, and the function returned stops both. A failure is logged by its kind only: a database error may
 * quote what it was deleting, an address among it.
 */
export function startUnverifiedAccountSweeper(sweep: () => Promise<void> = maybeSweepUnverifiedAccounts): () => void {
  const run = () => {
    sweep().catch((err: unknown) => {
      const code = (err as { code?: unknown } | null)?.code;
      const kind = err instanceof Error ? err.name : typeof err;
      console.error('[auth] unverified account sweep failed:', typeof code === 'string' ? `${kind} ${code}` : kind);
    });
  };
  const first = setTimeout(run, FIRST_SWEEP_MS);
  first.unref();
  const timer = setInterval(run, SWEEP_CHECK_MS);
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
