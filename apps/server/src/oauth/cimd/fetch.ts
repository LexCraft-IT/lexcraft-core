import https from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { resolvePublic, type Lookup, type ResolvedAddress } from './address';
import { createDnsLookup } from './dns';

/**
 * The fetch of a CIMD client's metadata document (spec 2026-12-05-mcp-2026-07-28-design, §5.2;
 * draft-ietf-oauth-client-id-metadata-document-03, §6 and §10.7). The address is a stranger's: this is a
 * server-side request forgery surface, and every line here is a limit on it.
 *
 * - The name is resolved once, here (`dns.ts`: asked of the DNS as it is, never through the system's resolver),
 *   and refused unless every address it answers is public (`address.ts`).
 * - The connection goes to the addresses just checked (`lookup` is pinned to them), with the name kept for TLS:
 *   the answer cannot change between the check and the connection.
 * - No redirect is followed: `https.request` follows none, and a 3xx is a refusal.
 * - `GET`, `Accept: application/json`, a fixed client name: no cookie, no credential, nothing of the user.
 * - Only a 200 with a JSON media type, not encoded; 5 kB read, then the connection is dropped; one deadline for
 *   everything, resolution included.
 * - Nothing else is ever fetched: no URL inside the document is followed.
 */

/** The draft's recommended maximum (§10.11). A document with a name and a few redirect URIs is a few hundred bytes. */
export const MAX_DOCUMENT_BYTES = 5 * 1024;
/** Resolution, connection, TLS, headers and body, all of it. */
export const FETCH_DEADLINE_MS = 5_000;
export const USER_AGENT = 'LexCraft-OAuth-CIMD/1';

export type FetchFailure =
  /** The document is not acceptable as it is served: asking again would not help. */
  | { ok: false; kind: 'refused'; reason: 'not_public' | 'redirect' | 'status' | 'content_type' | 'encoding' | 'too_large' | 'not_text' }
  /** It could not be read now: it may pass. */
  | { ok: false; kind: 'unavailable'; reason: 'unresolved' | 'timeout' | 'network' | 'server_error' | 'tls_off' };
export type FetchOutcome = { ok: true; body: string; cacheControl: string | undefined } | FetchFailure;

/** `https.request`, as a seam: the tests hand the connection to a server on their machine. */
export type RequestFn = (options: https.RequestOptions, callback: (res: IncomingMessage) => void) => ClientRequest;

const JSON_TYPE = /^application\/(?:[a-z0-9!#$&^_.-]+\+)?json$/;
const isJson = (contentType: string | undefined): boolean => JSON_TYPE.test((contentType ?? '').split(';')[0].trim().toLowerCase());

/**
 * A `lookup` that answers the checked addresses whatever it is asked: the socket connects where the check looked.
 * Node asks for all of them (and tries each in turn, so a host reachable over one family only is still reached)
 * or for one, of a family or of any.
 */
function pinnedTo(addresses: ResolvedAddress[]): NonNullable<https.RequestOptions['lookup']> {
  return ((_hostname: string, options: unknown, callback?: (...args: unknown[]) => void) => {
    const done = typeof options === 'function' ? (options as (...args: unknown[]) => void) : callback!;
    const asked = (typeof options === 'object' && options !== null ? options : {}) as { all?: boolean; family?: number };
    if (asked.all === true) return done(null, addresses.map(({ address, family }) => ({ address, family })));
    const one = addresses.find(({ family }) => !asked.family || family === asked.family) ?? addresses[0];
    done(null, one.address, one.family);
  }) as NonNullable<https.RequestOptions['lookup']>;
}

/** One `GET` to `url`, on a connection to one of `addresses`. Exported for its own test; `fetchDocument` is the way in. */
export function pinnedGet(
  url: URL,
  addresses: ResolvedAddress[],
  options: { request?: RequestFn; signal: AbortSignal; maxBytes: number },
): Promise<FetchOutcome> {
  const { request = https.request, signal, maxBytes } = options;
  return new Promise((resolve) => {
    let settled = false;
    let req: ClientRequest | undefined;
    const settle = (outcome: FetchOutcome) => {
      if (settled) return;
      settled = true;
      req?.destroy();
      resolve(outcome);
    };
    const failed = () => settle({ ok: false, kind: 'unavailable', reason: signal.aborted ? 'timeout' : 'network' });
    try {
      req = request(
        {
          protocol: 'https:',
          hostname: url.hostname,
          port: 443,
          path: url.pathname,
          method: 'GET',
          headers: { accept: 'application/json', 'user-agent': USER_AGENT },
          // The name stays the name (the Host header, the certificate's check); only where the socket goes is pinned.
          lookup: pinnedTo(addresses),
          servername: url.hostname,
          // A connection of its own, closed after: no pooled socket, no proxy taken from the environment.
          agent: false,
          signal,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) return settle({ ok: false, kind: 'refused', reason: 'redirect' });
          if (status === 429 || status >= 500) return settle({ ok: false, kind: 'unavailable', reason: 'server_error' });
          if (status !== 200) return settle({ ok: false, kind: 'refused', reason: 'status' });
          if (!isJson(res.headers['content-type'])) return settle({ ok: false, kind: 'refused', reason: 'content_type' });
          const encoding = res.headers['content-encoding'];
          if (encoding && encoding.toLowerCase() !== 'identity') return settle({ ok: false, kind: 'refused', reason: 'encoding' });
          if (Number(res.headers['content-length']) > maxBytes) return settle({ ok: false, kind: 'refused', reason: 'too_large' });
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) return settle({ ok: false, kind: 'refused', reason: 'too_large' });
            chunks.push(chunk);
          });
          res.on('error', failed);
          res.on('aborted', failed);
          res.on('end', () => {
            let body: string;
            try {
              body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
            } catch {
              return settle({ ok: false, kind: 'refused', reason: 'not_text' });
            }
            const cacheControl = res.headers['cache-control'];
            settle({ ok: true, body, cacheControl: typeof cacheControl === 'string' ? cacheControl : undefined });
          });
        },
      );
      req.on('error', failed);
      req.end();
    } catch {
      // A request that could not even be made.
      failed();
    }
  });
}

/** The DNS, asked from the event loop (`dns.ts`); one for the process. */
const dnsLookup = createDnsLookup();

/**
 * Fetches the document at `url`, which `parseClientIdUrl` has already accepted. Never throws: the outcome says
 * whether the document was read, refused as it is served, or could not be read now.
 */
export async function fetchDocument(
  url: URL,
  options: { lookup?: Lookup; request?: RequestFn; deadlineMs?: number; maxBytes?: number; /** The process's environment, as a seam for its test. */ env?: NodeJS.ProcessEnv } = {},
): Promise<FetchOutcome> {
  // A process told not to verify certificates would take anyone's word for being the client's host.
  if ((options.env ?? process.env).NODE_TLS_REJECT_UNAUTHORIZED === '0') return { ok: false, kind: 'unavailable', reason: 'tls_off' };
  const signal = AbortSignal.timeout(options.deadlineMs ?? FETCH_DEADLINE_MS);
  try {
    const expired = new Promise<'expired'>((resolve) => signal.addEventListener('abort', () => resolve('expired'), { once: true }));
    // The look-up is told of the deadline and stops at it; the race is for one that does not listen.
    const resolution = await Promise.race([resolvePublic(url.hostname, options.lookup ?? dnsLookup, signal), expired]);
    if (resolution === 'expired' || signal.aborted) return { ok: false, kind: 'unavailable', reason: 'timeout' };
    if (!resolution.ok) return resolution.reason === 'not_public' ? { ok: false, kind: 'refused', reason: 'not_public' } : { ok: false, kind: 'unavailable', reason: 'unresolved' };
    return await pinnedGet(url, resolution.addresses, { request: options.request, signal, maxBytes: options.maxBytes ?? MAX_DOCUMENT_BYTES });
  } catch {
    return { ok: false, kind: 'unavailable', reason: 'network' };
  }
}
