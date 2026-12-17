// «Cancella i dati di questo computer» (T201, spec 2026-12-17-desktop-wipe-local-data-design): the page asks, the
// server checks and tells the shell, which stops it and deletes.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { WIPE_KEEP, WIPE_WINDOW_MS, wipeLine, wipeRoute } from '../../src/local/wipe';
import { ROOT_ENTRIES } from '../../src/work/folder/layout';
import { call } from './http';

let server: http.Server | null = null;

async function start(lines: string[], now: () => number): Promise<number> {
  const app = express();
  app.use(wipeRoute({ write: (line) => { lines.push(line); }, now }));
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

const WEB = { 'x-visualex-client': 'web' };

describe('the line for the shell', () => {
  it('says whether the folders go, and names the folder\'s own entries, percent-encoded', () => {
    expect(wipeLine(true)).toBe(`LEXCRAFT_WIPE folders=1 entries=${ROOT_ENTRIES.map(encodeURIComponent).join(',')} keep=_lexcraft%2Fpreesistenti\n`);
    expect(wipeLine(false)).toMatch(/^LEXCRAFT_WIPE folders=0 entries=_lexcraft,Pratiche,Note%20ancorate,[^ ]+ keep=[^ ]+\n$/);
  });

  it('keeps the lawyer\'s own files the writer set aside, inside an entry it names', () => {
    expect(WIPE_KEEP).toEqual(['_lexcraft/preesistenti']);
    for (const kept of WIPE_KEEP) expect(ROOT_ENTRIES).toContain(kept.split('/')[0]);
  });
});

describe('POST /api/local/wipe', () => {
  it('tells the shell once confirmed with CANCELLA, with the web\'s header only', async () => {
    const lines: string[] = [];
    const port = await start(lines, () => 1_000_000);
    const ask = (body: unknown, headers: Record<string, string> = WEB) => call(port, { method: 'POST', path: '/api/local/wipe', headers, body });

    expect((await ask({ confirm: 'CANCELLA', folders: false }, {})).status).toBe(403);
    for (const body of [{}, { confirm: 'cancella', folders: false }, { confirm: 'CANCELLA ', folders: false }, { confirm: 'CANCELLA' }, { confirm: 'CANCELLA', folders: 'true' }]) {
      const answer = await ask(body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(JSON.parse(answer.text)).toEqual({ code: 'bad_confirm' });
    }
    expect(lines).toEqual([]);

    const answer = await ask({ confirm: 'CANCELLA', folders: true });
    expect(answer.status).toBe(202);
    expect(lines).toEqual([wipeLine(true)]);
  });

  it('takes one request at a time: another within the window is refused', async () => {
    let clock = 1_000_000;
    const lines: string[] = [];
    const port = await start(lines, () => clock);
    const ask = () => call(port, { method: 'POST', path: '/api/local/wipe', headers: WEB, body: { confirm: 'CANCELLA', folders: false } });
    expect((await ask()).status).toBe(202);
    clock += WIPE_WINDOW_MS - 1;
    const again = await ask();
    expect(again.status).toBe(429);
    expect(JSON.parse(again.text)).toEqual({ code: 'too_soon' });
    clock += 1;
    expect((await ask()).status).toBe(202);
    expect(lines).toEqual([wipeLine(false), wipeLine(false)]);
  });
});
