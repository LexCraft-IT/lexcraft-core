// Connecting the app to a LexCraft online account (T201, spec 2026-12-17-desktop-connect-online-account-design): the
// page's routes, the lines for the shell, the lawyer's choices.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCOUNT_WINDOW_MS, CHOOSE_LINE, CLEAR_LINE, SIGN_OUT_LINE, accountRoutes, folderBytes } from '../../src/local/account';
import type { SourcesMode, Switch } from '../../src/local/scrapers';
import { call } from './http';

let server: http.Server | null = null;
const WEB = { 'x-visualex-client': 'web' };

interface Rig { lines: string[]; modes: SourcesMode[]; port: number; clock: { at: number }; state: { sources: SourcesMode | null; glosse: Switch | null } }

async function start(online = true, sourcesDir = os.tmpdir()): Promise<Rig> {
  const rig = { lines: [] as string[], modes: [] as SourcesMode[], clock: { at: 1_000_000 }, state: { sources: null as SourcesMode | null, glosse: null as Switch | null } };
  const app = express();
  app.use(accountRoutes({
    online,
    choices: () => rig.state,
    setMode: (mode) => { rig.modes.push(mode); rig.state.sources = mode; },
    write: (line) => { rig.lines.push(line); },
    sourcesDir,
    now: () => rig.clock.at,
  }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return { ...rig, port: (server.address() as AddressInfo).port };
}

afterEach(() => new Promise<void>((resolve) => {
  if (!server) return resolve();
  server.closeAllConnections();
  server.close(() => resolve());
  server = null;
}));

describe('the lawyer\'s choices', () => {
  it('says what was chosen, unset before the first start\'s questions', async () => {
    const rig = await start();
    expect(JSON.parse((await call(rig.port, { path: '/api/local/choices' })).text)).toEqual({ sources: 'unset', glosse: 'unset' });
    rig.state.sources = 'local';
    rig.state.glosse = 'off';
    const answer = await call(rig.port, { path: '/api/local/choices' });
    expect(JSON.parse(answer.text)).toEqual({ sources: 'local', glosse: 'off' });
    expect(answer.headers['cache-control']).toBe('no-store');
  });
});

describe('POST /api/local/online/sign-out', () => {
  it('tells the shell to sign out of LexCraft online, with the web\'s header, once per window', async () => {
    const rig = await start();
    const ask = (headers: Record<string, string> = WEB) => call(rig.port, { method: 'POST', path: '/api/local/online/sign-out', headers, body: {} });
    expect((await ask({})).status).toBe(403);
    expect((await ask()).status).toBe(202);
    expect((await ask()).status).toBe(429);
    rig.clock.at += ACCOUNT_WINDOW_MS;
    expect((await ask()).status).toBe(202);
    expect(rig.lines).toEqual([SIGN_OUT_LINE, SIGN_OUT_LINE]);
  });

  it('has nothing to sign out of in a build without an origin', async () => {
    const rig = await start(false);
    const answer = await call(rig.port, { method: 'POST', path: '/api/local/online/sign-out', headers: WEB, body: {} });
    expect(answer.status).toBe(409);
    expect(rig.lines).toEqual([]);
  });
});

describe('the sources', () => {
  it('takes the lawyer\'s click for where the sources are read, and nothing else', async () => {
    const rig = await start();
    const ask = (body: unknown, headers: Record<string, string> = WEB) => call(rig.port, { method: 'POST', path: '/api/local/sources/mode', headers, body });
    expect((await ask({ mode: 'online' }, {})).status).toBe(403);
    for (const body of [{}, { mode: 'Online' }, { mode: 'cloud' }]) expect((await ask(body)).status).toBe(400);
    expect((await ask({ mode: 'online' })).status).toBe(202);
    expect(rig.modes).toEqual(['online']);
  });

  it('refuses the sources online in a build without an origin', async () => {
    const rig = await start(false);
    const answer = await call(rig.port, { method: 'POST', path: '/api/local/sources/mode', headers: WEB, body: { mode: 'online' } });
    expect(answer.status).toBe(409);
    expect(rig.modes).toEqual([]);
    expect((await call(rig.port, { method: 'POST', path: '/api/local/sources/mode', headers: WEB, body: { mode: 'local' } })).status).toBe(202);
  });

  it('opens «Fonti e dati…» in the shell', async () => {
    const rig = await start();
    const choose = () => call(rig.port, { method: 'POST', path: '/api/local/sources/choose', headers: WEB, body: {} });
    expect((await choose()).status).toBe(202);
    expect((await choose()).status).toBe(429);
    expect(rig.lines).toEqual([CHOOSE_LINE]);
  });

  it('measures the local sources\' data, and clears it only while the sources are read online', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-sources-'));
    fs.mkdirSync(path.join(dir, 'download', 'cache', 'normattiva'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'download', 'cache', 'normattiva', 'a'), Buffer.alloc(1000));
    fs.writeFileSync(path.join(dir, 'b'), Buffer.alloc(24));
    const rig = await start(true, dir);
    expect(JSON.parse((await call(rig.port, { path: '/api/local/sources/space' })).text)).toEqual({ bytes: 1024 });
    const clear = () => call(rig.port, { method: 'POST', path: '/api/local/sources/clear', headers: WEB, body: {} });
    rig.state.sources = 'local';
    const refused = await clear();
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.text)).toEqual({ code: 'sources_local' });
    rig.state.sources = 'online';
    expect((await clear()).status).toBe(202);
    expect((await clear()).status).toBe(429);
    expect(rig.lines).toEqual([CLEAR_LINE]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('counts no byte through a link, and 0 for a folder that is not there', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-sources-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-outside-'));
    fs.writeFileSync(path.join(outside, 'big'), Buffer.alloc(5000));
    fs.symlinkSync(outside, path.join(dir, 'link'));
    expect(await folderBytes(dir)).toBe(0);
    expect(await folderBytes(path.join(dir, 'missing'))).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
});
