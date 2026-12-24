import type { Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';
import { advisoryXactLock } from '../lib/sqlDialect';
import { AppError } from '../middleware/errorHandler';
import { hostLoad } from './hostLoad';

/**
 * How many may sign up (G-874, spec 2026-12-23-signup-seats-design): the seats an administrator sets, and the load of
 * the machine. No row, or an empty limit, closes nothing.
 */
export const SIGNUP_SETTINGS_ID = 'signup';

type Db = Pick<Prisma.TransactionClient, 'user' | 'signupSettings'>;

export interface SignupLimits { seats: number | null; loadLimit: number | null }

export async function readLimits(db: Db = prisma): Promise<SignupLimits> {
  const row = await db.signupSettings.findUnique({
    where: { id: SIGNUP_SETTINGS_ID }, select: { seats: true, loadLimit: true },
  });
  return { seats: row?.seats ?? null, loadLimit: row?.loadLimit ?? null };
}

/**
 * The seats taken: the confirmed accounts, and nothing else. A sign-up takes its seat when its address is confirmed, so
 * a false one holds nothing, and the seats change only by the hand of who owns a mailbox: they tell nobody whether an
 * address has an account.
 */
export async function countSeats(db: Db = prisma) {
  const taken = await db.user.count({ where: { isVerified: true } });
  const unconfirmed = await db.user.count({ where: { isVerified: false } });
  return { accounts: taken + unconfirmed, unconfirmed, taken };
}

/** With this many left, or fewer, who signs up is told that the seat comes with the confirmation. */
export const fewSeats = (seats: number): number => Math.max(5, Math.ceil(seats * 0.1));

export type ClosedBy = 'seats' | 'load';

export async function signupState(db: Db = prisma, now: Date = new Date()): Promise<{ closedBy: ClosedBy[]; few: boolean }> {
  const { seats, loadLimit } = await readLimits(db);
  const closedBy: ClosedBy[] = [];
  let few = false;
  if (seats !== null) {
    const left = seats - (await db.user.count({ where: { isVerified: true } }));
    if (left <= 0) closedBy.push('seats');
    few = left > 0 && left <= fewSeats(seats);
  }
  if (hostLoad.isClosed(loadLimit, now.getTime())) closedBy.push('load');
  return { closedBy, few };
}

/** The one refusal, whatever the cause and whatever the address. */
export const signupClosed = (): AppError =>
  new AppError(403, 'I posti di questa fase sono finiti. Se hai già un account, accedi.', 'signup_closed');

const seatsFull = (message: string): AppError => new AppError(403, message, 'seats_full');

/** The confirmation link asked again with no seat left: none goes, for any address. The load does not count here. */
export async function refuseLinkWithoutSeats(): Promise<void> {
  if ((await signupState()).closedBy.includes('seats')) {
    throw seatsFull('I posti sono finiti: finché non se ne libera uno non inviamo link di conferma.');
  }
}

/**
 * What a sign-up writes, one sign-up at a time: under the lock the name it asks for is looked for again, so of two at
 * once with one name the second is told, whether the first made an account or only held the name.
 */
export async function oneSignupAtATime<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await advisoryXactLock(tx, 'signup-names');
    return write(tx);
  });
}

/**
 * Runs what confirms an account while there is a seat, one confirmation at a time: the lock is held to the end of the
 * transaction, so the next one counts this one. The load does not count: this person signed up already.
 */
export async function withSeat<T>(userId: string, confirm: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await advisoryXactLock(tx, 'signup-seats');
    const { seats } = await readLimits(tx);
    // An administrator may have confirmed the account meanwhile: it has its seat.
    const mine = await tx.user.count({ where: { id: userId, isVerified: true } });
    if (seats !== null && mine === 0 && (await tx.user.count({ where: { isVerified: true } })) >= seats) {
      throw seatsFull('I posti sono finiti prima della tua conferma, quindi l’account non è ancora attivo. Se se ne libera uno puoi usare ancora questo link, entro 24 ore da quando l’hai ricevuto; dopo, registrati di nuovo quando le iscrizioni riaprono.');
    }
    return confirm(tx);
  });
}

/** How long the public status answers from memory: it is asked with no login. */
export const STATUS_CACHE_MS = 5_000;
let status: { open: boolean; few: boolean; at: number } | null = null;
export async function signupStatusCached(now: number = Date.now()): Promise<{ open: boolean; few: boolean }> {
  if (!status || now - status.at >= STATUS_CACHE_MS) {
    const { closedBy, few } = await signupState();
    status = { open: closedBy.length === 0, few: few && closedBy.length === 0, at: now };
  }
  return { open: status.open, few: status.few };
}
export const forgetSignupStatus = (): void => { status = null; };
