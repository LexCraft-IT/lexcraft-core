// «Cancella i dati di questo computer» (T201, spec 2026-12-17-desktop-wipe-local-data-design): the page asks, the
// server writes the manifest and tells the shell, which stops it and deletes.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { WIPE_WINDOW_MS, wipeLine, wipeRoute } from '../../src/local/wipe';
import { isLocalRun } from '../localRun';
import { call } from './http';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips the manifest's test, must not import it.
const manifestModule = isLocalRun() ? await import('../../src/work/folder/wipeManifest') : null;

let server: http.Server | null = null;

async function start(lines: string[], now: () => number, prepare?: (folders: boolean) => Promise<void>): Promise<number> {
  const app = express();
  app.use(wipeRoute({ write: (line) => { lines.push(line); }, now, prepare }));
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
  it('says whether the practices\' folder goes too, and nothing else', () => {
    expect(wipeLine(true)).toBe('LEXCRAFT_WIPE folders=1\n');
    expect(wipeLine(false)).toBe('LEXCRAFT_WIPE folders=0\n');
  });
});

describe.skipIf(!isLocalRun())('the manifest of the practices\' folder', () => {
  it('lists the files the writer recorded, and its folders of copies, never the lawyer\'s own files set aside', () => {
    expect(manifestModule!.wipeManifestOf(['Pratiche/P-001 Rossi/P-001.md', 'README.md', 'Pratiche/P-001 Rossi/P-001.md', '_lexcraft/rimossi/Pratiche/P-002/P-002.md', '_lexcraft/preesistenti/README.md', '_lexcraft/preesistenti'])).toEqual({
      version: 1,
      files: ['Pratiche/P-001 Rossi/P-001.md', 'README.md', '_lexcraft/rimossi/Pratiche/P-002/P-002.md'],
      dirs: ['_lexcraft/rimossi', '_lexcraft/fonti-modificate', '_lexcraft/versioni-sostituite'],
      // The folders the layout makes, a practice's with its title among them: removed when empty (T201 review).
      empty: ['_lexcraft', '_lexcraft/schema', 'Scadenzario', 'Pratiche', 'Note ancorate', 'Pratiche/P-001 Rossi', 'Pratiche/P-001 Rossi/Eventi', 'Pratiche/P-001 Rossi/Compiti', 'Pratiche/P-001 Rossi/Note', 'Pratiche/P-001 Rossi/Fonti'],
    });
  });
});

describe('POST /api/local/wipe', () => {
  it('tells the shell once confirmed with CANCELLA, with the web\'s header only, after the manifest', async () => {
    const lines: string[] = [];
    const prepared: boolean[] = [];
    const port = await start(lines, () => 1_000_000, async (folders) => { prepared.push(folders); lines.push(`prepared ${folders}`); });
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
    expect(lines).toEqual(['prepared true', wipeLine(true)]);
  });

  it('writes no line when the manifest could not be written, and may be asked again at once', async () => {
    const lines: string[] = [];
    let fail = true;
    const port = await start(lines, () => 1_000_000, async () => { if (fail) throw new Error('disk'); });
    const ask = () => call(port, { method: 'POST', path: '/api/local/wipe', headers: WEB, body: { confirm: 'CANCELLA', folders: true } });
    const refused = await ask();
    expect(refused.status).toBe(500);
    expect(JSON.parse(refused.text)).toEqual({ code: 'wipe_not_ready' });
    expect(lines).toEqual([]);
    fail = false;
    expect((await ask()).status).toBe(202);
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
