import type { RequestHandler, Response } from 'express';
import type { Prisma } from '../../lib/db';
import { prisma } from '../../lib/prisma';
import type { OAuthConfig } from '../config';
import { clientFromDocument } from './document';
import { fetchDocument, type FetchOutcome } from './fetch';
import { isClientIdUrl, parseClientIdUrl } from './url';

/**
 * CIMD clients beside registered ones (spec 2026-12-05-mcp-2026-07-28-design, §5; MCP 2026-07-28, «Client ID
 * Metadata Documents»). A client whose `client_id` is the HTTPS address of its metadata document needs no
 * registration: the authorization server reads the document, and what it accepts of it becomes an `oauth_clients`
 * row whose id is that address. From there on the client is a client like any other: the clients store, the
 * consent, the grants, the tokens know no difference, and none of them ever fetches.
 *
 * Only `/oauth/authorize` fetches, through `cimdClients` below, in front of everything else on that route but
 * its limit. The token and revocation endpoints read the stored row: a refresh never depends on the client's host,
 * and the surface a stranger can reach is one route.
 */

/** A valid document is kept at least this long, whatever its `Cache-Control` says, */
export const CACHE_FLOOR_MS = 5 * 60_000;
/** and at most this long. */
export const CACHE_CEILING_MS = 24 * 60 * 60_000;
/** Fetches a minute towards one host, and in all, counted in this process. Beyond them: «try later», no fetch. */
export const FETCHES_PER_HOST_PER_MINUTE = 6;
export const FETCHES_PER_MINUTE = 30;
/** Documents remembered as fresh at once; the oldest goes first. */
const MAX_REMEMBERED = 1000;
const MINUTE = 60_000;

export type CimdOutcome =
  | { ok: true }
  /** The identifier or the document is not acceptable: asking again would not help. `detail` may be told to the client. */
  | { ok: false; kind: 'refused'; reason: string; detail: string }
  /** The document could not be read now. */
  | { ok: false; kind: 'unavailable'; reason: string };

export interface CimdResolver {
  /** Makes sure the client behind this identifier is stored and fresh; fetches its document when it is not. */
  ensure(clientId: string): Promise<CimdOutcome>;
}

export interface CimdDeps {
  /** The fetch, as a seam: the route tests script it. */
  fetch?: (url: URL) => Promise<FetchOutcome>;
  now?: () => number;
}

const hostOf = (uri: string): string | undefined => {
  try {
    return new URL(uri).hostname;
  } catch {
    return undefined;
  }
};

/** How long a document may be kept, from its `Cache-Control`: `max-age`, between the floor and the ceiling. */
export function cacheLifetimeMs(cacheControl: string | undefined): number {
  const directives = (cacheControl ?? '').toLowerCase();
  if (/\bno-(?:store|cache)\b/.test(directives)) return CACHE_FLOOR_MS;
  const maxAge = /\bmax-age\s*=\s*(\d{1,10})\b/.exec(directives);
  if (!maxAge) return CACHE_FLOOR_MS;
  return Math.min(CACHE_CEILING_MS, Math.max(CACHE_FLOOR_MS, Number(maxAge[1]) * 1000));
}

export function createCimdResolver(config: OAuthConfig, deps: CimdDeps = {}): CimdResolver {
  const { fetch = (url: URL) => fetchDocument(url), now = Date.now } = deps;
  // This server's own hosts: an identifier there would make it fetch itself, and could pass for it.
  const ownHosts = [config.issuer, config.resource, config.sourcesResource, config.apiAudience, config.consentUrl].map(hostOf).filter((host): host is string => Boolean(host));
  /** client_id → until when its stored document is fresh. */
  const freshUntil = new Map<string, number>();
  const inFlight = new Map<string, Promise<CimdOutcome>>();
  const fetchedAt: { host: string; at: number }[] = [];

  /** Whether one more fetch towards this host fits under the ceilings; if so it is counted. */
  const mayFetch = (host: string): boolean => {
    const since = now() - MINUTE;
    while (fetchedAt.length > 0 && fetchedAt[0].at <= since) fetchedAt.shift();
    if (fetchedAt.length >= FETCHES_PER_MINUTE) return false;
    if (fetchedAt.filter((fetched) => fetched.host === host).length >= FETCHES_PER_HOST_PER_MINUTE) return false;
    fetchedAt.push({ host, at: now() });
    return true;
  };

  const remember = (clientId: string, lifetimeMs: number): void => {
    freshUntil.delete(clientId);
    if (freshUntil.size >= MAX_REMEMBERED) freshUntil.delete(freshUntil.keys().next().value as string);
    freshUntil.set(clientId, now() + lifetimeMs);
  };

  async function read(clientId: string, url: URL): Promise<CimdOutcome> {
    if (!mayFetch(url.hostname)) return { ok: false, kind: 'unavailable', reason: 'ceiling' };
    const fetched = await fetch(url);
    // A failure is never remembered: the next request tries again, under the ceilings.
    if (!fetched.ok) {
      return fetched.kind === 'unavailable'
        ? { ok: false, kind: 'unavailable', reason: fetched.reason }
        // Why a fetch was refused is not told: «it resolved to a private address» would answer questions about our network.
        : { ok: false, kind: 'refused', reason: `fetch:${fetched.reason}`, detail: 'the client metadata document could not be accepted' };
    }
    const document = clientFromDocument(clientId, fetched.body, config.allowedRedirectUris);
    if (!document.ok) return { ok: false, kind: 'refused', reason: `document:${document.reason}`, detail: `the client metadata document was refused (${document.reason})` };
    const { client } = document;
    const stored = { clientName: client.client_name ?? null, redirectUris: client.redirect_uris, metadata: client as unknown as Prisma.InputJsonValue };
    await prisma.oAuthClient.upsert({ where: { id: clientId }, create: { id: clientId, ...stored }, update: stored });
    remember(clientId, cacheLifetimeMs(fetched.cacheControl));
    return { ok: true };
  }

  return {
    async ensure(clientId) {
      const parsed = parseClientIdUrl(clientId, ownHosts);
      if (!parsed.ok) return { ok: false, kind: 'refused', reason: `identifier:${parsed.reason}`, detail: `the client identifier is not an acceptable address (${parsed.reason})` };
      const until = freshUntil.get(clientId);
      if (until !== undefined && until > now()) {
        // Fresh, if its row is still there: the sweep removes a client that never obtained a grant.
        if (await prisma.oAuthClient.findUnique({ where: { id: clientId }, select: { id: true } })) return { ok: true };
        freshUntil.delete(clientId);
      }
      // Requests for one client that arrive together share one fetch.
      let reading = inFlight.get(clientId);
      if (!reading) {
        reading = read(clientId, parsed.url).finally(() => inFlight.delete(clientId));
        inFlight.set(clientId, reading);
      }
      return reading;
    },
  };
}

const answer = (res: Response, status: number, error: string, description: string): void => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json({ error, error_description: description });
};

/**
 * On `/oauth/authorize`, before anything looks the client up: a `client_id` that is an HTTPS address is resolved
 * here, or the request ends here. The browser is never sent to a client whose document could not be read or was
 * refused (the draft's §6.1): the answer is an error page, 400, or 503 when the cause may pass. With the switch
 * off such a client does not exist.
 */
export function cimdClients(config: OAuthConfig, resolver: CimdResolver): RequestHandler {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'POST') return next();
    const params = ((req.method === 'POST' ? req.body : req.query) ?? {}) as Record<string, unknown>;
    const clientId = params.client_id;
    // Not a string, or not an HTTPS address: a registered client's, or nobody's. What follows on the route decides.
    if (!isClientIdUrl(clientId)) return next();
    if (!config.cimdEnabled) return answer(res, 400, 'invalid_client', 'Invalid client_id');
    void resolver.ensure(clientId).then(
      (outcome) => {
        if (outcome.ok) return next();
        // The host only, and the reason's code: never the document, never the full address.
        console.warn(`[oauth] CIMD ${outcome.kind} host=${hostOf(clientId)?.replace(/[^a-z0-9.-]/g, '?').slice(0, 253) ?? '?'} reason=${outcome.reason}`);
        if (outcome.kind === 'unavailable') {
          res.setHeader('Retry-After', '60');
          return answer(res, 503, 'temporarily_unavailable', 'the client metadata document could not be read now');
        }
        answer(res, 400, 'invalid_client', outcome.detail);
      },
      () => answer(res, 500, 'server_error', 'Internal Server Error'),
    );
  };
}
