import http from 'node:http';
import https from 'node:https';
import express, { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import { ACCESS_WAIT_MS, type AccessHolder } from './access';
import type { CommunityPermission } from './communityPermission';

/**
 * Publishing in the community from the app's reader (G-850, spec 2026-12-22-app-community-writes-design §4): the five
 * writes the lawyer's own click makes, sent to LexCraft online with the account's token when it holds `community:write`.
 * Mounted by `server.ts` on the window's port only, behind its guards: never on the AI applications' channel
 * (`mcp.ts`), whose lists do not name these routes, nor on the core's internal listener (`coreReads.ts`).
 *
 * - **What leaves** is `WRITES`' named fields, each of the type written there, and nothing else of the page's request: no
 *   other field, no header, no query. A change to `WRITES` is a security change.
 * - **Nothing is queued and nothing is sent twice.** A write that never reached LexCraft says so (`network_needed`); one
 *   that left and got no clear answer says that it is not known (`outcome_unknown`), and the page reads the list again. A
 *   blind retry could publish twice, or take back a vote (a toggle).
 * - The log line names the route's pattern and the outcome: never an id, a key or a word.
 */

/** The web's header on every write (middleware/csrfGuard.ts). */
const WEB_HEADER = 'x-visualex-client';
/** With the token's wait (`ACCESS_WAIT_MS`, 8 s) under the 30 seconds after which the page gives up. */
const SEND_TIMEOUT_MS = 20_000;
/** A glossa's text is at most 10,000 characters, its passage a few thousand: well above both. */
const MAX_BODY = '256kb';
const MAX_ANSWER_BYTES = 1024 * 1024;

export const NOT_SENT_COPY = 'Non pubblicata: manca la rete. Il testo resta qui.';
export const UNKNOWN_COPY = 'LexCraft non ha risposto: non è certo che la pubblicazione sia riuscita.';
export const CONNECT_COPY = 'Per pubblicare nella comunità collega il tuo account LexCraft. Le tue pratiche restano su questo computer.';
export const PERMISSION_COPY = 'Per pubblicare da questo computer serve il tuo permesso. Si dà una volta sola, nella pagina che si apre nel browser.';
export const GLOSSE_OFF_COPY = 'Hai scelto di non leggere le glosse della comunità: per pubblicare devi prima riattivarle in Fonti e dati.';

type FieldType = 'string' | 'integer';
type Fields = { [name: string]: FieldType | Fields };

/** The five writes and the fields each sends (what the online routes read: articleDiscussionController.ts). */
export const WRITES: ReadonlyArray<{ route: string; fields: Fields }> = [
  {
    route: '/api/article-discussions',
    fields: {
      normaKey: 'string', articleId: 'string', articleLabel: 'string', version: 'string', articleUrn: 'string', textHash: 'string',
      title: 'string', body: 'string', materia: 'string', label: 'string', accettoTestoId: 'string',
      passage: { quote: 'string', start: 'integer', prefix: 'string', suffix: 'string' },
    },
  },
  { route: '/api/article-discussions/:id/comments', fields: { body: 'string', parentId: 'string', accettoTestoId: 'string' } },
  { route: '/api/article-discussions/:id/vote', fields: {} },
  { route: '/api/article-discussions/:id/report', fields: { reason: 'string', details: 'string' } },
  { route: '/api/article-discussion-comments/:id/vote', fields: {} },
];

const ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * The named fields of a body, rebuilt. A field with another type than the one written above (an object where a word
 * belongs) is refused rather than sent or dropped: null. A null value counts as the field's absence.
 */
export function namedFields(body: unknown, fields: Fields): Record<string, unknown> | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const out: Record<string, unknown> = {};
  for (const [name, type] of Object.entries(fields)) {
    const value = Object.prototype.hasOwnProperty.call(body, name) ? (body as Record<string, unknown>)[name] : undefined;
    if (value === undefined || value === null) continue;
    if (typeof type === 'object') {
      const nested = namedFields(value, type);
      if (nested === null) return null;
      out[name] = nested;
    } else if (type === 'string' ? typeof value === 'string' : Number.isSafeInteger(value)) out[name] = value;
    else return null;
  }
  return out;
}

export type Sent =
  | { kind: 'answer'; status: number; body: unknown; retryAfter?: string }
  /** The request never reached LexCraft: nothing was written there. */
  | { kind: 'not_sent' }
  /** It left, and what became of it is not known. */
  | { kind: 'unknown' };

/**
 * One request to LexCraft online with the account's token, on a connection of its own (never one kept open, whose
 * closing by the other side could not be told from a lost answer), never followed elsewhere, never repeated.
 * `wanted` is asked at the last moment, once connected and before a byte of the request goes: false, and nothing leaves.
 * `gone` drops it while it has not left yet.
 */
export function sendOnline(origin: string, token: string, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = SEND_TIMEOUT_MS, wanted: () => boolean = () => true, gone?: AbortSignal): Promise<Sent> {
  const url = new URL(origin);
  const secure = url.protocol === 'https:';
  const payload = method === 'POST' ? Buffer.from(JSON.stringify(body ?? {})) : null;
  return new Promise((resolve) => {
    let left = false;
    let done = false;
    const finish = (sent: Sent) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(sent);
    };
    const request = (secure ? https : http).request({
      protocol: url.protocol, hostname: url.hostname, port: url.port || undefined, path, method, agent: false,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
      },
    }, (answer) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const lost = () => finish({ kind: 'unknown' });
      answer.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) request.destroy();
        else chunks.push(chunk);
      });
      answer.on('aborted', lost);
      answer.on('error', lost);
      answer.on('close', lost);
      answer.on('end', () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // An empty answer (204), or not LexCraft's JSON: the status speaks.
        }
        const retryAfter = answer.headers['retry-after'];
        finish({ kind: 'answer', status: answer.statusCode ?? 502, body: parsed, ...(retryAfter ? { retryAfter } : {}) });
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('timeout')), timeoutMs);
    // The bytes go once the connection stands (TLS included): until then, nothing has left.
    request.on('socket', (socket) => socket.once(secure ? 'secureConnect' : 'connect', () => {
      if (gone?.aborted || !wanted()) return void request.destroy(new Error('no longer wanted'));
      left = true;
      request.end(payload ?? undefined);
    }));
    gone?.addEventListener('abort', () => { if (!left) request.destroy(new Error('no longer wanted')); }, { once: true });
    request.on('error', () => finish({ kind: left ? 'unknown' : 'not_sent' }));
  });
}

/**
 * «Togli il permesso», told online: confirmed by its 204 and nothing else. A 401 is no confirmation: the token may only be
 * past its time (the computer slept, its clock moved) while the connection and its permission stand.
 */
export async function withdrawOnline(origin: string, token: string): Promise<boolean> {
  const sent = await sendOnline(new URL(origin).origin, token, 'POST', '/api/oauth/desktop/withdraw-community');
  return sent.kind === 'answer' && sent.status === 204;
}

export interface CommunityWritesOptions {
  origin: string;
  access: AccessHolder;
  permission: CommunityPermission;
  /** Whether the lawyer lets the app read the glosse online (`glosseAllowed`, sources.ts). */
  glosseAllowed: () => boolean;
  accessWaitMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/** The account's token, asked of the shell quietly when it is past its time; or why there is none. */
export async function usableToken(access: AccessHolder, waitMs = ACCESS_WAIT_MS): Promise<{ token: string } | 'sign_in' | 'network'> {
  let held = access.current();
  if (held.ok) return { token: held.token };
  if (!access.renewalMayCome()) return 'sign_in';
  // The wait starts before the ask, so that an answer at once is not missed.
  const waiting = access.waitForChange(waitMs);
  access.needed('quiet');
  const { answered } = await waiting;
  held = access.current();
  if (held.ok) return { token: held.token };
  // The shell answers at once when no account is connected (`access=`); no word from it is a renewal stuck on the network.
  return answered ? 'sign_in' : 'network';
}

export function communityWrites({ origin, access, permission, glosseAllowed, accessWaitMs, timeoutMs, log = (line) => void process.stderr.write(`${line}\n`) }: CommunityWritesOptions): Router {
  const router = Router();
  const allowedOrigin = new URL(origin).origin;

  /** Why the lawyer cannot publish now, or the token to do it with. */
  const ready = async (): Promise<{ token: string } | { status: number; code: string; detail: string }> => {
    if (!glosseAllowed()) return { status: 403, code: 'glosse_off', detail: GLOSSE_OFF_COPY };
    const held = await usableToken(access, accessWaitMs);
    if (held === 'sign_in') return { status: 503, code: 'online_sign_in', detail: CONNECT_COPY };
    if (held === 'network') return { status: 503, code: 'network_needed', detail: NOT_SENT_COPY };
    if (!permission.holds()) return { status: 403, code: 'community_write_required', detail: PERMISSION_COPY };
    return held;
  };

  // What the page asks when the lawyer presses «Discuti», before anything is written: whether they may publish, and
  // under which name. It names no text: nothing tells LexCraft what is being read.
  router.get('/api/local/community', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const state = await ready();
    if (!('token' in state)) {
      // The permission is said apart from what else is missing: with the glosse turned off it can still be taken away.
      if (state.code === 'glosse_off') await usableToken(access, accessWaitMs);
      return void res.json({ state: state.code, permission: permission.holds() });
    }
    const sent = await sendOnline(allowedOrigin, state.token, 'GET', '/api/article-discussions/writer', undefined, timeoutMs);
    if (sent.kind !== 'answer') return void res.json({ state: 'network_needed', permission: true });
    if (sent.status === 401) return void res.json({ state: 'online_sign_in', permission: false });
    const writer = sent.status === 200 ? (sent.body as { name?: unknown; glossa?: unknown; reply?: unknown } | null) : null;
    // Never «ready» without the name: the composer says who publishes.
    if (typeof writer?.name !== 'string') return void res.json({ state: 'network_needed', permission: true });
    res.json({ state: 'ready', permission: true, name: writer.name, glossa: writer.glossa ?? null, reply: writer.reply ?? null });
  });

  const json = express.json({ limit: MAX_BODY });
  for (const { route, fields } of WRITES) {
    router.post(route, json, async (req: Request, res: Response) => {
      const answer = (status: number, code: string, detail: string) => {
        log(`[lexcraft] community POST ${route} ${status}:${code}`);
        res.status(status).json({ detail, code });
      };
      res.setHeader('Cache-Control', 'no-store');
      if (req.header(WEB_HEADER) !== 'web') return void answer(403, 'csrf_refused', 'Richiesta non autorizzata.');
      const id = req.params.id as string | undefined;
      const body = namedFields(req.body ?? {}, fields);
      if ((id !== undefined && !ID.test(id)) || body === null) return void answer(400, 'bad_request', 'Richiesta non valida.');

      const gone = new AbortController();
      res.once('close', () => { if (!res.writableFinished) gone.abort(); });
      const state = await ready();
      if (!('token' in state)) return void answer(state.status, state.code, state.detail);
      if (gone.signal.aborted) return;
      // Asked once more by `sendOnline` when the connection stands: the page may have given up, or the permission been
      // taken away, while it was being made. What the lawyer saw fail is never published behind their back.
      const path = id === undefined ? route : route.replace(':id', () => id);
      const sent = await sendOnline(allowedOrigin, state.token, 'POST', path, body, timeoutMs, () => permission.holds(), gone.signal);
      if (gone.signal.aborted && sent.kind === 'not_sent') return void log(`[lexcraft] community POST ${route} gone`);
      if (sent.kind === 'not_sent') {
        return void (permission.holds() ? answer(503, 'network_needed', NOT_SENT_COPY) : answer(403, 'community_write_required', PERMISSION_COPY));
      }
      // An error after the request arrived (a gateway's, a crash) does not say whether the contribution was kept; a 503
      // is LexCraft's own «not now», said before anything is written.
      if (sent.kind === 'unknown' || (sent.status >= 500 && sent.status !== 503)) return void answer(502, 'outcome_unknown', UNKNOWN_COPY);
      if (sent.status === 401) return void answer(503, 'online_sign_in', CONNECT_COPY);
      if (sent.status >= 300 && sent.status < 400) return void answer(502, 'bad_gateway', 'Risposta inattesa da LexCraft online.');
      const code = (sent.body as { code?: unknown } | null)?.code;
      if (sent.status === 403 && code === 'community_write_required') {
        // Withdrawn elsewhere (the web, another sign-in): the token held says otherwise, and is not believed again.
        permission.refused();
        return void answer(403, 'community_write_required', PERMISSION_COPY);
      }
      log(`[lexcraft] community POST ${route} ${sent.status}`);
      if (sent.retryAfter) res.setHeader('Retry-After', sent.retryAfter);
      if (sent.body === null) return void res.status(sent.status).end();
      res.status(sent.status).json(sent.body);
    });
  }
  router.use(refusedQuietly);
  return router;
}

/**
 * A request that cannot be read (a body that is not JSON, or too large; an address that does not decode), answered with
 * fixed words. Express's own handler writes the parser's message on stderr, and it quotes the request (OWASP A09).
 */
export const refusedQuietly: ErrorRequestHandler = (error: { status?: unknown; statusCode?: unknown } | null, _req, res, next) => {
  const status = Number(error?.status ?? error?.statusCode);
  if (!(status >= 400 && status < 500) || res.headersSent) return next(error);
  res.status(status).json({ detail: 'Richiesta non valida.', code: 'bad_request' });
};
