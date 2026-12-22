import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { READY_WAIT_MS, SESSION_PATH, UPGRADING, WINDOW_COOKIE, portGuard, readCookie, sameSecret, sessionExchange, whenReady, windowGuard } from '../../src/local/guards';
import { derivedSecrets, parseLaunchLine } from '../../src/local/main';
import { call } from './http';

/**
 * The port's checks one by one (spec §6), on a small server built from the same guards as the local entry point:
 * the exact Host, no request another site starts, the shell's exchange by the launch secret only, the window's cookie.
 */
const launchSecret = randomBytes(32).toString('base64url');
const windowToken = randomBytes(32).toString('base64url');
let server: http.Server;
let port: number;
let opened = 0;

beforeAll(async () => {
  server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  const local = express();
  local.use(portGuard(port));
  local.post(SESSION_PATH, sessionExchange(launchSecret, async () => {
    opened += 1;
    return { cookies: [{ name: WINDOW_COOKIE, value: windowToken }] };
  }));
  local.use(windowGuard(windowToken));
  local.get('/api/health', (_req, res) => void res.json({ status: 'ok' }));
  server.on('request', local);
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const withWindow = { cookie: `${WINDOW_COOKIE}=${windowToken}` };

describe('the Host', () => {
  it('passes 127.0.0.1:<port> and refuses anything else with 421, the window cookie notwithstanding', async () => {
    expect((await call(port, { path: '/api/health', headers: withWindow })).status).toBe(200);
    for (const host of [`localhost:${port}`, 'evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `[::1]:${port}`]) {
      const answer = await call(port, { path: '/api/health', headers: { ...withWindow, host } });
      expect({ host, status: answer.status }).toEqual({ host, status: 421 });
    }
    // No Host at all: Node's own HTTP server refuses an HTTP/1.1 request without one (400) before the guard would.
    expect([400, 421]).toContain((await call(port, { path: '/api/health', headers: { ...withWindow, host: null } })).status);
  });
});

describe('requests another site starts', () => {
  it('refuses a foreign Origin, or the null one, with 403', async () => {
    for (const origin of ['http://evil.example', `http://localhost:${port}`, `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`, 'null']) {
      const answer = await call(port, { path: '/api/health', headers: { ...withWindow, origin } });
      expect({ origin, status: answer.status }).toEqual({ origin, status: 403 });
    }
    expect((await call(port, { path: '/api/health', headers: { ...withWindow, origin: `http://127.0.0.1:${port}` } })).status).toBe(200);
  });

  it('refuses Sec-Fetch-Site cross-site and same-site, passes same-origin and none', async () => {
    for (const [site, status] of [['cross-site', 403], ['same-site', 403], ['same-origin', 200], ['none', 200]] as const) {
      const answer = await call(port, { path: '/api/health', headers: { ...withWindow, 'sec-fetch-site': site } });
      expect({ site, status: answer.status }).toEqual({ site, status });
    }
  });

  it('refuses a preflight from another site, and never sends a CORS header', async () => {
    const preflight = await call(port, {
      method: 'OPTIONS',
      path: '/api/health',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    const own = await call(port, { path: '/api/health', headers: withWindow });
    expect(Object.keys(own.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
  });
});

describe("the shell's exchange", () => {
  it('opens the window only for the launch secret, in the Authorization header', async () => {
    const before = opened;
    expect((await call(port, { method: 'POST', path: SESSION_PATH })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${randomBytes(32).toString('base64url')}` } })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}x` } })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: launchSecret } })).status).toBe(403);
    expect(opened).toBe(before);
    const answer = await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}` } });
    expect(answer.status).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(answer.text)).toEqual({
      cookies: [{ name: WINDOW_COOKIE, value: windowToken }],
      attributes: { path: '/', httpOnly: true, sameSite: 'Lax' },
    });
  });

  it('never takes the secret from the URL', async () => {
    for (const path of [`${SESSION_PATH}?k=${launchSecret}`, `${SESSION_PATH}?authorization=Bearer%20${launchSecret}`]) {
      expect((await call(port, { method: 'POST', path })).status).toBe(403);
      expect((await call(port, { method: 'GET', path })).status).toBe(403);
    }
    expect((await call(port, { path: `/api/health?k=${launchSecret}` })).status).toBe(403);
    expect((await call(port, { path: `/api/health?${WINDOW_COOKIE}=${windowToken}` })).status).toBe(403);
  });

  it('refuses a request that looks like a browser, even with the secret', async () => {
    const auth = { authorization: `Bearer ${launchSecret}` };
    for (const extra of [{ origin: `http://127.0.0.1:${port}` }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-mode': 'cors' }, { 'sec-fetch-dest': 'empty' }]) {
      expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { ...auth, ...extra } })).status).toBe(403);
    }
  });
});

describe("the window's cookie", () => {
  it("is needed on every request, and must be exactly this launch's", async () => {
    expect((await call(port, { path: '/api/health' })).status).toBe(403);
    expect((await call(port, { path: '/api/health', headers: { cookie: `${WINDOW_COOKIE}=${randomBytes(32).toString('base64url')}` } })).status).toBe(403);
    expect((await call(port, { path: '/api/health', headers: { cookie: `x${WINDOW_COOKIE}=${windowToken}` } })).status).toBe(403);
    expect((await call(port, { path: '/api/health', headers: { cookie: `${WINDOW_COOKIE}=${windowToken}x` } })).status).toBe(403);
    expect((await call(port, { path: '/nowhere', headers: {} })).status).toBe(403);
    expect((await call(port, { path: '/api/health', headers: { cookie: `other=1; ${WINDOW_COOKIE}=${windowToken}` } })).status).toBe(200);
  });
});

/**
 * Step 4 (`whenReady`): what reaches the app waits for the file to be ready, behind the shell's exchange and the
 * window's cookie. The gate is Work's one-time steps (`src/work/upgrade/startup.ts`); here a promise the test holds.
 * The real server's order is held on the real server (tests/local/serverGate.test.ts).
 */
describe('what waits for the file to be ready', () => {
  let gated: http.Server;
  let gatedPort: number;
  let passes = 0;
  let open!: () => void;
  let fail!: (error: Error) => void;
  let ready: Promise<void>;
  /** The requests the app ran, and the server's side of each connection that reached the gate. */
  const ran: string[] = [];
  const reached: Array<{ path: string; closed: Promise<void> }> = [];
  const hold = () => {
    ready = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
    // A failure is the test's to make and to watch: never an unhandled one.
    ready.catch(() => undefined);
  };
  /** Waits for a condition, never for a time: a loaded machine is late, not wrong. */
  const until = async (condition: () => boolean, what: string): Promise<void> => {
    for (let n = 0; n < 500; n += 1) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`still waiting for ${what}`);
  };

  beforeAll(async () => {
    hold();
    gated = http.createServer();
    await new Promise<void>((resolve) => gated.listen(0, '127.0.0.1', resolve));
    gatedPort = (gated.address() as AddressInfo).port;
    const local = express();
    local.use(portGuard(gatedPort));
    local.post(SESSION_PATH, sessionExchange(launchSecret, async () => ({ cookies: [{ name: WINDOW_COOKIE, value: windowToken }] })));
    local.use(windowGuard(windowToken));
    const gate = () => { passes += 1; return ready; };
    const app: express.RequestHandler = (req, res) => { ran.push(`${req.method} ${req.path}`); res.json({ api: req.path }); };
    // `/api/` waits as long as a test holds the gate; `/short/` is told to come back after 100 ms.
    const api = whenReady(gate, app, 60_000);
    const short = whenReady(gate, app, 100);
    local.use((req, res, next) => {
      if (!req.path.startsWith('/api/') && !req.path.startsWith('/short/')) return next();
      reached.push({ path: req.path, closed: new Promise<void>((resolve) => req.socket.once('close', () => resolve())) });
      return req.path.startsWith('/api/') ? api(req, res, next) : short(req, res, next);
    });
    local.get('/page', (_req, res) => void res.send('the page'));
    local.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(500).send('failed'));
    gated.on('request', local);
  });
  afterAll(() => new Promise<void>((resolve) => gated.close(() => resolve())));

  const settledWithin = async <T,>(promise: Promise<T>, ms: number): Promise<T | 'waiting'> => Promise.race([promise, new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms))]);

  it('holds a request to the app until the file is ready, and not the exchange, the page or a refusal', async () => {
    const first = call(gatedPort, { path: '/api/work/status', headers: withWindow });
    const second = call(gatedPort, { path: '/api/dossiers', headers: withWindow });
    await until(() => passes === 2, 'both requests at the gate');
    expect(await settledWithin(first, 150)).toBe('waiting');
    // The shell's exchange, which the shell gives 10 seconds, and the page's own files are answered meanwhile.
    expect((await call(gatedPort, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}` } })).status).toBe(200);
    expect((await call(gatedPort, { path: '/page', headers: withWindow })).text).toBe('the page');
    // A request the guards refuse never reaches the gate: it does not start the steps.
    expect((await call(gatedPort, { path: '/api/work/status' })).status).toBe(403);
    expect((await call(gatedPort, { path: '/api/work/status', headers: { ...withWindow, host: 'evil.example' } })).status).toBe(421);
    expect(passes).toBe(2);
    expect(await settledWithin(second, 50)).toBe('waiting');
    expect(ran).toEqual([]);

    open();
    expect([(await first).text, (await second).text]).toEqual(['{"api":"/api/work/status"}', '{"api":"/api/dossiers"}']);
    // Once it is ready, a request passes at once.
    expect(await settledWithin(call(gatedPort, { path: '/api/x', headers: withWindow }), 5000)).toMatchObject({ status: 200 });
  });

  it('tells a request that waited too long to come back, 503 with Retry-After, and never runs it afterwards', async () => {
    hold();
    ran.length = 0;
    const answer = await call(gatedPort, { method: 'POST', path: '/short/work/practices', headers: withWindow, body: { client: 'Mario Rossi' } });
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toEqual({ detail: UPGRADING, error: 'work_upgrading' });
    expect(answer.headers['retry-after']).toBe('5');
    expect(answer.headers['cache-control']).toBe('no-store');
    // Its limit is under the page's own 30 seconds, so the page hears this and not a timeout of its own.
    expect(READY_WAIT_MS).toBeLessThan(30_000);
    // The same on a connection the client keeps open, as a browser does: it is still there when the file is ready,
    // and the request it was told to send again is not run behind the answer it already has.
    const kept = connect(gatedPort, '127.0.0.1');
    kept.on('error', () => undefined);
    let heard = '';
    kept.on('data', (chunk) => { heard += String(chunk); });
    const body = JSON.stringify({ client: 'Mario Rossi' });
    kept.write(`POST /short/work/practices HTTP/1.1\r\nHost: 127.0.0.1:${gatedPort}\r\nCookie: ${WINDOW_COOKIE}=${windowToken}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    await until(() => heard.includes('work_upgrading'), 'the 503 on the kept connection');
    expect(heard).toMatch(/^HTTP\/1\.1 503 /);
    expect(kept.destroyed).toBe(false);

    open();
    // The file is ready: the next request runs, the ones that were sent away do not, late.
    expect((await call(gatedPort, { path: '/api/after-the-wait', headers: withWindow })).status).toBe(200);
    expect(ran).toEqual(['GET /api/after-the-wait']);
    expect(heard.match(/HTTP\/1\.1 /g)).toHaveLength(1);
    kept.destroy();
  });

  it('a request told to come back is not run even when its client and its request are still whole: the answer it has is the reason', async () => {
    // Node destroys a request once its answer is out, which alone would stop the app in the test above. Here neither
    // the request nor its socket is destroyed, as in the instant between the answer and its end: only the gate's own
    // memory of having answered keeps the app from running behind that answer (and from throwing on a sent header).
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => { ready = resolve; });
    const sent: unknown[] = [];
    const res = { headersSent: false, status(code: number) { sent.push(code); return res; }, set() { return res; }, json(body: unknown) { res.headersSent = true; sent.push(body); return res; } };
    let runs = 0;
    whenReady(() => gate, () => { runs += 1; }, 10)({ destroyed: false, socket: { destroyed: false } } as never, res as never, () => { runs += 100; });
    await until(() => sent.length === 2, 'the 503');
    expect(sent).toEqual([503, { detail: UPGRADING, error: 'work_upgrading' }]);
    ready();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runs).toBe(0);
  });

  it('never runs a request whose client went away while it waited: a write the lawyer saw fail does not happen later', async () => {
    hold();
    ran.length = 0;
    reached.length = 0;
    // A DELETE and a POST without a body, as the page sends them: nothing to read, so nothing else would stop them.
    const sockets = ['DELETE /api/work/practices/P-001?version=1', 'POST /api/work/events/E-0001/done'].map((line) => {
      const socket = connect(gatedPort, '127.0.0.1');
      socket.on('error', () => undefined);
      socket.write(`${line} HTTP/1.1\r\nHost: 127.0.0.1:${gatedPort}\r\nCookie: ${WINDOW_COOKIE}=${windowToken}\r\nContent-Length: 0\r\n\r\n`);
      return socket;
    });
    await until(() => reached.length === 2, 'both requests at the gate');
    for (const socket of sockets) socket.destroy();
    await Promise.all(reached.map((request) => request.closed));
    open();
    expect((await call(gatedPort, { path: '/api/after-the-gate', headers: withWindow })).status).toBe(200);
    expect(ran).toEqual(['GET /api/after-the-gate']);
  });

  it('never runs the app on a gate that broke: the error goes to the error handler', async () => {
    hold();
    ran.length = 0;
    const waiting = call(gatedPort, { path: '/api/work/status', headers: withWindow });
    fail(new Error('the gate broke'));
    expect(await waiting).toMatchObject({ status: 500, text: 'failed' });
    expect(ran).toEqual([]);
    hold();
    open();
  });
});

describe('the helpers', () => {
  it('parses only `key=<64 hex> launch=<secret>`', () => {
    const key = randomBytes(32).toString('hex');
    expect(parseLaunchLine(`key=${key} launch=${launchSecret}\n`)).toEqual({ keyHex: key, launchSecret });
    expect(parseLaunchLine(`key=${key.toUpperCase()} launch=${launchSecret}`)).toBeNull();
    expect(parseLaunchLine(`key=${key.slice(1)} launch=${launchSecret}`)).toBeNull();
    expect(parseLaunchLine(`key=${key} launch=short`)).toBeNull();
    expect(parseLaunchLine(`launch=${launchSecret} key=${key}`)).toBeNull();
    expect(parseLaunchLine(`key=${key} launch=${launchSecret} extra=1`)).toBeNull();
  });

  it("derives the server's secrets from the key: stable, distinct, never the key", () => {
    const key = randomBytes(32).toString('hex');
    const first = derivedSecrets(key);
    expect(derivedSecrets(key)).toEqual(first);
    expect(derivedSecrets(randomBytes(32).toString('hex'))).not.toEqual(first);
    expect(Buffer.from(first.filesKey, 'base64')).toHaveLength(32);
    expect(first.jwtSecret).not.toContain(key);
    expect(Buffer.from(first.filesKey, 'base64').toString('hex')).not.toBe(key);
    // The documents' store has a key of its own, never the act files'.
    expect(Buffer.from(first.workFilesKey, 'base64')).toHaveLength(32);
    expect(first.workFilesKey).not.toBe(first.filesKey);
  });

  it('compares secrets whatever their lengths, and reads only the named cookie', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret('', 'abc')).toBe(false);
    expect(readCookie({ headers: { cookie: 'a=1; b=2=3' } }, 'b')).toBe('2=3');
    expect(readCookie({ headers: { cookie: 'ab=1' } }, 'b')).toBeNull();
    expect(readCookie({ headers: {} }, 'b')).toBeNull();
  });
});
