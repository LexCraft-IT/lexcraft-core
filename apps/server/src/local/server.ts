import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import app from '../app';
import { sessionCookieName } from '../auth/webSession';
import { SESSION_PATH, WINDOW_COOKIE, portGuard, sessionExchange, whenReady, windowGuard } from './guards';
import { openWindowSession } from './profile';
import { calculatorRoutes, type CalculatorRoutesOptions } from './calculators/routes';
import { communityPermissionRoutes, type CommunityPermission } from './communityPermission';
import { communityWrites, refusedQuietly, usableToken } from './communityWrites';
import { glosseAllowed, localSources, type LocalForward, type SourcesForward } from './sources';
import { onlineStatus } from './onlineStatus';
import { wipeRoute } from './wipe';
import { accountRoutes, type AccountOptions } from './account';
import { mcpRoutes, type McpChannel } from './mcp';
import { appUpdates, updatesRoute } from './updates';

/**
 * The page's policy. The window loads http://127.0.0.1, so this header is the page's only policy: the production
 * ingress's (infra/ingress/Caddyfile), enforced, plus object-src.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export interface LocalServerOptions {
  port: number;
  webDir: string;
  launchSecret: string;
  profileId: string;
  version?: string;
  /** The online origin and the account's access (G-659): the sources are forwarded; without it they answer 503. */
  online?: SourcesForward | null;
  /** The scrapers' process on the computer and the lawyer's choice (spec 2026-12-12 §1); null: online only, as before. */
  local?: LocalForward | null;
  /**
   * What the app waits for before it answers: the gate of Work's one-time steps (`src/work/upgrade/startup.ts`). Its
   * first call starts them; it never rejects. Called when the shell's exchange has been answered, and by every
   * request that reaches the app. Without it nothing is waited for.
   */
  ready?: () => Promise<void>;
  /** The AI applications' connections (spec 2026-12-08-desktop-local-mcp §5): the page's routes. Null: none. */
  mcp?: McpChannel | null;
  /** Writes a line for the shell: «Cancella i dati di questo computer» (T201). Null: the route is absent. */
  shellLine?: ((line: string) => void) | null;
  /** Before that line, the manifest of the practices' folder (`wipe.ts`). */
  prepareWipe?: (folders: boolean) => Promise<void>;
  /** Whether the app may publish in the community (G-850); null: it never does. */
  community?: CommunityPermission | null;
  /** The page's part in connecting an account (`account.ts`, T201); its lines go through `shellLine`. Null: absent. */
  account?: Omit<AccountOptions, 'write'> | null;
  /** «Calcolatori per la tua IA» (G-837); its line goes through `shellLine`. Null: absent. */
  calculators?: Omit<CalculatorRoutesOptions, 'write'> | null;
}

/**
 * The local server, in order: the port's checks, the shell's exchange, the window's cookie, the sources' routes, the
 * app for /api once the file is ready, the built web (spec §6). The window's cookie is a random value made here, once
 * per launch.
 */
export function buildLocalServer({ port, webDir, launchSecret, profileId, version = 'local', online = null, local: onComputer = null, ready = () => Promise.resolve(), mcp = null, shellLine = null, prepareWipe, account = null, community = null, calculators = null }: LocalServerOptions): Express {
  const windowToken = crypto.randomBytes(32).toString('base64url');
  // The page for every path the web routes itself, read once: a launch without the built web fails here, and no
  // request reads the disk for it.
  const indexHtml = fs.readFileSync(path.join(webDir, 'index.html'));
  const local = express();
  local.disable('x-powered-by');
  local.set('trust proxy', false);

  local.use(portGuard(port));
  // The exchange is the shell's one use of the database, and the shell gives it 10 seconds: once it has been answered
  // the file may be made ready (Work's one-time steps), whatever the page then does. Not before: the steps hold the
  // one connection. And not left to the page alone: started at login the window is hidden, and the alerts wait for it.
  local.post(SESSION_PATH, (_req, res, next) => {
    res.once('finish', () => {
      if (res.statusCode === 200) void ready();
    });
    next();
  });
  local.post(SESSION_PATH, sessionExchange(launchSecret, async (userAgent) => ({
    cookies: [
      { name: WINDOW_COOKIE, value: windowToken },
      { name: sessionCookieName(), value: await openWindowSession(profileId, userAgent) },
    ],
  })));
  local.use(windowGuard(windowToken));

  // The page's view of the online access and its «Collega» (contract §7.3), behind the same guards.
  local.use(onlineStatus(online?.access ?? null, online && community ? {
    holds: () => community.holds(),
    signInAsked: () => community.signInAsked(),
    beforeSignIn: () => community.readyForConsent(() => usableToken(online.access)),
  } : null));
  // «Cancella i dati di questo computer» (T201): the shell deletes; the route only tells it, behind the same guards.
  if (shellLine) local.use(wipeRoute({ write: shellLine, prepare: prepareWipe }));
  // Connecting an account on LexCraft online (T201): the choices, the sign-out, the sources; behind the same guards.
  if (shellLine && account) local.use(accountRoutes({ ...account, write: shellLine }));
  // «Cerca aggiornamenti» (Guglielmo, 23 Dec 2026): the shell looks and answers; behind the same guards.
  if (shellLine) local.use(updatesRoute({ available: appUpdates(), write: shellLine }));
  // The page's view of the connected AI applications, behind the same guards: it asks, the shell's dialog decides.
  // They read the file, so they wait for it as the app does.
  const mcpPage = whenReady(ready, mcpRoutes(mcp));
  local.use((req, res, next) => (req.path.startsWith('/api/local/mcp/') ? mcpPage(req, res, next) : next()));
  // Which calculators the lawyer's AI may use (G-837): on the window's port only, never on the AI applications' channel.
  // They read the file, so they wait for it as the app does.
  if (shellLine && calculators) {
    const page = whenReady(ready, calculatorRoutes({ ...calculators, write: shellLine }));
    local.use((req, res, next) => (/^\/api\/local\/calculators(\/|$)/.test(req.path) ? page(req, res, next) : next()));
  }
  // Publishing in the community (G-850), before the readings and the app's «sezione online»: here only, on the window's
  // port. The AI applications' channel and the core's internal listener never mount it.
  if (online && community) {
    local.use(communityPermissionRoutes(community, online.access, () => usableToken(online.access)));
    local.use(communityWrites({ origin: online.origin, access: online.access, permission: community, glosseAllowed: () => glosseAllowed(onComputer) }));
  }
  local.use(localSources(version, online, onComputer));
  // The app answers /api, as online behind the ingress; its own 404 is the last word there. After the exchange above
  // it is the one part that reads the database, so it waits for the file to be ready; the online status and the
  // sources' routes before it, and the page's own files below, do not.
  const api = whenReady(ready, app);
  local.use((req, res, next) => (req.path === '/api' || req.path.startsWith('/api/') ? api(req, res, next) : next()));

  local.use(express.static(webDir, {
    index: false,
    setHeaders: (res, file) => {
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }));
  local.get(/.*/, (_req, res) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(indexHtml);
  });
  // The last word on a request that cannot be read: fixed, and nothing of it on stderr.
  local.use(refusedQuietly);
  return local;
}
