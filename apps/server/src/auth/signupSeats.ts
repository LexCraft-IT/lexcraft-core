import type { Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';
import { advisoryXactLock } from '../lib/sqlDialect';
import { AppError } from '../middleware/errorHandler';
import { hostLoad } from './hostLoad';
import { UNVERIFIED_ACCOUNT_DAYS } from './unverifiedSweep';

/**
 * How many may sign up (G-874, spec 2026-12-23-signup-seats-design): the seats an administrator sets, and the load of
 * the machine. No row, or an empty limit, closes nothing.
 */
export const SIGNUP_SETTINGS_ID = 'signup';
const DAY_MS = 24 * 60 * 60 * 1000;

type Db = Pick<Prisma.TransactionClient, 'user' | 'usernameHold' | 'signupSettings'>;

export interface SignupLimits { seats: number | null; loadLimit: number | null }

export async function readLimits(db: Db = prisma): Promise<SignupLimits> {
  const row = await db.signupSettings.findUnique({
    where: { id: SIGNUP_SETTINGS_ID }, select: { seats: true, loadLimit: true },
  });
  return { seats: row?.seats ?? null, loadLimit: row?.loadLimit ?? null };
}

/**
 * The seats taken: every account, and every username held in the last seven days by a sign-up whose email already had
 * an account. Without the holds, a sign-up on the last seat would tell whether the address was new (sign-up closes) or
 * not (it stays open).
 */
export async function countSeats(db: Db = prisma, now: Date = new Date()) {
  const accounts = await db.user.count();
  const unconfirmed = await db.user.count({ where: { isVerified: false } });
  const held = await db.usernameHold.count({
    where: { createdAt: { gte: new Date(now.getTime() - UNVERIFIED_ACCOUNT_DAYS * DAY_MS) } },
  });
  return { accounts, unconfirmed, held, taken: accounts + held };
}

export type ClosedBy = 'seats' | 'load';

export async function signupClosedBy(db: Db = prisma, now: Date = new Date()): Promise<ClosedBy[]> {
  const { seats, loadLimit } = await readLimits(db);
  const closedBy: ClosedBy[] = [];
  if (seats !== null && (await countSeats(db, now)).taken >= seats) closedBy.push('seats');
  if (hostLoad.isClosed(loadLimit, now.getTime())) closedBy.push('load');
  return closedBy;
}

/** The one refusal, whatever the cause and whatever the address. */
export const signupClosed = (): AppError =>
  new AppError(403, 'I posti di questa fase sono finiti. Se hai già un account, accedi.', 'signup_closed');

/**
 * Runs what a sign-up writes only while there is a seat, one sign-up at a time: the lock is held to the end of the
 * transaction, so the next one counts what this one wrote.
 */
export async function withSeat<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await advisoryXactLock(tx, 'signup-seats');
    if ((await signupClosedBy(tx)).length > 0) throw signupClosed();
    return write(tx);
  });
}

/** How long the public status answers from memory: it is asked with no login. */
export const STATUS_CACHE_MS = 5_000;
let status: { open: boolean; at: number } | null = null;
export async function isSignupOpenCached(now: number = Date.now()): Promise<boolean> {
  if (status && now - status.at < STATUS_CACHE_MS) return status.open;
  const open = (await signupClosedBy()).length === 0;
  status = { open, at: now };
  return open;
}
export const forgetSignupStatus = (): void => { status = null; };
