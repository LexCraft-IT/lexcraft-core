import type { RequestHandler, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import type { Prisma } from '../../lib/db';
import { prisma } from '../../lib/prisma';
import type { OAuthConfig } from '../config';
import { SWEEP_INTERVAL_MS, sweepAtMostEvery } from '../sweep';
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
 *
 * What is remembered between requests (which documents are fresh, what was fetched in the last minute) is this
 * process's: a second instance would fetch on its own account and keep its own freshness. What must outlive a
 * restart is on the row: a CIMD client's `created_at` is when its document was last read well (the epoch once a
 * reading refused it), which is what the stand-in below and the sweep go by.
 */

/** A valid document is kept at least this long, whatever its `Cache-Control` says, */
export const CACHE_FLOOR_MS = 5 * 60_000;
/** and at most this long. A document last read within it also stands in when it cannot be read again (below). */
export const CACHE_CEILING_MS = 24 * 60 * 60_000;
/** Fetches a minute towards one host, and in all. Beyond them: no fetch. */
export const FETCHES_PER_HOST_PER_MINUTE = 6;
export const FETCHES_PER_MINUTE = 30;
/**
 * Fetches a minute one caller may cause, whatever the identifier: it cannot spend a host's six alone, nor the
 * thirty. A caller is counted as the route's own limit counts it (an IPv6 /56 is one).
 */
export const FETCHES_PER_ADDRESS_PER_MINUTE = 3;
/** After a fetch that failed, the same identifier is not fetched again for this long: repeats spend nothing. */
export const RETRY_AFTER_FAILURE_MS = 30_000;
/** Documents remembered as fresh at once; the one remembered longest goes first, and is read again when asked for. */
export const MAX_REMEMBERED = 1000;
const MINUTE = 60_000;

export type CimdOutcome =
  | { ok: true }
  /** The identifier or the document is not acceptable: asking again would not help. `detail` may be told to the client. */
  | { ok: false; kind: 'refused'; reason: string; detail: string }
  /** The document could not be read now. */
  | { ok: false; kind: 'unavailable'; reason: string };

export interface CimdResolver {
  /**
   * Makes sure the client behind this identifier is stored and fresh; fetches its document when it is not.
   * `address` is who asks, for the share of fetches one caller may cause.
   */
  ensure(clientId: string, address?: string): Promise<CimdOutcome>;
}

export interface CimdDeps {
  /** The fetch, as a seam: the route tests script it. */
  fetch?: (url: URL) => Promise<FetchOutcome>;
  now?: () => number;
  maxRemembered?: number;
  /** The housekeeping run after a document is stored; the tests watch it. */
  sweep?: () => Promise<void>;
}

const hostOf = (uri: string): string | undefined => {
  try {
    return new URL(uri).hostname;
  } catch {
    return undefined;
  }
};
/** A host as a log line may carry it: its own characters only, never a line break. */
const forLog = (clientId: string): string => hostOf(clientId)?.replace(/[^a-z0-9.-]/g, '?').slice(0, 253) ?? '?';

/**
 * How long a document may be kept, from its `Cache-Control` (RFC 9111): `max-age`, between the floor and the
 * ceiling; the floor when it says nothing, says it must not be kept, or says something that is not a number.
 */
export function cacheLifetimeMs(cacheControl: string | undefined): number {
  let maxAge: number | undefined;
  let never = false;
  for (const directive of (cacheControl ?? '').split(',')) {
    const [name, ...rest] = directive.split('=');
    const key = name.trim().toLowerCase();
    if (key === 'no-store' || key === 'no-cache') never = true;
    if (key !== 'max-age') continue;
    const value = rest.join('=').trim().replace(/^"(.*)"$/, '$1');
    // More digits than a lifetime can have is «for ever»: the ceiling.
    if (/^\d+$/.test(value)) maxAge = value.length > 10 ? Number.POSITIVE_INFINITY : Number(value);
  }
  if (never || maxAge === undefined) return CACHE_FLOOR_MS;
  return Math.min(CACHE_CEILING_MS, Math.max(CACHE_FLOOR_MS, maxAge * 1000));
}

export function createCimdResolver(config: OAuthConfig, deps: CimdDeps = {}): CimdResolver {
  const { fetch = (url: URL) => fetchDocument(url), now = Date.now, maxRemembered = MAX_REMEMBERED, sweep = () => sweepAtMostEvery(SWEEP_INTERVAL_MS) } = deps;
  // This server's own hosts: an identifier there would make it fetch itself, and could pass for it.
  const ownHosts = [config.issuer, config.resource, config.sourcesResource, config.apiAudience, config.consentUrl].map(hostOf).filter((host): host is string => Boolean(host));
  /** client_id → until when its stored document is fresh. */
  const freshUntil = new Map<string, number>();
  /** client_id → when its last fetch failed. Holds a fetch's worth of entries: at most the minute's thirty. */
  const failedAt = new Map<string, number>();
  const inFlight = new Map<string, Promise<CimdOutcome>>();
  /** The fetches of the last minute: towards which host, caused by whom. */
  const fetched: { host: string; at: number; caller: string }[] = [];

  /** Whether one more fetch fits under the ceilings; if so it is counted. A fetch that is refused here counts nowhere. */
  const mayFetch = (host: string, caller: string): boolean => {
    const since = now() - MINUTE;
    while (fetched.length > 0 && fetched[0].at <= since) fetched.shift();
    if (fetched.length >= FETCHES_PER_MINUTE) return false;
    if (fetched.filter((one) => one.host === host).length >= FETCHES_PER_HOST_PER_MINUTE) return false;
    if (fetched.filter((one) => one.caller === caller).length >= FETCHES_PER_ADDRESS_PER_MINUTE) return false;
    fetched.push({ host, at: now(), caller });
    return true;
  };

  const failedRecently = (clientId: string): boolean => {
    const since = now() - RETRY_AFTER_FAILURE_MS;
    for (const [id, at] of failedAt) if (at <= since) failedAt.delete(id);
    return failedAt.has(clientId);
  };

  const remember = (clientId: string, lifetimeMs: number): void => {
    freshUntil.delete(clientId);
    if (freshUntil.size >= maxRemembered) freshUntil.delete(freshUntil.keys().next().value as string);
    freshUntil.set(clientId, now() + lifetimeMs);
  };

  /** When the client's document was last read well, by its row; undefined when there is no row. */
  const lastGoodReading = async (clientId: string): Promise<number | undefined> =>
    (await prisma.oAuthClient.findUnique({ where: { id: clientId }, select: { createdAt: true } }))?.createdAt.getTime();

  /**
   * client_id → when a reading last refused its document. The row says so too (its `created_at` set to the epoch);
   * this holds it should that write fail, for as long as this process lives. Bounded as `freshUntil`.
   */
  const refusedAt = new Map<string, number>();

  /** A reading refused the document: nothing of it is fresh, and no earlier reading stands in for it any more. */
  const refusedNow = async (clientId: string): Promise<void> => {
    failedAt.set(clientId, now());
    freshUntil.delete(clientId);
    refusedAt.delete(clientId);
    if (refusedAt.size >= maxRemembered) refusedAt.delete(refusedAt.keys().next().value as string);
    refusedAt.set(clientId, now());
    await prisma.oAuthClient.updateMany({ where: { id: clientId }, data: { createdAt: new Date(0) } }).catch(() => undefined);
  };

  async function read(clientId: string, url: URL, caller: string): Promise<CimdOutcome> {
    if (failedRecently(clientId)) return { ok: false, kind: 'unavailable', reason: 'retry' };
    // Every fetch is counted against whoever asks, whatever the identifier: one that was accepted once is no pass.
    if (!mayFetch(url.hostname, caller)) return { ok: false, kind: 'unavailable', reason: 'ceiling' };
    let answer: FetchOutcome;
    try {
      answer = await fetch(url);
    } catch (error) {
      // Whatever went wrong, it is a failure of this identifier: not tried again at once.
      failedAt.set(clientId, now());
      throw error;
    }
    if (!answer.ok) {
      // A name that resolves to an address that is not public is told as a name that does not resolve, and
      // answered the same: the difference would say which names exist on the network this server sits in.
      if (answer.kind === 'unavailable' || answer.reason === 'not_public') {
        failedAt.set(clientId, now());
        return { ok: false, kind: 'unavailable', reason: `fetch:${answer.reason}` };
      }
      await refusedNow(clientId);
      // Why a fetch was refused is logged, not told.
      return { ok: false, kind: 'refused', reason: `fetch:${answer.reason}`, detail: 'the client metadata document could not be accepted' };
    }
    const document = clientFromDocument(clientId, answer.body, config.allowedRedirectUris);
    if (!document.ok) {
      await refusedNow(clientId);
      return { ok: false, kind: 'refused', reason: `document:${document.reason}`, detail: `the client metadata document was refused (${document.reason})` };
    }
    // Housekeeping rides on this route too: once clients stop registering (the metadata tells them to prefer their
    // document), registration alone would never run it again. Awaited, never fired and forgotten (`sweep.ts`), and
    // before the row is written: the row of a client that comes back after an hour is old until this very reading.
    await sweep();
    const { client } = document;
    // `createdAt` is this reading: the row of a CIMD client says when its document was last read well.
    const row = { clientName: client.client_name ?? null, redirectUris: client.redirect_uris, metadata: client as unknown as Prisma.InputJsonValue, createdAt: new Date(now()) };
    try {
      await prisma.oAuthClient.upsert({ where: { id: clientId }, create: { id: clientId, ...row }, update: row });
    } catch (error) {
      // The kind of failure, never its words (a database error may quote what was being written).
      failedAt.set(clientId, now());
      console.error(`[oauth] CIMD not stored host=${forLog(clientId)} ${error instanceof Error ? error.name : 'unknown error'}`);
      return { ok: false, kind: 'unavailable', reason: 'store' };
    }
    failedAt.delete(clientId);
    refusedAt.delete(clientId);
    remember(clientId, cacheLifetimeMs(answer.cacheControl));
    return { ok: true };
  }

  return {
    async ensure(clientId, address) {
      const parsed = parseClientIdUrl(clientId, ownHosts, config.cimdHosts === 'any' ? undefined : config.cimdHosts);
      if (!parsed.ok) return { ok: false, kind: 'refused', reason: `identifier:${parsed.reason}`, detail: `the client identifier is not an acceptable address (${parsed.reason})` };
      const fresh = freshUntil.get(clientId);
      if (fresh !== undefined && fresh > now()) {
        // Fresh, if its row is still there (the sweep removes a client that never obtained a grant) and no reading
        // refused it since, here or in another process (the epoch).
        if (((await lastGoodReading(clientId)) ?? 0) > 0) return { ok: true };
        freshUntil.delete(clientId);
      }
      // Requests for one client that arrive together share one fetch.
      let reading = inFlight.get(clientId);
      if (!reading) {
        reading = read(clientId, parsed.url, address ?? 'unknown').finally(() => inFlight.delete(clientId));
        inFlight.set(clientId, reading);
      }
      const outcome = await reading;
      if (outcome.ok || outcome.kind !== 'unavailable') return outcome;
      // It could not be read now: a document read well within the last day stands in for itself (the draft's §6.1:
      // a passing failure does not undo what was established). So a client that is known here keeps signing in
      // while its host is down, and while someone spends the fetches towards it. The row says when it was last
      // read well, so this holds across a restart; a reading that refused the document set that to the epoch.
      const readAt = await lastGoodReading(clientId);
      const refused = refusedAt.get(clientId);
      if (readAt !== undefined && readAt > 0 && now() - readAt < CACHE_CEILING_MS && (refused === undefined || refused < readAt)) {
        console.warn(`[oauth] CIMD stale host=${forLog(clientId)} reason=${outcome.reason}`);
        return { ok: true };
      }
      return outcome;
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
    // No look at the path: this step is never skipped. (Paths under the endpoint are refused before it, in
    // `routes/oauth.ts`: one skipped here would still reach the SDK's handler, with whatever row is stored.)
    if (req.method !== 'GET' && req.method !== 'POST') return next();
    const params = ((req.method === 'POST' ? req.body : req.query) ?? {}) as Record<string, unknown>;
    const clientId = params.client_id;
    // Not a string, or not an HTTPS address: a registered client's, or nobody's. What follows on the route decides.
    if (!isClientIdUrl(clientId)) return next();
    if (!config.cimdEnabled) return answer(res, 400, 'invalid_client', 'Invalid client_id');
    // The caller, as the route's limit counts callers: an IPv6 /56 is one.
    void resolver.ensure(clientId, req.ip ? ipKeyGenerator(req.ip) : 'unknown').then(
      (outcome) => {
        if (outcome.ok) return next();
        // The host only, and the reason's code: never the document, never the full address.
        console.warn(`[oauth] CIMD ${outcome.kind} host=${forLog(clientId)} reason=${outcome.reason}`);
        if (outcome.kind === 'unavailable') {
          res.setHeader('Retry-After', '60');
          return answer(res, 503, 'temporarily_unavailable', 'the client metadata document could not be read now');
        }
        answer(res, 400, 'invalid_client', outcome.detail);
      },
      (error: unknown) => {
        // The kind of failure, never its words (a database error may quote what was being written).
        console.error(`[oauth] CIMD failed host=${forLog(clientId)} ${error instanceof Error ? error.name : 'unknown error'}`);
        answer(res, 500, 'server_error', 'Internal Server Error');
      },
    );
  };
}
