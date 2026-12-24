import http from 'node:http';
import https from 'node:https';
import type { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { Router, type Request, type Response } from 'express';
import { ACCESS_WAIT_MS, type AccessHolder } from './access';
import { ONLINE_COPY } from './online';
import { SCRAPERS_SECRET_HEADER, type ScrapersHolder, type SourcesMode, type Switch } from './scrapers';
import { appUpdates } from './updates';

/**
 * The sources' routes the web calls with a relative address (the Python API's, which the online ingress serves). They
 * go to one of two upstreams (spec docs/superpowers/specs/2026-12-12-desktop-self-hosted-sources-design.md §1), as the
 * lawyer chose (G-764, `src/local/scrapers.ts`), never switched here:
 * - **on the computer** (`local`): the scrapers' process the shell starts on 127.0.0.1, with its launch secret;
 * - **online** (`online`, G-659): LexCraft's online server, with the access token the app's shell holds for the
 *   account (`src/local/access.ts`).
 * Before the lawyer chose, as before the choice existed: online when the shell names an origin, else the answer that
 * the text needs the network (spec 2026-11 §6, «What answers where»). `BODY_FIELDS` is in front of both upstreams:
 * only the named fields of a request leave this server (G-621, G-644).
 */
export const NETWORK_COPY = 'Per questo testo serve la rete.';
export const ONLINE_SIGN_IN_COPY = 'Per cercare, accedi a LexCraft online: menu Impostazioni → Accedi a LexCraft online…';
export const BAD_GATEWAY_COPY = 'Risposta inattesa da LexCraft online.';
export const LOCAL_BAD_GATEWAY_COPY = 'Risposta inattesa dalle fonti sul computer.';
export const BAD_REQUEST_COPY = 'Richiesta non valida.';
/** Online chosen, and the account not usable, when the computer is an option too: both ways said (spec §1). */
export const ONLINE_SIGN_IN_OR_LOCAL_COPY = 'Per cercare, accedi a LexCraft online (menu Impostazioni → Accedi a LexCraft online…) oppure scegli di leggere le fonti sul computer (menu Impostazioni → Fonti).';
/** Online chosen, and no online server named to this app: the computer offered, never taken by itself (spec §1). */
export const ONLINE_UNAVAILABLE_COPY = 'LexCraft online non è ancora raggiungibile da questa app: per leggere le fonti scegli «sul computer» (menu Impostazioni → Fonti).';
/** The computer chosen, and the scrapers' process not ready yet (it starts after the window) or restarting. */
export const SOURCES_STARTING_COPY = 'Le fonti sul computer si stanno avviando: riprova tra qualche secondo.';

export const SOURCE_ROUTES = [
  '/fetch_norma_data', '/fetch_article_text', '/stream_article_text', '/fetch_brocardi_info', '/fetch_all_data',
  '/fetch_tree', '/fetch_rubriche', '/fetch_alias_catalog', '/fetch_decision', '/fetch_decision_pdf',
  '/search_decisions', '/search_eu_case_law', '/search_corte_cost_massime', '/fetch_rassegne', '/search_rassegne', '/parse_query',
  '/parse_query_batch', '/fetch_norm_links', '/extract_citations', '/export_pdf', '/fetch_recitals',
  // The reviews' volumes read as books: each its own entry (an entry matches whole segments, so '/fetch_rassegne' does
  // not cover them here, as the ingress's prefix does online).
  '/fetch_rassegne_volumi', '/fetch_rassegne_indice', '/fetch_rassegne_capitolo',
  // The authorities' measures, the Garante privacy and CONSOB (design 2026-12-12-authorities-soft-law §5).
  '/fetch_measure', '/search_measures',
];

/**
 * The core's own reads that no window makes (T216): `/parse_decision` reads «Cass. civ., n. 31310/2024» into a court,
 * a number and a year, when a dossier gets a decision written in words. Read on the computer only: the online ingress
 * does not serve it (it is the core's, online, beside the Python API), so with the sources online the reference is
 * refused with `COMPUTER_NEEDED_COPY`, never sent anywhere. A change here is a security change.
 */
export const CORE_ONLY_ROUTES = ['/parse_decision'];
/** A decision or a measure written in words, with the sources online or not chosen: only the computer reads it. */
export const COMPUTER_NEEDED_COPY = 'Per aggiungere una decisione o un provvedimento scritto a parole scegli di leggere le fonti sul computer (menu Impostazioni → Fonti).';

/**
 * The web's health check, answered here (G-678 §6 #7): forwarded, it told the online server every five minutes that this
 * account's app was open. The answer carries no sources' map, so the web reads the service as up; a source that fails
 * says so when it is asked.
 */
export const HEALTH_ROUTES = ['/health', '/health/detailed'];

/** The alias catalogue (act names), the same for everyone: kept this long after a good answer, so it is asked once a day. */
export const ALIAS_CATALOG_ROUTE = '/fetch_alias_catalog';
export const ALIAS_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
/** A catalogue larger than this is not kept (it is forwarded all the same). */
const ALIAS_CATALOG_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The community, read-only: an article's discussions, its passages' and one discussion (G-659, glosse (b)), and the
 * Forum's Community feed (G-677), GET only, forwarded with the account's token when it holds `community:read`. Never a
 * write: the reader's five have a door of their own (`communityWrites.ts`, G-850), and any other falls through to the
 * app, which answers 503 «sezione online».
 */
export const COMMUNITY_READ_ROUTE = '/api/article-discussions';
const COMMUNITY_READ_PATHS = [COMMUNITY_READ_ROUTE, `${COMMUNITY_READ_ROUTE}/:threadId`];

/**
 * The request headers sent upstream besides `Authorization`: nothing else of the web's request leaves the computer. Not
 * `accept-language` (G-678 §6 #7): the sources answer in Italian whatever it says, and it describes the computer.
 */
const REQUEST_HEADERS = ['content-type', 'accept'];
/** The response headers handed to the web: nothing else of the upstream's answer reaches it. */
const RESPONSE_HEADERS = ['content-type', 'content-disposition', 'content-length', 'cache-control', 'retry-after'];
/** To the upstream's response headers; the body then streams for as long as it takes. */
export const HEADERS_TIMEOUT_MS = 30_000;
/**
 * The same on the computer: there no cache is warm, and a reading that online is served from the server's copy waits
 * for its source here (a large act's index, a court's bundle).
 */
export const LOCAL_HEADERS_TIMEOUT_MS = 90_000;

export interface SourcesForward {
  /** The online origin (`https://host`; a test may name an http one: only the entry point enforces https). */
  origin: string;
  access: AccessHolder;
  headersTimeoutMs?: number;
  /** How long a request without a usable token waits for the shell (`ACCESS_WAIT_MS`); a test shortens it. */
  accessWaitMs?: number;
  /**
   * Where each forward's timing line goes (2a, «scattoso»): stderr by default, which the shell writes to server.log.
   * The line names the route from SOURCE_ROUTES, the outcome and the times; never the rest of the path, the query or
   * a body (G-659, data minimisation).
   */
  log?: (line: string) => void;
  /** Whether a new token opens a connection ahead (2b); on unless a test turns it off to count the upstream's requests. */
  warm?: boolean;
  /** The clock of the alias catalogue's day (`ALIAS_CATALOG_TTL_MS`); a test sets its own. */
  now?: () => number;
  /** What a source says when the account is not usable: `ONLINE_SIGN_IN_COPY`, or with the computer offered. */
  signInCopy?: string;
}

/** The computer's upstream (spec 2026-12-12 §1, §3): the scrapers' process, and the lawyer's choice. */
export interface LocalForward {
  /** Where the process listens and its secret, as the shell said (`scrapers port=… secret=…`); null until it did. */
  scrapers: ScrapersHolder;
  /** The lawyer's choice, read at each request: `local`, `online`, or null before the first start's question. */
  mode: () => SourcesMode | null;
  /** The lawyer's switch for the glosse online (G-764, 13 December 2026), read at each request; null before it. */
  glosse: () => Switch | null;
  headersTimeoutMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/**
 * Whether the glosse may be read online: the lawyer's switch, or, before he answered, wherever the sources are not read
 * on the computer. Publishing asks the same (`communityWrites.ts`).
 */
export function glosseAllowed(local: Pick<LocalForward, 'glosse' | 'mode'> | null | undefined): boolean {
  const switched = local?.glosse() ?? null;
  return switched === 'on' || (switched === null && local?.mode() !== 'local');
}

/**
 * What one forwarder carries: the sources (the default), or the glosse read-only. The glosse are quiet: without a
 * usable token, or refused online (a connection made before the app asked for `community:read`), they answer 503
 * «sezione online», which the web shows as a neutral note, and never ask the shell for a sign-in.
 */
interface ForwardKind {
  routes: readonly string[];
  maxSegments: number;
  quiet: boolean;
  /** Only the named fields go up (the sources): the body rebuilt by `BODY_FIELDS`, no query string. */
  namedFieldsOnly: boolean;
}
const SOURCES_KIND: ForwardKind = { routes: SOURCE_ROUTES, maxSegments: Infinity, quiet: false, namedFieldsOnly: true };
const GLOSSE_KIND: ForwardKind = { routes: [COMMUNITY_READ_ROUTE], maxSegments: 1, quiet: true, namedFieldsOnly: false };
const CORE_ONLY_KIND: ForwardKind = { routes: CORE_ONLY_ROUTES, maxSegments: 0, quiet: false, namedFieldsOnly: true };

/**
 * What each source route reads of its JSON body (services/visualex/app.py and the helpers it hands the body to, read on
 * 8 December 2026), and nothing else goes up (G-678, G-621): a field the web adds later stays on the computer until it
 * is named here. Nested values are rebuilt the same way. A route of SOURCE_ROUTES with no entry sends no body.
 */
type Shape = { [key: string]: true | Shape | [Shape] };
const keys = (...names: string[]): Shape => Object.fromEntries(names.map((name) => [name, true]));
const NORM = keys('act_type', 'act_number', 'date', 'article', 'annex', 'version', 'version_date', 'upcoming', 'parte', 'comma', 'celex_consolidated');
export const BODY_FIELDS: Record<string, Shape> = {
  '/fetch_norma_data': NORM,
  '/fetch_article_text': NORM,
  '/fetch_all_data': NORM,
  '/stream_article_text': { ...NORM, end_line: true },
  '/fetch_brocardi_info': {},
  '/fetch_tree': keys('urn', 'link', 'details', 'return_metadata'),
  '/fetch_rubriche': keys('urn'),
  '/export_pdf': keys('urn'),
  '/fetch_recitals': keys('act_type', 'act_number', 'date'),
  '/fetch_decision': keys('corte', 'numero', 'anno', 'archivio', 'sezione', 'sede', 'regione', 'provvedimento', 'tipo', 'data'),
  '/fetch_decision_pdf': keys('corte', 'archivio', 'numero', 'anno'),
  '/search_decisions': {
    // `corte` and `maschera` (core #898, #899): without them a search of another court went up as the Cassazione's
    ...keys('tema', 'pagina', 'archivio', 'modo', 'anno_dal', 'anno_al', 'corte'),
    norma: keys('tipo_atto', 'numero_articolo', 'numero_atto', 'data'),
    maschera: keys('tutte', 'frase', 'nessuna'),
  },
  '/search_eu_case_law': keys('celex', 'articolo'),
  '/search_corte_cost_massime': keys('urn', 'pagina', 'ruolo'),
  '/fetch_rassegne': keys('urn', 'anno', 'archivio', 'cursor', 'limit', 'q'),
  // `urn` and `anno` are read to be refused: they go up, so the refusal still says so.
  '/search_rassegne': keys('q', 'archivio', 'anno_dal', 'anno_al', 'ordine', 'cursor', 'limit', 'urn', 'anno'),
  // The volumes take no words: `q` and `urn` are read to be refused, as above. The list reads no field of its own.
  '/fetch_rassegne_volumi': keys('q', 'urn'),
  '/fetch_rassegne_indice': keys('volume', 'q', 'urn'),
  '/fetch_rassegne_capitolo': keys('volume', 'sezione', 'q', 'urn'),
  // Every field the API reads, so that its own refusal (a Garante reference with a `tipo`, say) still reaches the user.
  '/fetch_measure': keys('autorita', 'numero', 'data', 'anno', 'tipo', 'docweb', 'pagina'),
  '/search_measures': keys('autorita', 'q', 'tipo', 'dal', 'al', 'pagina'),
  '/parse_query': keys('query', 'q'),
  '/parse_query_batch': keys('queries'),
  '/fetch_norm_links': { pin_day: true, norms: [keys('act_type', 'act_number', 'date', 'article', 'annex')] },
  '/extract_citations': keys('text', 'context_act_type'),
  // The core's own (`CORE_ONLY_ROUTES`), on the computer only: the references as the AI wrote them.
  '/parse_decision': keys('citazioni'),
};
/** The most a source request's body may be: the online ingress takes 1 MB on the sources (`max_size 1MB`). */
export const MAX_FORWARDED_BODY = 1024 * 1024;

/** A list whose items are not all objects: refused, never sent with an item fewer (answers follow the order asked). */
const NOT_A_LIST = Symbol('not a list of objects');

function pickFields(value: unknown, shape: Shape): Record<string, unknown> | undefined | typeof NOT_A_LIST {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(shape)) {
    if (!Object.prototype.hasOwnProperty.call(source, name)) continue;
    const field = source[name];
    if (rule === true) out[name] = field;
    else if (Array.isArray(rule)) {
      // A list of objects, each rebuilt. Anything of another shape goes up as null (the API refuses it), never as
      // it came: what it holds is not a named field.
      if (!Array.isArray(field)) out[name] = null;
      else {
        const items = field.map((item) => pickFields(item, rule[0]));
        if (items.some((item) => item === undefined || item === NOT_A_LIST)) return NOT_A_LIST;
        out[name] = items;
      }
    } else {
      const nested = pickFields(field, rule);
      if (nested === NOT_A_LIST) return NOT_A_LIST;
      out[name] = nested === undefined ? null : nested;
    }
  }
  return out;
}

/** The body to send upstream: the named fields of the JSON the web sent, or null for one that is not a JSON object. */
async function namedBody(req: Request, route: string): Promise<Buffer | null | 'too_large'> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FORWARDED_BODY) return 'too_large';
    chunks.push(chunk);
  }
  const shape = BODY_FIELDS[route];
  if (!shape) return Buffer.alloc(0);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
  const picked = pickFields(parsed, shape);
  return picked === undefined || picked === NOT_A_LIST ? null : Buffer.from(JSON.stringify(picked));
}

function onlineSection(res: Response): void {
  res.status(503).json({ detail: ONLINE_COPY, code: 'online_section' });
}

/** The SOURCE_ROUTES entry a path begins with, or `?`: what the timing line may name of a request. */
function routeOf(originalUrl: string, routes: readonly string[] = SOURCE_ROUTES): string {
  const cut = originalUrl.indexOf('?');
  const lower = (cut === -1 ? originalUrl : originalUrl.slice(0, cut)).toLowerCase();
  return routes.find((entry) => lower === entry || lower.startsWith(`${entry}/`)) ?? '?';
}



const stderrLine = (line: string) => void process.stderr.write(`${line}\n`);

/**
 * The upstream address, built only from constants and checked parts, never from the request's own text: the origin
 * validated at start-up, the entry of SOURCE_ROUTES that the path begins with (taken from the list), the rest of the
 * path only if every segment is made of unreserved characters (so no `%`, no `\`, no `?`, and not `.` or `..`), and
 * the query rebuilt from its parsed pairs. Null when the path is not a source route or its rest is not clean.
 */
const SEGMENT = /^[A-Za-z0-9._~-]+$/;
function upstreamUrl(allowedOrigin: string, originalUrl: string, routes: readonly string[] = SOURCE_ROUTES, maxSegments = Infinity, withQuery = true): string | null {
  const cut = originalUrl.indexOf('?');
  const path = cut === -1 ? originalUrl : originalUrl.slice(0, cut);
  const search = cut === -1 ? '' : originalUrl.slice(cut + 1);
  const lower = path.toLowerCase();
  const route = routes.find((entry) => lower === entry || lower.startsWith(`${entry}/`));
  if (!route) return null;
  let rest = path.slice(route.length);
  if (rest === '/') rest = '';
  if (rest !== '') {
    const segments = rest.slice(1).split('/');
    if (segments.length > maxSegments) return null;
    for (const segment of segments) {
      if (!SEGMENT.test(segment) || segment === '.' || segment === '..') return null;
    }
  }
  const query = withQuery ? new URLSearchParams(search).toString() : '';
  return `${allowedOrigin}${route}${rest}${query ? `?${query}` : ''}`;
}

/**
 * The web's background call (the alias catalogue, at start): without a token it answers the sign-in 503 but never asks
 * the shell for one. Only a lawyer's own action does that. (The health check is answered here: `HEALTH_ROUTES`.)
 */
function isBackground(originalUrl: string): boolean {
  return /^\/fetch_alias_catalog(\/|$)/i.test(originalUrl.split('?')[0]);
}

function signIn(res: Response, copy: string): void {
  res.status(503).json({ detail: copy, code: 'online_sign_in' });
}

function networkNeeded(res: Response): void {
  res.status(503).json({ detail: NETWORK_COPY, code: 'network_needed' });
}

function sourcesStarting(res: Response): void {
  res.setHeader('Retry-After', '3');
  res.status(503).json({ detail: SOURCES_STARTING_COPY, code: 'sources_starting' });
}

function onlineUnavailable(res: Response): void {
  res.status(503).json({ detail: ONLINE_UNAVAILABLE_COPY, code: 'online_unavailable' });
}

/** How long an idle connection to the online server is kept for reuse, and how many are kept at most. */
export const KEEP_ALIVE = { keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 8, maxFreeSockets: 4 } as const;
/** A public, cheap address on the online server, asked to open a connection ahead (2b): its answer is thrown away. */
export const WARM_PATH = '/.well-known/oauth-authorization-server';

/** The alias catalogue of the last good answer, by route (one entry), whichever upstream gave it: the same for all. */
type Catalogues = Map<string, { at: number; type: string; body: Buffer }>;

/** Where one request goes, once the side it goes to has said yes. */
interface Upstream {
  /** `https://host` online, `http://127.0.0.1:<port>` on the computer. */
  origin: string;
  agent: http.Agent;
  /** The credential: the account's Bearer token online, the launch secret on the computer. */
  credential: Record<string, string>;
  headersTimeoutMs: number;
  /**
   * What a refusal of the upstream becomes for the web, which never sees a 401 (it takes one for the end of its
   * session): the outcome for the timing line once it has answered, or null when the status is no refusal.
   */
  refused: (status: number, res: Response) => string | null;
  /**
   * The answer when the upstream cannot be reached (`timedOut` false) or did not send its headers in time (true); the
   * timing line's outcome.
   */
  unreachable: (res: Response, timedOut: boolean) => string;
  /** The words of a 502 (a redirect, an encoding not known here). */
  badGatewayCopy: string;
}

interface Exchange {
  req: Request;
  res: Response;
  kind: ForwardKind;
  route: string;
  catalogues: Catalogues;
  now: () => number;
  /** The timing line's outcome, set when this side answers the web itself. */
  outcome: (text: string) => void;
  /** When the upstream's headers came: the timing line's `headers_ms`. */
  headersAt: () => void;
  counted: (bytes: number) => void;
}

/**
 * Sends one request to the upstream and hands its answer to the web: the address rebuilt from checked parts, only
 * the named request headers and fields, only the named response headers, never a redirect followed, a compressed body
 * decoded. Nothing here logs a query, a body or a credential.
 */
async function relay({ req, res, kind, route, catalogues, now, outcome, headersAt, counted }: Exchange, upstream: Upstream): Promise<void> {
  // The address the web called, rebuilt from checked parts (`upstreamUrl`): the ingress decodes %2f, %5c and %2e, so
  // none may pass, and a path that starts with `//` or names another host is no route of ours.
  // The sources take no query string: what they read is in the body (`BODY_FIELDS`), and nothing else goes up.
  const target = upstreamUrl(upstream.origin, req.originalUrl, kind.routes, kind.maxSegments, !kind.namedFieldsOnly);
  if (target === null) {
    return void res.status(400).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
  }
  const url = new URL(target);
  // A last guard, which holds by construction: the built address is on the upstream's origin.
  if (url.origin !== upstream.origin) {
    return void res.status(400).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
  }

  const headers: Record<string, string> = { ...upstream.credential };
  for (const name of REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === 'string' && value !== '') headers[name] = value;
  }

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  // The sources' body: read whole and rebuilt from its named fields (`BODY_FIELDS`), never piped as the web wrote it.
  let named: Buffer | null = null;
  if (hasBody && kind.namedFieldsOnly) {
    const body = await namedBody(req, route);
    if (body === 'too_large') return void res.status(413).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
    if (body === null) return void res.status(400).json({ detail: BAD_REQUEST_COPY, code: 'bad_request' });
    named = body;
    delete headers['content-type'];
    if (named.length > 0) headers['content-type'] = 'application/json';
    headers['content-length'] = String(named.length);
  }

  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; abort.abort(); }, upstream.headersTimeoutMs);
  // The web gave up: so does the upstream request (a closed response with nothing written back is that case).
  const onClose = () => { if (!res.writableFinished) abort.abort(); };
  res.once('close', onClose);

  let answer: http.IncomingMessage;
  try {
    // node:http(s) on an agent rather than fetch (2b): online the connection stays open between requests, so an
    // article read after a pause does not pay a new TLS handshake through Funnel (0.5-0.9 s measured).
    // Redirects are never followed: node:http(s) does not follow them.
    answer = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === 'https:' ? https : http).request(url, { method: req.method, headers, agent: upstream.agent, signal: abort.signal }, resolve);
      request.once('error', reject);
      if (named) request.end(named);
      else if (hasBody) req.pipe(request);
      else request.end();
    });
  } catch {
    clearTimeout(timer);
    res.off('close', onClose);
    if (!res.destroyed && !res.headersSent) outcome(upstream.unreachable(res, timedOut));
    return;
  }
  clearTimeout(timer);
  headersAt();
  const status = answer.statusCode ?? 502;

  const refusal = upstream.refused(status, res);
  if (refusal !== null) {
    answer.resume();
    res.off('close', onClose);
    return outcome(refusal);
  }
  if (status >= 300 && status < 400) {
    answer.resume();
    res.off('close', onClose);
    return void res.status(502).json({ detail: upstream.badGatewayCopy, code: 'bad_gateway' });
  }
  // A compressed body is handed over decoded, as fetch used to (the web reads it as the type says); an encoding not
  // known here is not passed on as if it were plain.
  const encoding = String(answer.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder: Transform | null =
    encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
      : encoding === 'deflate' ? zlib.createInflate()
        : encoding === 'br' ? zlib.createBrotliDecompress()
          : null;
  if (encoding !== '' && encoding !== 'identity' && decoder === null) {
    answer.resume();
    res.off('close', onClose);
    return void res.status(502).json({ detail: upstream.badGatewayCopy, code: 'bad_gateway' });
  }

  res.status(status);
  // Whatever the upstream says, a forwarded body is never rendered as a page of this origin.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  for (const name of RESPONSE_HEADERS) {
    const value = answer.headers[name];
    if (value === undefined || (name === 'content-length' && decoder)) continue;
    res.setHeader(name, Array.isArray(value) ? value.join(', ') : value);
  }
  // A good catalogue is kept as it reached the web (decoded), unless it is too large.
  const keep: Buffer[] | null = route === ALIAS_CATALOG_ROUTE && req.method === 'GET' && status === 200 ? [] : null;
  let keptBytes = 0;
  const onData = (chunk: Buffer) => {
    counted(chunk.length);
    if (keep) {
      keptBytes += chunk.length;
      if (keptBytes <= ALIAS_CATALOG_MAX_BYTES) keep.push(chunk);
    }
  };
  try {
    if (decoder) {
      decoder.on('data', onData);
      await pipeline(answer, decoder, res);
    } else {
      answer.on('data', onData);
      await pipeline(answer, res);
    }
    if (keep && keptBytes <= ALIAS_CATALOG_MAX_BYTES) {
      const type = answer.headers['content-type'];
      catalogues.set(route, { at: now(), type: typeof type === 'string' ? type : 'application/json', body: Buffer.concat(keep) });
    }
  } catch {
    // The upstream broke off after the headers, or the web went away: the response is already under way, so end it.
    res.destroy();
  } finally {
    res.off('close', onClose);
  }
}

type Handler = (req: Request, res: Response) => Promise<void>;

/**
 * The part every forward shares, whichever side it goes to: the alias catalogue kept a day, and the timing line (2a,
 * «scattoso»), which names the route from SOURCE_ROUTES, the outcome and the times, and the side when it is the
 * computer; never the rest of the path, the query or a body (G-659, data minimisation).
 */
function timed(kind: ForwardKind, catalogues: Catalogues, log: (line: string) => void, now: () => number, via: string,
  go: (exchange: Exchange) => Promise<void>): Handler {
  return async (req, res) => {
    const started = performance.now();
    const route = routeOf(req.originalUrl, kind.routes);
    // One entry: the query does not go up, so every address of the route is the same answer.
    const kept = route === ALIAS_CATALOG_ROUTE && req.method === 'GET' ? catalogues.get(route) : undefined;
    if (kept && now() - kept.at < ALIAS_CATALOG_TTL_MS) {
      res.status(200).setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('content-type', kept.type);
      log(`[lexcraft] source GET ${route} 200(kept) headers_ms=- total_ms=0 bytes=${kept.body.length}${via}`);
      return void res.end(kept.body);
    }
    let headersMs: number | null = null;
    let bytes = 0;
    let outcome = '';
    let logged = false;
    const timing = (how: 'finish' | 'close') => {
      if (logged) return;
      logged = true;
      const total = Math.round(performance.now() - started);
      const headers = headersMs === null ? '-' : String(headersMs);
      log(`[lexcraft] source ${req.method} ${route} ${outcome || (how === 'close' && !res.headersSent ? 'gone' : res.statusCode)} headers_ms=${headers} total_ms=${total} bytes=${bytes}${how === 'close' && !res.writableFinished ? ' aborted' : ''}${via}`);
    };
    res.once('finish', () => timing('finish'));
    res.once('close', () => timing('close'));
    await go({
      req, res, kind, route, catalogues, now,
      outcome: (text) => { outcome = text; },
      headersAt: () => { headersMs = Math.round(performance.now() - started); },
      counted: (n) => { bytes += n; },
    });
  };
}

/**
 * The online side (G-659): the account's token, asked of the shell when missing. The answer to the web is never 401,
 * and nothing here logs a query, a body or the token.
 */
function onlineForwarder({ origin, access, headersTimeoutMs = HEADERS_TIMEOUT_MS, accessWaitMs = ACCESS_WAIT_MS, log = stderrLine, warm: warmAhead = true, now = Date.now, signInCopy = ONLINE_SIGN_IN_COPY }: SourcesForward, catalogues: Catalogues) {
  const allowedOrigin = new URL(origin).origin;
  const secure = allowedOrigin.startsWith('https:');
  const agent = secure ? new https.Agent(KEEP_ALIVE) : new http.Agent(KEEP_ALIVE);
  // At each new token (sign-in, and the shell's refresh every few minutes) a connection is opened ahead, so the first
  // search after a pause finds it ready. Nothing of the account goes with it: no token, no cookie, a public address.
  if (warmAhead) access.onSet(() => {
    const warm = (secure ? https : http).get(`${allowedOrigin}${WARM_PATH}`, { agent, timeout: 10_000 }, (answer) => answer.resume());
    warm.on('timeout', () => warm.destroy());
    warm.on('error', () => undefined);
  });
  // One agent and one warm-up for both kinds: the sources and the glosse go to the same origin.
  return (kind: ForwardKind = SOURCES_KIND): Handler => timed(kind, catalogues, log, now, '', async (exchange) => {
    const { req, res, outcome } = exchange;
    let held = access.current();
    if (!held.ok && !isBackground(req.originalUrl) && !(kind.quiet && !access.renewalMayCome())) {
      // The shell renews only when asked (G-678 §6 #4): the request waits for its answer, a renewal or signed out, for
      // ACCESS_WAIT_MS at most, and no longer than the web waits for it. The glosse ask quietly (never a sign-in), and
      // nothing at all once the lawyer signed out; a source then asks for the sign-in and answers at once.
      access.needed(kind.quiet ? 'quiet' : held.reason);
    }
    if (!held.ok && !isBackground(req.originalUrl) && access.renewalMayCome()) {
      const gaveUp = new AbortController();
      const onGone = () => { if (!res.writableFinished) gaveUp.abort(); };
      res.once('close', onGone);
      const waited = await access.waitForChange(accessWaitMs, gaveUp.signal);
      res.off('close', onGone);
      // The web gave up while waiting: nothing goes upstream (the timing line said `gone`).
      if (gaveUp.signal.aborted) return;
      held = waited.access;
      // No word from the shell in time: its renewal is stuck on the network, the lawyer is still signed in.
      if (!held.ok && !waited.answered) {
        outcome(kind.quiet ? '503:online_section(wait)' : '503:network_needed(wait)');
        return kind.quiet ? onlineSection(res) : networkNeeded(res);
      }
    }
    if (!held.ok) {
      if (kind.quiet) {
        outcome('503:online_section');
        return onlineSection(res);
      }
      outcome(`503:online_sign_in(${held.reason})`);
      return signIn(res, signInCopy);
    }
    await relay(exchange, {
      origin: allowedOrigin,
      agent,
      credential: { authorization: `Bearer ${held.token}` },
      headersTimeoutMs,
      badGatewayCopy: BAD_GATEWAY_COPY,
      unreachable: (answerRes) => {
        networkNeeded(answerRes);
        return '503:network_needed';
      },
      refused: (status, answerRes) => {
        // The glosse refused online (a connection made before the app asked for `community:read`): quiet, and no
        // sign-in asked for.
        if (kind.quiet && (status === 401 || status === 403)) {
          onlineSection(answerRes);
          return `503:online_section(${status})`;
        }
        if (status === 401) {
          access.needed('refused');
          signIn(answerRes, signInCopy);
          return '503:online_sign_in(refused)';
        }
        return null;
      },
    });
  });
}

/**
 * The computer's side (spec 2026-12-12 §1, §3): the scrapers' process on 127.0.0.1, the launch secret on every
 * request, the same named fields as online. Its refusal (401: the process has another secret, a restart the shell
 * has not told yet) and its absence are «starting», never a sign-in.
 */
function localForwarder({ scrapers, headersTimeoutMs = LOCAL_HEADERS_TIMEOUT_MS, log = stderrLine, now = Date.now }: LocalForward, catalogues: Catalogues, kind: ForwardKind = SOURCES_KIND): Handler {
  // A connection per request: nothing on the computer is worth keeping one open for, and a kept one could meet the
  // process's own close of it.
  const agent = new http.Agent({ keepAlive: false, maxSockets: 16 });
  return timed(kind, catalogues, log, now, ' via=local', async (exchange) => {
    const held = scrapers.current();
    if (!held) {
      exchange.outcome('503:sources_starting');
      return sourcesStarting(exchange.res);
    }
    await relay(exchange, {
      origin: `http://127.0.0.1:${held.port}`,
      agent,
      credential: { [SCRAPERS_SECRET_HEADER]: held.secret },
      headersTimeoutMs,
      badGatewayCopy: LOCAL_BAD_GATEWAY_COPY,
      // The process is not there (stopped, or restarting): the shell starts it again and says so. A process that is
      // there and kept a reading past the time waited for its source: the source is what did not answer.
      unreachable: (answerRes, timedOut) => {
        if (timedOut) {
          networkNeeded(answerRes);
          return '503:network_needed(timeout)';
        }
        sourcesStarting(answerRes);
        return '503:sources_starting(unreachable)';
      },
      refused: (status, answerRes) => {
        if (status !== 401) return null;
        sourcesStarting(answerRes);
        return '503:sources_starting(refused)';
      },
    });
  });
}

// The core's version, written into the bundle by `scripts/build-local.mjs` from `version.txt`; absent when the server runs
// from its sources (the tests, a development run).
declare const __LEXCRAFT_CORE_VERSION__: string | undefined;
const CORE_VERSION = typeof __LEXCRAFT_CORE_VERSION__ === 'string' ? __LEXCRAFT_CORE_VERSION__ : null;
const DOTTED = /^\d+\.\d+\.\d+(?:[-+][\w.]+)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What «Impostazioni → Informazioni» shows in the app (Guglielmo, 17 Dec 2026: «sarebbe ottimo vedere la versione
 * dell'app e i changelog»). The shell sets, at launch, LEXCRAFT_APP_VERSION (its own version, `0.4.2`) and
 * LEXCRAFT_APP_BUILT (the day it was built, `2026-12-17`); the core's version is the bundle's. Anything that is not a
 * version or a day is left out, never echoed. `updates`: this build updates itself, so the page offers «Cerca
 * aggiornamenti» (`updates.ts`).
 */
export function localAbout(env: NodeJS.ProcessEnv = process.env, core: string | null = CORE_VERSION) {
  const app = env.LEXCRAFT_APP_VERSION && DOTTED.test(env.LEXCRAFT_APP_VERSION) ? env.LEXCRAFT_APP_VERSION : null;
  const built = env.LEXCRAFT_APP_BUILT && DAY.test(env.LEXCRAFT_APP_BUILT) ? env.LEXCRAFT_APP_BUILT : null;
  return { app, built, core: core && DOTTED.test(core) ? core : null, updates: appUpdates(env) };
}

/** The app's `/version`: its own version, no git (a release is not a checkout), in the online answer's shape. */
export function localVersion(version: string, about = localAbout()) {
  const unknown = 'unknown';
  return {
    // The product's version, which the users' notes are named after (the web's «Novità», `useVersionCheck`): the core's,
    // else what the caller passed. The app's own is in `app.app`.
    version: about.core ?? version,
    // The shape of the online `/version` stays: the web reads `git.branch` and `git.commit.hash`.
    git: { branch: 'local', commit: { hash: unknown, hash_full: unknown, author: unknown, date: unknown, message: unknown } },
    changelog: [],
    // The desktop app's own: the web draws «LexCraft 0.4.2» and its parts from here, never «local» or «unknown».
    app: about,
  };
}

export function localSources(version: string, forward?: SourcesForward | null, local?: LocalForward | null): Router {
  const router = Router();
  // The shape of the online `/version` (Python's): the web's settings check `git.branch` and `git.commit.hash` and show
  // «Impossibile caricare le informazioni» for anything else (Guglielmo, 16 Dec 2026: `commit` was a bare string).
  router.get('/version', (_req: Request, res: Response) => void res.json(localVersion(version)));
  router.get(HEALTH_ROUTES, (_req: Request, res: Response) => void res.json({ status: 'ok', local: true }));
  const catalogues: Catalogues = new Map();
  const online = forward ? onlineForwarder(local && !forward.signInCopy ? { ...forward, signInCopy: ONLINE_SIGN_IN_OR_LOCAL_COPY } : forward, catalogues) : null;
  const sources = online ? online(SOURCES_KIND) : null;
  const onComputer = local ? localForwarder(local, catalogues) : null;
  router.use(SOURCE_ROUTES, (req: Request, res: Response) => {
    // The lawyer's choice (G-764), never changed here. Before it is made, as before it existed: online when the shell
    // names an origin, else the network is needed.
    const mode = local?.mode() ?? null;
    if (mode === 'local' && onComputer) return void onComputer(req, res);
    if (mode === 'online' && !sources) return void onlineUnavailable(res);
    if (sources) return void sources(req, res);
    return void networkNeeded(res);
  });
  // The community's readings, GET only (`:threadId` covers the feed): every write falls through to the app's 503
  // «sezione online». Read online only when the lawyer's switch says so (a glossa's request names the article read);
  // before he answered, as before the switch existed, except with the computer chosen for the sources, where nothing
  // but their requests leaves it (spec §1's table). Otherwise the web shows its quiet «sezione online».
  if (online) {
    const glosse = online(GLOSSE_KIND);
    router.get(COMMUNITY_READ_PATHS, (req: Request, res: Response) => {
      if (!glosseAllowed(local)) return void onlineSection(res);
      return void glosse(req, res);
    });
  }
  return router;
}

/**
 * The core's own reads in local mode (T216, spec 2026-12-21-local-mcp-sources-design §4): what `postLegalApi` asks when
 * a dossier gets a norm or a decision written in words, an entry's text is read, or the Massimario is opened. The
 * window's routes and switch (`localSources`), `POST` only, plus `CORE_ONLY_ROUTES` on the computer. Served only on
 * the core's internal listener (`coreReads.ts`), never on the window's port.
 */
export function coreSources(forward?: SourcesForward | null, local?: LocalForward | null): Router {
  const router = Router();
  const onComputer = local ? localForwarder(local, new Map(), CORE_ONLY_KIND) : null;
  router.post(CORE_ONLY_ROUTES, (req: Request, res: Response) => {
    if (local?.mode() === 'local' && onComputer) return void onComputer(req, res);
    if (!local && !forward) return void networkNeeded(res);
    return void res.status(503).json({ detail: COMPUTER_NEEDED_COPY, code: 'computer_needed' });
  });
  const sources = localSources('core', forward, local);
  router.post(SOURCE_ROUTES, (req: Request, res: Response, next) => void sources(req, res, next));
  return router;
}
