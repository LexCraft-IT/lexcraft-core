// The page's view of the online access and its «Collega» (contract §7.1-7.3, the new sign-in flow of G-659).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { AccessHolder, OPEN_WEB_WINDOW_MS, USER_NEEDED_WINDOW_MS, parseAccessLine, webPagePath } from '../../src/local/access';
import { onlineStatus } from '../../src/local/onlineStatus';
import { call } from './http';

const TOKEN = 'tok_ABC-123_xyz';
let server: http.Server | null = null;

async function start(access: AccessHolder | null): Promise<number> {
  const app = express();
  app.use(onlineStatus(access));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(() => new Promise<void>((resolve) => {
  if (!server) return resolve();
  server.closeAllConnections();
  server.close(() => resolve());
  server = null;
}));

describe('the access line with its scopes (§7.1)', () => {
  it('reads the scopes after the time, and keeps the old line as sources:read only', () => {
    expect(parseAccessLine(`access=${TOKEN} expires=1700000000 scopes=sources:read,community:read`)).toEqual({
      kind: 'set', token: TOKEN, expires: 1700000000, scopes: ['sources:read', 'community:read'],
    });
    expect(parseAccessLine(`access=${TOKEN} expires=1700000000`)).toEqual({ kind: 'set', token: TOKEN, expires: 1700000000, scopes: ['sources:read'] });
  });

  it('refuses scopes written otherwise: spaces, capitals, symbols, an empty list, more than eight', () => {
    for (const tail of ['scopes=', 'scopes=Sources:read', 'scopes=sources:read community:read', 'scopes=a;b', `scopes=${Array(9).fill('a').join(',')}`]) {
      expect(parseAccessLine(`access=${TOKEN} expires=1700000000 ${tail}`), tail).toBeNull();
    }
  });
});

describe('GET /api/local/online (§7.3)', () => {
  const now = 1_700_000_000_000;
  const holder = (lines: string[] = []) => new AccessHolder({ write: (line) => { lines.push(line); }, now: () => now });

  it('says unavailable without an online origin', async () => {
    const port = await start(null);
    const answer = await call(port, { path: '/api/local/online' });
    expect(JSON.parse(answer.text)).toEqual({ available: false, signedIn: false, glosse: false, publishOffered: false, publish: false });
    expect(answer.headers['cache-control']).toBe('no-store');
  });

  it('says signed in, and whether the token may read the glosse, never the token or its scopes', async () => {
    const access = holder();
    const port = await start(access);
    expect(JSON.parse((await call(port, { path: '/api/local/online' })).text)).toEqual({ available: true, signedIn: false, glosse: false, publishOffered: false, publish: false });
    access.set(TOKEN, now / 1000 + 600);
    expect(JSON.parse((await call(port, { path: '/api/local/online' })).text)).toEqual({ available: true, signedIn: true, glosse: false, publishOffered: false, publish: false });
    access.set(TOKEN, now / 1000 + 600, ['sources:read', 'community:read']);
    const answer = await call(port, { path: '/api/local/online' });
    expect(JSON.parse(answer.text)).toEqual({ available: true, signedIn: true, glosse: true, publishOffered: false, publish: false });
    expect(answer.text).not.toContain(TOKEN);
    expect(answer.text).not.toContain('community:read');
    // An expired token reads nothing.
    access.set(TOKEN, now / 1000 + 10, ['sources:read', 'community:read']);
    expect(JSON.parse((await call(port, { path: '/api/local/online' })).text)).toEqual({ available: true, signedIn: false, glosse: false, publishOffered: false, publish: false });
  });
});

describe('POST /api/local/online/sign-in (§7.2-7.3)', () => {
  it('tells the shell the lawyer asked, with the web\'s header only, at most once per 2 s', async () => {
    let clock = 1_700_000_000_000;
    const lines: string[] = [];
    const access = new AccessHolder({ write: (line) => { lines.push(line); }, now: () => clock });
    const port = await start(access);
    const ask = (headers: Record<string, string> = { 'x-visualex-client': 'web' }) => call(port, { method: 'POST', path: '/api/local/online/sign-in', headers, body: {} });

    expect((await ask({})).status).toBe(403);
    expect(lines).toEqual([]);
    expect((await ask()).status).toBe(202);
    expect((await ask()).status).toBe(202);
    expect(lines).toEqual(['LEXCRAFT_ACCESS_NEEDED reason=user\n']);
    clock += USER_NEEDED_WINDOW_MS;
    await ask();
    expect(lines).toHaveLength(2);
    // The other reasons keep their own window: a «Collega» does not hold back a refused token's line.
    access.needed('refused');
    expect(lines).toHaveLength(3);
  });

  it('answers 409 without an online origin', async () => {
    const port = await start(null);
    const answer = await call(port, { method: 'POST', path: '/api/local/online/sign-in', headers: { 'x-visualex-client': 'web' }, body: {} });
    expect(answer.status).toBe(409);
    expect(JSON.parse(answer.text).code).toBe('online_unavailable');
  });
});

describe('POST /api/local/online/open (spec 2026-12-13-search-two-views §3.3)', () => {
  let now = 1_700_000_000_000;
  const holder = (lines: string[]) => new AccessHolder({ write: (line) => { lines.push(line); }, now: () => now });
  const open = (port: number, body: unknown, web = true) => call(port, {
    path: '/api/local/online/open', method: 'POST', body,
    headers: web ? { 'x-visualex-client': 'web' } : {},
  });

  it('takes any path of the web, and refuses what could leave the origin', () => {
    for (const path of ['/', '/forum/community', '/learn/ripasso', '/?q=art.%202043%20c.c.#discussione', '/forum/community/abc-123']) {
      expect(webPagePath(path), path).toBe(path);
    }
    // A line ending or a second line never passes: the check reads the whole string (no multiline `$`).
    for (const path of ['/x\n', '/x\r', '/x\r\nLEXCRAFT_PICK id=a mode=open', '', 'forum', '//evil.example/x', '/\\evil.example', '/a b', 'https://evil.example/', '/città', '/\nx', `/${'a'.repeat(600)}`, 42, null]) {
      expect(webPagePath(path), String(path)).toBeNull();
    }
  });

  it('tells the shell the path as it is, once a second, and never says the origin', async () => {
    const lines: string[] = [];
    const port = await start(holder(lines));
    expect((await open(port, { path: '/forum/community?ordine=voti' })).status).toBe(202);
    expect(lines).toEqual(['LEXCRAFT_OPEN_WEB path=/forum/community?ordine=voti\n']);
    expect((await open(port, { path: '/learn' })).status).toBe(429);
    now += OPEN_WEB_WINDOW_MS;
    expect((await open(port, { path: '/learn' })).status).toBe(202);
    expect(lines).toHaveLength(2);
  });

  it('refuses a path that is not one, a write without the web header, and a build with no online origin', async () => {
    const lines: string[] = [];
    const port = await start(holder(lines));
    expect((await open(port, { path: '//evil.example' })).status).toBe(400);
    expect((await open(port, { path: '/forum' }, false)).status).toBe(403);
    expect(lines).toEqual([]);
    await new Promise<void>((resolve) => { server!.closeAllConnections(); server!.close(() => resolve()); server = null; });
    expect((await open(await start(null), { path: '/forum' })).status).toBe(409);
  });

  it('keeps its window apart from «Collega»\'s', async () => {
    const lines: string[] = [];
    const access = holder(lines);
    access.signInAsked();
    expect(access.openWebAsked('/forum')).toBe(true);
    expect(lines).toHaveLength(2);
    expect(USER_NEEDED_WINDOW_MS).toBeGreaterThan(OPEN_WEB_WINDOW_MS);
  });
});
