import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import request from 'supertest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { localSources } from '../../src/local/sources';
import { SCRAPERS_SECRET_HEADER, ScrapersHolder } from '../../src/local/scrapers';
import {
  CONNECT_WINDOW_MS,
  DELETES_PER_DAY,
  CONFIRMATION_HEADER,
  CALCULATORS_PATH,
  CONNECTION_PATH,
  HELLO_PATH,
  serverProof,
  tokenHint,
  EVENTS_PATH,
  isConfirmed,
  MCP_REQUEST,
  MCP_ROUTES,
  MCP_SOURCE_ROUTES,
  McpChannel,
  REQUESTS_PER_MINUTE,
  hashToken,
  matchRoute,
  mcpListener,
  mcpRoutes,
  parseMcpLine,
  type McpClient,
  type McpConnectionRow,
  type McpEventInput,
  type McpListenerOptions,
  type McpStore,
} from '../../src/local/mcp';

/**
 * The AI applications' channel (spec docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §3, §5, §8), with a
 * store in memory and an app that only reports what reached it: who may talk, which routes, what is recorded. The
 * local file's own run is tests/local/mcpLocal.test.ts.
 */

const TOKEN = 'A'.repeat(43);
const OTHER = 'B'.repeat(43);

function memoryStore() {
  const connections: Array<McpConnectionRow & { hash: string; revokedAt: Date | null }> = [];
  const events: McpEventInput[] = [];
  let n = 0;
  const store: McpStore = {
    async grant(client, access, hash, at) {
      for (const c of connections) if (c.client === client && !c.revokedAt) c.revokedAt = at;
      const row = { id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, client, access, createdAt: at, lastUsedAt: null, hash, revokedAt: null };
      connections.push(row);
      return row;
    },
    async findLive(hash) {
      const c = connections.find((x) => x.hash === hash && !x.revokedAt);
      return c ? { id: c.id, client: c.client, access: c.access } : null;
    },
    async touch(id, at) {
      const c = connections.find((x) => x.id === id);
      if (c) c.lastUsedAt = at;
    },
    async listLive() {
      return connections.filter((c) => !c.revokedAt);
    },
    async liveTokenHashes() {
      return connections.filter((c) => !c.revokedAt).map((c) => c.hash);
    },
    async revoke(id, at) {
      const c = connections.find((x) => x.id === id && !x.revokedAt);
      if (!c) return null;
      c.revokedAt = at;
      return c.client;
    },
    async countLive() {
      return connections.filter((c) => !c.revokedAt).length;
    },
    async record(event) {
      events.push(event);
    },
    async deletesSince(connectionId, since) {
      return events.filter((e) => e.connectionId === connectionId && e.kind === 'delete' && (e.outcome === 'ok' || e.error === 'aborted') && e.at >= since).length;
    },
    async pipeName() {
      return '\\\\.\\pipe\\lexcraft-mcp-test';
    },
  };
  return { store, connections, events };
}

/** The app as the channel's listener sees it: it echoes what it received, and answers what the test asks. */
function fakeApi(answer: (req: Request, res: Response) => void = (_req, res) => void res.json({ ok: true })) {
  const seen: Array<{ method: string; url: string; authorization?: string; mark: unknown }> = [];
  const api = (req: Request, res: Response) => {
    seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, mark: (req as unknown as Record<symbol, unknown>)[MCP_REQUEST] });
    answer(req, res);
  };
  return { api, seen };
}

/**
 * Each listener on a port of its own, closed after its test with its connections: Node's client keeps connections
 * alive (Node 19 on), and an ephemeral port a later test is given again would otherwise reach an earlier test's server.
 */
const servers: http.Server[] = [];
// And no connection kept alive by the client at all: the page's tests below use supertest's own ephemeral servers.
const keptAgent = http.globalAgent;
beforeAll(() => {
  http.globalAgent = new http.Agent({ keepAlive: false });
});
afterAll(() => {
  http.globalAgent = keptAgent;
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function setUp(answer?: (req: Request, res: Response) => void, now?: () => number, access: 'full' | 'read' = 'full', sources?: express.RequestHandler, calculators?: McpListenerOptions['calculators']) {
  const { store, events, connections } = memoryStore();
  const connection = await store.grant('claude-desktop', access, hashToken(TOKEN), new Date());
  const { api, seen } = fakeApi(answer);
  const listener = mcpListener({ store, api, sources, calculators, accessToken: () => 'profile-jwt', now }).listen(0, '127.0.0.1');
  servers.push(listener);
  // Listening before the first request: supertest would otherwise make the server listen a second time on its own.
  if (!listener.listening) await new Promise<void>((resolve) => listener.once('listening', () => resolve()));
  const auth = { authorization: `Bearer ${TOKEN}` };
  return { store, events, connections, connection, listener, seen, auth };
}

/** The user's yes as the MCP process records it: the ticket for that one request. */
async function ticketFor(listener: http.Server, auth: Record<string, string>, method: string, path: string): Promise<Record<string, string>> {
  const answer = await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'work_cestina', method, path });
  expect(answer.status).toBe(200);
  return { [CONFIRMATION_HEADER]: answer.body.ticket as string };
}

describe('the stdin lines of the shell', () => {
  const id = 'abcdefghijklmnopqrstuv';
  const hash = 'a'.repeat(64);
  it('reads a grant and a denial', () => {
    expect(parseMcpLine(`mcp-grant=${id} client=claude-desktop access=read hash=${hash}`)).toEqual({ kind: 'grant', request: id, client: 'claude-desktop', access: 'read', hash });
    expect(parseMcpLine('mcp-revoke=00000000-0000-4000-8000-000000000001')).toEqual({ kind: 'revoke', connection: '00000000-0000-4000-8000-000000000001' });
    expect(parseMcpLine(`mcp-deny=${id}\r`)).toEqual({ kind: 'deny', request: id });
    // Every AI application the shell configures (T214).
    for (const client of ['cursor', 'vscode', 'windsurf', 'codex', 'gemini', 'lm-studio'] as const) {
      expect(parseMcpLine(`mcp-grant=${id} client=${client} access=read hash=${hash}`), client).toEqual({ kind: 'grant', request: id, client, access: 'read', hash });
    }
  });
  it('refuses anything else', () => {
    for (const line of [
      `mcp-grant=${id} client=chatgpt access=full hash=${hash}`,
      `mcp-grant=${id} client=claude-desktop hash=${hash}`,
      `mcp-grant=${id} client=claude-desktop access=admin hash=${hash}`,
      'mcp-revoke=../../x',
      `mcp-grant=${id} client=claude-desktop access=full hash=${hash.toUpperCase()}`,
      `mcp-grant=${id} client=claude-desktop access=full hash=${hash.slice(1)}`,
      `mcp-grant=short client=claude-desktop access=full hash=${hash}`,
      `mcp-grant=${id} client=claude-desktop access=full hash=${hash} extra`,
      `mcp-grant=${id} access=full hash=${hash} client=claude-desktop`,
      'mcp-deny=',
      `access=${id} expires=1`,
    ]) expect(parseMcpLine(line)).toBeNull();
  });
});

describe('the connections, between the page and the shell', () => {
  it('tells the shell, takes its answer once, and says where to connect', async () => {
    const { store } = memoryStore();
    const lines: string[] = [];
    const counts: number[] = [];
    let now = 1_000_000;
    const channel = new McpChannel({ store, write: (l) => lines.push(l), address: async () => '/tmp/x/mcp.sock', onLiveCount: (c) => counts.push(c), now: () => now });
    const request = channel.ask('claude-desktop') as string;
    expect(lines).toEqual([`LEXCRAFT_MCP_CONNECT request=${request} client=claude-desktop access=full\n`]);
    expect(channel.pendingClients()).toEqual(['claude-desktop']);
    // A grant for another client than the one asked answers nothing, and the shell is told to take its token out.
    expect(await channel.apply({ kind: 'grant', access: 'full', request, client: 'claude-code', hash: 'c'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${request}\n`);

    now += CONNECT_WINDOW_MS;
    const again = channel.ask('claude-desktop') as string;
    expect(await channel.apply({ kind: 'grant', access: 'full', request: again, client: 'claude-desktop', hash: 'c'.repeat(64) })).toBe(true);
    const [row] = await store.listLive();
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_GRANTED request=${again} connection=${row.id} address=${Buffer.from('/tmp/x/mcp.sock').toString('base64url')}\n`);
    expect(counts).toEqual([1]);
    // The same line again, or the first request now: nothing, said as refused.
    expect(await channel.apply({ kind: 'grant', access: 'full', request: again, client: 'claude-desktop', hash: 'd'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${again}\n`);
    expect(await channel.apply({ kind: 'grant', access: 'full', request, client: 'claude-desktop', hash: 'd'.repeat(64) })).toBe(false);
    expect(await store.countLive()).toBe(1);

    expect(await channel.revoke(row.id)).toBe(true);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REVOKED connection=${row.id} client=claude-desktop\n`);
    expect(counts).toEqual([1, 0]);
    expect(await channel.revoke(row.id)).toBe(false);
  });

  it('asks at most once per window, and forgets what the shell never answered', async () => {
    const { store } = memoryStore();
    let now = 0;
    const channel = new McpChannel({ store, write: () => undefined, address: async () => 'x', now: () => now });
    expect(channel.ask('claude-code')).not.toBeNull();
    expect(channel.ask('other')).toBeNull();
    now += 11 * 60 * 1000;
    expect(channel.pendingClients()).toEqual([]);
  });

  it('a request replaced by a newer one, or a file that is not ready, grants nothing and says so', async () => {
    const { store } = memoryStore();
    const lines: string[] = [];
    let now = 0;
    let ready = false;
    const channel = new McpChannel({ store, write: (l) => lines.push(l), address: async () => 'x', now: () => now, ready: async () => ready });
    const first = channel.ask('claude-desktop') as string;
    now += CONNECT_WINDOW_MS;
    const second = channel.ask('claude-desktop') as string;
    expect(await channel.apply({ kind: 'grant', access: 'full', request: first, client: 'claude-desktop', hash: 'f'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${first}\n`);
    expect(await channel.apply({ kind: 'grant', access: 'full', request: second, client: 'claude-desktop', hash: 'f'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${second}\n`);
    expect(await store.countLive()).toBe(0);
    ready = true;
    now += CONNECT_WINDOW_MS;
    const third = channel.ask('claude-desktop') as string;
    expect(await channel.apply({ kind: 'grant', access: 'full', request: third, client: 'claude-desktop', hash: 'f'.repeat(64) })).toBe(true);
  });

  it('a file that cannot take the grant: refused, never thrown', async () => {
    const { store } = memoryStore();
    store.grant = async () => {
      throw new Error('database locked');
    };
    const lines: string[] = [];
    const channel = new McpChannel({ store, write: (l) => lines.push(l), address: async () => 'x' });
    const request = channel.ask('other') as string;
    expect(await channel.apply({ kind: 'grant', access: 'full', request, client: 'other', hash: 'f'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${request}\n`);
  });

  it('a grant whose address cannot be said is taken back, and refused', async () => {
    const { store } = memoryStore();
    const lines: string[] = [];
    const channel = new McpChannel({ store, write: (l) => lines.push(l), address: async () => { throw new Error('no pipe'); } });
    const request = channel.ask('other') as string;
    expect(await channel.apply({ kind: 'grant', access: 'full', request, client: 'other', hash: 'f'.repeat(64) })).toBe(false);
    expect(lines.at(-1)).toBe(`LEXCRAFT_MCP_REFUSED request=${request}\n`);
    expect(await store.countLive()).toBe(0);
  });

  it('a denial frees the request and connects nothing', async () => {
    const { store } = memoryStore();
    const channel = new McpChannel({ store, write: () => undefined, address: async () => 'x' });
    const request = channel.ask('other') as string;
    expect(await channel.apply({ kind: 'deny', request })).toBe(true);
    expect(await channel.apply({ kind: 'grant', access: 'full', request, client: 'other', hash: 'e'.repeat(64) })).toBe(false);
    expect(await store.countLive()).toBe(0);
  });
});

describe('the page\'s routes', () => {
  async function page() {
    const { store } = memoryStore();
    const lines: string[] = [];
    const channel = new McpChannel({ store, write: (l) => lines.push(l), address: async () => 'x' });
    const app = express();
    app.use(mcpRoutes(channel));
    return { app, store, lines, channel };
  }
  const web = { 'x-visualex-client': 'web' };

  it('asks the shell only with the web\'s header and a known application', async () => {
    const { app, lines } = await page();
    expect((await request(app).post('/api/local/mcp/connect').send({ client: 'claude-desktop' })).status).toBe(403);
    expect((await request(app).post('/api/local/mcp/connect').set(web).send({ client: 'evil' })).status).toBe(400);
    expect(lines).toEqual([]);
    expect((await request(app).post('/api/local/mcp/connect').set(web).send({ client: 'claude-desktop' })).status).toBe(202);
    expect((await request(app).post('/api/local/mcp/connect').set(web).send({ client: 'claude-code' })).status).toBe(429);
    expect(lines).toHaveLength(1);
  });

  it('lists without a token or its hash, and revokes', async () => {
    const { app, store } = await page();
    const row = await store.grant('claude-code', 'full', hashToken(TOKEN), new Date());
    const listed = await request(app).get('/api/local/mcp/connections');
    expect(listed.body.connections).toEqual([{ id: row.id, client: 'claude-code', access: 'full', createdAt: row.createdAt.toISOString(), lastUsedAt: null }]);
    expect(listed.text).not.toContain(hashToken(TOKEN));
    expect((await request(app).delete(`/api/local/mcp/connections/${row.id}`)).status).toBe(403);
    expect((await request(app).delete(`/api/local/mcp/connections/${row.id}`).set(web)).status).toBe(204);
    expect((await request(app).delete(`/api/local/mcp/connections/${row.id}`).set(web)).status).toBe(404);
    expect((await request(app).delete('/api/local/mcp/connections/..%2f..').set(web)).status).toBe(404);
  });

  it('says so when the channel is unavailable', async () => {
    const app = express();
    app.use(mcpRoutes(null));
    expect((await request(app).get('/api/local/mcp/connections')).body).toEqual({ available: false, connections: [], pending: [] });
    expect((await request(app).post('/api/local/mcp/connect').set(web).send({ client: 'other' })).status).toBe(409);
  });
});

describe('the allow-list', () => {
  it('serves every route of its table, and names the code or id the path holds', () => {
    for (const { method, route } of MCP_ROUTES) {
      const path = `/api/work${route.replace(/:\w+/g, 'P-001')}`;
      expect(matchRoute(method, path)?.route, `${method} ${path}`).toBe(route);
    }
    expect(matchRoute('DELETE', '/api/work/events/E-007')).toEqual({ route: '/events/:code', target: 'E-007', read: false });
    expect(matchRoute('GET', '/api/work/subjects/duplicates')).toEqual({ route: '/subjects/duplicates', target: null, read: true });
  });

  it('serves the firm\'s settings (G-719), and asks a yes for the ones that move the terms', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const served: Array<[string, string, boolean]> = [
      ['POST', '/api/work/members', false],
      ['PATCH', `/api/work/members/${id}`, true],
      ['DELETE', `/api/work/members/${id}`, true],
      ['PATCH', '/api/work/org', false],
      ['PUT', '/api/work/groups', true],
      ['PUT', '/api/work/task-templates', true],
      ['POST', `/api/work/subjects/${id}/merge`, true],
      ['PATCH', '/api/work/org', false],
      ['PUT', '/api/work/holidays', true],
      ['PUT', '/api/work/lists/courts', true],
      ['POST', '/api/work/rules', true],
      ['PATCH', '/api/work/rules/R-1', true],
      ['DELETE', '/api/work/rules/R-1', true],
      ['POST', '/api/work/rules/R-1/restore', true],
      ['POST', '/api/work/rules/R-1/validate', true],
      ['POST', `/api/work/alerts/${id}/snooze`, false],
      ['POST', '/api/work/alerts/missed/seen', false],
      ['GET', '/api/work/rules/R-1', false],
      ['DELETE', '/api/work/practices/P-001', true],
      ['PATCH', '/api/work/practices/P-001', false],
      ['POST', '/api/work/practices/P-001/restore', false],
    ];
    for (const [method, path, confirmed] of served) {
      const matched = matchRoute(method, path);
      expect(matched, `${method} ${path}`).not.toBeNull();
      expect(isConfirmed(method, matched!.route), `${method} ${path}`).toBe(confirmed);
    }
  });

  it('serves a practice\'s documents, their content only as text by its own route (G-716)', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    for (const [method, path, confirmed] of [
      ['GET', '/api/work/documents', false],
      ['GET', `/api/work/documents/${id}`, false],
      ['GET', `/api/work/documents/${id}/text`, false],
      ['GET', '/api/work/practices/P-001/documents/summary', false],
      ['PATCH', `/api/work/documents/${id}`, false],
      ['POST', `/api/work/documents/${id}/restore`, false],
      ['DELETE', `/api/work/documents/${id}`, true],
    ] as const) {
      const matched = matchRoute(method, path);
      expect(matched, `${method} ${path}`).not.toBeNull();
      expect(isConfirmed(method, matched!.route), `${method} ${path}`).toBe(confirmed);
    }
    // The bytes, the page's preview, a file in, and the deletion for good stay the lawyer's.
    for (const [method, path] of [
      ['GET', `/api/work/documents/${id}/content`],
      ['GET', `/api/work/documents/${id}/preview`],
      ['POST', '/api/work/documents'],
      ['POST', `/api/work/documents/${id}/versions`],
      ['DELETE', `/api/work/documents/${id}/permanent`],
    ]) expect(matchRoute(method, path), `${method} ${path}`).toBeNull();
  });

  it('refuses the member\'s claim, the account, and anything off the table', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    for (const [method, path] of [
      ['POST', `/api/work/members/${id}/claim`],
      ['GET', '/api/auth/me'],
      ['GET', '/api/local/online'],
      ['GET', '/api/local/mcp/connections'],
      ['POST', '/__lexcraft/session'],
      ['GET', '/api/work'],
      ['GET', '/api/work/'],
      ['HEAD', '/api/work/practices'],
      ['OPTIONS', '/api/work/practices'],
      ['GET', '/api/work/practices/'],
      ['GET', '/api/work//practices'],
      ['GET', '/api/work/practices/..'],
      ['GET', '/api/work/practices/.hidden'],
      ['GET', '/api/work/practices/P-001%2f..%2f..%2fmembers'],
      ['GET', '/api/work/practices/P%00'],
      ['GET', '/api/work/../auth/me'],
      ['GET', '/API/work/practices'],
      ['GET', 'http://127.0.0.1/api/work/practices'],
      ['DELETE', '/api/work/practices/P-001/parties'],
    ]) expect(matchRoute(method, path), `${method} ${path}`).toBeNull();
  });
});

describe('the listener', () => {
  it('lets the MCP process through, as the local profile, marked, with the code it names', async () => {
    const { listener, seen, auth, connection, events } = await setUp();
    const answer = await request(listener).get('/api/work/practices/P-001?scope=mine').set(auth).set('x-lexcraft-tool', 'work_leggi_pratica');
    expect(answer.status).toBe(200);
    expect(seen).toEqual([{ method: 'GET', url: '/api/work/practices/P-001?scope=mine', authorization: 'Bearer profile-jwt', mark: { connectionId: connection.id } }]);
    expect(events).toEqual([expect.objectContaining({ connectionId: connection.id, tool: 'work_leggi_pratica', kind: 'read', outcome: 'ok', status: 200, method: 'GET', route: '/practices/:code', target: 'P-001', error: null })]);
  });

  it('refuses a missing, malformed, unknown or revoked token', async () => {
    const { listener, seen, store, connection } = await setUp();
    for (const authorization of [undefined, 'Basic x', `Bearer ${TOKEN}x`, `Bearer ${OTHER}`, `bearer ${TOKEN}`]) {
      const call = request(listener).get('/api/work/status');
      if (authorization) void call.set('authorization', authorization);
      expect((await call).status).toBe(401);
    }
    await store.revoke(connection.id, new Date());
    expect((await request(listener).get('/api/work/status').set('authorization', `Bearer ${TOKEN}`)).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('refuses whatever a browser would send, token or not', async () => {
    const { listener, seen, auth } = await setUp();
    for (const [name, value] of [['origin', 'http://127.0.0.1:47310'], ['cookie', 'lexcraft_window=x'], ['referer', 'http://evil.test/'], ['sec-fetch-site', 'same-origin'], ['sec-fetch-mode', 'cors']]) {
      expect((await request(listener).get('/api/work/status').set(auth).set(name, value)).status, name).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it('answers 404 off the allow-list, before the app', async () => {
    const { listener, seen, auth, events } = await setUp();
    for (const [method, path] of [['post', '/api/work/members/11111111-1111-4111-8111-111111111111/claim'], ['get', '/api/auth/me'], ['get', '/api/local/mcp/connections']] as const) {
      expect((await request(listener)[method](path).set(auth)).status).toBe(404);
    }
    expect(seen).toEqual([]);
    expect(events).toEqual([]);
  });

  it('keeps a refusal\'s stable name, never its sentence or anything of the body', async () => {
    const secret = 'Mario Rossi';
    const { listener, auth, events } = await setUp((_req, res) => void res.status(409).json({ detail: `Conflitto per ${secret}`, error: 'version_conflict' }));
    const answer = await request(listener).patch('/api/work/practices/P-001').set(auth).send({ client: secret, version: 1 });
    expect(answer.status).toBe(409);
    expect(events).toEqual([expect.objectContaining({ kind: 'write', outcome: 'refused', status: 409, error: 'version_conflict' })]);
    expect(JSON.stringify(events)).not.toContain('Rossi');
  });

  it('keeps a target only when it has the shape of a code or an id the app makes', async () => {
    const { listener, auth, events } = await setUp((_req, res) => void res.status(404).json({}));
    await request(listener).get('/api/work/subjects/Mario-Rossi').set(auth);
    await request(listener).get('/api/work/practices/P-001-A').set(auth);
    await request(listener).get('/api/work/subjects/11111111-2222-4333-8444-555555555555').set(auth);
    expect(events.map((e) => e.target)).toEqual([null, 'P-001-A', '11111111-2222-4333-8444-555555555555']);
  });

  it('takes a tool\'s name only when it looks like one', async () => {
    const { listener, auth, events } = await setUp();
    await request(listener).get('/api/work/status').set(auth).set('x-lexcraft-tool', 'Mario Rossi');
    expect(events[0].tool).toBeNull();
  });

  it('counts the deletions that went through, and stops at twenty a day', async () => {
    let now = Date.UTC(2027, 0, 10, 9);
    const { listener, auth, events, seen } = await setUp((req, res) => void (req.url.endsWith('-0') ? res.status(404).json({}) : res.status(204).end()), () => now);
    // A refused deletion does not count.
    const del = async (path: string) => request(listener).delete(path).set(auth).set(await ticketFor(listener, auth, 'DELETE', path));
    expect((await del('/api/work/events/E-0')).status).toBe(404);
    for (let n = 1; n <= DELETES_PER_DAY; n += 1) expect((await del(`/api/work/events/E-${n}`)).status).toBe(204);
    const refused = await del('/api/work/events/E-99');
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe('mcp_rate_limited');
    expect(seen).toHaveLength(DELETES_PER_DAY + 1);
    expect(events.filter((e) => e.kind !== 'confirm').at(-1)).toMatchObject({ kind: 'delete', outcome: 'rate_limited', target: 'E-99' });
    // A day later, it can again.
    now += 24 * 60 * 60 * 1000 + 1;
    expect((await del('/api/work/events/E-100')).status).toBe(204);
  });

  it('lets twenty deletions sent at once through, and not one more', async () => {
    const answers: Array<() => void> = [];
    const { listener, auth, seen } = await setUp((_req, res) => void answers.push(() => res.status(204).end()));
    {
      const headers = await Promise.all(Array.from({ length: DELETES_PER_DAY + 5 }, (_, n) => ticketFor(listener, auth, 'DELETE', `/api/work/events/E-${n + 1}`)));
      const calls = headers.map((ticket, n) => request(listener).delete(`/api/work/events/E-${n + 1}`).set(auth).set(ticket).then((r) => r.status));
      // Wait until every request either reached the app or was refused, then answer the ones that reached it.
      for (let n = 0; n < 200 && seen.length < DELETES_PER_DAY; n += 1) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 50));
      for (const answer of answers) answer();
      const statuses = await Promise.all(calls);
      expect(statuses.filter((status) => status === 204)).toHaveLength(DELETES_PER_DAY);
      expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    }
  });

  it(`stops past ${REQUESTS_PER_MINUTE} requests a minute`, async () => {
    let now = 0;
    const { listener, auth } = await setUp(undefined, () => now);
    const statuses: number[] = [];
    for (let n = 0; n < REQUESTS_PER_MINUTE; n += 1) statuses.push((await request(listener).get('/api/work/status').set(auth)).status);
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
    expect((await request(listener).get('/api/work/status').set(auth)).status).toBe(429);
    now += 60_000;
    expect((await request(listener).get('/api/work/status').set(auth)).status).toBe(200);
  }, 30_000);

  it('records a confirmation\'s steps, and nothing but the step and the tool', async () => {
    const { listener, auth, events, connection } = await setUp();
    expect((await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'work_cestina', note: 'Mario Rossi' })).status).toBe(204);
    expect((await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'deleted_everything' })).status).toBe(400);
    expect((await request(listener).post(EVENTS_PATH).send({ step: 'confirm_accepted' })).status).toBe(401);
    expect(events).toEqual([{ at: expect.any(Date), connectionId: connection.id, tool: 'work_cestina', kind: 'confirm', outcome: 'confirm_accepted' }]);
  });

  it('never answers with the app\'s own errors', async () => {
    const { listener, auth } = await setUp(() => {
      throw new Error('stack with Mario Rossi');
    });
    const answer = await request(listener).get('/api/work/status').set(auth);
    expect(answer.status).toBe(500);
    expect(answer.text).not.toContain('Rossi');
  });

  it('proves itself before any token is sent, to the connection that names itself only', async () => {
    const { listener } = await setUp();
    const nonce = 'N'.repeat(43);
    const hint = tokenHint(hashToken(TOKEN));
    const answer = await request(listener).get(HELLO_PATH).query({ hint, nonce });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ proof: serverProof(hashToken(TOKEN), nonce) });
    // The proof is the token's hash's: another's hint, or a forged one, gets none; nor a malformed request.
    expect((await request(listener).get(HELLO_PATH).query({ hint: tokenHint(hashToken(OTHER)), nonce })).status).toBe(401);
    expect((await request(listener).get(HELLO_PATH).query({ hint: hashToken(TOKEN), nonce })).status).toBe(401);
    expect((await request(listener).get(HELLO_PATH).query({ hint, nonce: 'short' })).status).toBe(400);
    // Nothing of the token in the hint.
    expect(hint).not.toContain(hashToken(TOKEN).slice(0, 16));
  });

  it('names the calculators on to a live connection, and lets no AI application change them (G-837)', async () => {
    const asked: boolean[] = [];
    const penalty = { name: 'fine_pena', title: 'Fine pena', line: 'La data', group: 'Penale', on: true, writes: false, superseded: false };
    const calculators = async (writes: boolean) => { asked.push(writes); return { tools: [penalty], folder: null }; };
    const { listener, auth, seen, events } = await setUp(undefined, undefined, 'read', undefined, calculators);
    expect((await request(listener).get(CALCULATORS_PATH)).status).toBe(401);
    expect((await request(listener).get(CALCULATORS_PATH).set(auth)).body).toEqual({ tools: [penalty], folder: null });
    // «Solo leggere»: not the ones that write a file.
    expect(asked).toEqual([false]);
    for (const path of ['/api/local/calculators', '/api/local/calculators/files', '/api/local/calculators/files/open']) {
      for (const method of ['put', 'post', 'delete'] as const) expect((await request(listener)[method](path).set(auth).send({})).status, `${method} ${path}`).toBe(404);
    }
    expect((await request(listener).get('/api/local/calculators').set(auth)).status).toBe(404);
    expect(seen).toEqual([]);
    // What ran is recorded by name; a word of the caller's own is refused, never written down.
    const ran = (body: object) => request(listener).post(CALCULATORS_PATH).set(auth).set('x-lexcraft-tool', 'lexcraft_usa_calcolatore').send(body);
    expect((await ran({ calculator: 'fine_pena', outcome: 'ok', durationMs: 12, args: 'Rossi' })).status).toBe(204);
    for (const body of [{ calculator: 'Rossi', outcome: 'ok' }, { calculator: 'cite_law', outcome: 'ok' }, { calculator: 'fine_pena', outcome: 'Rossi' }, {}]) expect((await ran(body)).status).toBe(400);
    expect((await ran({ calculator: 'genera_procura_liti_docx', outcome: 'ok' })).status).toBe(204);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ kind: 'write', target: 'genera_procura_liti_docx' });
    expect(events[0]).toMatchObject({ tool: 'lexcraft_usa_calcolatore', kind: 'read', outcome: 'ok', route: '/calculators', target: 'fine_pena', durationMs: 12 });
    expect(JSON.stringify(events)).not.toContain('Rossi');
    const full = await setUp(undefined, undefined, 'full', undefined, calculators);
    await request(full.listener).get(CALCULATORS_PATH).set(full.auth);
    expect(asked).toEqual([false, true]);
    // A build without them has no such answer.
    const none = await setUp();
    expect((await request(none.listener).get(CALCULATORS_PATH).set(none.auth)).status).toBe(404);
  });

  it('lets a read-only connection read, and nothing else', async () => {
    const { listener, auth, seen } = await setUp(undefined, undefined, 'read');
    expect((await request(listener).get(CONNECTION_PATH).set(auth)).body).toEqual({ access: 'read', glosses: false, calculators: false });
    expect((await request(listener).get('/api/work/practices').set(auth)).status).toBe(200);
    const write = await request(listener).post('/api/work/practices').set(auth).send({});
    expect(write.status).toBe(403);
    expect(write.body.error).toBe('mcp_read_only');
    expect((await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', method: 'DELETE', path: '/api/work/events/E-1' })).status).toBe(400);
    expect(seen.map((s) => s.method)).toEqual(['GET']);
  });

  it('asks a ticket of the user\'s yes for a deletion and for the rules, bound to the request and spent once', async () => {
    const { listener, auth, seen, events } = await setUp((_req, res) => void res.status(200).json({}));
    // Without one: 428, and the app never sees it.
    for (const [method, path] of [['delete', '/api/work/practices/P-001'], ['patch', '/api/work/rules/R-1'], ['put', '/api/work/holidays'], ['put', '/api/work/lists/courts']] as const) {
      const answer = await request(listener)[method](path).set(auth).send({});
      expect(answer.status, `${method} ${path}`).toBe(428);
      expect(answer.body.error).toBe('confirmation_required');
    }
    expect(seen).toEqual([]);

    // With one, for this very request: through, once; the ticket does not reach the app.
    const ticket = await ticketFor(listener, auth, 'DELETE', '/api/work/practices/P-001');
    expect((await request(listener).delete('/api/work/practices/P-001').set(auth).set(ticket)).status).toBe(200);
    expect(seen).toHaveLength(1);
    expect((await request(listener).delete('/api/work/practices/P-001').set(auth).set(ticket)).status).toBe(428);

    // Another path, another method, a made-up ticket: refused.
    const other = await ticketFor(listener, auth, 'DELETE', '/api/work/practices/P-002');
    expect((await request(listener).delete('/api/work/practices/P-003').set(auth).set(other)).status).toBe(428);
    const rule = await ticketFor(listener, auth, 'PATCH', '/api/work/rules/R-1');
    expect((await request(listener).delete('/api/work/rules/R-1').set(auth).set(rule)).status).toBe(428);
    expect((await request(listener).delete('/api/work/practices/P-001').set(auth).set(CONFIRMATION_HEADER, 'x'.repeat(32))).status).toBe(428);
    expect(seen).toHaveLength(1);

    // The yes is recorded, with the route and the code, and nothing else.
    expect(events.filter((e) => e.kind === 'confirm')[0]).toEqual({ at: expect.any(Date), connectionId: expect.any(String), tool: 'work_cestina', kind: 'confirm', outcome: 'confirm_accepted', method: 'DELETE', route: '/practices/:code', target: 'P-001' });
  });

  it('gives no ticket for a write that needs none, nor off the table', async () => {
    const { listener, auth } = await setUp();
    for (const [method, path] of [['PATCH', '/api/work/practices/P-001'], ['GET', '/api/work/rules/R-1'], ['POST', '/api/work/members/11111111-1111-4111-8111-111111111111/claim'], ['DELETE', '/api/auth/me']]) {
      expect((await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', method, path })).status, `${method} ${path}`).toBe(400);
    }
  });

  it('a ticket of one connection does not serve another', async () => {
    const { store, listener, auth } = await setUp();
    await store.grant('claude-code', 'full', hashToken(OTHER), new Date());
    const ticket = await ticketFor(listener, auth, 'DELETE', '/api/work/events/E-1');
    expect((await request(listener).delete('/api/work/events/E-1').set('authorization', `Bearer ${OTHER}`).set(ticket)).status).toBe(428);
  });

  it('a ticket lasts two minutes', async () => {
    let now = 0;
    const { listener, auth } = await setUp(undefined, () => now);
    const ticket = await ticketFor(listener, auth, 'DELETE', '/api/work/events/E-1');
    now += 2 * 60 * 1000 + 1;
    expect((await request(listener).delete('/api/work/events/E-1').set(auth).set(ticket)).status).toBe(428);
  });

  it('one token is one connection: the other application\'s is not it', async () => {
    const { store, listener, connections } = await setUp();
    await store.grant('claude-code' as McpClient, 'full', hashToken(OTHER), new Date());
    expect((await request(listener).get('/api/work/status').set('authorization', `Bearer ${OTHER}`)).status).toBe(200);
    expect(connections.filter((c) => !c.revokedAt)).toHaveLength(2);
  });
});

describe('the sources\' reads (T214)', () => {
  it('serves each source route by POST, exactly, as a read with no target', () => {
    for (const path of MCP_SOURCE_ROUTES) expect(matchRoute('POST', path), path).toEqual({ route: path, target: null, read: true });
  });

  it('refuses their neighbours: another method, a path under or around them, the other source routes', () => {
    for (const [method, path] of [
      ['GET', '/fetch_article_text'],
      ['PUT', '/fetch_article_text'],
      ['POST', '/fetch_article_text/'],
      ['POST', '/fetch_article_text/x'],
      ['POST', '//fetch_article_text'],
      ['POST', '/FETCH_ARTICLE_TEXT'],
      ['POST', '/api/fetch_article_text'],
      ['POST', '/fetch_article_text%2f..'],
      ['POST', '/export_pdf'],
      ['POST', '/extract_citations'],
      ['POST', '/fetch_brocardi_info'],
      ['POST', '/parse_query_batch'],
      ['POST', '/fetch_norm_links'],
      ['POST', '/citations_register'],
      ['GET', '/version'],
    ]) expect(matchRoute(method, path), `${method} ${path}`).toBeNull();
  });

  it('sends a source read to the sources\' routes, never the app, recorded as a read, for a read-only connection too', async () => {
    const reached: string[] = [];
    const sources: express.RequestHandler = (req, res) => void (reached.push(`${req.method} ${req.url}`), res.json({ ok: true }));
    const { listener, auth, seen, events } = await setUp(undefined, undefined, 'read', sources);
    const answer = await request(listener).post('/fetch_article_text').set(auth).set('x-lexcraft-tool', 'lexcraft_leggi_norma').send({ act_type: 'codice civile', article: '2043' });
    expect(answer.status).toBe(200);
    expect(reached).toEqual(['POST /fetch_article_text']);
    expect(seen).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ tool: 'lexcraft_leggi_norma', kind: 'read', outcome: 'ok', method: 'POST', route: '/fetch_article_text', target: null })]);
    // A Work write is still refused to it.
    expect((await request(listener).post('/api/work/practices').set(auth).send({})).status).toBe(403);
  });

  it('without the sources\' routes, a source read is a 404 and the app never sees it', async () => {
    const { listener, auth, seen } = await setUp();
    expect((await request(listener).post('/fetch_decision').set(auth).send({})).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it('through the real sources\' routes: on the computer, only the named fields, the scrapers\' secret, never the profile\'s token', async () => {
    const got: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const scrapersServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        got.push({ url: req.url ?? '', headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'application/json' }).end('[{"article_text":"Qualunque fatto…"}]');
      });
    });
    servers.push(scrapersServer.listen(0, '127.0.0.1'));
    await once(scrapersServer, 'listening');
    const scrapers = new ScrapersHolder();
    scrapers.apply(`scrapers port=${(scrapersServer.address() as AddressInfo).port} secret=scrapers_secret-0123456789abcdefghijkl`);
    const sources = localSources('test', null, { scrapers, mode: () => 'local', glosse: () => null, log: () => undefined });
    const { listener, auth } = await setUp(undefined, undefined, 'full', sources);
    const answer = await request(listener).post('/fetch_article_text').set(auth).send({ act_type: 'codice civile', article: '2043', cliente: 'Caio Sempronio' });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([{ article_text: 'Qualunque fatto…' }]);
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe('/fetch_article_text');
    expect(JSON.parse(got[0].body)).toEqual({ act_type: 'codice civile', article: '2043' });
    expect(got[0].headers.authorization).toBeUndefined();
    expect(got[0].headers[SCRAPERS_SECRET_HEADER]).toBe('scrapers_secret-0123456789abcdefghijkl');
  });

  it('gives no ticket for a source read: it needs none', async () => {
    const { listener, auth } = await setUp();
    expect((await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', method: 'POST', path: '/fetch_decision' })).status).toBe(400);
  });
});
