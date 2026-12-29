import type { RateLimiterAbstract } from 'rate-limiter-flexible';
import { createLimiter } from '../middleware/rateLimiter';

/**
 * How many mails may go (G-874). The provider's free plan sends 100 a day, every mail of the account together, counted
 * from midnight UTC, and refuses the others without keeping them (Resend, «Account quotas and limits»); a paid plan has
 * no daily limit. `MAILS_PER_DAY` is the plan's figure, 100 by default, 0 for none.
 *
 * The day is split, so that false sign-ups cannot stop the password mails of real accounts:
 * - `signup`, 70%: one for every accepted sign-up, whatever its address and whether or not a mail then goes, so the
 *   count says nothing about who has an account. Taken before the sign-up is written: with none left it is refused, in
 *   words, never accepted and then left without its mail.
 * - `link`, 10%: another confirmation link. `reset`, 20%: the forgotten password. Counted when a mail goes; past them the
 *   mail is dropped and logged, since those routes answer alike for every address and must not begin to tell them apart.
 * Beside the day, `AUTH_MAILS_PER_HOUR` (300) of each kind in an hour, as before.
 */
export type MailKind = 'signup' | 'link' | 'reset';
const SHARE: Record<MailKind, number> = { signup: 0.7, link: 0.1, reset: 0.2 };
/** From this share of the day's mails on, an alert goes (`signupMonitor.ts`); with no daily limit, from this many. */
export const MAILS_ALERT_SHARE = 0.5;
export const MAILS_ALERT_WITHOUT_LIMIT = 500;

const number = (name: string, fallback: number, min: number): number => {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= min ? value : fallback;
};
/** The plan's mails a day; null for a plan without a daily limit. */
export const mailsPerDay = (): number | null => number('MAILS_PER_DAY', 100, 0) || null;
const mailsPerHour = (): number => number('AUTH_MAILS_PER_HOUR', 300, 1);
const dayShare = (kind: MailKind): number | null => {
  const day = mailsPerDay();
  return day === null ? null : Math.max(1, Math.floor(day * SHARE[kind]));
};

const HOUR = 60 * 60;
// Counters without a ceiling of their own: the limits are read when they are used. A day's key holds its UTC date.
const UNLIMITED = 1_000_000_000;
let hours: RateLimiterAbstract | null = null;
let days: RateLimiterAbstract | null = null;
const byHour = () => (hours ??= createLimiter('rl:auth-mails-hour', UNLIMITED, HOUR));
const byDay = () => (days ??= createLimiter('rl:auth-mails-day', UNLIMITED, 25 * HOUR));
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

const used = async (limiter: RateLimiterAbstract, key: string): Promise<number> => (await limiter.get(key))?.consumedPoints ?? 0;

/** Until when the provider has said it sends no more; in this process's memory. */
let refusedUntil = 0;
export const mailRefused = (now: Date = new Date()): boolean => now.getTime() < refusedUntil;
/**
 * The provider refused for its quota: nothing is asked of it for an hour, or until its day turns if that comes first. An
 * hour, not the whole day: a refusal answered just past midnight would otherwise stop the new day's mails too.
 */
export function noteQuotaRefusal(now: Date = new Date()): void {
  refusedUntil = Math.min(now.getTime() + HOUR * 1000, Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}
export const forgetQuotaRefusal = (): void => { refusedUntil = 0; };

/** Whether a mail of this kind may still go. A counter that fails lets it go, as every limiter here. */
export async function mailRoom(kind: MailKind, now: Date = new Date()): Promise<boolean> {
  if (mailRefused(now)) return false;
  try {
    if ((await used(byHour(), kind)) >= mailsPerHour()) return false;
    const share = dayShare(kind);
    return share === null || (await used(byDay(), `${kind}:${utcDay(now)}`)) < share;
  } catch {
    return true;
  }
}

/**
 * Takes one of the sign-ups' mails: null when none is left, else what gives it back if the sign-up is refused after all.
 * Counted first and compared after, so sign-ups at once cannot take the last one twice.
 */
export async function takeSignupMail(now: Date = new Date()): Promise<(() => void) | null> {
  if (mailRefused(now)) return null;
  const key = `signup:${utcDay(now)}`;
  const giveBack = () => {
    byHour().reward('signup', 1).catch(() => undefined);
    byDay().reward(key, 1).catch(() => undefined);
  };
  try {
    const hour = await byHour().consume('signup');
    const day = await byDay().consume(key);
    const share = dayShare('signup');
    if (hour.consumedPoints > mailsPerHour() || (share !== null && day.consumedPoints > share)) {
      giveBack();
      return null;
    }
    return giveBack;
  } catch {
    return () => undefined;
  }
}

/**
 * How many resets one account may be sent in a day, where the plan has a daily limit: otherwise one account, asking for
 * its own, would use up everyone's.
 */
export const RESETS_PER_ACCOUNT = 5;
/** Takes one of the account's resets of the day; false when it has had them all. */
export async function takeAccountReset(userId: string, now: Date = new Date()): Promise<boolean> {
  if (mailsPerDay() === null) return true;
  try {
    return (await byDay().consume(`reset:${utcDay(now)}:${userId}`)).consumedPoints <= RESETS_PER_ACCOUNT;
  } catch {
    return true;
  }
}

/** A mail has gone (or is about to). A sign-up's own count was taken with the sign-up. */
export async function countMail(kind: MailKind, now: Date = new Date()): Promise<void> {
  const day = utcDay(now);
  try {
    await byDay().consume(`all:${day}`);
    if (kind === 'signup') return;
    await byHour().consume(kind);
    await byDay().consume(`${kind}:${day}`);
  } catch {
    // The counter failed: the mail goes all the same.
  }
}

/** Today's mails, for the panel and the alerts; null when the counter does not answer. */
export async function mailsToday(now: Date = new Date()): Promise<number | null> {
  try {
    return await used(byDay(), `all:${utcDay(now)}`);
  } catch {
    return null;
  }
}
