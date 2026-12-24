import { posix } from 'node:path';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { authenticate } from './auth';
import { provesWebOrigin, refuseCrossSite } from './csrfGuard';
import { webSession } from './webSession';
import { readSessionCookie } from '../auth/webSession';
import { createLimiter, getClientIp, sendTooManyRequests } from './rateLimiter';
import { SOURCES_SCOPE, oauthConfig } from '../oauth/config';
import { desktopToken } from './desktopToken';
import { errorForLog } from '../utils/errorForLog';
export { LAST_USED_EVERY_MS } from './desktopToken';

/**
 * The desktop app's sources token (G-659), at GET /api/auth/verify, the ingress's question before a source request: a
 * token of the sources resource with `sources:read` sets the user, and the quota below applies as to anyone. The token
 * is read by `desktopToken` (middleware/desktopToken.ts), which keeps the reading in one place for both of its uses.
 */
export const desktopSourcesToken = (sourcesResource: string = oauthConfig.sourcesResource): RequestHandler =>
  desktopToken(SOURCES_SCOPE, sourcesResource);

/** `authenticate`, except for a request the desktop token already authenticated (it has no JWT for `authenticate`). */
const authenticated: RequestHandler = (req, res, next) =>
  req.authClient === 'desktop' && req.user ? next() : authenticate(req, res, next);

/**
 * What one scraping request costs against a user's quota, by route. Anything not listed
 * costs 1. The export starts a Chromium; the stream and the whole-act fetch carry many
 * articles in one request; the detailed health page reaches the three sources for real;
 * a decision lookup can query both Cassazione archives or download a Corte
 * costituzionale bundle; a batch of norm readings reads up to 200 strings, for which one
 * reading costs 1 (design 2026-10-29-document-analysis §4.4); a batch of link addresses
 * reaches Normattiva (a date lookup and an index per new act, both cached) for up to 200
 * norms of 30 acts (design 2026-10-31-document-hyperlinks §3.1). A measure of an authority may
 * cost a search and up to four documents (Garante) or up to three pages of the Bollettino
 * (CONSOB), as a decision may read two archives (design 2026-12-12-authorities-soft-law §5).
 */
export const DEFAULT_SCRAPE_COSTS: Record<string, number> = {
  '/export_pdf': 20,
  '/stream_article_text': 3,
  '/fetch_all_data': 5,
  '/health/detailed': 5,
  '/fetch_decision': 2,
  '/fetch_measure': 2,
  '/parse_query_batch': 3,
  '/fetch_norm_links': 5,
};

/**
 * The routes a reader who has not signed in may ask for (G-774): the norms alone — reading the search field, an act and
 * its articles, an EU act's recitals, the aliases' catalogue. Not the decisions, the PDF export, the document analysis,
 * Brocardi or MERL-T; not an act's tree or headings either, whose address the client writes and which may start a
 * browser (EUR-Lex) or reach any allowed host (the attack review of #905): those stay behind the login. Matched on the
 * path exactly as the client wrote it (`anonymousPath`), so nothing but these very strings is read without a login.
 */
export const ANONYMOUS_NORM_ROUTES: ReadonlySet<string> = new Set([
  '/parse_query',
  '/fetch_norma_data',
  '/fetch_article_text',
  '/fetch_recitals',
  '/fetch_alias_catalog',
]);

/**
 * The readings, among them: a route that hands back an article's text (or an EU act's recitals), one per request. The
 * limit said to the reader counts these alone — «una lettura è un articolo aperto» (G-774, Guglielmo 13/12); the other
 * anonymous routes (reading the search field, an act's data, the aliases) go under a wider cap of their own. The
 * stream, which may carry 150 articles in one request, is not read without a login. The gate sees no body: a request
 * naming a range of articles still counts one until the scrapers refuse a range without a login (a precondition of the
 * public opening, apps/server/CLAUDE.md).
 */
export const ANONYMOUS_READING_ROUTES: ReadonlySet<string> = new Set(['/fetch_article_text', '/fetch_recitals']);

/** The forwarded URI's path as written, its query aside: no decoding, no normalising (closed by construction). */
export function anonymousPath(uri: string | undefined): string {
  return (uri ?? '').split('?')[0];
}

/**
 * The key of an address for the anonymous limits: an IPv4 address as it is; an IPv6 one by its /64, which one subscriber
 * holds whole and could otherwise walk through to multiply the quota.
 */
export function addressKey(ip: string): string {
  const plain = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  if (!plain.includes(':')) return plain;
  // Expand `::` to read the first four groups.
  const [head, tail = ''] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = plain.includes('::') && tail ? tail.split(':') : [];
  const groups = plain.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The path of a forwarded URI as the scrapers' router reads it: no query, escapes decoded, slashes and dots resolved. */
export function normalisedPath(uri: string | undefined): string {
  let path = (uri ?? '').split('?')[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape: the scrapers will not route it either. Read as it stands.
  }
  // posix.normalize merges runs of slashes and resolves `.` and `..`; '' becomes '.', in no table.
  return posix.normalize(path);
}

/**
 * The cost of the request the ingress is asking about, from the URI it forwards. Caddy matches
 * the decoded, cleaned path but forwards the URI as the client wrote it, and the scrapers'
 * router decodes the path and accepts a doubled slash, so the price is looked up under a
 * normalised reading of the path: `/export%5Fpdf`, `//export_pdf` and `/x/../export_pdf` cost
 * what `/export_pdf` costs.
 */
export function scrapeCost(
  uri: string | undefined,
  costs: Record<string, number> = DEFAULT_SCRAPE_COSTS,
): number {
  return costs[normalisedPath(uri)] ?? 1;
}

export interface ScrapeGateOptions {
  /** Points a user may spend per window. */
  userPoints: number;
  windowSeconds: number;
  /** Requests per window from one address, whatever they carry: the cap on a flood without a token. */
  ipPoints: number;
  costs?: Record<string, number>;
  /** The desktop app's resource (G-659); the authorization server's, unless a test builds the gate with another. */
  sourcesResource?: string;
  /**
   * The norms' reading without a login (G-774), per address: `shortPoints` readings in `shortWindowSeconds` and
   * `dayPoints` in a day, one per article opened (`ANONYMOUS_READING_ROUTES`); the other anonymous routes
   * `otherShortPoints` and `otherDayPoints` in the same windows; and `globalPoints` in `shortWindowSeconds` for every
   * request without a login together, whatever the addresses. Absent, nothing is read without a login.
   */
  anonymous?: {
    shortPoints: number;
    shortWindowSeconds: number;
    dayPoints: number;
    /** The other anonymous routes' own cap per address, in the same windows. */
    otherShortPoints: number;
    otherDayPoints: number;
    globalPoints: number;
  };
}

/**
 * The handlers behind GET /api/auth/verify, the question the ingress (Caddy forward_auth)
 * puts to the server before it passes a scraping request to the scrapers. In order: a cap
 * per address, the same authentication as every other route (a Bearer token or the web's
 * session cookie, which `webSession` resolved first), the CSRF check of a cookie-authenticated
 * write, the user's quota (charged by the route named in X-Forwarded-Uri), then 204. A non-2xx answer goes back to the caller
 * as it is, so the 401 and the 429 with its Retry-After reach the browser.
 */
export function createScrapeGate(options: ScrapeGateOptions): RequestHandler[] {
  const ipLimiter = createLimiter('rl:scrape-ip', options.ipPoints, options.windowSeconds);
  const userLimiter = createLimiter('rl:scrape-user', options.userPoints, options.windowSeconds);

  const perAddress: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await ipLimiter.consume(getClientIp(req));
      next();
    } catch (err) {
      if (err instanceof RateLimiterRes) {
        sendTooManyRequests(res, err);
        return;
      }
      console.error('[scrapeGate] address limiter error (fail-open):', errorForLog(err));
      next();
    }
  };

  const perUser: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ detail: 'Authentication failed' });
      return;
    }
    const uri = req.header('x-forwarded-uri');
    try {
      await userLimiter.consume(user.id, scrapeCost(uri, options.costs));
      next();
    } catch (err) {
      if (err instanceof RateLimiterRes) {
        // The route only, never its query: a search's words are not logged (G-659, data minimisation).
        console.warn(`[scrapeGate] user ${user.id} is over the scraping quota (${uri ? uri.split('?')[0] : 'unknown route'})`);
        sendTooManyRequests(res, err);
        return;
      }
      console.error('[scrapeGate] user limiter error (fail-open):', errorForLog(err));
      next();
    }
  };

  // The scraping routes' own CSRF check (A.1): `forward_auth` always asks with GET, so the method of the request it
  // asks about comes in X-Forwarded-Method. A request authenticated by the web's cookie that changes something
  // (a POST to /export_pdf, say) must carry the web's header, as every write under /api must (middleware/csrfGuard.ts);
  // otherwise another site could spend the user's quota.
  const sameOrigin: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    const method = (req.header('x-forwarded-method') ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || !req.webSessionId || provesWebOrigin(req)) {
      next();
      return;
    }
    refuseCrossSite(res);
  };

  const allow: RequestHandler = (_req: Request, res: Response) => {
    res.status(204).end();
  };

  // The norms without a login (G-774). Only a request that carries no credential at all — no Authorization header, no
  // session cookie, valid or not — and asks for a norm route: anything else goes on to `authenticated`, which answers
  // 401 as before. A credential that fails, a session cookie that is over included, is never read as «not signed in».
  // Charged per address (an IPv6 one by its /64) on two windows and, all readers together, on a global cap; the answer
  // over any is a 429 with `anonymous_limit`, so the web can say the limit and invite to sign in.
  const anonymous = options.anonymous;
  const shortLimiter = anonymous ? createLimiter('rl:scrape-anon-short', anonymous.shortPoints, anonymous.shortWindowSeconds) : null;
  const dayLimiter = anonymous ? createLimiter('rl:scrape-anon-day', anonymous.dayPoints, 24 * 60 * 60) : null;
  const otherShortLimiter = anonymous ? createLimiter('rl:scrape-anon-other-short', anonymous.otherShortPoints, anonymous.shortWindowSeconds) : null;
  const otherDayLimiter = anonymous ? createLimiter('rl:scrape-anon-other-day', anonymous.otherDayPoints, 24 * 60 * 60) : null;
  const globalLimiter = anonymous ? createLimiter('rl:scrape-anon-all', anonymous.globalPoints, anonymous.shortWindowSeconds) : null;
  const anonymousNorms: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    const unsigned = !req.user && !req.header('authorization') && !readSessionCookie(req) && !req.webSessionId && !req.sessionUnavailable;
    const uri = req.header('x-forwarded-uri');
    const path = anonymousPath(uri);
    if (!shortLimiter || !dayLimiter || !otherShortLimiter || !otherDayLimiter || !globalLimiter || !unsigned || !ANONYMOUS_NORM_ROUTES.has(path)) {
      next();
      return;
    }
    const address = addressKey(getClientIp(req));
    const reading = ANONYMOUS_READING_ROUTES.has(path);
    try {
      // The address's own windows first: an address already over them never drains the global cap for everyone. An
      // article opened is one reading; any other request one on the wider cap.
      await (reading ? shortLimiter : otherShortLimiter).consume(address, 1);
      await (reading ? dayLimiter : otherDayLimiter).consume(address, 1);
      await globalLimiter.consume('all', 1);
    } catch (err) {
      if (err instanceof RateLimiterRes) {
        res.set('Retry-After', String(Math.ceil(err.msBeforeNext / 1000)));
        res.status(429).json({ detail: 'Too many readings without signing in', code: 'anonymous_limit' });
        return;
      }
      // Fail closed: a reader with no account has no right to a reading the limiter could not count.
      console.error('[scrapeGate] anonymous limiter error (closed):', errorForLog(err));
      res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
      return;
    }
    res.status(204).end();
  };

  // `webSession` again: in the app it has already run (and passes at once, the user set); the gate does not rely on it.
  return [perAddress, webSession, desktopSourcesToken(options.sourcesResource), anonymousNorms, authenticated, sameOrigin, perUser, allow];
}
