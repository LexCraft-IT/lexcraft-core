import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { isCalculator, writesFile } from './calculators/catalog';
import type { McpCalculator } from './calculators/routes';
import { FileAskRefused, type McpFileRequests } from './mcpFiles';

/**
 * The private channel between the lawyer's AI application and his Work (spec
 * docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §3, §5, §8).
 *
 * The AI application launches lexcraft-mcp's local entry over stdio; that process reaches this server on a listener
 * of its own: a Unix socket in the data folder (macOS, Linux) or a named pipe (Windows), never the window's TCP port,
 * so no web page can reach it at all. On it:
 * - a connection token (`Authorization: Bearer`), whose SHA-256 only is kept, one per connected application;
 * - no browser's header (`Origin`, `Cookie`, `Referer`, any `Sec-Fetch-*`);
 * - a fixed allow-list of Work's routes (`MCP_ROUTES`) and of the sources' reads (`MCP_SOURCE_ROUTES`): the member's
 *   claim, the account, the trash's emptying and everything else answer 404; a connection made «Solo leggere» is let
 *   through for the reads only (Work's `GET`, the sources);
 * - every `DELETE` and every write of the rules, the holidays and the lists (`CONFIRMED`) carries a ticket of the
 *   user's yes, which the MCP process records first (`EVENTS_PATH`): without one, 428;
 * - a file of the computer comes in only by `FILES_PATH`: the application names it, the lawyer says yes in the app's
 *   own dialog, and only then is it read (`mcpFiles.ts`, G-726). Work's own upload routes are not on the list;
 * - per connection, 20 deletions a day and 120 requests a minute: the app's own limits count per account, and the
 *   window must keep its share of them;
 * - the request runs as the local profile, with the change log's source `mcp`, and leaves one typed event
 *   (`WorkMcpEvent`), with no value of the request or the answer.
 *
 * Connecting is the shell's: the page asks (`POST /api/local/mcp/connect`), the server tells the shell
 * (`LEXCRAFT_MCP_CONNECT`), the shell asks the lawyer in a native dialog, makes the token, writes it in the
 * application's configuration and gives the server its hash on stdin (`mcp-grant=`). The token never reaches this
 * process, the page, a log or the file.
 */

/** The AI applications the shell configures (T214 adds every one it finds); `other`: the lawyer copies the entry. */
export const MCP_CLIENTS = ['claude-desktop', 'claude-code', 'cursor', 'vscode', 'windsurf', 'codex', 'gemini', 'lm-studio', 'other'] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];
const isClient = (value: unknown): value is McpClient => typeof value === 'string' && (MCP_CLIENTS as readonly string[]).includes(value);
/** What a connection may do, as the lawyer chose it (G-715): everything he does, or only read. */
export const MCP_ACCESS = ['full', 'read'] as const;
export type McpAccess = (typeof MCP_ACCESS)[number];
const isAccess = (value: unknown): value is McpAccess => typeof value === 'string' && (MCP_ACCESS as readonly string[]).includes(value);

/** How long the shell has to answer a connection asked from the page. */
export const PENDING_MS = 10 * 60 * 1000;
/** At most one request from the page per this window, whatever the client: the dialog is not a toy for scripts. */
export const CONNECT_WINDOW_MS = 2_000;
export const DELETES_PER_DAY = 20;
/** Below the app's own limits per account in local mode (1500 requests, 1000 writes a minute), which the window shares. */
export const REQUESTS_PER_MINUTE = 120;
/** `lastUsedAt` is written at most this often per connection. */
export const TOUCH_MS = 10 * 60 * 1000;
/** The token's shape, as the shell makes it: 32 random bytes, base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** A request id this server made, as the shell echoes it. */
const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;
const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** How long a ticket of the user's yes is good for, and how many a connection may hold at once. */
export const TICKET_MS = 2 * 60 * 1000;
export const TICKETS_PER_CONNECTION = 30;

// --- The allow-list ------------------------------------------------------------------------------------------------

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const READS = [
  '/status', '/classes', '/registers', '/org', '/members', '/groups', '/holidays', '/lists/:list', '/task-templates',
  '/practices', '/practices/:code', '/practices/:code/parties', '/practices/:code/accounts',
  '/proceedings', '/proceedings/:code',
  '/events', '/events/:code', '/events/:code/task-proposals',
  '/impegni', '/impegni/:id', '/tasks/assignees',
  '/alerts', '/alerts/missed',
  '/views/week', '/views/month', '/views/acts', '/views/alarms', '/views/practice/:code', '/views/person/:id',
  '/views/area/:area', '/views/hours', '/views/to-bill', '/views/fees',
  '/rules', '/rules/:code', '/rules/:code/preview',
  '/subjects', '/subjects/duplicates', '/subjects/:id',
  '/entries', '/fee-documents', '/fee-documents/:id', '/collections',
  '/diary',
  // A practice's documents (B2): the list, the card and the summary are rows like the others; the content is read only
  // as text, by a route and a tool of its own (G-716). The file itself (`/content`) and the page's preview are not here.
  '/documents', '/documents/:id', '/documents/:id/text', '/practices/:code/documents/summary',
];
/** The firm's settings (G-719, «G-674 alla lettera»): all but the member's claim, which says who the account is. */
const SETTINGS: ReadonlyArray<{ method: Method; route: string }> = [
  { method: 'PATCH', route: '/org' },
  { method: 'POST', route: '/members' },
  { method: 'PATCH', route: '/members/:id' },
  { method: 'DELETE', route: '/members/:id' },
  { method: 'PUT', route: '/groups' },
  { method: 'PUT', route: '/task-templates' },
  { method: 'PUT', route: '/holidays' },
  { method: 'PUT', route: '/lists/:list' },
  { method: 'POST', route: '/rules' },
  { method: 'PATCH', route: '/rules/:code' },
  { method: 'DELETE', route: '/rules/:code' },
  { method: 'POST', route: '/rules/:code/restore' },
  { method: 'POST', route: '/rules/:code/validate' },
  { method: 'POST', route: '/alerts/:id/snooze' },
  { method: 'POST', route: '/alerts/missed/seen' },
];
const CREATES = [
  '/practices', '/practices/:code/restore', '/proceedings', '/proceedings/:code/restore',
  '/events', '/events/:code/restore', '/events/:code/done', '/events/:code/held', '/events/:code/postpone',
  '/events/:code/recheck', '/events/:code/payment', '/events/:code/tasks',
  '/impegni', '/impegni/:id/complete', '/tasks/:id/assignee',
  '/subjects', '/subjects/:id/restore', '/subjects/:id/merge', '/practices/:code/parties',
  '/entries', '/entries/:id/restore',
  '/fee-documents', '/fee-documents/:id/take', '/fee-documents/:id/issue', '/fee-documents/:id/reopen', '/fee-documents/:id/restore',
  '/collections', '/collections/:id/restore',
  '/documents/:id/restore',
  '/diary',
];
/** The rows the AI may change and send to the trash: the same set. */
const ROWS = [
  '/practices/:code', '/proceedings/:code', '/events/:code', '/impegni/:id', '/subjects/:id', '/parties/:id', '/entries/:id',
  '/fee-documents/:id', '/collections/:id', '/documents/:id',
];

/**
 * The routes of `/api/work` the channel serves (spec §4.2), method and pattern. A change here is a security change.
 * Left out on purpose (spec §4.3): a member's claim; a document's file and preview, its import and new versions
 * (they have a door of their own, `FILES_PATH`, behind the lawyer's yes), and its deletion for good.
 */
export const MCP_ROUTES: ReadonlyArray<{ method: Method; route: string }> = [
  ...READS.map((route) => ({ method: 'GET' as const, route })),
  ...CREATES.map((route) => ({ method: 'POST' as const, route })),
  ...ROWS.map((route) => ({ method: 'PATCH' as const, route })),
  { method: 'PUT', route: '/practices/:code/parties/order' },
  ...ROWS.map((route) => ({ method: 'DELETE' as const, route })),
  ...SETTINGS,
];

/**
 * The sources' reads (spec 2026-12-21-local-mcp-sources-design §3, T214): `POST` on these paths of the server's root,
 * exactly, and nothing under them. `POST` because the body carries the reference; each is a read, so a «Solo
 * leggere» connection is let through for them. They reach `localSources` (`sources.ts`, the listener's `sources`, built
 * by `main.ts` with the window's switch and account) as the window's requests do:
 * the lawyer's switch decides where the text is read, and `BODY_FIELDS` what leaves the computer. A change here is a
 * security change.
 */
export const MCP_SOURCE_ROUTES = [
  '/parse_query', '/fetch_article_text', '/search_decisions', '/fetch_decision', '/search_eu_case_law',
  '/fetch_rassegne_volumi', '/fetch_rassegne_indice', '/fetch_rassegne_capitolo', '/search_measures', '/fetch_measure',
] as const;

/**
 * The study dossiers' routes (spec 2026-12-21-local-mcp-sources-design §2–3, phase 2, T216), under `/api`: what the
 * dossier tools ask, and nothing else. A request on them carries the connection to `authenticate`
 * (`middleware/channelDelegation.ts`), so the core treats it as a connected application online: study dossiers only
 * (`practiceGate`, `listDossiers`, `refusePracticeKind`), notes proposed, deletions with its name. Left out: a dossier's
 * update and deletion for good, its entries' edits and moves, the import, the sharing and the publishing, the
 * snapshots, the trash's list, restore and emptying. A change here is a security change.
 */
export const MCP_STUDY_ROUTES: ReadonlyArray<{ method: Method; route: string }> = [
  { method: 'GET', route: '/dossiers' },
  { method: 'GET', route: '/dossiers/:id' },
  { method: 'GET', route: '/dossiers/:id/items/:itemId/text' },
  // Phase 3: the lawyer's own marks on an entry, read-only (the route answers only the desktop app's AI applications),
  // and a gloss proposed on a passage the AI quotes, which the server places in the text (rule 23, `locateQuote`) and
  // the lawyer validates; never a coloured mark (G-383).
  { method: 'GET', route: '/dossiers/:id/items/:itemId/segni' },
  { method: 'POST', route: '/dossiers/:id/items/:itemId/glosses' },
  { method: 'POST', route: '/dossiers' },
  { method: 'POST', route: '/dossiers/:id/norms' },
  { method: 'POST', route: '/dossiers/:id/decisions' },
  { method: 'POST', route: '/dossiers/:id/notes' },
  { method: 'POST', route: '/dossiers/:id/trash-items' },
  { method: 'POST', route: '/dossiers/:id/trash' },
];
/** How a study route is named in the channel's log and in `CONFIRMED_WRITES`: its whole path. */
const STUDY_PREFIX = '/api';
/** The study routes that send to the trash: confirmed, and counted with the day's deletions. */
const STUDY_TRASH = new Set([`POST ${STUDY_PREFIX}/dossiers/:id/trash-items`, `POST ${STUDY_PREFIX}/dossiers/:id/trash`]);

/**
 * The writes that wait for the user's yes, as a deletion does (spec §6, G-719): every `DELETE`; the rules', the
 * holidays' and the lists' writes, which move every term they compute; and the writes that trash rows or change who
 * sees what without a `DELETE` (the attack review of 8 December): a subjects' merge (the clashing parties go to the
 * trash), the whole set of groups or of task templates (those left out go to the trash), a member's change (role,
 * state).
 */
const CONFIRMED_WRITES = new Set([
  'PUT /holidays', 'PUT /lists/:list',
  'POST /subjects/:id/merge', 'PUT /groups', 'PUT /task-templates', 'PATCH /members/:id',
  // A study dossier's entries, or the whole dossier, to the trash (T216), as Work's rows.
  ...STUDY_TRASH,
]);
export function isConfirmed(method: string, route: string): boolean {
  if (method === 'DELETE') return true;
  if (CONFIRMED_WRITES.has(`${method} ${route}`)) return true;
  return route === '/rules' || route.startsWith('/rules/:code') ? method !== 'GET' : false;
}

/** A path segment the channel lets through: a code, an id, a word. No `%`, no dot first, nothing else. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

export interface Matched {
  route: string;
  /** The code or id the path names, when it names one. */
  target: string | null;
  /** A read, whatever its method: a `GET` of Work, or a source's `POST`. */
  read: boolean;
  /** A study dossier's route (`MCP_STUDY_ROUTES`): the request carries the connection to `authenticate`. */
  study?: boolean;
  /** A move to the trash without a `DELETE` (a study dossier's): logged and counted as a deletion. */
  deletes?: boolean;
}

/** The entry of `routes` whose pattern the segments fit, with the first `:param`'s segment. */
function fit(routes: ReadonlyArray<{ method: Method; route: string }>, method: string, segments: string[]): { route: string; target: string | null } | null {
  for (const entry of routes) {
    if (entry.method !== method) continue;
    const pattern = entry.route.slice(1).split('/');
    if (pattern.length !== segments.length) continue;
    let target: string | null = null;
    const fits = pattern.every((part, at) => {
      if (part.startsWith(':')) {
        target ??= segments[at];
        return true;
      }
      return part === segments[at];
    });
    if (fits) return { route: entry.route, target };
  }
  return null;
}

/** The allow-list's entry for a request, or null. `path` is the raw path, before any decoding. */
export function matchRoute(method: string, rawPath: string): Matched | null {
  if (method === 'POST' && (MCP_SOURCE_ROUTES as readonly string[]).includes(rawPath)) return { route: rawPath, target: null, read: true };
  const prefix = '/api/work/';
  if (rawPath.startsWith(`${STUDY_PREFIX}/dossiers`)) {
    const segments = rawPath.slice(`${STUDY_PREFIX}/`.length).split('/');
    if (!segments.every((segment) => SEGMENT.test(segment))) return null;
    const found = fit(MCP_STUDY_ROUTES, method, segments);
    if (!found) return null;
    const route = `${STUDY_PREFIX}${found.route}`;
    return { route, target: found.target, read: method === 'GET', study: true, deletes: STUDY_TRASH.has(`${method} ${route}`) };
  }
  if (!rawPath.startsWith(prefix)) return null;
  const segments = rawPath.slice(prefix.length).split('/');
  if (!segments.every((segment) => SEGMENT.test(segment))) return null;
  const found = fit(MCP_ROUTES, method, segments);
  return found ? { ...found, read: method === 'GET' } : null;
}

// --- The store, which the local file holds (src/work/mcp.ts) ---------------------------------------------------------

export interface McpConnectionRow {
  id: string;
  client: McpClient;
  access: McpAccess;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export type McpEventKind = 'read' | 'write' | 'delete' | 'confirm';
export type McpOutcome = 'ok' | 'refused' | 'failed' | 'rate_limited' | ConfirmStep;
export const CONFIRM_STEPS = ['confirm_asked', 'confirm_accepted', 'confirm_declined', 'confirm_expired', 'confirm_refused'] as const;
export type ConfirmStep = (typeof CONFIRM_STEPS)[number];

export interface McpEventInput {
  at: Date;
  connectionId: string;
  tool: string | null;
  kind: McpEventKind;
  outcome: McpOutcome;
  error?: string | null;
  status?: number | null;
  method?: string | null;
  route?: string | null;
  target?: string | null;
  durationMs?: number | null;
}

export interface McpStore {
  /** A new live connection for `client`; the live one it had before, if any, is revoked in the same write. */
  grant(client: McpClient, access: McpAccess, tokenHash: string, at: Date): Promise<McpConnectionRow>;
  /** The live connection whose token has this hash. */
  findLive(tokenHash: string): Promise<{ id: string; client: McpClient; access: McpAccess } | null>;
  touch(id: string, at: Date): Promise<void>;
  listLive(): Promise<McpConnectionRow[]>;
  /** The token hashes of the live connections, for the server's proof (`HELLO_PATH`). */
  liveTokenHashes(): Promise<string[]>;
  /** Revokes a live connection: its client, or null when there was none. */
  revoke(id: string, at: Date): Promise<McpClient | null>;
  countLive(): Promise<number>;
  record(event: McpEventInput): Promise<void>;
  /** The deletions a connection made since `since` that went through. */
  deletesSince(connectionId: string, since: Date): Promise<number>;
  /** The Windows pipe's name, made once and kept in the file. */
  pipeName(): Promise<string>;
}

export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/**
 * The server's proof that it is this app, before the MCP process sends its token (the attack review of 8 December:
 * on Windows another user of the computer could create the named pipe while the app is closed, and receive the token
 * and what the AI writes). The MCP process names its connection by a hint that tells nothing of the token
 * (`SHA-256("lexcraft-mcp-hint:" + SHA-256(token))`) and sends a nonce; only a server that holds the token's hash can
 * answer `HMAC-SHA256(SHA-256(token), "lexcraft-mcp-server:" + nonce)`.
 */
export const tokenHint = (tokenHash: string): string => crypto.createHash('sha256').update(`lexcraft-mcp-hint:${tokenHash}`).digest('hex');
export const serverProof = (tokenHash: string, nonce: string): string =>
  crypto.createHmac('sha256', tokenHash).update(`lexcraft-mcp-server:${nonce}`).digest('hex');
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const HINT = /^[0-9a-f]{64}$/;

// --- The lines with the shell ----------------------------------------------------------------------------------------

export type McpLine =
  | { kind: 'grant'; request: string; client: McpClient; access: McpAccess; hash: string }
  | { kind: 'deny'; request: string }
  | { kind: 'revoke'; connection: string };

/**
 * A stdin line of the shell about a connection (contract in `main.ts`): `mcp-grant=<request> client=<client>
 * access=<full|read> hash=<64 hex>` once the lawyer said yes, `mcp-deny=<request>` when he said no,
 * `mcp-revoke=<connection>` when the shell could not write the application's configuration. Anything else is null.
 */
export function parseMcpLine(line: string): McpLine | null {
  const text = line.trim();
  const grant = /^mcp-grant=(\S+) client=(\S+) access=(\S+) hash=([0-9a-f]{64})$/.exec(text);
  if (grant && REQUEST_ID.test(grant[1]) && isClient(grant[2]) && isAccess(grant[3])) {
    return { kind: 'grant', request: grant[1], client: grant[2], access: grant[3], hash: grant[4] };
  }
  const deny = /^mcp-deny=(\S+)$/.exec(text);
  if (deny && REQUEST_ID.test(deny[1])) return { kind: 'deny', request: deny[1] };
  const revoke = /^mcp-revoke=(\S+)$/.exec(text);
  if (revoke && CONNECTION_ID.test(revoke[1])) return { kind: 'revoke', connection: revoke[1] };
  return null;
}

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');

export interface McpChannelOptions {
  store: McpStore;
  /** Writes a line to the shell (stdout, newline included). */
  write: (line: string) => void;
  /** Where the MCP process finds the listener: the socket's path or the pipe's name. */
  address: () => Promise<string>;
  /** Called after a grant or a revocation, with how many live connections there are now. */
  onLiveCount?: (count: number) => void;
  /**
   * Whether the file is ready (the gate of Work's one-time steps): a grant waits for it, and none is written on a file
   * whose step failed. Ready at once when absent.
   */
  ready?: () => Promise<boolean>;
  now?: () => number;
}

/**
 * The connections' bookkeeping: what the page asked, what the shell answered, the revocations. One pending request per
 * client; a request id is answered once (a replayed line finds nothing).
 */
export class McpChannel {
  private readonly pending = new Map<string, { client: McpClient; access: McpAccess; until: number }>();
  private lastAskedAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;

  constructor(private readonly options: McpChannelOptions) {
    this.now = options.now ?? Date.now;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.pending) if (entry.until < now) this.pending.delete(id);
  }

  /** The page asked to connect `client` with `access`: the shell is told. Null when asked too soon after the last one. */
  ask(client: McpClient, access: McpAccess = 'full'): string | null {
    this.sweep();
    const now = this.now();
    if (now - this.lastAskedAt < CONNECT_WINDOW_MS) return null;
    this.lastAskedAt = now;
    for (const [id, entry] of this.pending) if (entry.client === client) this.pending.delete(id);
    const request = crypto.randomBytes(16).toString('base64url');
    this.pending.set(request, { client, access, until: now + PENDING_MS });
    this.options.write(`LEXCRAFT_MCP_CONNECT request=${request} client=${client} access=${access}\n`);
    return request;
  }

  pendingClients(): McpClient[] {
    this.sweep();
    return [...new Set([...this.pending.values()].map((entry) => entry.client))];
  }

  /**
   * A stdin line, already parsed. A grant that is not kept (it answers nothing pending: expired, replaced by a newer
   * request, answered already; or the file could not take it) is told to the shell as `LEXCRAFT_MCP_REFUSED`, so it
   * takes out of the application's configuration the token it wrote. False when nothing was granted.
   */
  async apply(line: McpLine): Promise<boolean> {
    if (line.kind === 'revoke') return this.revoke(line.connection);
    this.sweep();
    const entry = this.pending.get(line.request);
    this.pending.delete(line.request);
    if (line.kind === 'deny') return entry !== undefined;
    const refused = () => {
      this.options.write(`LEXCRAFT_MCP_REFUSED request=${line.request}\n`);
      return false;
    };
    if (!entry || entry.client !== line.client || entry.access !== line.access) return refused();
    let row: McpConnectionRow;
    try {
      if (!(await (this.options.ready?.() ?? Promise.resolve(true)))) return refused();
      row = await this.options.store.grant(line.client, line.access, line.hash, new Date(this.now()));
    } catch {
      return refused();
    }
    // The shell hears GRANTED or REFUSED, never nothing: a grant whose address cannot be said is taken back, so no
    // connection stays live that no application holds (the attack review of 8 December).
    let address: string;
    try {
      address = await this.options.address();
    } catch {
      await this.options.store.revoke(row.id, new Date(this.now())).catch(() => null);
      return refused();
    }
    this.options.write(`LEXCRAFT_MCP_GRANTED request=${line.request} connection=${row.id} address=${b64(address)}\n`);
    const live = await this.options.store.countLive().catch(() => 1);
    this.options.onLiveCount?.(live);
    return true;
  }

  list(): Promise<McpConnectionRow[]> {
    return this.options.store.listLive();
  }

  /** The page revoked a connection: the shell is told, so it can take the entry out of the application's configuration. */
  async revoke(id: string): Promise<boolean> {
    const client = await this.options.store.revoke(id, new Date(this.now()));
    if (!client) return false;
    this.options.write(`LEXCRAFT_MCP_REVOKED connection=${id} client=${client}\n`);
    this.options.onLiveCount?.(await this.options.store.countLive());
    return true;
  }
}

// --- The page's routes, behind the window's guards ------------------------------------------------------------------

const WEB_HEADER = 'x-visualex-client';
const ID = /^[0-9a-f-]{36}$/;

/**
 * - `POST /api/local/mcp/connect` `{ client }`: the lawyer asked to connect an application; the shell asks him.
 * - `GET /api/local/mcp/connections`: the live connections (client, when made, when last used) and the clients
 *   waiting for the shell's dialog. Never a token or its hash.
 * - `DELETE /api/local/mcp/connections/:id`: revokes one.
 * The writes need the web's header, as every write of the page does.
 */
export function mcpRoutes(channel: McpChannel | null): Router {
  const router = Router();
  const json = express.json({ limit: '1kb' });
  const unavailable = (res: Response) => void res.status(409).json({ code: 'mcp_unavailable' });
  router.get('/api/local/mcp/connections', (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!channel) return void res.json({ available: false, connections: [], pending: [] });
    channel.list().then((rows) => {
      res.json({
        available: true,
        connections: rows.map((row) => ({ id: row.id, client: row.client, access: row.access, createdAt: row.createdAt.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString() ?? null })),
        pending: channel.pendingClients(),
      });
    }).catch(next);
  });
  router.post('/api/local/mcp/connect', json, (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!channel) return unavailable(res);
    const body = req.body as { client?: unknown; access?: unknown } | undefined;
    const client = body?.client;
    const access = body?.access ?? 'full';
    if (!isClient(client)) return void res.status(400).json({ detail: 'Applicazione non riconosciuta.' });
    if (!isAccess(access)) return void res.status(400).json({ detail: 'Accesso non previsto.' });
    if (channel.ask(client, access) === null) return void res.status(429).set('Retry-After', '2').json({ code: 'too_soon' });
    res.status(202).json({});
  });
  router.delete('/api/local/mcp/connections/:id', (req: Request, res: Response, next) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!channel) return unavailable(res);
    const id = req.params.id;
    if (typeof id !== 'string' || !ID.test(id)) return void res.status(404).json({});
    channel.revoke(id).then((done) => void (done ? res.status(204).end() : res.status(404).json({}))).catch(next);
  });
  return router;
}

// --- The listener --------------------------------------------------------------------------------------------------

/** Set on a request the channel lets through: Work's router reads it (`src/work/author.ts`). No header can set it. */
export const MCP_REQUEST = Symbol.for('lexcraft.mcp.request');
export type McpMark = {
  connectionId: string;
  /** On a study route only: who the connection is, for `authenticate` (`middleware/channelDelegation.ts`). */
  study?: { connectionId: string; client: string; access: McpAccess };
};

const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
/** What an event keeps as its target: a code the app made (P-001, P-001-A, E-007) or a row's uuid, nothing else. */
const TARGET = /^(?:[A-Z]{1,3}-[0-9]{1,6}(?:-[A-Z0-9]{1,6}){0,2}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const ERROR_NAME = /^[a-z][a-z_]{0,39}$/;
const BROWSER_HEADERS = ['origin', 'cookie', 'referer'];
export const EVENTS_PATH = '/__lexcraft/mcp/events';
export const CONNECTION_PATH = '/__lexcraft/mcp/connection';
/**
 * The calculators, for the MCP process to run beside itself (`calculators/`, G-837): `GET` says which are on now, `POST`
 * `{ calculator, outcome, durationMs }` records that one ran.
 */
export const CALCULATORS_PATH = '/__lexcraft/mcp/calculators';
export const HELLO_PATH = '/__lexcraft/mcp/hello';
/** `POST` asks the lawyer for a file, `GET …/<id>` reads what came of it (`mcpFiles.ts`). */
export const FILES_PATH = '/__lexcraft/mcp/files';
export const CONFIRMATION_HEADER = 'x-lexcraft-confirmation';
const TICKET = /^[A-Za-z0-9_-]{32}$/;

export interface McpListenerOptions {
  store: McpStore;
  /** The app, as the window reaches it: behind `whenReady` (`guards.ts`), the gate of Work's one-time steps. */
  api: RequestHandler;
  /** A short-lived access token for the local profile, made per request: the app's own `authenticate` reads it. */
  accessToken: () => string;
  /** The files an application asks for; without it there is no such door (404). */
  files?: McpFileRequests;
  /**
   * The sources' routes (`localSources`, `sources.ts`), for `MCP_SOURCE_ROUTES`: they live beside the app, not in it
   * (the window's server mounts them before `/api`). Without it those routes answer 404.
   */
  sources?: RequestHandler;
  /** Whether the glosses are on in this file (`assistant_glosses` and `assistant_passages`): the MCP lists its tool then. */
  glosses?: () => Promise<boolean>;
  /** The calculators on and the folder for their files (`writes`: the ones that write a file too); without it, 404. */
  calculators?: (writes: boolean) => Promise<{ tools: McpCalculator[]; folder: string | null }>;
  now?: () => number;
}

const refuse = (res: Response, status: number, body: Record<string, unknown>) =>
  void res.status(status).set('Cache-Control', 'no-store').json(body);

const kindOf = (method: string): McpEventKind => (method === 'GET' ? 'read' : method === 'DELETE' ? 'delete' : 'write');

/** The handler of the channel's listener (spec §3). */
export function mcpListener({ store, api, accessToken, files, sources, glosses = async () => false, calculators, now = Date.now }: McpListenerOptions): express.Express {
  const listener = express();
  listener.disable('x-powered-by');
  listener.set('trust proxy', false);
  const touched = new Map<string, number>();
  /** Tickets of the user's yes: ticket → the connection, the method and the path it allows, once, until when. */
  const tickets = new Map<string, { connectionId: string; method: string; path: string; until: number }>();
  const sweepTickets = () => {
    const at = now();
    for (const [ticket, entry] of tickets) if (entry.until < at) tickets.delete(ticket);
  };
  const minute = new Map<string, { start: number; count: number }>();
  /** Counts a request of this connection: whether it is past the minute's bound. */
  const overMinute = (connectionId: string, at: number): boolean => {
    const window = minute.get(connectionId);
    if (window && window.start + 60_000 > at) return ++window.count > REQUESTS_PER_MINUTE;
    minute.set(connectionId, { start: at, count: 1 });
    return false;
  };
  /** Deletions let through and not yet answered: counted with the recorded ones, so twenty sent at once are twenty. */
  const deleting = new Map<string, number>();

  // Only the MCP process talks here: a request that carries anything a browser would send is not its.
  listener.use((req, res, next) => {
    const browser = BROWSER_HEADERS.some((name) => req.headers[name] !== undefined) || Object.keys(req.headers).some((name) => name.startsWith('sec-fetch-'));
    if (browser) return refuse(res, 403, { detail: 'Richiesta non ammessa.' });
    next();
  });

  // The server's proof, asked before any token is sent (`serverProof`): no token here, and nothing said of a hint that
  // names no live connection.
  listener.get(HELLO_PATH, (req, res, next) => {
    const { hint, nonce } = req.query;
    if (typeof hint !== 'string' || typeof nonce !== 'string' || !HINT.test(hint) || !NONCE.test(nonce)) return refuse(res, 400, { detail: 'Richiesta non valida.' });
    store.liveTokenHashes().then((hashes) => {
      const hash = hashes.find((candidate) => tokenHint(candidate) === hint);
      if (!hash) return refuse(res, 401, { detail: 'Collegamento non valido: ricollega l’app AI da LexCraft.' });
      res.set('Cache-Control', 'no-store').json({ proof: serverProof(hash, nonce) });
    }).catch(next);
  });

  // The connection's token, against the hashes of the live connections.
  listener.use((req, res, next) => {
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (!TOKEN.test(token)) return refuse(res, 401, { detail: 'Collegamento non valido: ricollega l’app AI da LexCraft.' });
    const hash = hashToken(token);
    store.findLive(hash).then((found) => {
      // Looked up by the hash of a 256-bit random token: nothing about the token can be learnt from the lookup.
      if (!found) return refuse(res, 401, { detail: 'Collegamento non valido: ricollega l’app AI da LexCraft.' });
      res.locals.connectionId = found.id;
      res.locals.access = found.access;
      res.locals.client = found.client;
      const at = now();
      if ((touched.get(found.id) ?? Number.NEGATIVE_INFINITY) + TOUCH_MS <= at) {
        touched.set(found.id, at);
        void store.touch(found.id, new Date(at)).catch(() => undefined);
      }
      next();
    }).catch(next);
  });

  // What the connection may do: the MCP process lists its tools by it.
  listener.get(CONNECTION_PATH, (_req, res, next) => {
    glosses().catch(() => false).then((on) => void res.set('Cache-Control', 'no-store').json({ access: res.locals.access, glosses: on, calculators: calculators !== undefined })).catch(next);
  });

  // To be read only: the choice itself is made in the page alone. A «Solo leggere» connection has the calculations and
  // not the tools that write a file.
  if (calculators) {
    listener.get(CALCULATORS_PATH, (_req, res, next) => {
      if (overMinute(res.locals.connectionId as string, now())) return refuse(res, 429, { detail: 'Troppe richieste: riprova tra un minuto.', error: 'mcp_rate_limited' });
      calculators(res.locals.access === 'full').then((answer) => void res.set('Cache-Control', 'no-store').json(answer)).catch(next);
    });
  }

  // A calculator that ran, by name: never an argument nor a result.
  if (calculators) {
    listener.post(CALCULATORS_PATH, express.json({ limit: '1kb' }), (req, res, next) => {
      const connectionId = res.locals.connectionId as string;
      if (overMinute(connectionId, now())) return refuse(res, 429, { detail: 'Troppe richieste: riprova tra un minuto.', error: 'mcp_rate_limited' });
      const { calculator, outcome, durationMs } = (req.body ?? {}) as { calculator?: unknown; outcome?: unknown; durationMs?: unknown };
      const said = req.headers['x-lexcraft-tool'];
      if (!isCalculator(calculator) || (outcome !== 'ok' && outcome !== 'refused' && outcome !== 'failed')) return refuse(res, 400, { detail: 'Evento non valido.' });
      store.record({
        at: new Date(now()), connectionId, tool: typeof said === 'string' && TOOL.test(said) ? said : null, kind: writesFile(calculator) ? 'write' : 'read', outcome,
        method: 'POST', route: '/calculators', target: calculator,
        durationMs: typeof durationMs === 'number' && Number.isInteger(durationMs) && durationMs >= 0 && durationMs < 3_600_000 ? durationMs : null,
      }).then(() => void res.status(204).end()).catch(next);
    });
  }

  // The MCP process's account of a confirmation: only the step, the tool and the connection. A yes about a method and a
  // path that need one is answered with the ticket that lets that one request through.
  listener.post(EVENTS_PATH, express.json({ limit: '1kb' }), (req, res, next) => {
    const body = req.body as { tool?: unknown; step?: unknown; method?: unknown; path?: unknown } | undefined;
    const step = body?.step;
    const tool = typeof body?.tool === 'string' && TOOL.test(body.tool) ? body.tool : null;
    if (typeof step !== 'string' || !(CONFIRM_STEPS as readonly string[]).includes(step)) return refuse(res, 400, { detail: 'Evento non valido.' });
    const connectionId = res.locals.connectionId as string;
    let ticketFor: { method: string; path: string; route: string; target: string | null } | null = null;
    if (step === 'confirm_accepted' && (body?.method !== undefined || body?.path !== undefined)) {
      const method = body?.method;
      const path = body?.path;
      const matched = typeof method === 'string' && typeof path === 'string' ? matchRoute(method, path) : null;
      if (!matched || !isConfirmed(method as string, matched.route) || res.locals.access !== 'full') return refuse(res, 400, { detail: 'Conferma non valida.' });
      ticketFor = { method: method as string, path: path as string, route: matched.route, target: matched.target };
    }
    if (ticketFor) {
      sweepTickets();
      let held = 0;
      for (const entry of tickets.values()) if (entry.connectionId === connectionId) held += 1;
      if (held >= TICKETS_PER_CONNECTION) return refuse(res, 429, { detail: 'Troppe conferme in sospeso.', error: 'mcp_rate_limited' });
    }
    const target = ticketFor?.target && TARGET.test(ticketFor.target) ? ticketFor.target : null;
    store.record({
      at: new Date(now()), connectionId, tool, kind: 'confirm', outcome: step as ConfirmStep,
      ...(ticketFor ? { method: ticketFor.method, route: ticketFor.route, target } : {}),
    }).then(() => {
      if (!ticketFor) return void res.status(204).end();
      const ticket = crypto.randomBytes(24).toString('base64url');
      tickets.set(ticket, { connectionId, method: ticketFor.method, path: ticketFor.path, until: now() + TICKET_MS });
      res.status(200).set('Cache-Control', 'no-store').json({ ticket });
    }).catch(next);
  });

  if (files) {
    // `{ action, id?, path, fields }`: answered 202 with the request's id before the disk is looked at.
    listener.post(FILES_PATH, express.json({ limit: '16kb' }), (req, res, next) => {
      const connectionId = res.locals.connectionId as string;
      const said = req.headers['x-lexcraft-tool'];
      const tool = typeof said === 'string' && TOOL.test(said) ? said : null;
      const body = (req.body ?? {}) as { action?: unknown; id?: unknown; path?: unknown; fields?: unknown };
      const { action } = body;
      const at = now();
      const refused = (status: number, error: string | null, detail: string) => {
        const event: McpEventInput = { at: new Date(at), connectionId, tool, kind: 'write', outcome: status === 429 ? 'rate_limited' : 'refused', status, error, method: 'POST', route: action === 'version' ? '/documents/:id/versions' : '/documents' };
        void store.record(event).catch(() => undefined);
        refuse(res, status, error ? { detail, error } : { detail });
      };
      if (res.locals.access !== 'full') return refused(403, 'mcp_read_only', 'Questa app AI è collegata in sola lettura.');
      if (overMinute(connectionId, at)) return refused(429, 'mcp_rate_limited', 'Troppe richieste: riprova tra un minuto.');
      if (action !== 'import' && action !== 'version') return refused(400, null, 'Richiesta non valida.');
      const id = action === 'version' && typeof body.id === 'string' ? body.id : null;
      files.ask({ connectionId, client: res.locals.client as McpClient, tool, action, id, path: body.path, fields: body.fields }).then(
        (request) => void res.status(202).set('Cache-Control', 'no-store').json({ request }),
        (error: unknown) => {
          if (error instanceof FileAskRefused) return refused(error.status, error.code, error.detail);
          // Work's own refusal of the destination (a practice or a document that is not there): said as Work says it.
          const { statusCode, message, code } = error as { statusCode?: unknown; message?: unknown; code?: unknown };
          if (typeof statusCode !== 'number' || typeof message !== 'string') return next(error);
          refused(statusCode, typeof code === 'string' && ERROR_NAME.test(code) ? code : null, message);
        },
      );
    });
    listener.get(`${FILES_PATH}/:request`, (req, res) => {
      const answer = files.read(String(req.params.request), res.locals.connectionId as string);
      if (!answer) return refuse(res, 404, { detail: 'Richiesta non trovata.' });
      res.set('Cache-Control', 'no-store').json(answer);
    });
  }

  listener.use((req, res, next) => {
    const connectionId = res.locals.connectionId as string;
    const tool = typeof req.headers['x-lexcraft-tool'] === 'string' && TOOL.test(req.headers['x-lexcraft-tool']) ? req.headers['x-lexcraft-tool'] : null;
    const rawPath = (req.url ?? '').split('?')[0];
    const matched = matchRoute(req.method, rawPath);
    if (!matched) return refuse(res, 404, { detail: 'Non disponibile per le app AI.' });
    // A source's read goes to the sources' routes, everything else to the app.
    const handler = (MCP_SOURCE_ROUTES as readonly string[]).includes(matched.route) && req.method === 'POST' ? sources : api;
    if (!handler) return refuse(res, 404, { detail: 'Non disponibile per le app AI.' });
    if (!matched.read && res.locals.access !== 'full') {
      return refuse(res, 403, { detail: 'Questa app AI è collegata in sola lettura.', error: 'mcp_read_only' });
    }
    const kind = matched.read ? 'read' : matched.deletes ? 'delete' : kindOf(req.method);
    const started = now();
    // The path's code or id, when it has the shape of one the app makes: a model may put a name in a path.
    const target = matched.target !== null && TARGET.test(matched.target) ? matched.target : null;
    const base = { connectionId, tool, kind, method: req.method, route: matched.route, target };
    const recordAs = (outcome: McpOutcome, extra: Partial<McpEventInput> = {}): Promise<void> =>
      store.record({ at: new Date(started), ...base, outcome, ...extra }).catch(() => undefined);

    if (overMinute(connectionId, started)) {
      void recordAs('rate_limited', { status: 429 });
      return void res.status(429).set('Retry-After', '60').json({ detail: 'Troppe richieste: riprova tra un minuto.', error: 'mcp_rate_limited' });
    }

    /** `done` runs once the request's event is written, or once its client left without an answer. */
    // A write that waits for the user's yes carries the ticket of it, for this very method and path; spent here.
    if (isConfirmed(req.method, matched.route)) {
      const given = req.headers[CONFIRMATION_HEADER];
      const ticket = typeof given === 'string' && TICKET.test(given) ? tickets.get(given) : undefined;
      if (typeof given === 'string') tickets.delete(given);
      if (!ticket || ticket.connectionId !== connectionId || ticket.method !== req.method || ticket.path !== rawPath || ticket.until < started) {
        void recordAs('refused', { status: 428, error: 'confirmation_required' });
        return void res.status(428).set('Cache-Control', 'no-store').json({ detail: 'Serve la conferma dell’utente.', error: 'confirmation_required' });
      }
    }

    const go = (done: () => void = () => undefined) => {
      // What the answer's refusal is called, never what it says.
      let error: string | null = null;
      const json = res.json.bind(res);
      res.json = (body: unknown) => {
        const name = (body as { error?: unknown } | null)?.error;
        if (typeof name === 'string' && ERROR_NAME.test(name)) error = name;
        return json(body);
      };
      res.once('finish', () => {
        const status = res.statusCode;
        void recordAs(status < 400 ? 'ok' : status < 500 ? 'refused' : 'failed', { status, error, durationMs: now() - started }).finally(done);
      });
      res.once('close', () => {
        if (res.writableFinished) return;
        // The client left before the answer: whether the app went on is not known here, so a deletion counts.
        void recordAs('failed', { error: 'aborted', durationMs: now() - started }).finally(done);
      });
      // The app's own sign-in, for the local profile; nothing of the MCP's token goes further.
      req.headers.authorization = `Bearer ${accessToken()}`;
      delete req.headers[CONFIRMATION_HEADER];
      (req as unknown as Record<symbol, McpMark>)[MCP_REQUEST] = matched.study
        ? { connectionId, study: { connectionId, client: res.locals.client as string, access: res.locals.access as McpAccess } }
        : { connectionId };
      handler(req, res, next);
    };
    if (kind !== 'delete') return go();
    const pending = () => deleting.get(connectionId) ?? 0;
    deleting.set(connectionId, pending() + 1);
    const settled = () => deleting.set(connectionId, pending() - 1);
    store.deletesSince(connectionId, new Date(started - 24 * 60 * 60 * 1000)).then((count) => {
      // Ours is among the pending ones: the others are what may still go through.
      if (count + pending() - 1 < DELETES_PER_DAY) return go(settled);
      settled();
      void recordAs('rate_limited', { status: 429 });
      res.status(429).json({ detail: 'Limite giornaliero di eliminazioni raggiunto: elimina dall’app.', error: 'mcp_rate_limited' });
    }).catch((error: unknown) => {
      settled();
      next(error);
    });
  });

  // Whatever went wrong: a fixed answer, nothing of the error.
  listener.use((_error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (!res.headersSent) refuse(res, 500, { detail: 'Errore interno.' });
  });
  return listener;
}

// --- Where it listens ----------------------------------------------------------------------------------------------

/** The socket's path for a data folder (macOS and Linux); null when the system's limit on its length is passed. */
export function socketPath(dataDir: string): string | null {
  const file = path.join(dataDir, 'mcp.sock');
  return Buffer.byteLength(file) < 104 ? file : null;
}

/**
 * Opens the listener on the socket or the pipe. A stale socket of an earlier launch is removed (the instance lock
 * makes this process the folder's only one); a file of another kind in its place is never touched.
 */
export async function listenMcp(server: http.Server, address: string): Promise<void> {
  if (process.platform !== 'win32') {
    const stat = fs.lstatSync(address, { throwIfNoEntry: false });
    if (stat && !stat.isSocket()) throw new Error('the MCP socket path holds something else');
    if (stat) fs.unlinkSync(address);
  }
  // The socket is made with this mask, so it is never readable by others, not even for an instant.
  // The bind is synchronous, so the process's mask is given back at once.
  const listening = new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const mask = process.umask(0o177);
  try {
    server.listen(address);
  } finally {
    process.umask(mask);
  }
  await listening;
  if (process.platform !== 'win32') fs.chmodSync(address, 0o600);
}
