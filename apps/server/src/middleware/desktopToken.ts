import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { prisma } from '../lib/prisma';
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

/** `desktopToken` for `community:read`, on `DESKTOP_COMMUNITY_READ` (mounted with `app.get`, so GET and HEAD only). */
export function desktopCommunityRead(sourcesResource: string = oauthConfig.sourcesResource): RequestHandler {
  const read = desktopToken(COMMUNITY_READ_SCOPE, sourcesResource);
  return (req, res, next) => {
    // `:threadId` would also match the feed: that is no glossa of an article, and stays the web's.
    if (req.params.threadId === 'feed') return next();
    return read(req, res, next);
  };
}
