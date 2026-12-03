import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { Router, type Request, type Response } from 'express';
import type { AccessHolder } from './access';

/**
 * The sources' routes the web calls with a relative address (the Python API's, which the online ingress serves).
 * Without an online origin none of them reaches the network: they answer that the text needs it (spec §6, «What
 * answers where»). With one (G-659) they are forwarded to LexCraft's online server, with the access token the app's
 * shell holds for the account (`src/local/access.ts`). A local copy of the texts read is still to come (M3).
 */
export const NETWORK_COPY = 'Per questo testo serve la rete.';
export const ONLINE_SIGN_IN_COPY = 'Per cercare, accedi a LexCraft online: menu Impostazioni → Accedi a LexCraft online…';
export const BAD_GATEWAY_COPY = 'Risposta inattesa da LexCraft online.';
export const BAD_REQUEST_COPY = 'Richiesta non valida.';

export const SOURCE_ROUTES = [
  '/fetch_norma_data', '/fetch_article_text', '/stream_article_text', '/fetch_brocardi_info', '/fetch_all_data',
  '/fetch_tree', '/fetch_rubriche', '/fetch_alias_catalog', '/fetch_decision', '/fetch_decision_pdf',
  '/search_decisions', '/search_eu_case_law', '/fetch_rassegne', '/search_rassegne', '/parse_query',
  '/parse_query_batch', '/fetch_norm_links', '/extract_citations', '/export_pdf', '/fetch_recitals', '/health',
];

/** The request headers sent upstream besides `Authorization`: nothing else of the web's request leaves the computer. */
const REQUEST_HEADERS = ['content-type', 'accept', 'accept-language'];
/** The response headers handed to the web: nothing else of the upstream's answer reaches it. */
const RESPONSE_HEADERS = ['content-type', 'content-disposition', 'content-length', 'cache-control', 'retry-after'];
/** To the upstream's response headers; the body then streams for as long as it takes. */
export const HEADERS_TIMEOUT_MS = 30_000;

export interface SourcesForward {
  /** The online origin (`https://host`; a test may name an http one: only the entry point enforces https). */
  origin: string;
  access: AccessHolder;
  headersTimeoutMs?: number;
  /**
   * Where each forward's timing line goes (2a, «scattoso»): stderr by default, which the shell writes to server.log.
   * The line names the route from SOURCE_ROUTES, the outcome and the times; never the rest of the path, the query or
   * a body (G-659, data minimisation).
   */
  log?: (line: string) => void;
}

/** The SOURCE_ROUTES entry a path begins with, or `?`: what the timing line may name of a request. */
function routeOf(originalUrl: string): string {
  const cut = originalUrl.indexOf('?');
  const lower = (cut === -1 ? originalUrl : originalUrl.slice(0, cut)).toLowerCase();
  return SOURCE_ROUTES.find((entry) => lower === entry || lower.startsWith(`${entry}/`)) ?? '?';
}

const stderrLine = (line: string) => void process.stderr.write(`${line}\n`);

/**
 * The upstream address, built only from constants and checked parts, never from the request's own text: the origin
 * validated at start-up, the entry of SOURCE_ROUTES that the path begins with (taken from the list), the rest of the
 * path only if every segment is made of unreserved characters (so no `%`, no `\`, no `?`, and not `.` or `..`), and
 * the query rebuilt from its parsed pairs. Null when the path is not a source route or its rest is not clean.
 */
const SEGMENT = /^[A-Za-z0-9._~-]+$/;
function upstreamUrl(allowedOrigin: string, originalUrl: string): string | null {
  const cut = originalUrl.indexOf('?');
  const path = cut === -1 ? originalUrl : originalUrl.slice(0, cut);
  const search = cut === -1 ? '' : originalUrl.slice(cut + 1);
  const lower = path.toLowerCase();
  const route = SOURCE_ROUTES.find((entry) => lower === entry || lower.startsWith(`${entry}/`));
  if (!route) return null;
  let rest = path.slice(route.length);
  if (rest === '/') rest = '';
  if (rest !== '') {
    for (const segment of rest.slice(1).split('/')) {
      if (!SEGMENT.test(segment) || segment === '.' || segment === '..') return null;
    }
  }
  const query = new URLSearchParams(search).toString();
  return `${allowedOrigin}${route}${rest}${query ? `?${query}` : ''}`;
}

/**
 * The web's background calls (at start and every five minutes): without a token they answer the sign-in 503 but never
 * ask the shell for one. Only a lawyer's own action does that.
 */
function isBackground(originalUrl: string): boolean {
  return /^\/(health|fetch_alias_catalog)(\/|$)/i.test(originalUrl.split('?')[0]);
}

function signIn(res: Response): void {
  res.status(503).json({ detail: ONLINE_SIGN_IN_COPY, code: 'online_sign_in' });
}

function networkNeeded(res: Response): void {
  res.status(503).json({ detail: NETWORK_COPY, code: 'network_needed' });
}

/**
 * Forwards one request. The answer to the web is never 401 (the web takes a 401 for the end of its session), and
 * nothing here logs a query, a body or the token.
 */
function forwarder({ origin, access, headersTimeoutMs = HEADERS_TIMEOUT_MS, log = stderrLine }: SourcesForward) {
  const allowedOrigin = new URL(origin).origin;
  return async (req: Request, res: Response): Promise<void> => {
    const started = performance.now();
    const route = routeOf(req.originalUrl);
    let headersMs: number | null = null;
    let bytes = 0;
    let outcome = '';
    res.once('finish', () => timing('finish'));
    res.once('close', () => timing('close'));
    let logged = false;
    function timing(how: 'finish' | 'close') {
      if (logged) return;
      logged = true;
      const total = Math.round(performance.now() - started);
      const headers = headersMs === null ? '-' : String(headersMs);
      log(`[lexcraft] source ${req.method} ${route} ${outcome || res.statusCode} headers_ms=${headers} total_ms=${total} bytes=${bytes}${how === 'close' && !res.writableFinished ? ' aborted' : ''}`);
    }
    const held = access.current();
    if (!held.ok) {
      if (!isBackground(req.originalUrl)) access.needed(held.reason);
      outcome = `503:online_sign_in(${held.reason})`;
      return signIn(res);
    }
    // The address the web called, rebuilt from checked parts (`upstreamUrl`): the ingress decodes %2f, %5c and %2e, so
    // none may pass, and a path that starts with `//` or names another host is no route of ours.
    const target = upstreamUrl(allowedOrigin, req.originalUrl);
    if (target === null) {
      return void res.status(400).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
    }
    const url = new URL(target);
    // A last guard, which holds by construction: the built address is on the online origin.
    if (url.origin !== allowedOrigin) {
      return void res.status(400).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
    }

    const headers: Record<string, string> = { authorization: `Bearer ${held.token}` };
    for (const name of REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string' && value !== '') headers[name] = value;
    }

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), headersTimeoutMs);
    // The web gave up: so does the upstream request (a closed response with nothing written back is that case).
    const onClose = () => { if (!res.writableFinished) abort.abort(); };
    res.once('close', onClose);

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(url, {
        method: req.method,
        headers,
        redirect: 'manual',
        signal: abort.signal,
        ...(hasBody ? { body: Readable.toWeb(req) as unknown as WebReadableStream, duplex: 'half' } : {}),
      } as RequestInit);
    } catch {
      clearTimeout(timer);
      res.off('close', onClose);
      outcome = '503:network_needed';
      if (!res.destroyed && !res.headersSent) networkNeeded(res);
      return;
    }
    clearTimeout(timer);
    headersMs = Math.round(performance.now() - started);

    if (upstream.status === 401) {
      void upstream.body?.cancel().catch(() => undefined);
      res.off('close', onClose);
      access.needed('refused');
      outcome = '503:online_sign_in(refused)';
      return signIn(res);
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      void upstream.body?.cancel().catch(() => undefined);
      res.off('close', onClose);
      return void res.status(502).json({ detail: BAD_GATEWAY_COPY, code: 'bad_gateway' });
    }

    res.status(upstream.status);
    // Whatever the upstream says, a forwarded body is never rendered as a page of this origin.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // The body arrives decoded (fetch undoes a gzip the upstream applied), so the length it announced no longer fits.
    const encoded = upstream.headers.has('content-encoding');
    for (const name of RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null && !(name === 'content-length' && encoded)) res.setHeader(name, value);
    }
    if (!upstream.body) return void res.end();
    const body = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
    body.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
    });
    try {
      await pipeline(body, res);
    } catch {
      // The upstream broke off after the headers, or the web went away: the response is already under way, so end it.
      res.destroy();
    } finally {
      res.off('close', onClose);
    }
  };
}

export function localSources(version: string, forward?: SourcesForward | null): Router {
  const router = Router();
  // The settings' technical panel reads `git.branch`: an answer without it throws there.
  router.get('/version', (_req: Request, res: Response) => void res.json({ version, git: { branch: 'local', commit: '' }, changelog: [] }));
  if (forward) {
    const forwardRequest = forwarder(forward);
    router.use(SOURCE_ROUTES, (req: Request, res: Response) => void forwardRequest(req, res));
  } else {
    router.use(SOURCE_ROUTES, (_req: Request, res: Response) => void networkNeeded(res));
  }
  return router;
}
