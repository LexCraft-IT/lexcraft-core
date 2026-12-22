import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import net, { type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { SESSION_PATH } from '../../src/local/guards';
import http from 'node:http';
import { NETWORK_COPY, ONLINE_SIGN_IN_OR_LOCAL_COPY } from '../../src/local/sources';
import { call, cookieHeader } from './http';

/**
 * The sources through LexCraft online, at the entry point (G-659): the environment variable, the access lines on stdin
 * (read by the one reader that also reads the launch line) and the NEEDED line on stdout. The upstream is an https
 * address with nothing behind it: what these tests check is what the process does before and around the network.
 */
const SERVER = path.resolve(__dirname, '../..');
const TSX = path.join(SERVER, 'node_modules/tsx/dist/cli.mjs');
const MAIN = path.join(SERVER, 'src/local/main.ts');
const TSCONFIG = path.join(SERVER, 'tsconfig.json');
const TOKEN = 'tok_ENTRY-secret_0123456789';

interface Running {
  child: ChildProcess;
  port: number;
  root: string;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
  cookie: string;
  keyHex: string;
}

function baseEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA'];
  return Object.fromEntries(keep.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
}

async function deadPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

const running: Running[] = [];

/** Starts the entry point; `after` is written to stdin in the same chunk as the launch line. */
async function start(extraEnv: NodeJS.ProcessEnv, after = '', again?: { root: string; keyHex: string }): Promise<Running> {
  const root = again?.root ?? mkdtempSync(path.join(tmpdir(), 'lexcraft-online-'));
  const webDir = path.join(root, 'web');
  mkdirSync(webDir, { recursive: true });
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>LexCraft</title>');
  const keyHex = again?.keyHex ?? randomBytes(32).toString('hex');
  const launchSecret = randomBytes(32).toString('base64url');
  const env = { ...baseEnv(), LEXCRAFT_DATA_DIR: path.join(root, 'data'), LEXCRAFT_WEB_DIR: webDir, LEXCRAFT_PORT: String(20000 + Math.floor(Math.random() * 30000)), ...extraEnv };
  const child = spawn(process.execPath, [TSX, '--tsconfig', TSCONFIG, MAIN], { env, cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (chunk) => { out += String(chunk); });
  child.stderr!.on('data', (chunk) => { err += String(chunk); });
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  child.stdin!.write(`key=${keyHex} launch=${launchSecret}\n${after}`);
  const port = await new Promise<number>((resolve, reject) => {
    const check = () => {
      const ready = /^LEXCRAFT_READY port=(\d+) ready_ms=(\d+)$/m.exec(out);
      if (ready) resolve(Number(ready[1]));
    };
    child.stdout!.on('data', check);
    void exited.then((code) => reject(new Error(`the entry point exited (${code}) before READY: ${err.trim()}`)));
  });
  const answer = await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}` } });
  const cookie = cookieHeader((JSON.parse(answer.text) as { cookies: Array<{ name: string; value: string }> }).cookies);
  const one: Running = { child, port, root, stdout: () => out, stderr: () => err, exited, cookie, keyHex };
  running.push(one);
  return one;
}

async function waitUntil(done: () => Promise<boolean> | boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('condition not met in time');
}

const neededLines = (r: Running) => r.stdout().split('\n').filter((line) => line.startsWith('LEXCRAFT_ACCESS_NEEDED'));
const future = () => Math.floor(Date.now() / 1000) + 600;
const source = (r: Running) => call(r.port, { method: 'POST', path: '/fetch_article_text', headers: { cookie: r.cookie }, body: { act_type: 'codice civile', article: '1453' } });

afterEach(async () => {
  // Every process first, then the folders: two launches may share one (the next launch of the same data), and Windows
  // refuses to remove a folder a running process holds.
  const done = running.splice(0);
  for (const r of done) {
    if (r.child.exitCode === null) {
      r.child.stdin!.end();
      await r.exited;
    }
  }
  for (const root of new Set(done.map((r) => r.root))) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); // as in entry.test.ts: Windows, a working directory
});

describe('the entry point with an online origin', () => {
  it('without a token asks for one, then reads access lines written with the launch line, and signs out', async () => {
    const origin = `https://127.0.0.1:${await deadPort()}`;
    // A malformed line first, and a valid one in the same chunk as the launch line: neither may be lost or break start-up.
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: origin }, `access=not a token!\naccess=${TOKEN} expires=${future()}\n`);
    expect(r.stderr()).toContain('ignoring a stdin line the server does not know');
    expect(r.stderr()).not.toContain(TOKEN);

    // The token held: the request goes out (to nothing) and the answer is the network one, with no NEEDED line.
    const withToken = await source(r);
    expect(withToken.status).toBe(503);
    expect(JSON.parse(withToken.text)).toMatchObject({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(neededLines(r)).toEqual([]);

    // Signed out: forgotten at once, the sign-in answer and one NEEDED line.
    r.child.stdin!.write('access=\n');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const signedOut = await source(r);
    expect(signedOut.status).toBe(503);
    expect(JSON.parse(signedOut.text)).toMatchObject({ detail: ONLINE_SIGN_IN_OR_LOCAL_COPY, code: 'online_sign_in' });
    expect(neededLines(r)).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing']);

    // An expired token says so, once the 5 s window of the first line has passed.
    await new Promise((resolve) => setTimeout(resolve, 5100));
    r.child.stdin!.write(`access=${TOKEN} expires=${Math.floor(Date.now() / 1000) + 10}\n`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await source(r)).status).toBe(503);
    expect(neededLines(r)).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=missing', 'LEXCRAFT_ACCESS_NEEDED reason=expired']);

    // The token is on no output, and the server still stops when stdin closes.
    expect(r.stdout() + r.stderr()).not.toContain(TOKEN);
    const t0 = Date.now();
    r.child.stdin!.end();
    await r.exited;
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 120_000);

  it('the page\'s online routes sit behind the window\'s guard: no cookie 403; with it, the status and «Collega» (§7.3)', async () => {
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: 'https://lexcraft.invalid' });
    expect((await call(r.port, { path: '/api/local/online' })).status).toBe(403);
    expect((await call(r.port, { method: 'POST', path: '/api/local/online/sign-in', headers: { 'x-visualex-client': 'web' }, body: {} })).status).toBe(403);
    expect(neededLines(r)).toEqual([]);

    const status = await call(r.port, { path: '/api/local/online', headers: { cookie: r.cookie } });
    expect(JSON.parse(status.text)).toEqual({ available: true, signedIn: false, glosse: false, publishOffered: false, publish: false });
    r.child.stdin!.write(`access=tok_entry-1 expires=${future()} scopes=sources:read,community:read\n`);
    await waitUntil(async () => JSON.parse((await call(r.port, { path: '/api/local/online', headers: { cookie: r.cookie } })).text).glosse === true);

    const ask = await call(r.port, { method: 'POST', path: '/api/local/online/sign-in', headers: { cookie: r.cookie, 'x-visualex-client': 'web' }, body: {} });
    expect(ask.status).toBe(202);
    await waitUntil(async () => neededLines(r).includes('LEXCRAFT_ACCESS_NEEDED reason=user'));
    expect(r.stdout()).not.toContain('tok_entry-1');
    expect(r.stderr()).not.toContain('tok_entry-1');
  });

  it('/version stays local, and a source with no token never reaches the network', async () => {
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: `https://127.0.0.1:${await deadPort()}` });
    expect((await call(r.port, { path: '/version', headers: { cookie: r.cookie } })).status).toBe(200);
    // No token and no shell to renew one (G-678): after its wait the request says the network is needed; nothing left.
    expect(JSON.parse((await source(r)).text).code).toBe('network_needed');
  }, 120_000);
});

describe('an origin that is not https', () => {
  it('is warned of on stderr and the sources answer 503 «serve la rete», token or not, with no NEEDED line', async () => {
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: 'http://127.0.0.1:9' }, `access=${TOKEN} expires=${future()}\n`);
    expect(r.stderr()).toContain('LEXCRAFT_ONLINE_ORIGIN is not an https origin');
    expect(r.stderr()).not.toContain(TOKEN);
    const answer = await source(r);
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toMatchObject({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(neededLines(r)).toEqual([]);
  }, 120_000);
});

describe('certificate checks switched off', () => {
  it('does not forward: a warning on stderr, the 503 «serve la rete», token or not, no NEEDED line', async () => {
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: `https://127.0.0.1:${await deadPort()}`, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, `access=${TOKEN} expires=${future()}\n`);
    expect(r.stderr()).toContain('NODE_TLS_REJECT_UNAUTHORIZED=0: the sources stay offline');
    expect(r.stderr()).not.toContain(TOKEN);
    const answer = await source(r);
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toMatchObject({ detail: NETWORK_COPY, code: 'network_needed' });
    expect(neededLines(r)).toEqual([]);
  }, 120_000);
});

describe('publishing in the community, at the entry point (G-850)', () => {
  const get = async (r: Running, p: string) => {
    const answer = await call(r.port, { path: p, headers: { cookie: r.cookie } });
    return { status: answer.status, body: JSON.parse(answer.text) as Record<string, unknown> };
  };

  it('is there only for a shell that asks for the permission; a withdrawal is kept for the next launch', async () => {
    const origin = `https://127.0.0.1:${await deadPort()}`;
    const old = await start({ LEXCRAFT_ONLINE_ORIGIN: origin });
    expect((await get(old, '/api/local/online')).body).toMatchObject({ publishOffered: false, publish: false });
    const refused = await call(old.port, { method: 'POST', path: '/api/article-discussions', headers: { cookie: old.cookie, 'x-visualex-client': 'web' }, body: { title: 'x' } });
    expect(JSON.parse(refused.text)).toMatchObject({ code: 'online_section' });

    const env = { LEXCRAFT_ONLINE_ORIGIN: origin, LEXCRAFT_COMMUNITY_WRITE: '1' };
    const line = `access=${TOKEN} expires=${future()} scopes=sources:read,community:read,community:write\n`;
    const first = await start(env, line);
    expect((await get(first, '/api/local/online')).body).toMatchObject({ publishOffered: true, publish: true });
    const withdrawn = await call(first.port, { method: 'POST', path: '/api/local/community/withdraw', headers: { cookie: first.cookie, 'x-visualex-client': 'web' } });
    expect(JSON.parse(withdrawn.text)).toEqual({ confirmed: false });
    first.child.stdin!.end();
    await first.exited;
    const second = await start(env, line, { root: first.root, keyHex: first.keyHex });
    expect((await get(second, '/api/local/online')).body).toMatchObject({ publishOffered: true, publish: false });
    expect((await get(second, '/api/local/community')).body).toEqual({ state: 'community_write_required', permission: false });
  }, 40_000);
});

describe('the glosse switch, at the entry point (spec 2026-12-12 §8)', () => {
  it('with the switch off a glossa never goes online, whatever the sources\' mode', async () => {
    const r = await start({ LEXCRAFT_ONLINE_ORIGIN: `https://127.0.0.1:${await deadPort()}` }, `access=${TOKEN} expires=${future()} scopes=sources:read,community:read\n`);
    r.child.stdin!.write('sources-mode=online\nglosse-online=off\n');
    await waitUntil(() => r.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=online glosse=off'));
    const glossa = await call(r.port, { path: '/api/article-discussions?urn=x', headers: { cookie: r.cookie } });
    // Refused here, quietly: not the network's answer, which would mean it was sent.
    expect(glossa.status).toBe(503);
    expect(JSON.parse(glossa.text).code).toBe('online_section');
    r.child.stdin!.write('glosse-online=on\n');
    await waitUntil(() => r.stdout().includes('glosse=on'));
    // Now it is sent (to nothing behind the dead origin).
    const sent = await call(r.port, { path: '/api/article-discussions?urn=x', headers: { cookie: r.cookie } });
    expect(JSON.parse(sent.text).code).toBe('network_needed');
    expect(r.stdout() + r.stderr()).not.toContain(TOKEN);
  }, 120_000);
});

describe('the sources on the computer, at the entry point (spec 2026-12-12 §1, §3)', () => {
  it('announces the choice, keeps it across launches, and sends the scrapers\' secret on no output but the request', async () => {
    const SECRET = 'entry_scrapers-secret_0123456789abcdef';
    const seen: http.IncomingHttpHeaders[] = [];
    const stub = http.createServer((req, res) => {
      seen.push(req.headers);
      req.resume();
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"from":"scrapers"}'));
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const stubPort = (stub.address() as AddressInfo).port;
    try {
      // The scrapers' line may come before READY, with the launch line.
      const r = await start({}, `scrapers port=${stubPort} secret=${SECRET}\n`);
      await waitUntil(() => r.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=unset glosse=unset counts=unset'));
      // Before the choice, and no online origin: as before, the network is needed, and nothing reaches the scrapers.
      expect(JSON.parse((await source(r)).text).code).toBe('network_needed');
      expect(seen).toHaveLength(0);

      r.child.stdin!.write('sources-mode=local\n');
      await waitUntil(() => r.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=local'));
      const answer = await source(r);
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({ from: 'scrapers' });
      expect(seen[0]['x-lexcraft-secret']).toBe(SECRET);
      expect(seen[0].cookie).toBeUndefined();

      // The process stopped: «starting», never another side.
      r.child.stdin!.write('scrapers=\n');
      await waitUntil(async () => JSON.parse((await source(r)).text).code === 'sources_starting');
      expect(r.stdout() + r.stderr()).not.toContain(SECRET);

      // A choice written with the launch line, before READY, is not lost: it is applied once the file is open.
      const early = await start({}, 'sources-mode=online\nglosse-online=off\n');
      await waitUntil(() => early.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=online'));
      expect(early.stdout().indexOf('mode=unset')).toBeLessThan(early.stdout().indexOf('mode=online'));
      await waitUntil(() => early.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=online glosse=off counts=unset'));

      // The choice is kept in the file: the next launch announces it without being told.
      r.child.stdin!.end();
      await r.exited;
      const next = await start({}, '', { root: r.root, keyHex: r.keyHex });
      await waitUntil(() => next.stdout().includes('LEXCRAFT_SOURCES_SETTINGS mode=local'));
      expect(next.stdout()).not.toContain('mode=unset');
      // No scrapers' line yet in this launch: the computer is chosen, so «starting».
      expect(JSON.parse((await source(next)).text).code).toBe('sources_starting');
    } finally {
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  }, 120_000);
});
