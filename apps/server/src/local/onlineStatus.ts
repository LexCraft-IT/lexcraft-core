import express, { Router, type Request, type Response } from 'express';
import { webPagePath, type AccessHolder } from './access';

/** The web's header on every write (middleware/csrfGuard.ts): the page's «Collega» carries it. */
const WEB_HEADER = 'x-visualex-client';

/**
 * The page's view of the account's online access (contract §7.3), local mode only, behind the port's and the window's
 * guards like every route of the local server:
 * - `GET /api/local/online`: whether an online origin is set, whether the held token is usable, whether it may
 *   read the glosse and whether this build offers publishing in the community and may do it now (`communityPermission.ts`). Never the token, its scopes or the origin.
 * - `POST /api/local/online/sign-in`: the lawyer pressed «Collega»; the shell is told (`reason=user`) and opens the
 *   browser. It needs the web's header, as every write does.
 * - `POST /api/local/online/open` `{ path }`: a page of LexCraft online to open in the system browser («Vedi tutta la
 *   discussione», Learn's «Apri nel browser»: spec 2026-12-13-search-two-views §3.3). The path is checked
 *   (`webPagePath`: one leading `/`, printable ASCII, no space or backslash) and the shell is told (`LEXCRAFT_OPEN_WEB`); the
 *   shell joins it to its own origin, which the page never learns. 202, 400 `bad_path`, 409 `online_unavailable`, 429
 *   `too_soon` within a second of the last.
 */
export function onlineStatus(access: AccessHolder | null, community: { holds: () => boolean; signInAsked: () => void; beforeSignIn: () => Promise<unknown> } | null = null): Router {
  const router = Router();
  router.get('/api/local/online', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available: access !== null, signedIn: access?.current().ok ?? false, glosse: access?.readsGlosse() ?? false, publishOffered: access !== null && community !== null, publish: community?.holds() ?? false });
  });
  router.post('/api/local/online/sign-in', async (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!access) return void res.status(409).json({ code: 'online_unavailable' });
    // A withdrawal of the permission to publish still to be told goes first: told after, it would undo a new consent.
    await community?.beforeSignIn();
    community?.signInAsked();
    access.signInAsked();
    res.status(202).json({});
  });
  router.post('/api/local/online/open', express.json({ limit: '2kb' }), (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!access) return void res.status(409).json({ code: 'online_unavailable' });
    const path = webPagePath((req.body as { path?: unknown } | undefined)?.path);
    if (path === null) return void res.status(400).json({ code: 'bad_path' });
    if (!access.openWebAsked(path)) return void res.status(429).json({ code: 'too_soon' });
    res.status(202).json({});
  });
  return router;
}
