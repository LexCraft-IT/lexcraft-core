import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type User } from '../lib/db';
import { prisma } from '../lib/prisma';

/**
 * The links of the self-service sign-up and password recovery (spec 2026-12-13-auth-self-service-design, WS1).
 * This module is the only writer of `auth_tokens`.
 *
 * - Only the SHA-256 of a token is stored: the token exists only in the mail, so reading the database never gives a
 *   link that works.
 * - Single use: consuming a token stamps `usedAt`, with the null guard in the write, so two clicks at once cannot both
 *   use it.
 * - The purpose is checked on use: one table serves both flows, and a reset link must never confirm an address, nor a
 *   confirmation link set a password.
 * - At most one live link of each kind per account: issuing one spends the earlier ones, and a partial unique index
 *   (`auth_tokens_one_live_per_purpose`, in the migration) holds it when two requests race.
 * - Brakes keyed on the account, not on the caller, so rotating addresses does not let anyone flood a third party's
 *   inbox: one mail of a kind per minute, five an hour.
 */
export type TokenPurpose = 'email_verification' | 'password_reset';

export const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  email_verification: 24 * 60 * 60 * 1000,
  password_reset: 60 * 60 * 1000,
};

/** Two mails of one kind to one account at least this far apart. */
export const MAIL_FLOOR_MS = 60 * 1000;
/** And at most this many in an hour. */
export const MAILS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
/** Rows past their expiry by more than this are swept when the account gets a new one. No scheduled job. */
const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** A token as it travels in a link: 32 random bytes, hex. */
export const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

const isUniqueClash = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * A new single-use token for the account, its plaintext returned: the only moment it exists outside a mail.
 * Null means "send nothing" (a brake held, or another request issued one at the same instant): the caller still
 * answers as it would have, so the answer says nothing about the account.
 */
export async function issueToken(userId: string, purpose: TokenPurpose, now = new Date()): Promise<string | null> {
  const lastHour = await prisma.authToken.findMany({
    where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
    select: { createdAt: true },
  });
  if (lastHour.length >= MAILS_PER_HOUR) return null;
  if (lastHour.some((row) => row.createdAt.getTime() > now.getTime() - MAIL_FLOOR_MS)) return null;

  const token = randomBytes(32).toString('hex');
  try {
    await prisma.$transaction(async (tx) => {
      // The earlier link of this kind stops working: a second mail must not leave the first one's link alive.
      await tx.authToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: now } });
      await tx.authToken.deleteMany({ where: { userId, expiresAt: { lt: new Date(now.getTime() - PRUNE_AFTER_MS) } } });
      await tx.authToken.create({
        data: {
          userId,
          purpose,
          tokenHash: hashToken(token),
          expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[purpose]),
          createdAt: now,
        },
      });
    });
  } catch (error) {
    // Another request issued this account's link of this kind at the same instant: it sends the mail, not this one.
    if (isUniqueClash(error)) return null;
    throw error;
  }
  return token;
}

/**
 * The account of a live token of this purpose, without spending it: the confirmation checks the password first, and
 * a wrong one leaves the link usable.
 */
export async function peekToken(token: string, purpose: TokenPurpose, now = new Date()): Promise<User | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row || row.purpose !== purpose || row.usedAt !== null || row.expiresAt <= now) return null;
  return row.user;
}

/**
 * Every open link of the account stops working: its password changed, was reset, or an administrator disabled it, so
 * a link mailed before must not confirm, sign in or set a password afterwards.
 */
export async function spendOpenTokens(userId: string, tx: Pick<typeof prisma, 'authToken'> = prisma): Promise<void> {
  await tx.authToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
}

/**
 * Spends a token and returns its account, or null for anything that is not a live token of exactly this purpose:
 * unknown, of the other purpose, used, expired. The caller answers every null alike.
 */
export async function consumeToken(
  token: string, purpose: TokenPurpose, now = new Date(), db: Pick<typeof prisma, 'authToken'> = prisma,
): Promise<User | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = await db.authToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row || row.purpose !== purpose || row.usedAt !== null || row.expiresAt <= now) return null;
  const claimed = await db.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (claimed.count !== 1) return null;
  return row.user;
}
