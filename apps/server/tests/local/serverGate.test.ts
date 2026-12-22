import { afterAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { SESSION_PATH } from '../../src/local/guards';
import { createTestUser } from '../helpers';
import { isLocalRun } from '../localRun';
import { call, cookieHeader } from './http';

/**
 * The real local server (`buildLocalServer`) with the gate of Work's one-time steps held shut (spec
 * 2026-12-03-work-soggetti-members-design §4): who waits and who does not, and what starts the steps. The steps
 * themselves are a promise the test holds: tests/work/upgradeStartup.test.ts has the real ones.
 *
 * On the local file only: the server is the desktop app's, with its database and its app.
 */
describe.skipIf(!isLocalRun())('the local server, while the file is being made ready', () => {
  const launchSecret = randomBytes(32).toString('base64url');
  let server: http.Server;
  let port: number;
  let webDir: string;
  let passes = 0;
  const shellLines: string[] = [];
  let open!: () => void;
  const ready = new Promise<void>((resolve) => { open = resolve; });
  let cookies: Array<{ name: string; value: string }> = [];
  const window = () => ({ cookie: cookieHeader(cookies) });
  const until = async (condition: () => boolean, what: string): Promise<void> => {
    for (let n = 0; n < 500; n += 1) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`still waiting for ${what}`);
  };
  const settledWithin = async <T,>(promise: Promise<T>, ms: number): Promise<T | 'waiting'> => Promise.race([promise, new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms))]);

  // The profile is made in the test, after the tables were emptied for it: the exchange opens its session.
  async function start(): Promise<void> {
    const profile = await createTestUser('profilo-locale');
    webDir = mkdtempSync(path.join(tmpdir(), 'lexcraft-gate-'));
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>LexCraft</title>');
    server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    const { buildLocalServer } = await import('../../src/local/server');
    server.on('request', buildLocalServer({ port, webDir, launchSecret, profileId: profile.id, ready: () => { passes += 1; return ready; }, shellLine: (line) => { shellLines.push(line); }, account: { online: true, choices: () => ({ sources: 'local', glosse: null }), setMode: () => {}, sourcesDir: webDir } }));
  }
  afterAll(async () => {
    open();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (webDir) rmSync(webDir, { recursive: true, force: true });
  });

  it('starts the steps when the shell has its session, holds only the app, and lets it through once the file is ready', async () => {
    await start();

    // Before the shell's exchange nobody has the window's cookie: nothing reaches the gate, nothing starts the steps.
    for (const route of ['/api/auth/me', '/api/work/status', '/api/local/online', '/']) {
      expect({ route, status: (await call(port, { path: route })).status }).toEqual({ route, status: 403 });
    }
    // «Cancella i dati di questo computer» (T201) is behind the same guards: no line for the shell without the window.
    expect((await call(port, { method: 'POST', path: '/api/local/wipe', headers: { 'x-visualex-client': 'web' }, body: { confirm: 'CANCELLA', folders: false } })).status).toBe(403);
    // So is connecting an account (T201): the choices, the sign-out.
    expect((await call(port, { path: '/api/local/choices' })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: '/api/local/online/sign-out', headers: { 'x-visualex-client': 'web' }, body: {} })).status).toBe(403);
    expect(shellLines).toEqual([]);
    // Nor does an exchange that is refused.
    expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${randomBytes(32).toString('base64url')}` } })).status).toBe(403);
    expect((await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}`, origin: `http://127.0.0.1:${port}` } })).status).toBe(403);
    expect(passes).toBe(0);

    // The shell's exchange is answered while the gate is shut: it uses the database, and the shell gives it 10 s.
    const exchange = await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launchSecret}` } });
    expect(exchange.status).toBe(200);
    cookies = (JSON.parse(exchange.text) as { cookies: Array<{ name: string; value: string }> }).cookies;
    expect(cookies).toHaveLength(2);
    // Its answer is what starts the steps: once, and without any request from the page (a window hidden at login).
    await until(() => passes === 1, 'the steps to be started by the exchange');

    // What does not read the database is answered at once: the page, the online status, the sources' routes.
    const page = await call(port, { path: '/pratiche/P-001', headers: window() });
    expect({ status: page.status, html: page.text.includes('<title>LexCraft</title>') }).toEqual({ status: 200, html: true });
    expect(JSON.parse((await call(port, { path: '/api/local/online', headers: window() })).text)).toEqual({ available: false, signedIn: false, glosse: false, publishOffered: false, publish: false });
    expect((await call(port, { path: '/version', headers: window() })).status).toBe(200);
    // So is the wipe: it reads no file, and with the window it tells the shell.
    const wipe = await call(port, { method: 'POST', path: '/api/local/wipe', headers: { ...window(), 'x-visualex-client': 'web' }, body: { confirm: 'CANCELLA', folders: false } });
    expect(wipe.status).toBe(202);
    expect(shellLines).toEqual(["LEXCRAFT_WIPE folders=0\n"]);
    expect(JSON.parse((await call(port, { path: '/api/local/choices', headers: window() })).text)).toEqual({ sources: 'local', glosse: 'unset' });
    expect((await call(port, { method: 'POST', path: '/api/local/online/sign-out', headers: { ...window(), 'x-visualex-client': 'web' }, body: {} })).status).toBe(202);
    expect(shellLines.at(-1)).toBe('LEXCRAFT_SIGN_OUT\n');
    // The health check is answered here, with or without an online origin (G-678 §6 #7).
    expect((await call(port, { path: '/health', headers: window() })).status).toBe(200);
    expect(passes).toBe(1);

    // The app waits: with the session, and without it (it is the app that asks for the session, after the gate).
    const me = call(port, { path: '/api/auth/me', headers: window() });
    const work = call(port, { path: '/api/work/status', headers: window() });
    await until(() => passes === 3, 'both requests at the gate');
    expect(await settledWithin(me, 150)).toBe('waiting');
    expect(await settledWithin(work, 20)).toBe('waiting');
    // Without the window's cookie it is still refused before the gate.
    expect((await call(port, { path: '/api/auth/me' })).status).toBe(403);
    expect(passes).toBe(3);

    open();
    expect((await me).status).toBe(200);
    expect((await work).status).toBe(200);
    expect((await call(port, { path: '/api/dossiers', headers: window() })).status).toBe(200);
  });
});
