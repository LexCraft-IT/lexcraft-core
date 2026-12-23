// «Cerca aggiornamenti» (Guglielmo, 23 Dec 2026): the page's click becomes one line for the shell, and nothing else.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { CHECK_UPDATES_LINE, UPDATES_WINDOW_MS, updatesRoute } from '../../src/local/updates';
import { call } from './http';

let server: http.Server | null = null;
const WEB = { 'x-visualex-client': 'web' };

async function start(available: boolean) {
  const rig = { lines: [] as string[], clock: { at: 1_000_000 }, port: 0 };
  const app = express();
  app.use(updatesRoute({ available, write: (line) => { rig.lines.push(line); }, now: () => rig.clock.at }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  rig.port = (server.address() as AddressInfo).port;
  const ask = (headers: Record<string, string> = WEB, body: unknown = {}) => call(rig.port, { method: 'POST', path: '/api/local/updates/check', headers, body });
  return { rig, ask };
}

afterEach(() => new Promise<void>((resolve) => {
  if (!server) return resolve();
  server.closeAllConnections();
  server.close(() => resolve());
  server = null;
}));

describe('POST /api/local/updates/check', () => {
  it('writes the fixed line, with the web\'s header, once per window', async () => {
    const { rig, ask } = await start(true);
    expect((await ask({})).status).toBe(403);
    expect((await ask()).status).toBe(202);
    expect((await ask()).status).toBe(429);
    rig.clock.at += UPDATES_WINDOW_MS;
    // Nothing of the request reaches the shell.
    expect((await ask(WEB, { version: '9.9.9', url: 'https://example.org' })).status).toBe(202);
    expect(rig.lines).toEqual([CHECK_UPDATES_LINE, CHECK_UPDATES_LINE]);
    expect(CHECK_UPDATES_LINE).toBe('LEXCRAFT_UPDATES_CHECK\n');
  });

  it('writes nothing in a build that does not update itself', async () => {
    const { rig, ask } = await start(false);
    expect((await ask()).status).toBe(409);
    expect(rig.lines).toEqual([]);
  });
});
