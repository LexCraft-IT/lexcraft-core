import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { Prisma, type User } from '../lib/db';
import { prisma } from '../lib/prisma';
import type { RateLimiterAbstract } from 'rate-limiter-flexible';
import { createLimiter } from '../middleware/rateLimiter';
import { z } from 'zod';
import { boundedText, parseBody } from '../utils/bodyLimits';
import { MAX_PASSWORD_LENGTH, hashPassword, passwordSchema, verifyPassword } from '../utils/password';
import { generateAccessToken, generateRefreshToken, isCurrentVersion, verifyToken, verifyTokenType } from '../utils/jwt';
import { AppError } from '../middleware/errorHandler';
import { WEB_CLIENT_HEADER } from '../middleware/csrfGuard';
import {
  clearSessionCookie,
  createWebSession,
  deleteWebSessionBySecret,
  readSessionCookie,
  revokeUserWebSessions,
  sessionIdleMs,
  setSessionCookie,
  sweepWebSessionsAtMostDaily,
} from '../auth/webSession';
import { TOKEN_PATTERN, consumeToken, issueToken, peekToken, spendOpenTokens, type TokenPurpose } from '../auth/authTokens';
import { MailUnavailable, mailAvailable, sendMail, type Mail } from '../auth/mailer';
import { alreadyRegisteredMail, resetMail, verificationMail } from '../auth/mailTemplates';
import { revokeUserGrants } from '../oauth/tokens';
import { isSignupOpenCached, signupClosed, signupClosedBy, withSeat, withSeatToConfirm } from '../auth/signupSeats';
import { exportUserCourses } from '../lingo/courses';
import { deleteUserAccount } from '../lingo/deleteUserAccount';
import { removeAllOwnContributions } from '../account/removeAllContributions';
import { dateToDay } from '../lingo/studyDays';

// Validation schemas
/** An address as typed, trimmed and lower-cased: `Mario.Rossi@studio.it` and `mario.rossi@studio.it` are one inbox. */
const normalEmail = () => boundedText(254, 'email').trim().toLowerCase().email();

const registerSchema = z.object({
  email: normalEmail(),
  username: boundedText(50, 'nome utente').min(3),
  password: passwordSchema(),
});

const loginSchema = z.object({
  email: boundedText(254, 'email').trim().email(),
  password: boundedText(MAX_PASSWORD_LENGTH, 'password'),
});

const refreshSchema = z.object({
  refresh_token: boundedText(4_096, 'token'),
});

const emailOnlySchema = z.object({
  email: normalEmail(),
});

const verifyEmailSchema = z.object({
  token: z.string().regex(TOKEN_PATTERN, 'link non valido'),
  password: boundedText(MAX_PASSWORD_LENGTH, 'password').min(1),
});

const resetPasswordSchema = z.object({
  token: z.string().regex(TOKEN_PATTERN, 'link non valido'),
  new_password: passwordSchema(),
});

const changePasswordSchema = z.object({
  current_password: boundedText(MAX_PASSWORD_LENGTH, 'password attuale'),
  new_password: passwordSchema(),
});

// Strict on purpose: an extra key (`devModeAllowed` above all) is refused, not stripped.
const setDevModeSchema = z.object({
  enabled: z.boolean(),
}).strict();

const removeContributionsSchema = z.object({
  password: z.string().min(1).max(1_024),
});

const deleteAccountSchema = z.object({
  password: boundedText(MAX_PASSWORD_LENGTH, 'password').min(1),
  confirmation: z.literal('ELIMINA ACCOUNT'),
});

// The account as the client reads it: /auth/me, the login and the development-mode switch all answer
// with this one shape.
const toMeResponse = (user: User) => ({
  id: user.id,
  email: user.email,
  username: user.username,
  is_active: user.isActive,
  is_verified: user.isVerified,
  is_admin: user.isAdmin,
  lingo_validatore: user.lingoValidatore,
  dev_mode_allowed: user.devModeAllowed,
  dev_mode: user.devMode,
  created_at: user.createdAt,
  login_count: user.loginCount,
  last_login_at: user.lastLoginAt,
});

const isUniqueClash = (error: unknown): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * The self-service sign-up and recovery (spec 2026-12-13-auth-self-service-design). `REQUIRE_ADMIN_APPROVAL` (default
 * off) decides only whether a new account also waits for an administrator: the switch that closes sign-up again
 * without a release. A confirmed address is always required to sign in.
 */
export const requireAdminApproval = (): boolean =>
  ['1', 'true', 'yes', 'on'].includes((process.env.REQUIRE_ADMIN_APPROVAL ?? '').trim().toLowerCase());

/**
 * The one answer of `register`, `resend-verification` and `forgot-password`, whatever the address: with an account
 * or without, confirmed or not, a mail sent, held back by a brake or failed. Anything that told them apart would say
 * which emails have an account (item 9 of the security inventory).
 */
const MAIL_SENT_ANSWER = {
  message: 'Se l’indirizzo può ricevere il messaggio, ti abbiamo inviato un’email. Controlla la posta, anche nella cartella spam.',
};

const USERNAME_TAKEN = 'Questo nome utente è già in uso. Scegline un altro; se hai già un account, accedi o recupera la password.';

const mailUnavailable = (): AppError =>
  new AppError(503, 'L’invio delle email è momentaneamente non disponibile: riprova più tardi.', 'mail_unavailable');

/**
 * The mails actually sent in an hour, from all callers together, one budget per kind (`AUTH_MAILS_PER_HOUR`, 300
 * each): a flood of fake sign-ups must neither spend the provider's quota and the domain's reputation nor stop the
 * reset mails of real accounts. Past it a mail is dropped and logged; the answer has already gone, the same as ever.
 */
const mailsPerHour = (): number => {
  const value = Number.parseInt(process.env.AUTH_MAILS_PER_HOUR ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : 300;
};
let mailBudget: RateLimiterAbstract | null = null;
const budget = (): RateLimiterAbstract => (mailBudget ??= createLimiter('rl:auth-mails-sent', mailsPerHour(), 60 * 60));

/**
 * Read before a token is issued: past the budget nothing is issued, so the link already in the user's inbox stays
 * valid and the per-account brake is not spent. Counted only when a mail goes.
 */
async function mailBudgetLeft(purpose: TokenPurpose): Promise<boolean> {
  try {
    const used = await budget().get(purpose);
    return !used || used.consumedPoints < mailsPerHour();
  } catch {
    return true; // the limiter itself failed: send, as every limiter here fails open
  }
}
async function spendMailBudget(purpose: TokenPurpose): Promise<void> {
  await budget().consume(purpose).catch(() => undefined);
}

/**
 * Issues a token and mails it, after the answer has gone: neither the token's writes nor Resend's time may tell an
 * address with an account from one without. Nothing is sent when a brake holds (`issueToken` answers null). A failure
 * is logged by kind, never with the address, and never reaches the caller.
 */
function mailTokenLater(
  user: { id: string; email: string },
  purpose: TokenPurpose,
  compose: (to: string, token: string) => Mail,
): void {
  setImmediate(() => {
    void (async () => {
      if (!(await mailBudgetLeft(purpose))) {
        // Recognisable on purpose: a flood is under way, and real users get no mail of this kind until the hour turns.
        console.error(`[mail] MAIL_BUDGET_SPENT ${purpose}: not sent, the hourly budget is spent`);
        return;
      }
      const token = await issueToken(user.id, purpose);
      if (!token) return;
      await spendMailBudget(purpose);
      await sendMail(compose(user.email, token));
    })().catch((error: unknown) => {
      // Resend's refusal says its status only; any other error is named by kind (a database error may quote data).
      const kind = error instanceof MailUnavailable
        ? 'no transport'
        : error instanceof Error ? (/^Resend answered \d+$/.test(error.message) ? error.message : error.name) : 'unknown';
      console.error(`[mail] not delivered: ${kind}`);
    });
  });
}

/**
 * The account with this address: the address as stored first, else the same letters in another case (accounts made
 * before addresses were lower-cased). Online only: the desktop app's local mode refuses these routes.
 */
async function userByEmail(email: string) {
  const exact = await prisma.user.findUnique({ where: { email } });
  if (exact) return exact;
  // `lower(email) =`, never Prisma's case-blind `equals` (an ILIKE, where `_` and `%` match any character: `m_rio@…`
  // would find `mario@…`, a new key for the per-account limit each time). Index `users_email_lower_idx`.
  const [found] = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "users" WHERE lower("email") = lower(${email}) ORDER BY "created_at" ASC LIMIT 1`;
  return found ? prisma.user.findUnique({ where: { id: found.id } }) : null;
}

/** A username is taken by an account, or held by a sign-up whose email already had one (`UsernameHold`). */
async function usernameTaken(username: string, db: Pick<Prisma.TransactionClient, 'user' | 'usernameHold'> = prisma): Promise<boolean> {
  const [user, hold] = await Promise.all([
    db.user.findUnique({ where: { username }, select: { id: true } }),
    db.usernameHold.findUnique({ where: { username }, select: { username: true } }),
  ]);
  return Boolean(user || hold);
}

/** Whether one can sign up now: public, and no more than yes or no (never the cause, never a number). */
export const signupStatus = async (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.json({ open: await isSignupOpenCached() });
};

/**
 * The refusal at the door, before the limits: the failed attempts of an address are shared with sign-in, and refused
 * sign-ups must not stop the people behind that address from signing in. It also spares the password's hash while the
 * machine is loaded. `withSeat` decides again under the lock.
 */
export const refuseWhenClosed = async (_req: Request, _res: Response, next: NextFunction) => {
  if ((await signupClosedBy()).length > 0) throw signupClosed();
  next();
};

/**
 * Register. Whatever happens to the email, the caller sees what a new account would give:
 * - a username already in use (by an account, or held) is said plainly (it is public in the Forum, and hiding it would
 *   make sign-up unusable), and checked before anything about the email;
 * - a new email gets an unconfirmed account, which holds the username;
 * - an email with an account gets no account, but the username is held all the same, so trying it again says nothing
 *   about the email; the address's owner gets a mail (the link again if never confirmed, a way back in if confirmed);
 * - an unconfirmed account registered again takes the new password: confirming asks for the password, so whoever
 *   registered the address first and kept a password of their own cannot enter the account its owner confirms.
 * One password hash on every path, the mail after the answer.
 * Every write goes through `withSeat` (G-874), an address that has an account too: refusing only a new one would tell
 * the two apart, and so would a seat only a new one takes (the held username takes it, `auth/signupSeats.ts`).
 */
export const register = async (req: Request, res: Response) => {
  const { email, username, password } = parseBody(registerSchema, req.body);
  if (!mailAvailable()) throw mailUnavailable();

  const hashedPassword = await hashPassword(password);
  if (await usernameTaken(username)) throw new AppError(400, USERNAME_TAKEN, 'username_taken');

  // The name is looked for again under the lock: of two sign-ups at once with one name the second is told, whether the
  // first made an account or only held the name.
  const write = async <T>(change: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
    try {
      return await withSeat(async (tx) => {
        if (await usernameTaken(username, tx)) throw new AppError(400, USERNAME_TAKEN, 'username_taken');
        return change(tx);
      });
    } catch (error) {
      // The last seat went between the door and the lock: not a failed attempt of this address (`routes/auth.ts`).
      if (error instanceof AppError && error.code === 'signup_closed') res.locals.notAFailedAttempt = true;
      throw error;
    }
  };

  const existing = await userByEmail(email);
  if (existing) {
    if (existing.isVerified) {
      await write((tx) => tx.usernameHold.createMany({ data: [{ username }], skipDuplicates: true }));
      mailTokenLater(existing, 'password_reset', alreadyRegisteredMail);
    } else {
      // The account takes this sign-up's password and username: whoever confirms it is the one who knows the password,
      // and keeps the name they chose, not one someone else registered the address with. The old name stays held.
      try {
        await write(async (tx) => {
          // As it is now, under the lock: confirmed in the meantime, it is no longer this sign-up's to change.
          const current = await tx.user.findUnique({ where: { id: existing.id } });
          if (!current || current.isVerified) {
            await tx.usernameHold.createMany({ data: [{ username }], skipDuplicates: true });
            return;
          }
          // A sign-up of its own, from now: the account's seat runs again for 24 hours, and the name it leaves keeps the
          // seat of the sign-up before, to that one's end. So this one takes exactly one seat, as with a new address.
          await tx.usernameHold.createMany({ data: [{ username: current.username, createdAt: current.createdAt }], skipDuplicates: true });
          await tx.usernameHold.deleteMany({ where: { username } });
          await tx.user.update({ where: { id: current.id }, data: { password: hashedPassword, username, createdAt: new Date() } });
        });
      } catch (error) {
        // Another sign-up took the username in between.
        if (isUniqueClash(error)) throw new AppError(400, USERNAME_TAKEN, 'username_taken');
        throw error;
      }
      mailTokenLater(existing, 'email_verification', verificationMail);
    }
    res.status(200).json(MAIL_SENT_ANSWER);
    return;
  }

  let created: { id: string; email: string };
  try {
    created = await write((tx) => tx.user.create({
      data: { email, username, password: hashedPassword, isActive: !requireAdminApproval(), isVerified: false },
      select: { id: true, email: true },
    }));
  } catch (error) {
    // Two registrations at once met a unique index: a username is said, an email never (the address's owner was
    // mailed by the other one).
    if (isUniqueClash(error)) {
      if (await usernameTaken(username)) throw new AppError(400, USERNAME_TAKEN, 'username_taken');
      await write((tx) => tx.usernameHold.createMany({ data: [{ username }], skipDuplicates: true }));
      res.status(200).json(MAIL_SENT_ANSWER);
      return;
    }
    throw error;
  }
  mailTokenLater(created, 'email_verification', verificationMail);
  res.status(200).json(MAIL_SENT_ANSWER);
};

/** Another confirmation link, for an account whose address is not confirmed yet. The same answer for any address. */
export const resendVerification = async (req: Request, res: Response) => {
  const { email } = parseBody(emailOnlySchema, req.body);
  if (!mailAvailable()) throw mailUnavailable();
  const user = await userByEmail(email);
  if (user && !user.isVerified) mailTokenLater(user, 'email_verification', verificationMail);
  res.status(200).json(MAIL_SENT_ANSWER);
};

/** A link to choose a new password, for an account with that address. The same answer for any address. */
export const forgotPassword = async (req: Request, res: Response) => {
  const { email } = parseBody(emailOnlySchema, req.body);
  if (!mailAvailable()) throw mailUnavailable();
  const user = await userByEmail(email);
  // Only a confirmed account: an unconfirmed one registers again with a new password (which its link then asks for),
  // and fake sign-ups cannot spend the reset mails' budget.
  if (user?.isVerified) mailTokenLater(user, 'password_reset', resetMail);
  res.status(200).json(MAIL_SENT_ANSWER);
};

const INVALID_LINK = (): AppError =>
  new AppError(400, 'Il link non è valido o è scaduto. Chiedine uno nuovo.', 'invalid_token');

/**
 * The click on the confirmation link, with the account's password: holding the mailbox proves the address, the
 * password proves the account is the one its owner registered (else whoever registered the address first, with a
 * password of their own, would share the account its owner then confirms). A wrong password leaves the link usable.
 * Confirming never activates an account: one waiting for an administrator, or disabled, stays so. An active account
 * is signed in, as at sign-in (a cookie for the web, the tokens for another client).
 */
export const verifyEmail = async (req: Request, res: Response) => {
  const { token, password } = parseBody(verifyEmailSchema, req.body);
  const user = await peekToken(token, 'email_verification');
  if (!user) {
    await spendAPasswordCheck(password);
    throw INVALID_LINK();
  }
  if (!(await verifyPassword(password, user.password))) {
    throw new AppError(400, 'La password non è quella scelta nella registrazione.', 'wrong_password');
  }
  try {
    await withSeatToConfirm(user.createdAt, async (tx) => {
      if (!(await consumeToken(token, 'email_verification', new Date(), tx))) throw INVALID_LINK();
      // Only if the password is still the one checked: a sign-up of the same address in between set another.
      const { count } = await tx.user.updateMany({ where: { id: user.id, password: user.password }, data: { isVerified: true } });
      if (count !== 1) throw INVALID_LINK();
    });
  } catch (error) {
    // No seat is no fault of the link, which stays usable, nor a failed attempt of the address.
    if (error instanceof AppError && error.code === 'seats_full') res.locals.notAFailedAttempt = true;
    throw error;
  }
  const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!updated.isActive) {
    res.json({ verified: true, pending_approval: true });
    return;
  }
  await openSession(req, res, updated, { verified: true, pending_approval: false });
};

/**
 * The new password from the reset link. Every session of the account ends (web sessions, signed tokens through
 * `tokenVersion`), every connected application is revoked and every other open link spent, as when an administrator
 * resets it; no session is opened here: the user signs in with the new password. The link also proves the address;
 * it never activates an account.
 */
export const resetPassword = async (req: Request, res: Response) => {
  const { token, new_password } = parseBody(resetPasswordSchema, req.body);
  const hashedPassword = await hashPassword(new_password);
  const user = await consumeToken(token, 'password_reset');
  if (!user) throw INVALID_LINK();
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { password: hashedPassword, tokenVersion: { increment: 1 }, isVerified: true },
    });
    await revokeUserWebSessions(user.id, undefined, tx);
    await revokeUserGrants(user.id, tx);
    await spendOpenTokens(user.id, tx);
  });
  res.json({ message: 'Password aggiornata. Accedi con la nuova password.' });
};

/**
 * A bcrypt hash of nothing anyone knows, at the cost `hashPassword` uses: a sign-in with an unknown email compares
 * against it, so it takes as long as a wrong password and the time of the answer does not tell which emails exist.
 */
// Computed when the module loads, not on the first unknown email: that first sign-in would otherwise take twice as long.
const decoyHash = hashPassword(randomUUID());
const spendAPasswordCheck = async (password: string): Promise<void> => {
  await verifyPassword(password, await decoyHash);
};

// Login
export const login = async (req: Request, res: Response) => {
  const { email, password } = parseBody(loginSchema, req.body);

  // The address as typed, else in another case: sign-up stores it lower-cased, older accounts as they were written.
  const user = await userByEmail(email);

  if (!user) {
    await spendAPasswordCheck(password);
    throw new AppError(401, 'Invalid credentials');
  }

  // Verify password
  const isPasswordValid = await verifyPassword(password, user.password);

  if (!isPasswordValid) {
    throw new AppError(401, 'Invalid credentials');
  }

  // An address not confirmed answers as a wrong password: whoever registered it a moment ago chose that password,
  // and a refusal of its own would tell them the address had no account before (an account that exists keeps its
  // own password). The web offers «Invia di nuovo il link» under this refusal.
  if (!user.isVerified) {
    throw new AppError(401, 'Invalid credentials');
  }

  if (!user.isActive) {
    throw new AppError(403, 'Il tuo account è in attesa di approvazione. Contatta un amministratore.');
  }

  // Update login stats
  const updatedUser = await prisma.user.update({
    where: { id: user.id },
    data: {
      loginCount: { increment: 1 },
      lastLoginAt: new Date(),
    },
  });

  await openSession(req, res, updatedUser);
};

/**
 * Opens a session for a user who just proved who they are (sign-in, a confirmed address), and answers with the user.
 * The web, once it says so with its header (A.1): a new session in a cookie scripts cannot read, and no tokens. A new
 * row every time, so a session cannot be fixed in advance; the one the browser presented, if any, ends. Without the
 * header, the tokens as before, and no cookie: another site's form gets nothing it could use.
 */
async function openSession(req: Request, res: Response, user: User, extra: Record<string, unknown> = {}): Promise<void> {
  if (req.get(WEB_CLIENT_HEADER) === 'web') {
    const presented = readSessionCookie(req);
    if (presented) await deleteWebSessionBySecret(presented);
    const secret = await createWebSession(user.id, req.get('user-agent'));
    setSessionCookie(res, secret);
    void sweepWebSessionsAtMostDaily();
    res.json({ ...extra, user: toMeResponse(user) });
    return;
  }
  res.json({
    ...extra,
    access_token: generateAccessToken(user.id, user.email, user.tokenVersion),
    refresh_token: generateRefreshToken(user.id, user.email, user.tokenVersion),
    token_type: 'Bearer',
    user: toMeResponse(user),
  });
}

/** Sign-out (A.1): this browser's session ends, whatever state it is in, and its cookie is cleared. Always 204. */
export const logout = async (req: Request, res: Response) => {
  const secret = readSessionCookie(req);
  if (secret) await deleteWebSessionBySecret(secret);
  clearSessionCookie(res);
  res.status(204).end();
};

/** «Esci da tutti i dispositivi» (A.1, D3): every web session of the user ends, this one included. */
export const logoutAll = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }
  await revokeUserWebSessions(req.user.id);
  clearSessionCookie(res);
  res.status(204).end();
};

/** The user's open web sessions, the most recently used first; `current` marks the one this request came with. */
export const listSessions = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }
  const now = new Date();
  const sessions = await prisma.webSession.findMany({
    where: {
      userId: req.user.id,
      expiresAt: { gt: now },
      lastUsedAt: { gt: new Date(now.getTime() - sessionIdleMs()) },
    },
    orderBy: { lastUsedAt: 'desc' },
    select: { id: true, label: true, createdAt: true, lastUsedAt: true },
  });
  res.json(
    sessions.map((session) => ({
      id: session.id,
      label: session.label,
      created_at: session.createdAt,
      last_used_at: session.lastUsedAt,
      current: session.id === req.webSessionId,
    })),
  );
};

/** Ends one of the user's own sessions; another user's id, or an unknown one, is 404. */
export const deleteSession = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }
  const { count } = await prisma.webSession.deleteMany({ where: { id: req.params.id, userId: req.user.id } });
  if (count === 0) {
    throw new AppError(404, 'Sessione non trovata');
  }
  if (req.params.id === req.webSessionId) clearSessionCookie(res);
  res.status(204).end();
};

// Refresh token
export const refresh = async (req: Request, res: Response) => {
  const { refresh_token } = parseBody(refreshSchema, req.body);

  const payload = verifyToken(refresh_token);

  if (!payload || !verifyTokenType(payload, 'refresh')) {
    throw new AppError(401, 'Invalid refresh token');
  }

  // Verify user still exists and is active
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
  });

  if (!user || !user.isActive) {
    throw new AppError(401, 'User not found or inactive');
  }

  // A password reset or change since the token was signed ends it.
  if (!isCurrentVersion(payload, user)) {
    throw new AppError(401, 'Invalid refresh token');
  }

  // Generate new tokens
  const accessToken = generateAccessToken(user.id, user.email, user.tokenVersion);
  const refreshToken = generateRefreshToken(user.id, user.email, user.tokenVersion);

  res.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
  });
};

// Get current user
export const getCurrentUser = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  res.json(toMeResponse(req.user));
};

// Turn the development mode on or off for the signed-in user
export const setDevMode = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const { enabled } = setDevModeSchema.parse(req.body);

  // The permission is checked in the write itself: `req.user` was read before this point, and an
  // administrator may revoke the permission in between, which must not leave the mode on.
  const { count } = await prisma.user.updateMany({
    where: { id: req.user.id, ...(enabled && { devModeAllowed: true }) },
    data: { devMode: enabled },
  });

  if (count === 0) {
    throw new AppError(403, 'Modalità sviluppo non abilitata per questo account');
  }

  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });

  res.json(toMeResponse(user));
};

// Change password
export const changePassword = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const { current_password, new_password } = parseBody(changePasswordSchema, req.body);

  // Verify current password
  const isPasswordValid = await verifyPassword(current_password, req.user.password);

  if (!isPasswordValid) {
    throw new AppError(400, 'Current password is incorrect');
  }

  // Hash new password
  const hashedPassword = await hashPassword(new_password);

  // Update password, and end every other web session of the user (A.1, D3): whoever held one with the old password
  // is out. The session in use stays. The connected applications are not touched: their page lists them.
  const userId = req.user.id;
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      // Signed tokens (Bearer) have no row to delete: the new version ends them, the one in use too.
      data: { password: hashedPassword, tokenVersion: { increment: 1 } },
    });
    await revokeUserWebSessions(userId, req.webSessionId, tx);
    await spendOpenTokens(userId, tx);
  });

  res.json({ message: 'Password changed successfully' });
};

/** A row taken from someone else (a suggestion, a Forum download) says so, never whose it was. */
const withoutOriginalAuthor = <T extends { originalAuthorId: string | null }>({ originalAuthorId, ...row }: T) =>
  ({ ...row, fromAnotherUser: originalAuthorId !== null });

/** A key of an archived environment's content, folded: `Author_Id`, `author-id` and `authorId` are one key. */
const foldKey = (key: string) => key.toLowerCase().replace(/[_-]/g, '');
// The web's attribution of a row taken from someone else (`originalAuthor`, `originalAuthorId`,
// `originalAuthorDisplayName`, any key that starts so): it becomes `fromAnotherUser`.
const isAttributionKey = (folded: string) => folded.startsWith('originalauthor');
// A person's identity, in a file the user imported by hand (someone else's, possibly): it stays
// only when it is the user's own id, username or email. `user`, `owner`, `suggester` and
// `reporter` are the web's person objects ({ id, username }): an object never is, so it goes whole.
// A display or full name cannot be told from the user's own, so it always goes.
const IDENTITY_KEYS = new Set([
  'author', 'authorid', 'authorname', 'authorusername', 'authoremail', 'username', 'userid', 'useremail', 'email',
  'user', 'owner', 'ownerid', 'suggester', 'suggesterid', 'reporter', 'reporterid',
  'displayname', 'fullname', 'autoreid', 'utenteid',
]);
// Keys that only a person has: beside an id, they make the object a person (`personKind`).
const PERSON_KEYS = new Set(['username', 'email', 'displayname', 'fullname', 'firstname', 'lastname']);
// A name is also a dossier's or an environment's: it makes a person only beside a user's id.
const NAME_KEYS = new Set([...PERSON_KEYS, 'name']);
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// What separates the words of a text: any character an email cannot hold (`«bob@x.it»`,
// `mailto:bob@x.it?subject=…`), so an email is a word with an `@` in it. Split, never a pattern
// that would scan a long text again from every position.
const WORD_BREAK = /[^a-z0-9._%+\-@]+/i;
// What stands, in a text the user wrote, for another user's id or email.
const OTHER_USER = '[altro utente]';

/** `others`: the ids and emails, lowercased, of the other users the content names (`othersIn`). */
type OwnIdentity = { id: string; username: string; email: string; others: ReadonlySet<string> };

const isOwnId = (value: unknown, own: OwnIdentity) => typeof value === 'string' && value.toLowerCase() === own.id.toLowerCase();

const isOwnIdentity = (value: unknown, own: OwnIdentity) =>
  typeof value === 'string' && (isOwnId(value, own) || value === own.username || value.toLowerCase() === own.email.toLowerCase());

/** A user's id: the user's own or another's. */
const isUserId = (value: unknown, own: OwnIdentity) =>
  typeof value === 'string' && (isOwnId(value, own) || own.others.has(value.toLowerCase()));

/** The ids and emails a text could hold, lowercased: the candidates for a user's. */
function identifiersIn(text: string): string[] {
  const found = (text.match(UUID_PATTERN) ?? []).map((id) => id.toLowerCase());
  if (!text.includes('@')) return found;
  for (const word of text.split(WORD_BREAK)) {
    // A sentence's full stop is not the email's.
    let last = word.length;
    while (last > 0 && word[last - 1] === '.') last -= 1;
    const email = word.slice(0, last);
    const at = email.indexOf('@');
    if (at > 0 && at < email.length - 1) found.push(email.toLowerCase());
  }
  return found;
}

/** A string that holds another user's id or email, alone or inside a longer text. */
const holdsOtherUser = (value: unknown, own: OwnIdentity) =>
  typeof value === 'string' && identifiersIn(value).some((found) => own.others.has(found));

/** A string that is another user's id or email, and nothing else. */
const isOtherUserIdentifier = (value: unknown, own: OwnIdentity) =>
  typeof value === 'string' && own.others.has(value.trim().toLowerCase());

/** A text the user wrote, with another user's id or email in it: that id or email is covered, the text stays. */
function withOtherUsersCovered(text: string, own: OwnIdentity): string {
  let out = text;
  for (const found of new Set(identifiersIn(text))) {
    if (!own.others.has(found)) continue;
    out = out.replace(new RegExp(found.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), OTHER_USER);
  }
  return out;
}

/** `id`, `uid`, `_id`, `userId`, `autore_id`, `AUTHOR-ID`: a key that names an id (not `paid`, not `valid`). */
const isIdKey = (key: string) => /^_?u?id$/i.test(key) || /[_-]id$/i.test(key) || /[a-z0-9]I[dD]$/.test(key);

/**
 * What an object of the content is, as a person:
 * - `user`: a user's record, someone else's: its own `id` is another user's, beside a name,
 *   username or email. It goes whole: whatever else it holds is that person's.
 * - `person`: someone's identity on a row: an id beside a key only a person has (`PERSON_KEYS`),
 *   say `{ author_id, username }` or `{ id, displayName, text }`, or, in an object with no `id`
 *   of its own, another user's id beside a name (`{ authorId, name }`). Its ids and names go, whatever
 *   the keys are called, so no id is left behind under a key the lists do not know.
 * - `own`: either of the two, but the user's: their username or email, or else only their id,
 *   and no other user's id or email (a display name cannot be checked). Its names stay.
 */
function personKind(entries: [string, unknown][], own: OwnIdentity): 'none' | 'own' | 'user' | 'person' {
  const folded = entries.map(([key, inner]) => [foldKey(key), inner] as const);
  // An id by its key, or by its value: a user's id under `userid` or `AUTHORID` is one too.
  const ids = entries
    .filter(([key, inner]) => typeof inner === 'string' && inner !== '' && (isIdKey(key) || isUserId(inner, own)))
    .map(([, inner]) => inner as string);
  if (ids.length === 0) return 'none';
  const record = folded.find(([key]) => key === 'id' || key === 'uid');
  const named = folded.some(([key]) => NAME_KEYS.has(key));
  const isUserRecord = named && record !== undefined && isUserId(record[1], own);
  // A dossier's own id is not a user's: its `userId` beside its name does not make it a person,
  // nor does the user's own id beside a name (`{ name, userId, folderId }`, the user's folder).
  const isPerson = folded.some(([key]) => PERSON_KEYS.has(key)) || (named && !record && ids.some((inner) => own.others.has(inner.toLowerCase())));
  if (!isUserRecord && !isPerson) return 'none';
  const checkable = folded.filter(([key]) => key === 'username' || key === 'email');
  const mine = folded.every(([, inner]) => !holdsOtherUser(inner, own))
    && checkable.every(([, inner]) => isOwnIdentity(inner, own))
    && (checkable.length > 0 || ids.every((inner) => isOwnId(inner, own)));
  if (mine) return 'own';
  return isUserRecord ? 'user' : 'person';
}

const isOtherUserRecord = (value: unknown, own: OwnIdentity) =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && personKind(Object.entries(value), own) === 'user';

/**
 * An archived environment's content is the JSON the web posted or a file the user imported by
 * hand, whose rows could carry the web's `originalAuthor` ({ id, username }) or an
 * `originalAuthorId`, which become `fromAnotherUser`, and anyone's `authorId`, `username`,
 * `user_id`, `email` and the like (`IDENTITY_KEYS`, case and `_`/`-` folded), which go unless they
 * are the user's own. Someone else's person object loses its ids and names, or goes whole when it
 * is a user's record (`personKind`). Another user's id or email goes, under any key; inside a
 * longer text it is covered (`OTHER_USER`) and the text stays. At any depth; nothing else changes.
 * `marked` false: the attribution goes without a `fromAnotherUser` in its place (a search's
 * parameters, which the row's own `fromAnotherUser` already speaks for).
 */
function withoutAuthors(value: unknown, own: OwnIdentity, marked = true): unknown {
  if (typeof value === 'string') return withOtherUsersCovered(value, own);
  if (Array.isArray(value)) {
    return value
      .filter((inner) => !isOtherUserIdentifier(inner, own) && !isOtherUserRecord(inner, own))
      .map((inner) => withoutAuthors(inner, own, marked));
  }
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value);
  const kind = personKind(entries, own);
  const out: Record<string, unknown> = {};
  let fromAnotherUser = false;
  for (const [key, inner] of entries) {
    const folded = foldKey(key);
    if (isAttributionKey(folded)) {
      fromAnotherUser ||= inner !== null && inner !== undefined;
      continue;
    }
    // The user's own record keeps its names (a display name cannot be checked); anything else is read as ever.
    if (IDENTITY_KEYS.has(folded) && !isOwnIdentity(inner, own) && !(kind === 'own' && NAME_KEYS.has(folded))) continue;
    // Someone else's record or identity: its ids and names go (a record at the top, which no
    // parent removes, keeps only what is not about the person).
    if ((kind === 'person' || kind === 'user') && (isIdKey(key) || NAME_KEYS.has(folded))) continue;
    if (holdsOtherUser(key, own) || isOtherUserIdentifier(inner, own) || isOtherUserRecord(inner, own)) continue;
    // Defined, not assigned: a `__proto__` key in the blob stays a key of the row.
    Object.defineProperty(out, key, { value: withoutAuthors(inner, own, marked), enumerable: true, writable: true, configurable: true });
  }
  if (fromAnotherUser && marked) out.fromAnotherUser = true;
  return out;
}

/** Every id and email the content holds, in its values and its keys, lowercased. */
function collectIdentifiers(value: unknown, into: Set<string>) {
  if (typeof value === 'string') {
    for (const found of identifiersIn(value)) into.add(found);
  } else if (Array.isArray(value)) {
    for (const inner of value) collectIdentifiers(inner, into);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      collectIdentifiers(key, into);
      collectIdentifiers(inner, into);
    }
  }
}

/**
 * The ids and emails, among those the content holds, of another user of this instance. A user who
 * deleted their account is no longer found: their id stays where no other rule takes it.
 */
async function othersIn(contents: unknown[], own: { id: string; email: string }): Promise<Set<string>> {
  const candidates = new Set<string>();
  for (const content of contents) collectIdentifiers(content, candidates);
  candidates.delete(own.id.toLowerCase());
  candidates.delete(own.email.toLowerCase());
  const all = [...candidates];
  const ids = all.filter((found) => !found.includes('@'));
  const emails = all.filter((found) => found.includes('@'));
  const others = new Set<string>();
  // Below Postgres' bind-parameter limit, whatever the size of the content.
  for (let i = 0; i < ids.length; i += 5000) {
    const users = await prisma.user.findMany({ where: { id: { in: ids.slice(i, i + 5000) } }, select: { id: true } });
    for (const { id } of users) others.add(id.toLowerCase());
  }
  for (let i = 0; i < emails.length; i += 5000) {
    const users = await prisma.$queryRaw<{ email: string }[]>`
      SELECT lower(email) AS email FROM users WHERE lower(email) = ANY(${emails.slice(i, i + 5000)}::text[])`;
    for (const { email } of users) others.add(email);
  }
  return others;
}

/**
 * Export the user's portable data set. Passwords, tokens and operational
 * secrets are deliberately excluded; the payload is versioned so a future
 * importer can migrate it without guessing its shape.
 *
 * Only what the user wrote or what is about them: no other person's id, name
 * or text. Under the user's discussions, the replies of others travel as a
 * count; a row the user took from someone else says so, not from whom.
 *
 * What «Esporta i miei dati» gives, for the account named: the route below, and «Esporta tutto» in the desktop app
 * (`src/work/archive/export.ts`, as `dati-personali.json`).
 */
export async function accountExportData(account: { id: string; username: string; email: string }) {
  const userId = account.id;
  const [user, folders, bookmarks, annotations, highlights, dossiers, history, environments, quickNorms, customAliases, threads, comments, lingoCards, lingoValidazioni, lingoAccettazioni, lingoRipassi, lingoPreferenze, lingoGiornate, lingoCreditiXp, merltConsenso, merltConsensoStorico, tasks, lingoCorsi, threadVotes, commentVotes, threadReports, commentReports, forumNotifications, atti, lingoLezioni, forumProfile, forumProfileReports, forumSubjectRoles, forumValidations, forumAppeals] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, username: true, createdAt: true, updatedAt: true } }),
    prisma.folder.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.bookmark.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.annotation.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.highlight.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.dossier.findMany({ where: { userId }, include: { items: true, snapshots: true }, orderBy: { createdAt: 'asc' } }),
    prisma.searchHistory.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.environment.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.quickNorm.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.customAlias.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    // The user's own replies are in `comments`; the others' are counted, never read. A reply whose
    // author deleted their account (user_id null) is someone else's too.
    prisma.articleThread.findMany({
      where: { userId },
      include: { _count: { select: { comments: { where: { OR: [{ userId: { not: userId } }, { userId: null }] } } } } },
      orderBy: { createdAt: 'asc' },
    }),
    // Whether a reply was accepted lives on the glossa, someone else's: it travels as a mark, not as that row.
    prisma.articleComment.findMany({ where: { userId }, include: { acceptedIn: { select: { id: true } } }, orderBy: { createdAt: 'asc' } }),
    // A course's card carries its module and the codes of its competences (Percorsi, A1).
    prisma.lingoCard.findMany({
      where: { autoreId: userId },
      include: { ancore: true, sentenze: { select: { decisionKey: true, etichetta: true, createdAt: true } }, competenze: { select: { competenza: { select: { codice: true } } } } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.lingoValidazioneCard.findMany({
      where: { utenteId: userId },
      select: { cardId: true, giudizio: true, motivazione: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.lingoAccettazioneTesto.findMany({
      where: { utenteId: userId },
      select: { acceptedAt: true, testo: { select: { chiave: true, versione: true } } },
      orderBy: { acceptedAt: 'asc' },
    }),
    prisma.lingoRevisioneSRS.findMany({
      where: { utenteId: userId },
      select: { cardId: true, dataRevisione: true, rating: true, scheduledDays: true, stability: true, difficulty: true, durataMs: true, esatta: true },
      orderBy: [{ dataRevisione: 'asc' }, { id: 'asc' }],
    }),
    prisma.lingoPreferenzeStudio.findUnique({ where: { utenteId: userId }, select: { nuoveAlGiorno: true, ripassiAlGiorno: true, materieComunita: true } }),
    prisma.lingoGiornataStudio.findMany({
      where: { utenteId: userId },
      select: { giorno: true, ripassi: true, ripassiDovuti: true, nuove: true, sbagliate: true, codaFinita: true, valido: true, voti: true },
      orderBy: { giorno: 'asc' },
    }),
    // Gymnasium's XP ledger (spec 2026-10-20-gymnasium-xp-levels §8): what was credited, when and why. Not the
    // event's id (a review log row, a card, a vote): the export already carries those rows themselves.
    prisma.lingoCreditoXp.findMany({
      where: { utenteId: userId },
      select: { missione: true, periodo: true, giorno: true, punti: true, fonte: true, materia: true },
      orderBy: [{ giorno: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
    // The MERL-T consent and its history, with the notice version each choice was made under.
    // What MERL-T itself collected is downloaded from Impostazioni › Dati MERL-T (`GET /api/merlt/data/export`).
    prisma.merltUserPreference.findUnique({
      where: { userId },
      select: { consentLevel: true, createdAt: true, updatedAt: true, informativa: { select: { versione: true } } },
    }),
    prisma.merltConsentAudit.findMany({
      where: { userId },
      select: { previousLevel: true, nextLevel: true, source: true, reason: true, createdAt: true, informativa: { select: { versione: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    // The planner's tasks the user owns, in the trash too. Not the assignee: from wave 4 it may be another person.
    prisma.task.findMany({
      where: { userId },
      select: {
        id: true, dossierId: true, dossierItemId: true, parentId: true, position: true, title: true, description: true,
        priority: true, labels: true, plannedDate: true, plannedTime: true, dueDate: true, dueTime: true, recurrence: true,
        recurrenceFrom: true, recurrenceDay: true, durationMinutes: true, origin: true, completedAt: true, deletedAt: true, createdAt: true, updatedAt: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    // Gymnasium's courses the user wrote, whole but for the keys of an exam not yet handed in, with the user's own
    // enrolment (spec 2026-10-23 §10.9): never another learner's.
    exportUserCourses(userId),
    // The Community (spec 2026-10-20-forum-community-glosse-design §7.4): what the user voted, reported and
    // was told. A report's copy of the reported text and its closing (who, why) are the moderators' record.
    prisma.articleThreadVote.findMany({ where: { userId }, select: { threadId: true, value: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
    prisma.articleCommentVote.findMany({ where: { userId }, select: { commentId: true, value: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
    prisma.articleThreadReport.findMany({
      where: { userId },
      select: { threadId: true, reason: true, details: true, status: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.articleCommentReport.findMany({
      where: { userId },
      select: { commentId: true, threadId: true, reason: true, details: true, status: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.forumNotification.findMany({
      where: { userId },
      select: { kind: true, threadId: true, commentId: true, createdAt: true, readAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    // The acts the user drafts (Atti), whole with their text: the user's own writing. Not the MCP provenance's client id.
    prisma.atto.findMany({
      where: { userId },
      select: { id: true, dossierId: true, titolo: true, tipo: true, testo: true, stato: true, createdAt: true, updatedAt: true, createdByClientName: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    // Learn's short lessons (LC63): when, the subject, the kinds and the person's outcomes. Not the exercises' words,
    // which are cards' texts, often other people's.
    prisma.lingoLezione.findMany({
      where: { utenteId: userId },
      select: { id: true, giorno: true, materia: true, esercizi: true, esiti: true, finitaIl: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    // The Forum's profile (spec 2026-11-14 §B), and the reports «non è chi dice di essere» the user made:
    // never who closed them, why, or what the owners decided about someone else.
    prisma.forumProfile.findUnique({
      where: { userId },
      select: { id: true, identity: true, realName: true, pseudonym: true, qualification: true, materie: true,
        nameWithdrawnAt: true, nameWithdrawnReason: true, createdAt: true, updatedAt: true },
    }),
    prisma.forumProfileReport.findMany({
      where: { userId }, select: { profileId: true, details: true, status: true, createdAt: true }, orderBy: { createdAt: 'asc' },
    }),
    // The communities (spec 2026-11-14 §C): the person's roles, the validations they gave, their appeals;
    // never who appointed them or who decided an appeal.
    prisma.forumSubjectRole.findMany({ where: { userId }, select: { materia: true, role: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
    prisma.forumValidation.findMany({
      where: { validatorId: userId }, select: { threadId: true, commentId: true, materia: true, createdAt: true }, orderBy: { createdAt: 'asc' },
    }),
    prisma.forumAppeal.findMany({
      where: { userId },
      select: { targetKind: true, targetId: true, text: true, status: true, createdAt: true, decidedAt: true, decisionNote: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  // The community's cards (T209): the person's votes, reports and additions to their review. A report carries what
  // the person wrote and its outcome, never the moderator's id or the copy of someone else's card.
  const [lingoVotiComunita, lingoSegnalazioniCard, lingoSchedeAggiunte] = await Promise.all([
    prisma.lingoVotoComunita.findMany({ where: { utenteId: userId }, select: { cardId: true, valore: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { cardId: 'asc' }] }),
    prisma.lingoSegnalazioneCard.findMany({
      where: { utenteId: userId },
      select: { cardId: true, motivo: true, dettagli: true, stato: true, createdAt: true, risoltaIl: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.lingoSchedaAggiunta.findMany({ where: { utenteId: userId }, select: { cardId: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { cardId: 'asc' }] }),
  ]);
  // A quick norm's or an alias's search, taken from a proposal, is the proposer's JSON too.
  const others = await othersIn([
    ...dossiers.flatMap((dossier) => [...dossier.items.map((item) => item.content), ...dossier.snapshots.map((snapshot) => snapshot.content)]),
    ...environments.map((env) => env.content),
    ...quickNorms.map((norm) => norm.searchParams),
    ...customAliases.map((alias) => alias.searchParams),
  ], account);
  const own: OwnIdentity = { id: userId, username: account.username, email: account.email, others };

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    user,
    data: {
      folders, bookmarks,
      annotations: annotations.map(withoutOriginalAuthor),
      highlights: highlights.map(withoutOriginalAuthor),
      // An entry's content comes from the client as it is (a dossier imported from a link keeps a
      // note entry whole), and a snapshot copies it: both are read as an archived environment's.
      dossiers: dossiers.map(({ items, snapshots, ...dossier }) => withoutOriginalAuthor({
        ...dossier,
        items: items.map((item) => ({ ...item, content: withoutAuthors(item.content, own) })),
        snapshots: snapshots.map((snapshot) => ({ ...snapshot, content: withoutAuthors(snapshot.content, own) })),
      })),
      history,
      // An environment downloaded from the Forum was saved with its publisher's username as `author`,
      // indistinguishable from a name typed by the user: only the user's own username travels.
      environments: environments.map((env) => ({
        ...env,
        author: env.author !== null && env.author === user?.username ? env.author : null,
        content: withoutAuthors(env.content, own),
      })),
      // A search stays a search: no `fromAnotherUser` inside it. The texts taken with it (a label,
      // an alias's expansion and description) travel as they are, like a taken note's text.
      quickNorms: quickNorms.map((norm) => withoutOriginalAuthor({ ...norm, searchParams: withoutAuthors(norm.searchParams, own, false) })),
      customAliases: customAliases.map((alias) => withoutOriginalAuthor({ ...alias, searchParams: withoutAuthors(alias.searchParams, own, false) })),
      // The release and lock times are the author's; the admin's and the moderator's ids are other people's identifiers.
      threads: threads.map(({ passageReleasedById: _releasedBy, lockedById: _lockedBy, _count, ...thread }) => ({ ...thread, repliesFromOthers: _count.comments })),
      comments: comments.map(({ acceptedIn, ...comment }) => ({ ...comment, accepted: acceptedIn.length > 0 })),
      threadVotes, commentVotes, threadReports, commentReports, forumNotifications, forumProfile, forumProfileReports,
      forumSubjectRoles, forumValidations, forumAppeals,
      lingoCards: lingoCards.map(({ competenze, ...card }) => ({ ...card, competenze: competenze.map((c) => c.competenza.codice) })),
      lingoValidazioni,
      lingoVotiComunita, lingoSegnalazioniCard, lingoSchedeAggiunte,
      lingoAccettazioni: lingoAccettazioni.map(({ testo, acceptedAt }) => ({ chiave: testo.chiave, versione: testo.versione, acceptedAt })),
      // The review log (the scheduling state is derived from it and not exported), the daily goals, and the
      // stored study days ('YYYY-MM-DD', Rome days: a DATE travels as UTC midnight).
      lingoRipassi, lingoPreferenze,
      lingoGiornate: lingoGiornate.map(({ giorno, ...day }) => ({ giorno: dateToDay(giorno), ...day })),
      lingoCreditiXp: lingoCreditiXp.map(({ giorno, ...credit }) => ({ ...credit, giorno: dateToDay(giorno) })),
      merltConsenso, merltConsensoStorico,
      lingoCorsi,
      lingoLezioni: lingoLezioni.map(({ giorno, esercizi, ...lesson }) => ({
        ...lesson, giorno: dateToDay(giorno), tipi: (esercizi as { tipo: string }[]).map((e) => e.tipo),
      })),
      atti,
      // Rome civil days as 'YYYY-MM-DD' and times as 'HH:MM' (a DATE or a TIME travels as a UTC instant).
      tasks: tasks.map(({ plannedDate, plannedTime, dueDate, dueTime, ...task }) => ({
        ...task,
        plannedDate: plannedDate && dateToDay(plannedDate),
        plannedTime: plannedTime && plannedTime.toISOString().slice(11, 16),
        dueDate: dueDate && dateToDay(dueDate),
        dueTime: dueTime && dueTime.toISOString().slice(11, 16),
      })),
    },
  };
}

export const exportAccountData = async (req: Request, res: Response) => {
  res.json(await accountExportData(req.user!));
};

/**
 * «Togli i miei contributi» (G-502, G-558): everything the person wrote for others, removed at once, each kind by the
 * rule it already has (`account/removeAllContributions.ts`); the answer says what was done, kind by kind. It cannot be
 * undone, so it asks for the password, as deleting the account does. The user's own session only.
 */
export const removeOwnContributions = async (req: Request, res: Response) => {
  const { password } = removeContributionsSchema.parse(req.body);
  const user = req.user!;
  if (!(await verifyPassword(password, user.password))) {
    throw new AppError(400, 'La password non è corretta');
  }
  res.json(await removeAllOwnContributions(user.id));
};

/**
 * Permanently delete the authenticated account after explicit confirmation.
 * Prisma relations are configured with cascading ownership deletes, with two
 * exceptions: the study cards the community has taken up, and the Community's
 * glosse, replies and comments, stay without their author (see `deleteUserAccount`).
 */
export const deleteAccount = async (req: Request, res: Response) => {
  const { password, confirmation } = parseBody(deleteAccountSchema, req.body);
  if (confirmation !== 'ELIMINA ACCOUNT') {
    throw new AppError(400, 'Conferma non valida');
  }
  const user = req.user!;
  if (!(await verifyPassword(password, user.password))) {
    throw new AppError(400, 'La password non è corretta');
  }

  await deleteUserAccount(user.id);
  // Its sessions went with the account (cascade); the browser's cookie goes too.
  clearSessionCookie(res);
  res.status(204).send();
};
