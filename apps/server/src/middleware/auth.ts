import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { isCurrentVersion, verifyToken, verifyTokenType } from '../utils/jwt';
import { channelDelegation } from './channelDelegation';
import { errorForLog } from '../utils/errorForLog';

export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  // An exchanged token was already verified, held to its table of routes and
  // scopes, and its user loaded by `delegatedAuth` (middleware/delegated.ts).
  // Only that middleware sets `req.delegation`; nothing from the request can.
  if (req.delegation && req.user) {
    next();
    return;
  }
  // The web's session, from its cookie, already resolved with its user by `webSession`
  // (middleware/webSession.ts). Only that middleware sets `req.webSessionId`.
  if (req.webSessionId && req.user) {
    next();
    return;
  }
  // The desktop app's token, already read by `desktopToken` for the one scope its route allows (G-659): only that
  // middleware sets `authClient = 'desktop'`, and it is mounted only on those routes.
  if (req.authClient === 'desktop' && req.user) {
    next();
    return;
  }
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      if (req.sessionUnavailable) {
        // The cookie's session could not be read (the database did not answer): not a session that is over.
        res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
        return;
      }
      res.status(401).json({ detail: 'Missing or invalid authorization header' });
      return;
    }

    const token = authHeader.substring(7);
    const payload = verifyToken(token);

    if (!payload) {
      res.status(401).json({ detail: 'Invalid or expired token' });
      return;
    }

    if (!verifyTokenType(payload, 'access')) {
      res.status(401).json({ detail: 'Invalid token type' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
    });

    if (!user || !user.isActive) {
      res.status(401).json({ detail: 'User not found or inactive' });
      return;
    }

    // A password reset or change since the token was signed ends it.
    if (!isCurrentVersion(payload, user)) {
      res.status(401).json({ detail: 'Invalid or expired token' });
      return;
    }

    req.user = user;
    req.authClient = 'token';
    // The desktop app's AI applications on the study routes: the channel's mark, never a header (`channelDelegation`).
    const delegation = channelDelegation(req);
    if (delegation) req.delegation = delegation;
    next();
  } catch (error) {
    // Only the checks above prove a session is over. A throw here is our fault
    // (the database could not answer), and a 401 would make the web client log
    // the user out at every hiccup: 503, so it keeps the session and retries.
    console.error('authenticate: could not load the user:', errorForLog(error));
    res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
  }
};
