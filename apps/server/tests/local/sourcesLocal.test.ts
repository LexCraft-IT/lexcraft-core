import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import express from 'express';
import { AccessHolder } from '../../src/local/access';
import {
  LOCAL_BAD_GATEWAY_COPY, NETWORK_COPY, ONLINE_SIGN_IN_OR_LOCAL_COPY, ONLINE_UNAVAILABLE_COPY, SOURCES_STARTING_COPY, SOURCE_ROUTES, localSources,
} from '../../src/local/sources';
import {
  SCRAPERS_SECRET_HEADER, ScrapersHolder, SETTING_KEYS, SourcesSettings, modeOf, parseModeLine, parseScrapersLine, parseSettingLine, type SourcesMode, type Switch,
} from '../../src/local/scrapers';
import { call } from './http';

/**
 * The sources on the computer (spec 2026-12-12-desktop-self-hosted-sources §1, §3, «Security points»): the local router
 * against a stub of the scrapers' process on 127.0.0.1, with the secret the shell would hand it, and the lawyer's
 * choice of where the sources are read.
 */
const SECRET = 'scrapers_secret-0123456789abcdefghijkl';
const TOKEN = 'tok_ABC-123_xyz';

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
let scrapersServer: http.Server;
let scrapersPort: number;
let seen: Seen[] = [];
let refuseAll = false;

let onlineServer: http.Server;
let onlineOrigin: string;
let onlineSeen: Seen[] = [];

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => resolve(text));
  });
}

beforeAll(async () => {
  scrapersServer = http.createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    // As local_app.py's guard: the secret, once, or 401 with nothing else.
    if (refuseAll || req.headers[SCRAPERS_SECRET_HEADER] !== SECRET) return void res.writeHead(401, { 'content-length': '0' }).end();
    const path = (req.url ?? '').split('?')[0];
    if (path === '/fetch_tree') {
      return void res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'sid=x; Path=/',
        'access-control-allow-origin': '*',
        'x-powered-by': 'scrapers',
      }).end('{"ok":true}');
    }
    if (path === '/search_decisions') return void res.writeHead(302, { location: 'https://evil.example/' }).end();
    if (path === '/fetch_recitals') return; // never answers
    if (path === '/fetch_alias_catalog') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"act_names":[]}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ echoed: body }));
  });
  await new Promise<void>((resolve) => scrapersServer.listen(0, '127.0.0.1', resolve));
  scrapersPort = (scrapersServer.address() as AddressInfo).port;

  onlineServer = http.createServer(async (req, res) => {
    onlineSeen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: await readBody(req) });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"online":true}');
  });
  await new Promise<void>((resolve) => onlineServer.listen(0, '127.0.0.1', resolve));
  onlineOrigin = `http://127.0.0.1:${(onlineServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const server of [scrapersServer, onlineServer]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

let server: http.Server;
let port: number;
let scrapers: ScrapersHolder;
let mode: SourcesMode | null;
let glosse: Switch | null;
let timings: string[];
let access: AccessHolder;

async function startLocal({ online = false, headersTimeoutMs }: { online?: boolean; headersTimeoutMs?: number } = {}): Promise<void> {
  scrapers = new ScrapersHolder();
  access = new AccessHolder({ write: () => undefined });
  const local = express();
  local.disable('x-powered-by');
  local.use(localSources(
    'test',
    online ? { origin: onlineOrigin, access, accessWaitMs: 50, warm: false, log: () => undefined } : null,
    { scrapers, mode: () => mode, glosse: () => glosse, headersTimeoutMs, log: (line) => { timings.push(line); } },
  ));
  local.use((_req, res) => void res.status(404).type('text').send('the app'));
  server = http.createServer(local);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
}

const ready = () => scrapers.apply(`scrapers port=${scrapersPort} secret=${SECRET}`);

beforeEach(() => {
  seen = [];
  onlineSeen = [];
  timings = [];
  refuseAll = false;
  mode = 'local';
  glosse = null;
});
afterEach(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

describe('the shell lines', () => {
  it('reads a scrapers line, and refuses anything else', async () => {
    await startLocal();
    expect(parseScrapersLine(`scrapers port=51234 secret=${SECRET}`)).toEqual({ kind: 'set', port: 51234, secret: SECRET });
    expect(parseScrapersLine('scrapers=')).toEqual({ kind: 'clear' });
    for (const bad of [
      `scrapers port=80 secret=${SECRET}`, `scrapers port=70000 secret=${SECRET}`, 'scrapers port=51234 secret=short',
      `scrapers port=51234 secret=${SECRET} host=evil`, `scrapers port=51234 secret=${'a'.repeat(129)}`, `scrapers secret=${SECRET}`,
    ]) expect(parseScrapersLine(bad)).toBeNull();
    const holder = new ScrapersHolder();
    expect(holder.apply('access=')).toBe(false);
    expect(holder.apply('scrapers port=1 secret=x')).toBe(true);
    expect(holder.current()).toBeNull();
    expect(holder.apply(`scrapers port=51234 secret=${SECRET}`)).toBe(true);
    expect(holder.current()).toEqual({ port: 51234, secret: SECRET });
    expect(holder.apply('scrapers=')).toBe(true);
    expect(holder.current()).toBeNull();
  });

  it('keeps each choice, then uses it, then tells the shell; never changes one by itself', async () => {
    await startLocal();
    expect(parseModeLine('sources-mode=local')).toBe('local');
    expect(parseModeLine('sources-mode=online')).toBe('online');
    expect(parseModeLine('sources-mode=elsewhere')).toBeNull();
    expect(parseModeLine('glosse-online=on')).toBeNull();
    expect(modeOf('nonsense')).toBeNull();
    expect(parseSettingLine('glosse-online=off')).toEqual({ name: 'glosse', value: 'off' });
    expect(parseSettingLine('anonymous-counts=on')).toEqual({ name: 'counts', value: 'on' });
    for (const bad of ['glosse-online=yes', 'anonymous-counts=', 'anonymous-counts=on extra', 'sources-mode=on', 'counts=on']) {
      expect(parseSettingLine(bad), bad).toBeNull();
    }
    const kept = new Map<string, string>();
    const written: string[] = [];
    const settings = new SourcesSettings({ read: async (key) => kept.get(key) ?? null, save: async (key, value) => { kept.set(key, value); }, write: (line) => { written.push(line); } });
    await settings.load();
    settings.announce();
    // Nothing chosen: the anonymous counts are not on until the lawyer turns them on.
    expect(written).toEqual(['LEXCRAFT_SOURCES_SETTINGS mode=unset glosse=unset counts=unset\n']);
    expect(settings.counts()).toBeNull();
    expect(settings.apply('sources-mode=local')).toBe(true);
    expect(settings.apply('glosse-online=off')).toBe(true);
    expect(settings.apply('anonymous-counts=on')).toBe(true);
    await settings.settled();
    expect(Object.fromEntries(kept)).toEqual({ [SETTING_KEYS.mode]: 'local', [SETTING_KEYS.glosse]: 'off', [SETTING_KEYS.counts]: 'on' });
    expect(settings.current()).toEqual({ mode: 'local', glosse: 'off', counts: 'on' });
    expect(written.at(-1)).toBe('LEXCRAFT_SOURCES_SETTINGS mode=local glosse=off counts=on\n');
    expect(settings.apply('pick id=x cancel')).toBe(false);
    // A malformed setting is taken (it is no one else's) and changes nothing.
    expect(settings.apply('anonymous-counts=maybe')).toBe(true);
    await settings.settled();
    expect(settings.counts()).toBe('on');
    // A failed save keeps the old choice, and says which it is.
    const failing = new SourcesSettings({ read: async (key) => (key === SETTING_KEYS.mode ? 'local' : null), save: async () => { throw new Error('disk'); }, write: (line) => { written.push(line); } });
    await failing.load();
    failing.apply('sources-mode=online');
    await failing.settled();
    expect(failing.mode()).toBe('local');
    expect(written.at(-1)).toBe('LEXCRAFT_SOURCES_SETTINGS mode=local glosse=unset counts=unset\n');
    // A kept value the build does not know is no choice.
    const odd = new SourcesSettings({ read: async () => 'maybe', save: async () => undefined, write: () => undefined });
    await odd.load();
    expect(odd.current()).toEqual({ mode: null, glosse: null, counts: null });
  });
});

describe('the sources on the computer', () => {
  it('sends the secret, never the account, the cookies or the query; only the named fields', async () => {
    await startLocal({ online: true });
    access.set(TOKEN, Date.now() / 1000 + 600);
    ready();
    const answer = await call(port, {
      method: 'POST',
      path: '/fetch_decision?practice=Rossi',
      headers: { cookie: 'lexcraft_session=abc', authorization: 'Bearer web', 'accept-language': 'it', accept: 'application/json' },
      body: { corte: 'cassazione', numero: '1', anno: '2024', pratica: 'Rossi c. Bianchi', label: 'Dossier Rossi' },
    });
    expect(answer.status).toBe(200);
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request.url).toBe('/fetch_decision');
    expect(request.headers[SCRAPERS_SECRET_HEADER]).toBe(SECRET);
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers['accept-language']).toBeUndefined();
    expect(request.headers.origin).toBeUndefined();
    expect(JSON.parse(request.body)).toEqual({ corte: 'cassazione', numero: '1', anno: '2024' });
    expect(onlineSeen).toHaveLength(0);
    expect(timings.at(-1)).toMatch(/^\[lexcraft\] source POST \/fetch_decision 200 .* via=local$/);
    expect(timings.join('\n')).not.toMatch(/Rossi|cassazione|2024/);
  });

  it('applies BODY_FIELDS to every source route', async () => {
    await startLocal();
    ready();
    for (const route of SOURCE_ROUTES.filter((r) => !['/fetch_tree', '/fetch_alias_catalog', '/search_decisions', '/fetch_recitals'].includes(r))) {
      seen = [];
      await call(port, { method: 'POST', path: route, body: { cliente: 'Rossi', note: 'riservato' } });
      expect(seen, route).toHaveLength(1);
      expect(seen[0].body, route).not.toMatch(/Rossi|riservato/);
    }
  });

  it('hands the web only the named response headers, and follows no redirect', async () => {
    await startLocal();
    ready();
    const tree = await call(port, { method: 'POST', path: '/fetch_tree', body: { urn: 'x' } });
    expect(tree.status).toBe(200);
    expect(tree.headers['set-cookie']).toBeUndefined();
    expect(tree.headers['access-control-allow-origin']).toBeUndefined();
    expect(tree.headers['x-powered-by']).toBeUndefined();
    expect(tree.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    const moved = await call(port, { method: 'POST', path: '/search_decisions', body: {} });
    expect(moved.status).toBe(502);
    expect(JSON.parse(moved.text)).toEqual({ detail: LOCAL_BAD_GATEWAY_COPY, code: 'bad_gateway' });
  });

  it('refuses a path that is no route of ours', async () => {
    await startLocal();
    ready();
    for (const path of ['/fetch_tree/..%2f..%2fadmin', '/fetch_tree/%2e%2e', '/fetch_tree/a%5cb']) {
      const answer = await call(port, { method: 'POST', path, body: {} });
      expect(answer.status, path).toBe(400);
    }
    expect(seen).toHaveLength(0);
  });

  it('says the sources are starting, never a sign-in, until the process is there', async () => {
    await startLocal({ online: true });
    const before = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(before.status).toBe(503);
    expect(JSON.parse(before.text)).toEqual({ detail: SOURCES_STARTING_COPY, code: 'sources_starting' });
    expect(before.headers['retry-after']).toBe('3');
    // The process restarted with another secret, and the shell has not said so yet.
    refuseAll = true;
    ready();
    const refused = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(refused.status).toBe(503);
    expect(JSON.parse(refused.text).code).toBe('sources_starting');
    // The process went away.
    const gone = await new Promise<number>((resolve) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const free = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(free));
      });
    });
    scrapers.apply(`scrapers port=${gone} secret=${SECRET}`);
    const unreachable = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(unreachable.status).toBe(503);
    expect(JSON.parse(unreachable.text).code).toBe('sources_starting');
    expect(onlineSeen).toHaveLength(0);
  });

  it('a source that keeps the process past the wait is the network, not «starting»', async () => {
    await startLocal({ headersTimeoutMs: 200 });
    ready();
    const answer = await call(port, { method: 'POST', path: '/fetch_recitals', body: {} });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toEqual({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(timings.at(-1)).toContain('503:network_needed(timeout)');
  });

  it('with the computer chosen, the glosse are not read online either', async () => {
    await startLocal({ online: true });
    access.set(TOKEN, Date.now() / 1000 + 600, ['sources:read', 'community:read']);
    ready();
    const local = await call(port, { path: '/api/article-discussions?urn=x' });
    expect(local.status).toBe(503);
    expect(JSON.parse(local.text).code).toBe('online_section');
    expect(onlineSeen).toHaveLength(0);
    mode = 'online';
    expect((await call(port, { path: '/api/article-discussions?urn=x' })).status).toBe(200);
    expect(onlineSeen).toHaveLength(1);
  });

  it('the glosse follow the lawyer\'s own switch, whatever the sources\' mode', async () => {
    await startLocal({ online: true });
    access.set(TOKEN, Date.now() / 1000 + 600, ['sources:read', 'community:read']);
    ready();
    for (const [sourcesMode, switched, reached] of [
      ['local', 'on', true], ['local', 'off', false], ['online', 'off', false], ['online', 'on', true], [null, 'off', false], [null, null, true],
    ] as Array<[SourcesMode | null, Switch | null, boolean]>) {
      mode = sourcesMode;
      glosse = switched;
      onlineSeen = [];
      const answer = await call(port, { path: '/api/article-discussions?urn=x' });
      expect(answer.status, `${sourcesMode} ${switched}`).toBe(reached ? 200 : 503);
      expect(onlineSeen, `${sourcesMode} ${switched}`).toHaveLength(reached ? 1 : 0);
    }
  });

  it('keeps the health check and the glosse off the scrapers', async () => {
    await startLocal();
    ready();
    expect((await call(port, { path: '/health' })).status).toBe(200);
    expect((await call(port, { path: '/api/article-discussions' })).text).toBe('the app');
    expect(seen).toHaveLength(0);
  });
});

describe('the lawyer\'s choice', () => {
  it('online chosen goes online, with the computer offered when the account is not usable', async () => {
    await startLocal({ online: true });
    ready();
    mode = 'online';
    access.apply('access=');
    const signedOut = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(signedOut.status).toBe(503);
    expect(JSON.parse(signedOut.text)).toEqual({ detail: ONLINE_SIGN_IN_OR_LOCAL_COPY, code: 'online_sign_in' });
    access.set(TOKEN, Date.now() / 1000 + 600);
    const answer = await call(port, { method: 'POST', path: '/fetch_tree', body: { urn: 'x' } });
    expect(answer.status).toBe(200);
    expect(onlineSeen.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(onlineSeen.at(-1)?.headers[SCRAPERS_SECRET_HEADER]).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it('online chosen with no online server says so and offers the computer; never switches', async () => {
    await startLocal();
    ready();
    mode = 'online';
    const answer = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toEqual({ detail: ONLINE_UNAVAILABLE_COPY, code: 'online_unavailable' });
    expect(seen).toHaveLength(0);
  });

  it('before the choice, as before it existed: online with an origin, else the network is needed', async () => {
    await startLocal();
    ready();
    mode = null;
    const offline = await call(port, { method: 'POST', path: '/fetch_tree', body: {} });
    expect(JSON.parse(offline.text)).toEqual({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(seen).toHaveLength(0);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await startLocal({ online: true });
    ready();
    mode = null;
    access.set(TOKEN, Date.now() / 1000 + 600);
    expect((await call(port, { method: 'POST', path: '/fetch_tree', body: {} })).status).toBe(200);
    expect(onlineSeen).toHaveLength(1);
    expect(seen).toHaveLength(0);
  });
});
