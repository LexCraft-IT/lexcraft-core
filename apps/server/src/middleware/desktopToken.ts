import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { config } from '../config';
import { prisma } from '../lib/prisma';
import { createLimiter, getClientIp, sendTooManyRequests } from './rateLimiter';
import { COMMUNITY_READ_SCOPE, oauthConfig } from '../oauth/config';
import { canonicalResource } from '../oauth/authorize';
import { findActiveAccessToken } from '../oauth/tokens';

/** How often a desktop connection's «last used» is written: enough to show it, without a write per request. */
export const LAST_USED_EVERY_MS = 5 * 60 * 1000;

const EXPIRED = { detail: 'Accesso a LexCraft online scaduto: accedi di nuovo dall’app.', code: 'invalid_token' };

/**
 * The desktop app's token (G-659), read for one scope: a live token of the sources' resource that holds `scope`, its
 * grant live and its user active, sets the user and `req.authClient = 'desktop'`. Anything else that looks like such
 * a token (not a JWT) is refused here with 401, so it never reaches `authenticate`. Mounted only where the token may
 * act: GET /api/auth/verify for `sources:read` (middleware/scrapeGate.ts) and the three glosse readings for
 * `community:read` (`desktopCommunityRead`). Data minimisation (Guglielmo, G-659): of a desktop connection the server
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
      if (!found || found.token.resource !== resource || !found.token.scopes.includes(scope)) {
        res.status(401).json(EXPIRED);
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
          console.error('[desktopToken] could not note a desktop connection\'s last use:', err);
        });
      }
      req.user = user;
      req.authClient = 'desktop';
      next();
    } catch (err) {
      // The token could not be read (the database did not answer): our fault, not an ended session, as `authenticate` says.
      console.error('[desktopToken] could not read a desktop token:', err);
      res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
    }
  };
}

/**
 * The three glosse readings the desktop app's token may make with `community:read` (G-659, glosse (b)): an article's
 * discussions, its passages' discussions, and one discussion. GET only; never a write, never the community's feed.
 */
export const DESKTOP_COMMUNITY_READ = ['/api/article-discussions', '/api/article-discussions/passages', '/api/article-discussions/:threadId'];

/**
 * `desktopToken` for `community:read`, on `DESKTOP_COMMUNITY_READ` (mounted with `app.get`, so GET and HEAD only).
 * A cap per address comes first, as at the scrape gate: each opaque Bearer costs a lookup, and these routes sit before
 * the general limiter, so a flood of made-up tokens must stop here (OWASP API4).
 */
export function desktopCommunityRead(sourcesResource: string = oauthConfig.sourcesResource, ipPoints = config.scrape.ipPoints): RequestHandler {
  const read = desktopToken(COMMUNITY_READ_SCOPE, sourcesResource);
  const perAddress = createLimiter('rl:desktop-community-ip', ipPoints, config.scrape.windowSeconds);
  return async (req, res, next) => {
    // `:threadId` would also match the feed, in any case (Express routes without regard to case): that is no glossa of
    // an article, and stays the web's.
    if (String(req.params.threadId ?? '').toLowerCase() === 'feed') return next();
    const header = req.headers.authorization;
    // Only an opaque Bearer is ours to read (a JWT, a cookie or nothing goes on as before, to the general limiter).
    if (!header?.startsWith('Bearer ') || header.slice(7).split('.').length === 3) return next();
    try {
      await perAddress.consume(getClientIp(req));
    } catch (err) {
      if (err instanceof RateLimiterRes) return sendTooManyRequests(res, err);
      console.error('[desktopToken] address limiter error (fail-open):', err);
    }
    return read(req, res, next);
  };
}
