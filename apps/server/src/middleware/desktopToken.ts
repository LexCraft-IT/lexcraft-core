import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { config } from '../config';
import { prisma } from '../lib/prisma';
import { createLimiter, getClientIp, sendTooManyRequests } from './rateLimiter';
import { COMMUNITY_READ_SCOPE, COMMUNITY_WRITE_SCOPE, SOURCES_SCOPE, oauthConfig } from '../oauth/config';
import { canonicalResource } from '../oauth/authorize';
import { findActiveAccessToken } from '../oauth/tokens';
import { errorForLog } from '../utils/errorForLog';

/** How often a desktop connection's «last used» is written: enough to show it, without a write per request. */
export const LAST_USED_EVERY_MS = 5 * 60 * 1000;

const EXPIRED = { detail: 'Accesso a LexCraft online scaduto: accedi di nuovo dall’app.', code: 'invalid_token' };

/** The answer to a write without the permission to publish, or with one withdrawn: the app then asks the lawyer for it. */
const WRITE_REQUIRED = { detail: 'Per pubblicare da questo computer serve il tuo permesso.', code: 'community_write_required' };

/**
 * The desktop app's token (G-659), read for one scope: a live token of the sources' resource that holds `scope`, its
 * grant live and its user active, sets the user and `req.authClient = 'desktop'`. Anything else that looks like such
 * a token (not a JWT) is refused here with 401, so it never reaches `authenticate`. Mounted only where the token may
 * act: GET /api/auth/verify for `sources:read` (middleware/scrapeGate.ts) and the community's readings for
 * `community:read` (`desktopCommunityRead`), its five writes for `community:write` (`desktopCommunityWrite`, which is read
 * live on the grant too, and refused with 403 `community_write_required`: the session is good, the permission is
 * missing). Data minimisation (Guglielmo, G-659): of a desktop connection the server
 * keeps that it is connected and when it was last used, never what it read or searched.
 */
export function desktopToken(scope: string, sourcesResource: string = oauthConfig.sourcesResource): RequestHandler {
  const resource = canonicalResource(sourcesResource);
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return next();
    const token = header.slice(7);
    // A JWT is `authenticate`'s; the authorization server's tokens are opaque.
    if (token.split('.').length === 3) return next();
    try {
      const found = await findActiveAccessToken(token);
      const publishing = scope === COMMUNITY_WRITE_SCOPE;
      if (!found || found.token.resource !== resource || !(publishing || found.token.scopes.includes(scope))) {
        res.status(401).json(EXPIRED);
        return;
      }
      if (publishing && !(found.token.scopes.includes(scope) && found.grant.scopes.includes(scope))) {
        res.status(403).json(WRITE_REQUIRED);
        return;
      }
      const user = await prisma.user.findUnique({ where: { id: found.grant.userId } });
      if (!user || !user.isActive) {
        res.status(401).json(EXPIRED);
        return;
      }
      const last = found.grant.lastUsedAt?.getTime() ?? 0;
      if (Date.now() - last >= LAST_USED_EVERY_MS) {
        // Only a mark for «App collegate»: a write that fails does not refuse the request.
        await prisma.oAuthGrant.update({ where: { id: found.grant.id }, data: { lastUsedAt: new Date() } }).catch((err: unknown) => {
          console.error('[desktopToken] could not note a desktop connection\'s last use:', errorForLog(err));
        });
      }
      req.user = user;
      req.authClient = 'desktop';
      next();
    } catch (err) {
      // The token could not be read (the database did not answer): our fault, not an ended session, as `authenticate` says.
      console.error('[desktopToken] could not read a desktop token:', errorForLog(err));
      res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
    }
  };
}

/**
 * The community readings the desktop app's token may make with `community:read`: an article's discussions, its
 * passages' discussions and one discussion (G-659, glosse (b)), and the Forum's Community feed (G-677, Guglielmo:
 * «b»). GET only; never a write.
 */
export const DESKTOP_COMMUNITY_READ = [
  '/api/article-discussions',
  '/api/article-discussions/passages',
  '/api/article-discussions/feed',
  '/api/article-discussions/:threadId',
];

/**
 * `desktopToken` for `community:read`, on `DESKTOP_COMMUNITY_READ` (mounted with `app.get`, so GET and HEAD only).
 * A cap per address comes first, as at the scrape gate: each opaque Bearer costs a lookup, and these routes sit before
 * the general limiter, so a flood of made-up tokens must stop here (OWASP API4).
 */
export function desktopCommunityRead(sourcesResource: string = oauthConfig.sourcesResource, ipPoints = config.scrape.ipPoints): RequestHandler {
  return cappedPerAddress('rl:desktop-community-ip', ipPoints, desktopToken(COMMUNITY_READ_SCOPE, sourcesResource));
}

/**
 * The five writes the desktop app's token may make with `community:write` (G-850, spec
 * 2026-12-22-app-community-writes-design §4): a glossa or a shared passage, a reply, a vote on either, the report of a
 * glossa. POST only. Editing, deleting, accepting, validating and moderating stay the web's. A change here is a
 * security change.
 */
export const DESKTOP_COMMUNITY_WRITE = [
  '/api/article-discussions',
  '/api/article-discussions/:threadId/comments',
  '/api/article-discussions/:threadId/vote',
  '/api/article-discussions/:threadId/report',
  '/api/article-discussion-comments/:commentId/vote',
];

/** `desktopToken` for `community:write`, on `DESKTOP_COMMUNITY_WRITE` (mounted with `app.post`), capped as the readings. */
export function desktopCommunityWrite(sourcesResource: string = oauthConfig.sourcesResource, ipPoints = config.scrape.ipPoints): RequestHandler {
  return cappedPerAddress('rl:desktop-community-write-ip', ipPoints, desktopToken(COMMUNITY_WRITE_SCOPE, sourcesResource));
}

/** Where the desktop app gives back its permission to publish, with its own token. */
export const DESKTOP_WITHDRAW_PATH = '/api/oauth/desktop/withdraw-community';

/**
 * «Togli il permesso» in the app: `community:write` leaves the connection of the token presented, and nothing else does.
 * 204, again and again. Only the desktop app's own token, whatever it may do: it can only take away.
 */
export function desktopWithdrawCommunity(sourcesResource: string = oauthConfig.sourcesResource, ipPoints = config.scrape.ipPoints): RequestHandler[] {
  const withdraw: RequestHandler = async (req, res) => {
    const found = req.authClient === 'desktop' ? await findActiveAccessToken(req.headers.authorization?.slice('Bearer '.length) ?? '') : null;
    if (!found) {
      res.status(401).json(EXPIRED);
      return;
    }
    await prisma.oAuthGrant.update({
      where: { id: found.grant.id },
      data: { scopes: found.grant.scopes.filter((scope) => scope !== COMMUNITY_WRITE_SCOPE) },
    });
    res.status(204).end();
  };
  return [cappedPerAddress('rl:desktop-withdraw-ip', ipPoints, desktopToken(SOURCES_SCOPE, sourcesResource)), withdraw];
}

/** `read`, behind a cap per address on the opaque Bearers it would have to look up. */
function cappedPerAddress(name: string, ipPoints: number, read: RequestHandler): RequestHandler {
  const perAddress = createLimiter(name, ipPoints, config.scrape.windowSeconds);
  return async (req, res, next) => {
    const header = req.headers.authorization;
    // Only an opaque Bearer is ours to read (a JWT, a cookie or nothing goes on as before, to the general limiter).
    if (!header?.startsWith('Bearer ') || header.slice(7).split('.').length === 3) return next();
    try {
      await perAddress.consume(getClientIp(req));
    } catch (err) {
      if (err instanceof RateLimiterRes) return sendTooManyRequests(res, err);
      console.error('[desktopToken] address limiter error (fail-open):', errorForLog(err));
    }
    return read(req, res, next);
  };
}
