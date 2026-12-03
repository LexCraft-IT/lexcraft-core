import { Router, type Request, type Response } from 'express';
import type { AccessHolder } from './access';

/** The web's header on every write (middleware/csrfGuard.ts): the page's «Collega» carries it. */
const WEB_HEADER = 'x-visualex-client';

/**
 * The page's view of the account's online access (contract §7.3), local mode only, behind the port's and the window's
 * guards like every route of the local server:
 * - `GET /api/local/online`: whether an online origin is set, whether the held token is usable, and whether it may
 *   read the glosse. Never the token, its scopes or the origin.
 * - `POST /api/local/online/sign-in`: the lawyer pressed «Collega»; the shell is told (`reason=user`) and opens the
 *   browser. It needs the web's header, as every write does.
 */
export function onlineStatus(access: AccessHolder | null): Router {
  const router = Router();
  router.get('/api/local/online', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available: access !== null, signedIn: access?.current().ok ?? false, glosse: access?.readsGlosse() ?? false });
  });
  router.post('/api/local/online/sign-in', (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!access) return void res.status(409).json({ code: 'online_unavailable' });
    access.signInAsked();
    res.status(202).json({});
  });
  return router;
}
