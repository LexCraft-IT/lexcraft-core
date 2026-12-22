import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import express from 'express';
import { AccessHolder, NEEDED_WINDOW_MS, USABLE_MARGIN_MS, onlineFromEnv, parseAccessLine, parseOnlineOrigin } from '../../src/local/access';
import { ALIAS_CATALOG_TTL_MS, WARM_PATH, NETWORK_COPY, ONLINE_SIGN_IN_COPY, SOURCE_ROUTES, localSources } from '../../src/local/sources';
import { call } from './http';

/**
 * The sources through LexCraft online (G-659): the local router against a stub upstream on 127.0.0.1, with the access
 * the shell would hand it. The router takes an http origin here; only the entry point insists on https.
 */
interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string   /** The connection's source port, to see a connection reused (2b). */
  port: number;
}

const TOKEN = 'tok_ABC-123_xyz';
/** How long a request without a token waits for the shell here (`ACCESS_WAIT_MS` in the app). */
const WAIT_MS = 300;
let upstream: http.Server;
let upstreamOrigin: string;
let seen: Seen[] = [];
let releaseStream: (() => void) | null = null;
let closed: string[] = [];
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
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body, port: req.socket.remotePort ?? 0 });
    const path = (req.url ?? '').split('?')[0];
    res.on('close', () => closed.push(path));
    if (upstreamStatus401) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"detail":"no"}');
    if (path === '/fetch_tree') {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': 'inline; filename="a.json"',
        'cache-control': 'max-age=60',
        'retry-after': '7',
        'content-length': String('{"ok":true}'.length),
        'set-cookie': 'sid=upstream; Path=/',
        'x-content-type-options': 'sniff',
        'content-security-policy': 'default-src *',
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
    if (path === '/fetch_alias_catalog') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"act_names":["codice civile"]}');
    if (path.startsWith('/api/article-discussions')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
    res.writeHead(404).end('upstream 404');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamOrigin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => {
  upstream.closeAllConnections();
  upstream.close(() => resolve());
}));

async function waitFor(done: () => boolean, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (!done() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  return done();
}

/** A raw request line, as given (a client may write an absolute URI, which http.request never would). */
function raw(port: number, target: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('end', () => resolve(text));
    socket.on('error', (error) => resolve(`ERR ${error.message}`));
  });
}

let clock = 1_000_000_000_000;
let lines: string[] = [];
/** The forwarder's timing lines (2a). */
let timings: string[] = [];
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
  local.use(localSources('test', origin ? { origin, access, headersTimeoutMs, accessWaitMs: WAIT_MS, log: (line) => { timings.push(line); }, warm: false, now: () => clock } : null));
  local.use((_req, res) => void res.status(404).type('text').send('the app'));
  server = http.createServer(local);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
}

const stopLocal = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
const signedIn = () => access.set(TOKEN, clock / 1000 + 600);

beforeEach(() => {
  seen = [];
  closed = [];
  lines = [];
  timings = [];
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
    const version = await call(port, { path: '/version' });
    expect(version.status).toBe(200);
    // the online answer's shape, which the web's settings check (a bare string `commit` showed an error there)
    const body = JSON.parse(version.text);
    expect(typeof body.version).toBe('string');
    expect(typeof body.git.branch).toBe('string');
    expect(typeof body.git.commit.hash).toBe('string');
    expect(body.changelog).toEqual([]);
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

  it('forwards a GET with its path and the Bearer header, and never its query (G-678: only named fields)', async () => {
    const answer = await call(port, { path: '/fetch_tree?urn=urn%3Anir%3Astato%3Aregio.decreto%3A1942-03-16%3B262&x=a%20b', headers: { accept: 'application/json', 'accept-language': 'it-IT' } });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    // The sources read their body, never a query: none goes up.
    expect(seen[0].url).toBe('/fetch_tree');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers.accept).toBe('application/json');
    // Not the computer's language (G-678 §6 #7): only content-type and accept go up.
    expect(seen[0].headers['accept-language']).toBeUndefined();
    expect(lines).toEqual([]);
  });

  it('writes one timing line per forward: the route, the outcome and the times, never the query, the rest of the path, the body or the token', async () => {
    await call(port, { path: '/fetch_tree/abc?urn=Mario%20Rossi%20contratto' });
    await call(port, { method: 'POST', path: '/parse_query', body: { query: 'Mario Rossi contratto' } });
    await waitFor(() => timings.length === 2);
    expect(timings).toHaveLength(2);
    expect(timings[0]).toMatch(/^\[lexcraft\] source GET \/fetch_tree \d{3} headers_ms=\d+ total_ms=\d+ bytes=\d+$/);
    expect(timings[1]).toMatch(/^\[lexcraft\] source POST \/parse_query 201 headers_ms=\d+ total_ms=\d+ bytes=\d+$/);
    for (const line of timings) {
      expect(line).not.toMatch(/Mario|Rossi|contratto|abc|urn/);
      expect(line).not.toContain(TOKEN);
    }
  });

  it('times a forward refused for want of a token, without reaching the network', async () => {
    access.clear();
    await call(port, { path: '/fetch_article_text' });
    await waitFor(() => timings.length === 1);
    expect(timings[0]).toMatch(/^\[lexcraft\] source GET \/fetch_article_text 503:online_sign_in\(missing\) headers_ms=- total_ms=\d+ bytes=0$/);
  });

  it('forwards a POST with its body and content-type, and gives back the upstream status', async () => {
    const answer = await call(port, { method: 'POST', path: '/parse_query', body: { query: 'art. 1453 c.c.' } });
    expect(answer.status).toBe(201);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].headers['content-type']).toBe('application/json');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(JSON.parse(answer.text).echoed)).toEqual({ query: 'art. 1453 c.c.' });
  });

  it('sends only the fields each route reads: a label, a practice or any other key stays on the computer (G-678, G-621)', async () => {
    const norm = { act_type: 'codice civile', act_number: '', date: '', article: '1453', version: 'vigente', annex: '' };
    await call(port, { method: 'POST', path: '/parse_query', body: { query: 'art. 1453 c.c.', tabLabel: 'Rossi c. Bianchi', targetPracticeId: 'p-1' } });
    expect(JSON.parse(seen[0].body)).toEqual({ query: 'art. 1453 c.c.' });
    await call(port, { method: 'POST', path: '/fetch_tree', body: { urn: 'urn:nir:x', link: true, besideId: 'b-1', cliente: 'Rossi' } });
    expect(JSON.parse(seen[1].body)).toEqual({ urn: 'urn:nir:x', link: true });
    await call(port, { method: 'POST', path: '/search_decisions', body: { norma: { tipo_atto: 'codice civile', numero_articolo: '1453', nota: 'Rossi' }, tema: 'risoluzione', pratica: 'P-001' } });
    expect(JSON.parse(seen[2].body)).toEqual({ norma: { tipo_atto: 'codice civile', numero_articolo: '1453' }, tema: 'risoluzione' });
    await call(port, { method: 'POST', path: '/fetch_norm_links', body: { norms: [{ ...norm, label: 'Rossi' }], pin_day: '2026-12-08', dossier: 'd-1' } });
    expect(JSON.parse(seen[3].body)).toEqual({ norms: [{ act_type: 'codice civile', act_number: '', date: '', article: '1453', annex: '' }], pin_day: '2026-12-08' });
    await call(port, { method: 'POST', path: '/fetch_brocardi_info', body: { ...norm, tabLabel: 'Rossi' } });
    expect(JSON.parse(seen[4].body)).toEqual({});
    // The length upstream is the rebuilt body's.
    expect(Number(seen[0].headers['content-length'])).toBe(Buffer.byteLength(seen[0].body));
  });

  it('sends a search\'s court and mask, and nothing else of the mask (core #898, #899)', async () => {
    await call(port, { method: 'POST', path: '/search_decisions', body: { corte: 'giustizia_amministrativa', maschera: { tutte: 'appalto', frase: 'in house', nessuna: 'penale', cliente: 'Rossi' }, pratica: 'P-001' } });
    expect(JSON.parse(seen[0].body)).toEqual({ corte: 'giustizia_amministrativa', maschera: { tutte: 'appalto', frase: 'in house', nessuna: 'penale' } });
  });

  it('forwards the authorities\' measures with their own fields, and nothing of the practice', async () => {
    await call(port, { method: 'POST', path: '/fetch_measure', body: { autorita: 'consob', tipo: 'delibera', numero: '1', anno: 2024, pratica: 'P-001' } });
    await call(port, { method: 'POST', path: '/search_measures', body: { autorita: 'garante_privacy', q: 'x', dal: '2024-01-01', cliente: 'Rossi' } });
    expect(seen.map((s) => s.url)).toEqual(['/fetch_measure', '/search_measures']);
    expect(seen.map((s) => JSON.parse(s.body))).toEqual([
      { autorita: 'consob', tipo: 'delibera', numero: '1', anno: 2024 },
      { autorita: 'garante_privacy', q: 'x', dal: '2024-01-01' },
    ]);
  });

  it('forwards the Corte costituzionale\'s massime with the article\'s URN, page and role alone (G-847)', async () => {
    await call(port, { method: 'POST', path: '/search_corte_cost_massime', body: { urn: 'urn:nir:stato:costituzione~art3', pagina: 2, ruolo: 'norma', pratica: 'P-001' } });
    expect(seen[0].url).toBe('/search_corte_cost_massime');
    expect(JSON.parse(seen[0].body)).toEqual({ urn: 'urn:nir:stato:costituzione~art3', pagina: 2, ruolo: 'norma' });
  });

  it('forwards the reviews\' volumes, each route by its own name and with its own fields', async () => {
    // '/fetch_rassegne' matches whole segments here, so it does not cover them as the ingress's prefix does online.
    await call(port, { method: 'POST', path: '/fetch_rassegne_volumi', body: { pratica: 'P-001' } });
    await call(port, { method: 'POST', path: '/fetch_rassegne_indice', body: { volume: 96, pratica: 'P-001' } });
    await call(port, { method: 'POST', path: '/fetch_rassegne_capitolo', body: { volume: 96, sezione: 20839, passo: 'massimario|96|20839|3', pratica: 'P-001' } });
    expect(seen.map((s) => s.url)).toEqual(['/fetch_rassegne_volumi', '/fetch_rassegne_indice', '/fetch_rassegne_capitolo']);
    expect(seen.map((s) => JSON.parse(s.body))).toEqual([{}, { volume: 96 }, { volume: 96, sezione: 20839 }]);
    // Words sent by mistake go up to be refused there, as on the search's `urn`.
    await call(port, { method: 'POST', path: '/fetch_rassegne_indice', body: { volume: 96, q: 'danno' } });
    expect(JSON.parse(seen[3].body)).toEqual({ volume: 96, q: 'danno' });
  });

  it('a named field of the wrong shape goes up as null, never as it came; a list with an item that is not an object is refused', async () => {
    await call(port, { method: 'POST', path: '/search_decisions', body: { norma: 'Rossi c. Bianchi', tema: 't' } });
    expect(JSON.parse(seen[0].body)).toEqual({ norma: null, tema: 't' });
    await call(port, { method: 'POST', path: '/fetch_norm_links', body: { norms: { label: 'Rossi' } } });
    expect(JSON.parse(seen[1].body)).toEqual({ norms: null });
    const refused = await call(port, { method: 'POST', path: '/fetch_norm_links', body: { norms: [{ act_type: 'c.c.' }, 'Rossi'] } });
    expect(refused.status).toBe(400);
    expect(seen).toHaveLength(2);
  });

  it('refuses a source body that is not a JSON object, with nothing sent upstream', async () => {
    for (const body of ['text', [1, 2], 5, null]) {
      const answer = await call(port, { method: 'POST', path: '/parse_query', body });
      expect({ body, status: answer.status }).toEqual({ body, status: 400 });
    }
    expect(seen).toEqual([]);
  });

  it('forwards a path below a route; the health check is answered here, never forwarded (G-678 §6 #7)', async () => {
    for (const path of ['/health', '/health/detailed']) {
      const answer = await call(port, { path });
      expect({ path, status: answer.status, body: JSON.parse(answer.text) }).toEqual({ path, status: 200, body: { status: 'ok', local: true } });
    }
    expect((await call(port, { path: '/fetch_tree/sub/path' })).status).toBe(404);
    expect(seen.map((s) => s.url)).toEqual(['/fetch_tree/sub/path']);
  });

  it('keeps the alias catalogue for a day: asked once, then served without the network, then asked again', async () => {
    const first = await call(port, { path: '/fetch_alias_catalog' });
    expect(first.status).toBe(200);
    expect(JSON.parse(first.text)).toEqual({ act_names: ['codice civile'] });
    const second = await call(port, { path: '/fetch_alias_catalog' });
    expect(second.text).toBe(first.text);
    expect(second.headers['content-type']).toMatch(/^application\/json/);
    expect(second.headers['x-content-type-options']).toBe('nosniff');
    expect(seen.filter((s) => s.url === '/fetch_alias_catalog')).toHaveLength(1);
    // Kept without a token too: nothing goes online.
    access.clear();
    expect((await call(port, { path: '/fetch_alias_catalog' })).status).toBe(200);
    access.set(TOKEN, clock / 1000 + 600);
    clock += ALIAS_CATALOG_TTL_MS + 1;
    access.set(TOKEN, clock / 1000 + 600);
    expect((await call(port, { path: '/fetch_alias_catalog' })).status).toBe(200);
    expect(seen.filter((s) => s.url === '/fetch_alias_catalog')).toHaveLength(2);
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
    for (const path of ['/api/auth/me', '/fetch_treex', '/fetch_tree%2f..%2fapi', '/', '//evil.example/fetch_tree', '/other']) {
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

  it('refuses an encoded separator or dot in the path, in any case: the ingress would decode it into /api', async () => {
    const paths = [
      '/fetch_tree/..%2fapi%2fauth%2fme', '/fetch_tree/..%2Fapi', '/fetch_tree/%5c..%5capi', '/fetch_tree/%5C..%5Capi',
      '/fetch_tree/a%2fb', '/fetch_tree/%2e', '/fetch_tree/%2E%2E', '/fetch_decision/%2e%2e%2fapi', '/fetch_tree/.%2e/api',
    ];
    for (const path of paths) {
      const answer = await call(port, { path });
      expect({ path, status: answer.status }).toEqual({ path, status: 400 });
    }
    expect(seen).toEqual([]);
    // An encoded dot or slash in the query is no path (and the query does not go up).
    expect((await call(port, { path: '/fetch_tree?urn=a%2fb%2e' })).status).toBe(200);
    expect(seen.map((s) => s.url)).toEqual(['/fetch_tree']);
  });

  it('builds the upstream address from the route list and the checked rest: canonical route, clean segments, rebuilt query', async () => {
    expect((await call(port, { path: '/FETCH_TREE/' })).status).toBe(200);
    expect((await call(port, { path: '/fetch_tree/a-b_c.d~e/f' })).status).toBe(404);
    expect((await call(port, { path: '/fetch_tree?a=1&a=2&b=%C3%A8&c=x%26y&d' })).status).toBe(200);
    expect(seen.map((s) => s.url)).toEqual(['/fetch_tree', '/fetch_tree/a-b_c.d~e/f', '/fetch_tree']);
    for (const path of ['/fetch_tree/a%20b', '/fetch_tree/a;b', '/fetch_tree/a:b', '/fetch_tree/a@b', '/fetch_tree//x', '/fetch_tree/./x', '/fetch_tree/a/..', '/fetch_tree/%41', '/fetch_tree/a,b']) {
      const answer = await call(port, { path });
      expect({ path, status: answer.status }).toEqual({ path, status: 400 });
    }
    expect(seen).toHaveLength(3);
  });

  it('a request line in absolute form to another host is refused by the origin check, with nothing sent upstream', async () => {
    for (const target of ['http://evil.example/fetch_tree', 'https://evil.example/fetch_tree?x=1', 'http://127.0.0.1:9/fetch_tree']) {
      const answer = await raw(port, target);
      expect({ target, status: answer.split('\r\n')[0] }).toEqual({ target, status: 'HTTP/1.1 400 Bad Request' });
      expect(answer).toContain('"code":"bad_request"');
    }
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('sets nosniff and a locked-down CSP on a forwarded answer, whatever the upstream sent', async () => {
    const answer = await call(port, { path: '/fetch_tree' });
    expect(answer.headers['x-content-type-options']).toBe('nosniff');
    expect(answer.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    const stream = await call(port, { path: '/fetch_rubriche' });
    expect(stream.headers['x-content-type-options']).toBe('nosniff');
    expect(stream.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
  });

  it('stops the upstream request when the web goes away before the headers', async () => {
    await stopLocal();
    await startLocal(upstreamOrigin, 20_000);
    signedIn();
    const request = http.get({ host: '127.0.0.1', port, path: '/fetch_recitals', agent: false });
    request.on('error', () => undefined);
    expect(await waitFor(() => seen.length === 1)).toBe(true);
    request.destroy();
    expect(await waitFor(() => closed.includes('/fetch_recitals'))).toBe(true);
  });

  it('stops the upstream request when the web goes away in the middle of a streamed body', async () => {
    const request = http.get({ host: '127.0.0.1', port, path: '/stream_article_text', agent: false }, (response) => {
      response.once('data', () => request.destroy());
    });
    request.on('error', () => undefined);
    expect(await waitFor(() => closed.includes('/stream_article_text'))).toBe(true);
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
      // No word from the shell within the wait: the renewal is stuck on the network, not a sign-in to ask for.
      expect(JSON.parse(answer.text).code).toBe('network_needed');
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

    it('the web background call (/fetch_alias_catalog) answers the sign-in 503 without a token but never asks for one', async () => {
      access.clear();
      for (const path of ['/fetch_alias_catalog', '/FETCH_ALIAS_CATALOG', '/fetch_alias_catalog?x=1']) {
        const answer = await call(port, { path });
        expect({ path, status: answer.status, code: JSON.parse(answer.text).code }).toEqual({ path, status: 503, code: 'online_sign_in' });
      }
      access.set(TOKEN, clock / 1000 + 5);
      expect((await call(port, { path: '/fetch_alias_catalog' })).status).toBe(503);
      expect(lines).toEqual([]);
      expect(seen).toEqual([]);
      // A lawyer's action does ask.
      await call(port, { path: '/fetch_tree' });
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=expired\n']);
    });

    it('upstream 401: 503 online_sign_in (never 401) and NEEDED refused', async () => {
      upstreamStatus401 = true;
      const answer = await call(port, { path: '/fetch_tree' });
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.text)).toEqual({ detail: ONLINE_SIGN_IN_COPY, code: 'online_sign_in' });
      expect(answer.text).not.toContain('"no"');
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=refused\n']);
    });

    it('before the first token, a search asks and waits: a token written meanwhile is used (renewal on use, G-678)', async () => {
      await stopLocal();
      await startLocal(upstreamOrigin, 400);
      const pending = call(port, { path: '/fetch_tree' });
      expect(await waitFor(() => lines.length === 1)).toBe(true);
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing\n']);
      access.set('tok_renewed', clock / 1000 + 600);
      const answer = await pending;
      expect(answer.status).toBe(200);
      expect(seen[0].headers.authorization).toBe('Bearer tok_renewed');
    });

    it('a POST that waited for the renewal still goes up whole, with its named fields only', async () => {
      access.set(TOKEN, clock / 1000 + 10);
      const pending = call(port, { method: 'POST', path: '/parse_query', body: { query: 'art. 1453 c.c.', tabLabel: 'Rossi c. Bianchi' } });
      expect(await waitFor(() => lines.length === 1)).toBe(true);
      expect(seen).toEqual([]);
      access.set('tok_renewed', clock / 1000 + 600);
      expect((await pending).status).toBe(201);
      expect(seen[0].headers.authorization).toBe('Bearer tok_renewed');
      expect(JSON.parse(seen[0].body)).toEqual({ query: 'art. 1453 c.c.' });
    });

    it('a search with an expired token waits for the renewal it asked for', async () => {
      access.set(TOKEN, clock / 1000 + 10);
      const pending = call(port, { path: '/fetch_tree' });
      expect(await waitFor(() => lines.length === 1)).toBe(true);
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=expired\n']);
      access.set('tok_renewed', clock / 1000 + 600);
      expect((await pending).status).toBe(200);
      expect(seen[0].headers.authorization).toBe('Bearer tok_renewed');
    });

    it('waits no longer than the shell answers: signed out meanwhile is the sign-in 503 at once', async () => {
      await stopLocal();
      await startLocal(upstreamOrigin, 400);
      const started = Date.now();
      const pending = call(port, { path: '/fetch_tree' });
      expect(await waitFor(() => lines.length === 1)).toBe(true);
      access.clear();
      const answer = await pending;
      expect(JSON.parse(answer.text).code).toBe('online_sign_in');
      expect(Date.now() - started).toBeLessThan(WAIT_MS);
      expect(seen).toEqual([]);
    });

    it('after the lawyer signed out a search asks for the sign-in and answers at once, without waiting', async () => {
      access.clear();
      const started = Date.now();
      const answer = await call(port, { path: '/fetch_tree' });
      expect(JSON.parse(answer.text).code).toBe('online_sign_in');
      expect(Date.now() - started).toBeLessThan(WAIT_MS);
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing\n']);
    });

    it('a web that gives up while waiting sends nothing upstream, even when the token comes', async () => {
      await stopLocal();
      await startLocal(upstreamOrigin, 400);
      const request = http.get({ host: '127.0.0.1', port, path: '/fetch_tree' });
      request.on('error', () => undefined);
      expect(await waitFor(() => lines.length === 1)).toBe(true);
      request.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      access.set(TOKEN, clock / 1000 + 600);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(seen).toEqual([]);
      expect(await waitFor(() => timings.length === 1)).toBe(true);
      expect(timings[0]).toMatch(/ gone /);
    });

    it('a quiet ask of the glosse never keeps a search from asking within the 5 s', async () => {
      await stopLocal();
      await startLocal(upstreamOrigin, 400);
      await call(port, { path: '/api/article-discussions?normaKey=k&articleId=1' });
      await call(port, { path: '/fetch_tree' });
      await call(port, { path: '/api/article-discussions?normaKey=k&articleId=1' });
      expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=quiet\n', 'LEXCRAFT_ACCESS_NEEDED reason=missing\n']);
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

describe('the glosse, read-only, through the same channel (G-659, glosse (b))', () => {
  beforeEach(async () => {
    await startLocal(upstreamOrigin, 400);
    signedIn();
  });
  afterEach(() => stopLocal());

  it('forwards the glosse readings with the Bearer header, query rebuilt', async () => {
    for (const path of ['/api/article-discussions?normaKey=k&articleId=1&sort=recent', '/api/article-discussions/passages?normaKey=k&articleId=1', '/api/article-discussions/thread-1']) {
      const answer = await call(port, { path });
      expect(answer.status, path).toBe(200);
    }
    expect(seen.map((request) => request.url)).toEqual([
      '/api/article-discussions?normaKey=k&articleId=1&sort=recent',
      '/api/article-discussions/passages?normaKey=k&articleId=1',
      '/api/article-discussions/thread-1',
    ]);
    for (const request of seen) {
      expect(request.method).toBe('GET');
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('forwards the Forum\'s Community feed, GET only, query rebuilt (G-677)', async () => {
    expect((await call(port, { path: '/api/article-discussions/feed?page=2&materia=civile' })).status).toBe(200);
    expect(seen.map((request) => [request.method, request.url])).toEqual([['GET', '/api/article-discussions/feed?page=2&materia=civile']]);
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('never forwards a write, or a deeper path: they stay the app\'s', async () => {
    expect((await call(port, { method: 'POST', path: '/api/article-discussions/feed', body: { title: 't' } })).text).toBe('the app');
    expect((await call(port, { method: 'POST', path: '/api/article-discussions', body: { title: 't' } })).text).toBe('the app');
    expect((await call(port, { path: '/api/article-discussions/thread-1/comments' })).text).toBe('the app');
    expect((await call(port, { path: '/api/article-discussion-comments/c1/vote' })).text).toBe('the app');
    expect(seen).toEqual([]);
  });

  it('before the first token asks quietly (never a sign-in) and uses the token the shell renews meanwhile', async () => {
    await stopLocal();
    await startLocal(upstreamOrigin, 400);
    const pending = call(port, { path: '/api/article-discussions?normaKey=k&articleId=1' });
    expect(await waitFor(() => lines.length === 1)).toBe(true);
    expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=quiet\n']);
    access.set(TOKEN, clock / 1000 + 600);
    expect((await pending).status).toBe(200);
  });

  it('answers quietly once signed out, and never asks the shell for anything', async () => {
    access.clear();
    const answer = await call(port, { path: '/api/article-discussions/passages?normaKey=k&articleId=1' });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text).code).toBe('online_section');
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('answers quietly when the online server refuses the token (a connection without community:read)', async () => {
    upstreamStatus401 = true;
    const answer = await call(port, { path: '/api/article-discussions?normaKey=k&articleId=1' });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text).code).toBe('online_section');
    expect(lines).toEqual([]);
  });
});

describe('a warm connection to the online server (2b)', () => {
  let warmServer: http.Server;
  let warmAccess: AccessHolder;
  let warmPort: number;
  beforeEach(async () => {
    warmAccess = holder();
    const local = express();
    local.use(localSources('test', { origin: upstreamOrigin, access: warmAccess, log: () => undefined }));
    warmServer = http.createServer(local);
    await new Promise<void>((resolve) => warmServer.listen(0, '127.0.0.1', resolve));
    warmPort = (warmServer.address() as AddressInfo).port;
  });
  afterEach(() => new Promise<void>((resolve) => { warmServer.closeAllConnections(); warmServer.close(() => resolve()); }));

  it('opens a connection ahead at each new token, on a public address and with nothing of the account', async () => {
    warmAccess.set(TOKEN, clock / 1000 + 600);
    expect(await waitFor(() => seen.some((request) => request.url === WARM_PATH))).toBe(true);
    const warm = seen.find((request) => request.url === WARM_PATH)!;
    expect(warm.method).toBe('GET');
    expect(warm.headers.authorization).toBeUndefined();
    expect(warm.headers.cookie).toBeUndefined();
  });

  it('reuses one connection for requests in a row, the warming one included', async () => {
    warmAccess.set(TOKEN, clock / 1000 + 600);
    await waitFor(() => seen.some((request) => request.url === WARM_PATH));
    await call(warmPort, { path: '/fetch_tree' });
    await call(warmPort, { path: '/fetch_tree' });
    const ports = new Set(seen.map((request) => request.port));
    expect(seen).toHaveLength(3);
    expect(ports.size).toBe(1);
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

describe('the origin the entry point takes from its environment', () => {
  it('forwards for an https origin, and not when certificate checks are off', () => {
    const env = { LEXCRAFT_ONLINE_ORIGIN: 'https://lexcraft.example' };
    expect(onlineFromEnv(env)).toEqual({ origin: 'https://lexcraft.example', warning: null });
    expect(onlineFromEnv({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: '1' }).origin).toBe('https://lexcraft.example');
    const off = onlineFromEnv({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: '0' });
    expect(off.origin).toBeNull();
    expect(off.warning).toContain('NODE_TLS_REJECT_UNAUTHORIZED=0');
  });

  it('says nothing without an origin, and warns of one that is not https', () => {
    expect(onlineFromEnv({})).toEqual({ origin: null, warning: null });
    expect(onlineFromEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toEqual({ origin: null, warning: null });
    expect(onlineFromEnv({ LEXCRAFT_ONLINE_ORIGIN: 'http://lexcraft.example' }).warning).toContain('not an https origin');
  });
});

describe('the access lines the shell writes on stdin', () => {
  const lineHolder = () => holder();

  it('parses a valid line, a sign-out and refuses the rest', () => {
    expect(parseAccessLine('access=abc_DEF-123 expires=1893456000')).toEqual({ kind: 'set', token: 'abc_DEF-123', expires: 1893456000, scopes: ['sources:read'] });
    expect(parseAccessLine('access=abc expires=1893456000\r')).toEqual({ kind: 'set', token: 'abc', expires: 1893456000, scopes: ['sources:read'] });
    expect(parseAccessLine('access=')).toEqual({ kind: 'clear' });
    expect(parseAccessLine('access= ')).toEqual({ kind: 'clear' });
    const max = 'a'.repeat(512);
    expect(parseAccessLine(`access=${max} expires=1`)).toEqual({ kind: 'set', token: max, expires: 1, scopes: ['sources:read'] });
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
