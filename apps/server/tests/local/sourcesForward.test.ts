import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import express from 'express';
import { AccessHolder, NEEDED_WINDOW_MS, USABLE_MARGIN_MS, parseAccessLine, parseOnlineOrigin } from '../../src/local/access';
import { NETWORK_COPY, ONLINE_SIGN_IN_COPY, SOURCE_ROUTES, localSources } from '../../src/local/sources';
import { call } from './http';

/**
 * The sources through LexCraft online (G-659): the local router against a stub upstream on 127.0.0.1, with the access
 * the shell would hand it. The router takes an http origin here; only the entry point insists on https.
 */
interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

const TOKEN = 'tok_ABC-123_xyz';
let upstream: http.Server;
let upstreamOrigin: string;
let seen: Seen[] = [];
let releaseStream: (() => void) | null = null;
let upstreamStatus401 = false;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => resolve(text));
  });
}

beforeAll(async () => {
  upstream = http.createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    const path = (req.url ?? '').split('?')[0];
    if (upstreamStatus401) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"detail":"no"}');
    if (path === '/fetch_tree') {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': 'inline; filename="a.json"',
        'cache-control': 'max-age=60',
        'retry-after': '7',
        'content-length': String('{"ok":true}'.length),
        'set-cookie': 'sid=upstream; Path=/',
        'x-powered-by': 'upstream',
        'access-control-allow-origin': '*',
        'strict-transport-security': 'max-age=1',
        server: 'upstream',
      });
      return void res.end(JSON.stringify({ ok: true }));
    }
    if (path === '/parse_query') return void res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ echoed: body }));
    if (path === '/stream_article_text') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('first\n');
      releaseStream = () => res.end('second\n');
      return;
    }
    if (path === '/search_decisions') return void res.writeHead(302, { location: 'https://evil.example/x' }).end();
    if (path === '/fetch_rubriche') {
      const zipped = zlib.gzipSync(Buffer.from('{"rubriche":"compressed"}'));
      return void res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(zipped.length) }).end(zipped);
    }
    if (path === '/fetch_decision_pdf') return void res.writeHead(429, { 'retry-after': '3', 'content-type': 'application/json' }).end('{"detail":"slow down"}');
    if (path === '/fetch_recitals') return; // never answers
    if (path === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    res.writeHead(404).end('upstream 404');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamOrigin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => {
  upstream.closeAllConnections();
  upstream.close(() => resolve());
}));

let clock = 1_000_000_000_000;
let lines: string[] = [];
let access: AccessHolder;
let server: http.Server;
let port: number;

function holder(): AccessHolder {
  return new AccessHolder({ write: (line) => { lines.push(line); }, now: () => clock });
}

/** A local app: the sources router, then what the app would do for anything else. */
async function startLocal(origin: string | null, headersTimeoutMs?: number): Promise<void> {
  access = holder();
  const local = express();
  local.disable('x-powered-by');
  local.use(localSources('test', origin ? { origin, access, headersTimeoutMs } : null));
  local.use((_req, res) => void res.status(404).type('text').send('the app'));
  server = http.createServer(local);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
}

const stopLocal = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
const signedIn = () => access.set(TOKEN, clock / 1000 + 600);

beforeEach(() => {
  seen = [];
  lines = [];
  releaseStream = null;
  upstreamStatus401 = false;
  clock = 1_000_000_000_000;
});

describe('without an online origin', () => {
  beforeEach(() => startLocal(null));
  afterEach(() => stopLocal());

  it('answers 503 «serve la rete» on every source route, and /version stays local', async () => {
    for (const route of SOURCE_ROUTES) {
      const answer = await call(port, { path: route });
      expect({ route, status: answer.status, body: JSON.parse(answer.text) }).toEqual({ route, status: 503, body: { detail: NETWORK_COPY, code: 'network_needed' } });
    }
    expect((await call(port, { path: '/version' })).status).toBe(200);
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe('with an online origin', () => {
  beforeEach(async () => {
    await startLocal(upstreamOrigin, 400);
    signedIn();
  });
  afterEach(() => stopLocal());

  it('forwards a GET with its path, query and the Bearer header', async () => {
    const answer = await call(port, { path: '/fetch_tree?urn=urn%3Anir%3Astato%3Aregio.decreto%3A1942-03-16%3B262&x=a%20b', headers: { accept: 'application/json', 'accept-language': 'it-IT' } });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].url).toBe('/fetch_tree?urn=urn%3Anir%3Astato%3Aregio.decreto%3A1942-03-16%3B262&x=a%20b');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers.accept).toBe('application/json');
    expect(seen[0].headers['accept-language']).toBe('it-IT');
    expect(lines).toEqual([]);
  });

  it('forwards a POST with its body and content-type, and gives back the upstream status', async () => {
    const answer = await call(port, { method: 'POST', path: '/parse_query', body: { query: 'art. 1453 c.c.' } });
    expect(answer.status).toBe(201);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].headers['content-type']).toBe('application/json');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(JSON.parse(answer.text).echoed)).toEqual({ query: 'art. 1453 c.c.' });
  });

  it('forwards a path below a route, and /health', async () => {
    expect((await call(port, { path: '/health' })).status).toBe(200);
    expect((await call(port, { path: '/fetch_tree/sub/path' })).status).toBe(404);
    expect(seen.map((s) => s.url)).toEqual(['/health', '/fetch_tree/sub/path']);
  });

  it('sends no cookie, no X-VisuaLex-Client and no forwarding header', async () => {
    await call(port, {
      path: '/fetch_tree',
      headers: { cookie: 'lexcraft_window=secret; sid=other', 'x-visualex-client': 'web', 'x-forwarded-for': '10.0.0.1', origin: 'http://127.0.0.1', referer: 'http://127.0.0.1/x', authorization: 'Bearer from-the-web', 'x-custom': 'y' },
    });
    const headers = seen[0].headers;
    expect(headers.cookie).toBeUndefined();
    expect(headers['x-visualex-client']).toBeUndefined();
    expect(headers['x-forwarded-for']).toBeUndefined();
    expect(headers['x-custom']).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers.origin).toBeUndefined();
    // The web's own Authorization never travels; the token is the only one.
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('copies only content-type, content-disposition, content-length, cache-control and retry-after', async () => {
    const answer = await call(port, { path: '/fetch_tree' });
    expect(answer.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(answer.headers['content-disposition']).toBe('inline; filename="a.json"');
    expect(answer.headers['cache-control']).toBe('max-age=60');
    expect(answer.headers['retry-after']).toBe('7');
    expect(answer.headers['content-length']).toBe(String('{"ok":true}'.length));
    for (const name of ['set-cookie', 'x-powered-by', 'access-control-allow-origin', 'strict-transport-security']) {
      expect(answer.headers[name], name).toBeUndefined();
    }
    expect(answer.headers.server).toBeUndefined();
  });

  it('passes other upstream statuses (429) with their body', async () => {
    const answer = await call(port, { path: '/fetch_decision_pdf' });
    expect(answer.status).toBe(429);
    expect(answer.headers['retry-after']).toBe('3');
    expect(JSON.parse(answer.text)).toEqual({ detail: 'slow down' });
    expect(lines).toEqual([]);
  });

  it('streams: the first chunk arrives while the upstream is still writing', async () => {
    const chunks: string[] = [];
    const finished = await new Promise<string>((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/stream_article_text', agent: false }, (response) => {
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          chunks.push(chunk);
          if (chunks.join('') === 'first\n') {
            setTimeout(() => releaseStream?.(), 50);
          }
        });
        response.on('end', () => resolve(chunks.join('')));
      });
      request.on('error', reject);
    });
    expect(chunks[0]).toBe('first\n');
    expect(finished).toBe('first\nsecond\n');
  });

  it('hands over a body the upstream compressed decoded, without a length that no longer fits', async () => {
    const answer = await call(port, { path: '/fetch_rubriche' });
    expect(answer.status).toBe(200);
    expect(answer.text).toBe('{"rubriche":"compressed"}');
    expect(answer.headers['content-length']).toBeUndefined();
  });

  it('never forwards a path outside the source routes', async () => {
    for (const path of ['/api/auth/me', '/fetch_treex', '/', '//evil.example/fetch_tree', '/other']) {
      const answer = await call(port, { path });
      expect({ path, status: answer.status }).toEqual({ path, status: 404 });
      expect(answer.text).toBe('the app');
    }
    expect(seen).toEqual([]);
  });

  it('refuses a route written to walk out of its folder (dot segments, encoded or with a backslash)', async () => {
    for (const path of ['/fetch_tree/../api/auth/me', '/fetch_tree/%2e%2e/api/auth/me', '/fetch_tree/%2E%2E/%2e%2e/x', '/fetch_tree/..\\api\\x']) {
      const answer = await call(port, { path });
      expect({ path, status: answer.status }).toEqual({ path, status: 400 });
    }
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });

  describe('when there is no usable access', () => {
    it('no token: 503 online_sign_in and NEEDED missing; nothing leaves the computer', async () => {
      access.clear();
      const answer = await call(port, { path: '/fetch_tree' });
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.text)).toEqual({ detail: ONLINE_SIGN_IN_COPY, code: 'online_sign_in' });
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing\n']);
      expect(seen).toEqual([]);
    });

    it('a token is usable until 30 s before it expires, then NEEDED expired', async () => {
      access.set(TOKEN, clock / 1000 + 600);
      expect((await call(port, { path: '/fetch_tree' })).status).toBe(200);
      clock += 600_000 - USABLE_MARGIN_MS - 1;
      expect((await call(port, { path: '/fetch_tree' })).status).toBe(200);
      clock += 1;
      const answer = await call(port, { path: '/fetch_tree' });
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.text).code).toBe('online_sign_in');
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=expired\n']);
      expect(seen).toHaveLength(2);
    });

    it('a new token after an expired one works again', async () => {
      access.set(TOKEN, clock / 1000 + 10);
      expect((await call(port, { path: '/fetch_tree' })).status).toBe(503);
      access.set('tok_new', clock / 1000 + 600);
      expect((await call(port, { path: '/fetch_tree' })).status).toBe(200);
      expect(seen[0].headers.authorization).toBe('Bearer tok_new');
    });

    it('upstream 401: 503 online_sign_in (never 401) and NEEDED refused', async () => {
      upstreamStatus401 = true;
      const answer = await call(port, { path: '/fetch_tree' });
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.text)).toEqual({ detail: ONLINE_SIGN_IN_COPY, code: 'online_sign_in' });
      expect(answer.text).not.toContain('"no"');
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=refused\n']);
    });

    it('writes at most one NEEDED line per 5 s, whatever the reason', async () => {
      access.clear();
      await call(port, { path: '/fetch_tree' });
      await call(port, { path: '/fetch_tree' });
      clock += NEEDED_WINDOW_MS - 1;
      await call(port, { path: '/fetch_tree' });
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing\n']);
      clock += 1;
      access.set(TOKEN, clock / 1000 + 5);
      await call(port, { path: '/fetch_tree' });
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing\n', 'LEXCRAFT_ACCESS_NEEDED reason=expired\n']);
    });
  });

  it('upstream 3xx: 502 bad_gateway, the redirect is not followed and its location not given', async () => {
    const answer = await call(port, { path: '/search_decisions' });
    expect(answer.status).toBe(502);
    expect(JSON.parse(answer.text)).toEqual({ detail: 'Risposta inattesa da LexCraft online.', code: 'bad_gateway' });
    expect(answer.headers.location).toBeUndefined();
    expect(seen).toHaveLength(1);
  });

  it('a timeout before the headers: 503 network_needed', async () => {
    const answer = await call(port, { path: '/fetch_recitals' });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toEqual({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(lines).toEqual([]);
  });
});

describe('when the online server cannot be reached', () => {
  it('answers 503 network_needed and writes no NEEDED line', async () => {
    // A port that was just free and has nothing listening.
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const dead = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    await startLocal(`http://127.0.0.1:${dead}`);
    signedIn();
    try {
      const answer = await call(port, { path: '/fetch_tree' });
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.text)).toEqual({ detail: NETWORK_COPY, code: 'network_needed' });
      expect(lines).toEqual([]);
    } finally {
      await stopLocal();
    }
  });
});

describe('the access lines the shell writes on stdin', () => {
  const lineHolder = () => holder();

  it('parses a valid line, a sign-out and refuses the rest', () => {
    expect(parseAccessLine('access=abc_DEF-123 expires=1893456000')).toEqual({ kind: 'set', token: 'abc_DEF-123', expires: 1893456000 });
    expect(parseAccessLine('access=abc expires=1893456000\r')).toEqual({ kind: 'set', token: 'abc', expires: 1893456000 });
    expect(parseAccessLine('access=')).toEqual({ kind: 'clear' });
    expect(parseAccessLine('access= ')).toEqual({ kind: 'clear' });
    const max = 'a'.repeat(512);
    expect(parseAccessLine(`access=${max} expires=1`)).toEqual({ kind: 'set', token: max, expires: 1 });
    for (const bad of [
      '', 'access', 'access=abc', 'access=abc expires=', 'access=abc expires=-1', 'access=abc expires=1.5', 'access=abc expires=soon',
      `access=${'a'.repeat(513)} expires=1`, 'access=a+b expires=1', 'access=a/b expires=1', 'access=a=b expires=1', 'access=abc  expires=1',
      'access=abc expires=1 extra', 'access=abc expires=99999999999999999999', 'key=abc', 'ACCESS=abc expires=1',
    ]) {
      expect({ bad, parsed: parseAccessLine(bad) }).toEqual({ bad, parsed: null });
    }
  });

  it('a set line gives the token, a clear line forgets it at once, a malformed one changes nothing and says false', () => {
    const h = lineHolder();
    const future = clock / 1000 + 600;
    expect(h.current()).toEqual({ ok: false, reason: 'missing' });
    expect(h.apply(`access=${TOKEN} expires=${future}`)).toBe(true);
    expect(h.current()).toEqual({ ok: true, token: TOKEN });
    expect(h.apply('access=nonsense!')).toBe(false);
    expect(h.current()).toEqual({ ok: true, token: TOKEN });
    expect(h.apply('access=')).toBe(true);
    expect(h.current()).toEqual({ ok: false, reason: 'missing' });
  });

  it('never writes the token: not in the NEEDED line, not in anything it returns for a refused line', () => {
    const h = lineHolder();
    h.apply(`access=${TOKEN} expires=${clock / 1000 - 1}`);
    h.needed('expired');
    h.needed('refused');
    h.apply(`access=${TOKEN}!bad expires=1`);
    expect(lines.join('')).not.toContain(TOKEN);
  });

  it('LEXCRAFT_ONLINE_ORIGIN counts only as an https origin without path, credentials, query or fragment', () => {
    expect(parseOnlineOrigin('https://lexcraft.example')).toBe('https://lexcraft.example');
    expect(parseOnlineOrigin('https://lexcraft.example/')).toBe('https://lexcraft.example');
    expect(parseOnlineOrigin('https://lexcraft.example:8443')).toBe('https://lexcraft.example:8443');
    for (const bad of [undefined, '', 'http://lexcraft.example', 'ftp://x', 'lexcraft.example', 'https://u:p@lexcraft.example', 'https://lexcraft.example/api', 'https://lexcraft.example/?a=1', 'https://lexcraft.example/#x', 'file:///etc/passwd']) {
      expect({ bad, origin: parseOnlineOrigin(bad) }).toEqual({ bad, origin: null });
    }
  });
});
