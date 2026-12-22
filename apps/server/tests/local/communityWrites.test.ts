import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import express from 'express';
import { AccessHolder } from '../../src/local/access';
import { CommunityPermission, communityPermissionRoutes } from '../../src/local/communityPermission';
import { WRITES, communityWrites, usableToken, withdrawOnline } from '../../src/local/communityWrites';
import { MCP_ROUTES, MCP_SOURCE_ROUTES, MCP_STUDY_ROUTES } from '../../src/local/mcp';
import { coreSources, localSources } from '../../src/local/sources';
import { call } from './http';

/**
 * Publishing from the app's reader (G-850, spec 2026-12-22-app-community-writes-design §4, §6), against a stand-in for
 * LexCraft online: what leaves the computer, what never does, and what happens when the network or the permission fails.
 */
interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
const TOKEN = 'tok_WRITE-1';
const SCOPES = ['sources:read', 'community:read', 'community:write'];
const WEB = { 'x-visualex-client': 'web' };
const WAIT_MS = 200;

let online: http.Server;
let origin: string;
let seen: Seen[] = [];
let respond: (seen: Seen, res: http.ServerResponse) => void;
const json = (res: http.ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

beforeAll(async () => {
  online = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      const one = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      seen.push(one);
      respond(one, res);
    });
  });
  await new Promise<void>((resolve) => online.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(online.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => { online.closeAllConnections(); online.close(() => resolve()); }));

let access: AccessHolder;
let lines: string[];
let logs: string[];
let kept: string[];
let glosse: boolean;
let permission: CommunityPermission;
let server: http.Server;
let port: number;
const later = () => Math.floor(Date.now() / 1000) + 600;

async function start(options: { at?: string; keptValue?: string | null; timeoutMs?: number } = {}): Promise<void> {
  const to = options.at ?? origin;
  permission = new CommunityPermission({ access, withdrawOnline: (token) => withdrawOnline(to, token), save: async (value) => void kept.push(value), kept: options.keptValue ?? null });
  const app = express();
  app.use(communityPermissionRoutes(permission, access, () => usableToken(access, WAIT_MS)));
  app.use(communityWrites({ origin: to, access, permission, glosseAllowed: () => glosse, accessWaitMs: WAIT_MS, timeoutMs: options.timeoutMs ?? 2000, log: (line) => void logs.push(line) }));
  app.use((_req, res) => void res.status(503).json({ code: 'online_section' }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
}

beforeEach(() => {
  seen = [];
  lines = [];
  logs = [];
  kept = [];
  glosse = true;
  respond = (_seen, res) => json(res, 201, { id: 't1' });
  access = new AccessHolder({ write: (line) => void lines.push(line) });
  access.set(TOKEN, later(), SCOPES);
});
afterEach(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

const write = (path: string, body: unknown = {}, headers: Record<string, string | null> = WEB) => call(port, { method: 'POST', path, headers, body });
const code = (answer: { text: string }) => (JSON.parse(answer.text) as { code?: string }).code;
const PASSAGE = { quote: 'il contraente adempiente', start: 12, prefix: 'quando ', suffix: ' può' };
const GLOSSA = {
  normaKey: 'codice-civile-art-1453', articleId: '1453', articleLabel: '1453', version: 'vigente', articleUrn: 'urn:nir:stato', textHash: 'a'.repeat(64),
  title: '[PROVA]', body: '[PROVA] parole', materia: 'DIRITTO_CIVILE', label: 'utile', accettoTestoId: 'l1', passage: PASSAGE,
};

describe('what leaves the computer', () => {
  it('is exactly the named fields: a practice, a note, a dossier, a file name planted in the request stay', async () => {
    await start();
    const secret = 'SEGRETO-Rossi';
    const answer = await write(`/api/article-discussions?pratica=${secret}`, {
      ...GLOSSA, pratica: secret, dossierId: secret, note: [secret], fileName: `${secret}.docx`, target: { kind: 'article', key: secret },
      passage: { ...PASSAGE, highlight: secret, nota: { testo: secret } }, __proto__: { x: secret },
    }, { ...WEB, cookie: `lexcraft_window=${secret}`, 'x-pratica': secret, referer: `http://127.0.0.1/${secret}`, 'user-agent': secret, 'accept-language': secret });
    expect(answer.status).toBe(201);
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0].body)).toEqual(GLOSSA);
    expect(seen[0].url).toBe('/api/article-discussions');
    expect(Object.keys(seen[0].headers).sort()).toEqual(['accept', 'authorization', 'connection', 'content-length', 'content-type', 'host']);
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(seen) + logs.join()).not.toContain(secret);
  });

  it('is refused, not cut, when a named field holds something else than its type', async () => {
    await start();
    for (const bad of [{ title: { pratica: 'x' } }, { body: ['x'] }, { passage: 'x' }, { passage: { ...PASSAGE, start: '12' } }, { passage: { ...PASSAGE, quote: { nota: 'x' } } }]) {
      expect((await write('/api/article-discussions', { ...GLOSSA, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await write('/api/article-discussions', [GLOSSA])).status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('for the other four: a reply its text, a report its reason, a vote nothing', async () => {
    await start();
    await write('/api/article-discussions/t-1/comments', { body: 'r', parentId: null, pratica: 'x' });
    await write('/api/article-discussions/t-1/report', { reason: 'spam', details: 'd', pratica: 'x' });
    await write('/api/article-discussions/t-1/vote', { pratica: 'x' });
    await write('/api/article-discussion-comments/c-1/vote', { pratica: 'x' });
    expect(seen.map((s) => [s.url, s.body])).toEqual([
      ['/api/article-discussions/t-1/comments', '{"body":"r"}'],
      ['/api/article-discussions/t-1/report', '{"reason":"spam","details":"d"}'],
      ['/api/article-discussions/t-1/vote', '{}'],
      ['/api/article-discussion-comments/c-1/vote', '{}'],
    ]);
  });

  it('logs the route\'s pattern and the outcome, never an id, a key or a word', async () => {
    await start();
    await write('/api/article-discussions/thread-123/comments', { body: 'parole mie' });
    expect(logs).toEqual(['[lexcraft] community POST /api/article-discussions/:id/comments 201']);
  });
});

describe('a request that cannot be read', () => {
  it('is refused with fixed words, and nothing of it is written anywhere', async () => {
    await start();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const raw = (path: string, body: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, method: 'POST', path, agent: false, headers: { ...WEB, 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += String(chunk); });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      request.on('error', reject);
      request.end(body);
    });
    const answers = [await raw('/api/article-discussions', 'Rossi-cliente'), await raw('/api/article-discussions/Rossi%E0%A4%A/vote', '{}'), await raw('/api/article-discussions', JSON.stringify({ body: 'x'.repeat(300_000) }))];
    expect(answers.map((a) => a.status)).toEqual([400, 400, 413]);
    expect(answers.map((a) => a.text).join() + JSON.stringify(stderr.mock.calls)).not.toContain('Rossi');
    expect(stderr).not.toHaveBeenCalled();
    stderr.mockRestore();
  });
});

describe('who may ask', () => {
  it('only the page: without its header nothing leaves', async () => {
    await start();
    const answer = await write('/api/article-discussions', GLOSSA, {});
    expect([answer.status, code(answer)]).toEqual([403, 'csrf_refused']);
    expect(seen).toEqual([]);
  });

  it('never an AI application, nor the core\'s own listener: their lists do not name these routes, and their routers do not serve them', async () => {
    await start();
    const listed = [...MCP_SOURCE_ROUTES, ...[...MCP_ROUTES, ...MCP_STUDY_ROUTES].map((entry) => entry.route)];
    expect(listed.filter((route) => /discussion|community/.test(route))).toEqual([]);
    const forward = { origin, access, warm: false, log: () => undefined };
    for (const router of [localSources('test', forward), coreSources(forward)]) {
      const app = express().use(router).use((_req, res) => void res.status(404).end());
      const other = http.createServer(app);
      await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
      for (const { route } of WRITES) {
        const answer = await call((other.address() as AddressInfo).port, { method: 'POST', path: route.replace(':id', 'x'), headers: WEB, body: GLOSSA });
        expect(answer.status, route).toBe(404);
      }
      await new Promise<void>((resolve) => { other.closeAllConnections(); other.close(() => resolve()); });
    }
    expect(seen).toEqual([]);
  });

  it('no other write, and no path that is not a plain id', async () => {
    await start();
    for (const path of ['/api/article-discussions/t/accept', '/api/article-discussions/feed', '/api/article-discussion-comments/c/report']) expect(code(await write(path))).toBe('online_section');
    for (const path of ['/api/article-discussions/..%2f..%2fadmin/vote', '/api/article-discussions/a%3Fb/vote']) expect((await write(path)).status).toBe(400);
    expect((await call(port, { method: 'DELETE', path: '/api/article-discussions/t', headers: WEB })).status).toBe(503);
    expect(seen).toEqual([]);
  });
});

describe('without what it takes, nothing leaves', () => {
  it('no permission, no account, the glosse turned off: each says which', async () => {
    await start();
    access.set('tok_2', later(), ['sources:read', 'community:read']);
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('community_write_required');
    glosse = false;
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('glosse_off');
    glosse = true;
    access.clear();
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('online_sign_in');
    expect(lines).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('waits for a quiet renewal of a token past its time, never opening a sign-in', async () => {
    await start();
    access.set(TOKEN, 1, SCOPES);
    const pending = write('/api/article-discussions', GLOSSA);
    await new Promise((resolve) => setTimeout(resolve, 60));
    access.set('tok_renewed', later(), SCOPES);
    expect((await pending).status).toBe(201);
    expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=quiet\n']);
    expect(seen[0].headers.authorization).toBe('Bearer tok_renewed');
  });
});

describe('the network', () => {
  it('missing: says it was not published', async () => {
    await start({ at: 'http://127.0.0.1:1' });
    const answer = await write('/api/article-discussions', GLOSSA);
    expect([answer.status, JSON.parse(answer.text)]).toEqual([503, { code: 'network_needed', detail: 'Non pubblicata: manca la rete. Il testo resta qui.' }]);
  });

  it('lost after the request left, silent, or an error of the server: not known, and sent once', async () => {
    await start({ timeoutMs: 250 });
    const outcomes: Array<(res: http.ServerResponse) => void> = [
      (res) => void res.socket?.destroy(),
      () => undefined,
      (res) => { res.writeHead(201, { 'content-type': 'application/json', 'content-length': '50' }); res.write('{'); res.socket?.end(); },
      (res) => json(res, 500, { detail: 'x' }),
      (res) => json(res, 504, { detail: 'x' }),
    ];
    for (const outcome of outcomes) {
      seen = [];
      respond = (_seen, res) => outcome(res);
      expect(code(await write('/api/article-discussions/t/vote'))).toBe('outcome_unknown');
      expect(seen).toHaveLength(1);
    }
  });

  it('follows no redirect: the token goes nowhere else', async () => {
    await start();
    respond = (_seen, res) => void res.writeHead(307, { location: `${origin}/elsewhere` }).end();
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('bad_gateway');
    expect(seen).toHaveLength(1);
  });
});

describe('while the connection is being made', () => {
  /** An address that accepts nothing for a while: the name resolves late. */
  const slow = async (then: () => void | Promise<void>) => {
    let connected!: () => void;
    const waiting = new Promise<void>((resolve) => { connected = resolve; });
    const real = net.Socket.prototype.connect;
    const spy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      const target = JSON.stringify(args);
      if (target.includes(String(new URL(origin).port))) void waiting.then(() => (real as (...a: unknown[]) => net.Socket).apply(this, args));
      else (real as (...a: unknown[]) => net.Socket).apply(this, args);
      return this;
    } as never);
    try {
      await then();
      connected();
      await new Promise((resolve) => setTimeout(resolve, 80));
    } finally {
      spy.mockRestore();
    }
  };

  it('the page gives up: nothing is published behind the lawyer\'s back', async () => {
    await start();
    await slow(async () => {
      const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/article-discussions', agent: false, headers: { ...WEB, 'content-type': 'application/json' } });
      request.on('error', () => undefined);
      request.end(JSON.stringify(GLOSSA));
      await new Promise((resolve) => setTimeout(resolve, 80));
      request.destroy();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(seen).toEqual([]);
    expect(logs).toEqual(['[lexcraft] community POST /api/article-discussions gone']);
  });

  it('the permission is taken away: nothing leaves', async () => {
    await start();
    let pending!: Promise<{ status: number; text: string }>;
    await slow(async () => {
      pending = write('/api/article-discussions', GLOSSA);
      await new Promise((resolve) => setTimeout(resolve, 80));
      permission.refused();
    });
    expect(code(await pending)).toBe('community_write_required');
    expect(seen).toEqual([]);
  });
});

describe('LexCraft\'s own answers reach the page as they are', () => {
  it('the licence to accept, a missing profile, a daily limit, an empty answer', async () => {
    await start();
    const answers: Array<[number, unknown]> = [[409, { detail: 'licenza', richiedeTesto: { id: 'l1' } }], [403, { detail: 'profilo', error: 'real_name_required' }], [429, { detail: 'basta' }], [503, { detail: 'dopo' }]];
    for (const [status, body] of answers) {
      respond = (_seen, res) => json(res, status, body);
      const answer = await write('/api/article-discussions', GLOSSA);
      expect([answer.status, JSON.parse(answer.text)]).toEqual([status, body]);
    }
    respond = (_seen, res) => void res.writeHead(204).end();
    expect((await write('/api/article-discussions/t/report', { reason: 'spam' })).status).toBe(204);
  });

  it('a permission withdrawn elsewhere: the token in hand is not believed again', async () => {
    await start();
    respond = (_seen, res) => json(res, 403, { code: 'community_write_required' });
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('community_write_required');
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('community_write_required');
    expect(seen).toHaveLength(1);
  });
});

describe('«Togli il permesso»', () => {
  const withdraw = () => write('/api/local/community/withdraw');

  it('holds at once and is told online; a renewed token with the scope from a new consent lifts it', async () => {
    await start();
    respond = (_seen, res) => void res.writeHead(204).end();
    expect(JSON.parse((await withdraw()).text)).toEqual({ confirmed: true });
    expect(seen.map((s) => s.url)).toEqual(['/api/oauth/desktop/withdraw-community']);
    access.set(TOKEN, later(), SCOPES); // the shell hands the same token again
    expect(permission.holds()).toBe(false);
    access.set('tok_renewed', later(), ['sources:read', 'community:read']);
    expect(permission.holds()).toBe(false);
    await write('/api/local/community/allow');
    access.set('tok_consented', later(), SCOPES);
    expect(permission.holds()).toBe(true);
    expect(kept).toEqual(['pending', 'done', '']);
  });

  it('holds without the network, across launches and renewals, and is told when the network is back', async () => {
    await start({ keptValue: 'pending' });
    respond = (_seen, res) => json(res, 503, {});
    expect(permission.holds()).toBe(false);
    access.set('tok_renewed', later(), SCOPES);
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('community_write_required');
    expect(seen.every((s) => s.url === '/api/oauth/desktop/withdraw-community')).toBe(true);
    respond = (_seen, res) => void res.writeHead(204).end();
    access.set('tok_renewed_2', later(), SCOPES);
    await expect.poll(() => kept.at(-1)).toBe('done');
    expect(permission.holds()).toBe(false);
  });

  it('«Attiva» tells an earlier withdrawal first, and opens the page only then', async () => {
    await start({ keptValue: 'pending' });
    respond = (_seen, res) => json(res, 503, {});
    access.set(TOKEN, 1, SCOPES);
    expect(code(await write('/api/local/community/allow'))).toBe('network_needed');
    expect(lines.filter((line) => line.includes('reason=user'))).toEqual([]);
    respond = (_seen, res) => void res.writeHead(204).end();
    access.set('tok_3', later(), SCOPES);
    expect((await write('/api/local/community/allow')).status).toBe(202);
    expect(lines.filter((line) => line.includes('reason=user'))).toHaveLength(1);
    expect(permission.holds()).toBe(false);
  });

  it('«signed out» from the shell (which says so for a keychain it cannot read too) does not end it: the online server is told all the same', async () => {
    await start({ keptValue: null });
    respond = (_seen, res) => json(res, 503, {});
    expect(JSON.parse((await withdraw()).text)).toEqual({ confirmed: false });
    access.clear();
    seen = [];
    respond = (_seen, res) => void res.writeHead(204).end();
    access.set('tok_same_grant', later(), SCOPES);
    await expect.poll(() => kept.at(-1)).toBe('done');
    expect(permission.holds()).toBe(false);
    expect(seen.map((s) => s.url)).toEqual(['/api/oauth/desktop/withdraw-community']);
  });

  it('a 401 confirms nothing: the token may only be past its time, and its renewal does not bring the permission back', async () => {
    await start();
    respond = (_seen, res) => json(res, 401, { code: 'invalid_token' });
    expect(JSON.parse((await withdraw()).text)).toEqual({ confirmed: false });
    access.set('tok_renewed', later(), SCOPES);
    expect(code(await write('/api/article-discussions', GLOSSA))).toBe('community_write_required');
    expect(seen.every((s) => s.url.endsWith('/withdraw-community'))).toBe(true);
  });

  it('a renewal already on its way when it was confirmed does not lift it; a sign-in asked for does', async () => {
    await start();
    respond = (_seen, res) => void res.writeHead(204).end();
    await withdraw();
    access.set('tok_in_flight', later(), SCOPES);
    expect(permission.holds()).toBe(false);
    await write('/api/local/community/allow');
    access.set('tok_consented', later(), SCOPES);
    expect(permission.holds()).toBe(true);
  });

  it('is told even when it cannot be kept; neither is an error the page shows', async () => {
    await start();
    permission = new CommunityPermission({ access, withdrawOnline: () => Promise.resolve(true), save: () => Promise.reject(new Error('disk')), kept: null });
    expect(await permission.withdraw()).toBe(true);
    expect(permission.holds()).toBe(false);
    permission = new CommunityPermission({ access, withdrawOnline: () => Promise.resolve(false), save: () => Promise.reject(new Error('disk')), kept: null });
    await expect(permission.withdraw()).rejects.toThrow('disk');
    expect(permission.holds()).toBe(false);
  });
});

describe('what the page asks before the lawyer writes', () => {
  it('whether they may, and under which name, without naming a text', async () => {
    await start();
    respond = (_seen, res) => json(res, 200, { name: 'Avv. Prova', glossa: null, reply: null, id: 'x' });
    expect(JSON.parse((await call(port, { path: '/api/local/community?norma=art-1453' })).text)).toEqual({ state: 'ready', permission: true, name: 'Avv. Prova', glossa: null, reply: null });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([['GET', '/api/article-discussions/writer', '']]);
    seen = [];
    access.set('tok_2', later(), ['sources:read', 'community:read']);
    expect(JSON.parse((await call(port, { path: '/api/local/community' })).text)).toEqual({ state: 'community_write_required', permission: false });
    expect(seen).toEqual([]);
  });

  it('says the permission apart from the glosse turned off, and is never ready without a name', async () => {
    await start();
    const ask = async () => JSON.parse((await call(port, { path: '/api/local/community' })).text) as Record<string, unknown>;
    glosse = false;
    expect(await ask()).toEqual({ state: 'glosse_off', permission: true });
    expect(seen).toEqual([]);
    glosse = true;
    respond = (_seen, res) => json(res, 429, { detail: 'x' });
    expect(await ask()).toEqual({ state: 'network_needed', permission: true });
  });
});
