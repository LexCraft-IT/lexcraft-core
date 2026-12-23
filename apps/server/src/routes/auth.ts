import { createHash } from 'node:crypto';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { RateLimiterRes, type RateLimiterAbstract } from 'rate-limiter-flexible';
import * as authController from '../controllers/authController';
import { authenticate } from '../middleware/auth';
import { createLimiter, getClientIp } from '../middleware/rateLimiter';

const router = Router();

/**
 * The limits on signing in, registering and refreshing (scan B). They are counted where every other limit is
 * (`createLimiter`: Redis, shared by every server process and kept across a restart, with a limiter in memory
 * behind it when Redis fails), no longer in each process's memory alone.
 *
 * - Failed sign-ins and registrations from one address: 5 in 15 minutes, as before. Sign-in and registration
 *   share the count, as before, and so do the account's routes that check its password (changing it, removing
 *   one's contributions, deleting the account): a stolen session cannot be used to guess it from one address.
 * - Failed attempts on those three routes for one account, from any address (a wrong password, or any other
 *   refusal): 10 in an hour, keyed by the signed-in user's id, so a stolen session cannot guess through many
 *   addresses either. It is not the sign-in's count, so the owner can always sign in. The price: a thief holding
 *   the session can, with 10 wrong tries, stop the owner changing the password or deleting the account for up to
 *   an hour. Ending every session (POST /auth/logout-all) needs no password: it ends the sessions the server
 *   holds (cookie sessions, #517).
 * - Failed sign-ins for one account, from any address: 10 in an hour. The account is the email as typed,
 *   trimmed and lower-cased, whether or not an account has it, so the answer says nothing about which emails
 *   exist; the key is its SHA-256, so no email is written in Redis. Someone who knows a person's email can
 *   block that person's sign-in for up to an hour this way: the price of stopping guesses spread over many
 *   addresses.
 * - Refreshes from one address: 30 a minute, failed or not (before, only the general limit of 100).
 *
 * An attempt is counted when it arrives, so a burst sent all at once is held like attempts one after the
 * other, and given back when it succeeds (an answer under 400): only failures count, as before. A refusal is
 * a 429 with Retry-After, which the web turns into «Troppe richieste in poco tempo. Riprova tra N minuti.»
 */
export const FAILED_ATTEMPTS_PER_ADDRESS = 5;
export const ADDRESS_WINDOW_SECONDS = 15 * 60;
export const FAILED_SIGN_INS_PER_ACCOUNT = 10;
export const ACCOUNT_WINDOW_SECONDS = 60 * 60;
export const FAILED_PASSWORD_CHECKS_PER_USER = 10;
export const USER_WINDOW_SECONDS = 60 * 60;
export const REFRESHES_PER_ADDRESS = 30;
const REFRESH_WINDOW_SECONDS = 60;
/**
 * The routes that send a mail (registering, another confirmation link, a reset link) answer 200 by design, so the
 * failed-attempts count above never counts them. Their own count takes every request, success or not: 10 an hour
 * from one address (an office behind one NAT registering together fits). Beside it, `issueToken` holds one mail of
 * a kind a minute and five an hour per account, whatever the address asking (src/auth/authTokens.ts).
 */
export const MAIL_REQUESTS_PER_ADDRESS = 10;
const MAIL_WINDOW_SECONDS = 60 * 60;

/**
 * Sign-ups accepted in a day from one address (G-874): an office fits, a class signing up together from a university's one
 * address does not (`SIGNUPS_PER_ADDRESS_PER_DAY` raises it for the occasion). An IPv6 subscriber holds a whole /64, so
 * beside each address the /64 has its own, wider count. Only accepted ones count, whatever the email.
 */
const SIGNUP_DAY_SECONDS = 24 * 60 * 60;
const signupsPerAddress = (() => {
  const value = Number.parseInt(process.env.SIGNUPS_PER_ADDRESS_PER_DAY ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : 20;
})();
export const SIGNUPS_PER_ADDRESS = signupsPerAddress;
export const SIGNUPS_PER_NETWORK = signupsPerAddress * 2;
const signupsByAddress = createLimiter('rl:signups-ip-day', SIGNUPS_PER_ADDRESS, SIGNUP_DAY_SECONDS);
const signupsByNetwork = createLimiter('rl:signups-net-day', SIGNUPS_PER_NETWORK, SIGNUP_DAY_SECONDS);

const attemptsByAddress = createLimiter('rl:auth-attempts-ip', FAILED_ATTEMPTS_PER_ADDRESS, ADDRESS_WINDOW_SECONDS);
const signInsByAccount = createLimiter('rl:auth-attempts-account', FAILED_SIGN_INS_PER_ACCOUNT, ACCOUNT_WINDOW_SECONDS);
const passwordChecksByUser = createLimiter('rl:password-checks-user', FAILED_PASSWORD_CHECKS_PER_USER, USER_WINDOW_SECONDS);
const refreshesByAddress = createLimiter('rl:auth-refresh-ip', REFRESHES_PER_ADDRESS, REFRESH_WINDOW_SECONDS);
const mailRequestsByAddress = createLimiter('rl:auth-mail-ip', MAIL_REQUESTS_PER_ADDRESS, MAIL_WINDOW_SECONDS);

/**
 * The key of an address for the mail routes: an IPv6 address by its /64, the block one subscriber gets (counting each
 * address of it would give one caller billions of counts), an IPv4 address whole.
 */
export function mailAddressKey(address: string): string {
  const plain = address.replace(/^::ffff:/i, '');
  if (!plain.includes(':')) return plain;
  const [head, tail = ''] = plain.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = plain.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
/**
 * Failed uses of a mailed link (a token unknown, spent or expired) from one address: 10 in 15 minutes, a count of its
 * own, so a stale link clicked a few times never blocks its owner's sign-in. A token is 256 bits: this only stops a
 * flood.
 */
export const FAILED_LINKS_PER_ADDRESS = 10;
const failedLinksByAddress = createLimiter('rl:auth-link-ip', FAILED_LINKS_PER_ADDRESS, ADDRESS_WINDOW_SECONDS);

/** The account a sign-in names: the SHA-256 of the email as typed, trimmed and lower-cased; null without one. */
function accountKey(req: Request): string | null {
  const email: unknown = req.body?.email;
  if (typeof email !== 'string') return null;
  const normal = email.trim().toLowerCase();
  if (!normal) return null;
  return createHash('sha256').update(normal).digest('hex');
}

function tooManyAttempts(res: Response, limiterRes: RateLimiterRes): void {
  res.set('Retry-After', String(Math.max(1, Math.ceil(limiterRes.msBeforeNext / 1000))));
  res.status(429).json({ detail: 'Too many authentication attempts, please try again later' });
}

/**
 * Counts an attempt by address and, for a sign-in, by the account it names, or, on a route behind the session,
 * by the signed-in user; gives it back when the attempt succeeds.
 */
function countFailedAttempts(options: { perAccount: boolean; perUser?: boolean; byAddress?: RateLimiterAbstract }): RequestHandler {
  const perAddress = options.byAddress ?? attemptsByAddress;
  return async (req: Request, res: Response, next: NextFunction) => {
    const counted: Array<[RateLimiterAbstract, string]> = [];
    try {
      const address = getClientIp(req);
      await perAddress.consume(address);
      counted.push([perAddress, address]);
      const account = options.perAccount ? accountKey(req) : null;
      if (account) {
        await signInsByAccount.consume(account);
        counted.push([signInsByAccount, account]);
      }
      const user = options.perUser && req.user ? String(req.user.id) : null;
      if (user) {
        await passwordChecksByUser.consume(user);
        counted.push([passwordChecksByUser, user]);
      }
    } catch (err) {
      if (err instanceof RateLimiterRes) {
        // Refused by the account's or the user's limit after the address counted it: the attempt never reached a password
        // check, so the address gets its point back. Otherwise a blocked account would block, in turn, everyone
        // behind its owner's address (an office behind one NAT).
        for (const [limiter, key] of counted) {
          limiter.reward(key, 1).catch((rewardErr: unknown) => {
            console.error('[auth] attempts limiter reward failed:', rewardErr instanceof Error ? rewardErr.message : rewardErr);
          });
        }
        tooManyAttempts(res, err);
        return;
      }
      // Neither Redis nor the memory behind it answered: let the attempt through, as a last resort.
      console.error('[auth] attempts limiter error (fail-open):', err instanceof Error ? err.message : err);
    }
    res.on('finish', () => {
      if (res.statusCode >= 400 && !res.locals.notAFailedAttempt) return;
      for (const [limiter, key] of counted) {
        limiter.reward(key, 1).catch((err: unknown) => {
          console.error('[auth] attempts limiter reward failed:', err instanceof Error ? err.message : err);
        });
      }
    });
    next();
  };
}

const limitRefreshes: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await refreshesByAddress.consume(getClientIp(req));
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      tooManyAttempts(res, err);
      return;
    }
    console.error('[auth] refresh limiter error (fail-open):', err instanceof Error ? err.message : err);
  }
  next();
};

const limitMailRequests: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await mailRequestsByAddress.consume(mailAddressKey(getClientIp(req)));
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      tooManyAttempts(res, err);
      return;
    }
    console.error('[auth] mail limiter error (fail-open):', err instanceof Error ? err.message : err);
  }
  next();
};

/** The day's count of sign-ups (above): taken as the request arrives, given back unless the sign-up was accepted. */
const limitDailySignups: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const address = getClientIp(req).replace(/^::ffff:/i, '');
  const counts: Array<[RateLimiterAbstract, string]> = [[signupsByAddress, address]];
  if (address.includes(':')) counts.push([signupsByNetwork, mailAddressKey(address)]);
  const taken: Array<[RateLimiterAbstract, string]> = [];
  const giveBack = () => {
    for (const [limiter, key] of taken) {
      limiter.reward(key, 1).catch((err: unknown) => {
        console.error('[auth] sign-ups limiter reward failed:', err instanceof Error ? err.name : 'unknown');
      });
    }
  };
  try {
    for (const [limiter, key] of counts) {
      await limiter.consume(key);
      taken.push([limiter, key]);
    }
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      giveBack();
      res.set('Retry-After', String(Math.max(1, Math.ceil(err.msBeforeNext / 1000))));
      res.status(429).json({ detail: 'Da questa rete sono arrivate molte iscrizioni nelle ultime 24 ore. Riprova domani.', error: 'signup_daily_limit' });
      return;
    }
    console.error('[auth] sign-ups limiter error (fail-open):', err instanceof Error ? err.name : 'unknown');
  }
  res.on('finish', () => {
    if (res.statusCode >= 400) giveBack();
  });
  next();
};

/**
 * The self-service routes take a JSON body only (415 otherwise). Another site's plain HTML form can post
 * `application/x-www-form-urlencoded` without a preflight, carrying no cookie and no header the CSRF guard would look
 * at: its visitors' browsers would register addresses and send mails from as many addresses as it has visitors.
 * JSON from another origin needs a preflight, which CORS refuses.
 */
const jsonOnly: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('application/json')) {
    res.status(415).json({ detail: 'Richiesta non valida.', error: 'json_required' });
    return;
  }
  next();
};

// Public routes (with stricter rate limiting)
router.get('/auth/signup-status', authController.signupStatus);
router.post('/auth/register', jsonOnly, authController.refuseWhenClosed, limitMailRequests, limitDailySignups, countFailedAttempts({ perAccount: false }), authController.register);
router.post('/auth/resend-verification', jsonOnly, limitMailRequests, authController.resendVerification);
router.post('/auth/forgot-password', jsonOnly, limitMailRequests, authController.forgotPassword);
// The two links: their failures have their own count (above), given back on success like the sign-in's.
const countFailedLinks = countFailedAttempts({ perAccount: false, byAddress: failedLinksByAddress });
router.post('/auth/verify-email', jsonOnly, countFailedLinks, authController.verifyEmail);
router.post('/auth/reset-password', jsonOnly, countFailedLinks, authController.resetPassword);
router.post('/auth/login', countFailedAttempts({ perAccount: true }), authController.login);
router.post('/auth/refresh', limitRefreshes, authController.refresh);
// Sign-out needs no live session: it ends whatever this browser's cookie names, and clears it (A.1).
router.post('/auth/logout', authController.logout);

// Protected routes. GET /auth/me, the session check, is mounted in app.ts before the general limiter, with its
// own (G-484).
router.put('/auth/dev-mode', authenticate, authController.setDevMode);
// The web's sessions (A.1, D5): the list, one ended, all ended.
router.get('/auth/sessions', authenticate, authController.listSessions);
router.delete('/auth/sessions/:id', authenticate, authController.deleteSession);
router.post('/auth/logout-all', authenticate, authController.logoutAll);
router.get('/auth/export', authenticate, authController.exportAccountData);
// These three check the password: a wrong one counts as a failed attempt from the address, as a sign-in does, and
// for the user from any address, so a stolen session cannot be used to guess it.
const countPasswordChecks = countFailedAttempts({ perAccount: false, perUser: true });
router.put('/auth/change-password', authenticate, countPasswordChecks, authController.changePassword);
router.post('/auth/contributions/remove', authenticate, countPasswordChecks, authController.removeOwnContributions);
router.delete('/auth/account', authenticate, countPasswordChecks, authController.deleteAccount);

export default router;
