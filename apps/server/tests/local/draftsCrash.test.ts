import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SESSION_PATH } from '../../src/local/guards';
import { call, cookieHeader } from './http';

/**
 * No text is lost when the app dies (editor spec 2026-12-14-work-document-editor-design §2.1): the local server as the shell
 * starts it, killed outright (SIGKILL: no handler runs) while an editor's saves follow one another, then started again on the
 * same data folder. What the last answered save held must be there, as the version the launch makes of the draft; a save
 * that was under way may be there too, never half of one. A power cut is not reproduced here: the flush to the disk before
 * the old file goes is `documents/store.ts`'s.
 */
const SERVER = path.resolve(__dirname, '../..');

interface Launch { root: string; keyHex: string; secret: string; port: number }
interface Running { child: ChildProcess; port: number; stderr: () => string; exited: Promise<unknown>; headers: Record<string, string> }

const running: Running[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const one of running.splice(0)) {
    one.child.kill('SIGKILL');
    await one.exited;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function newLaunch(): Launch {
  const root = mkdtempSync(path.join(tmpdir(), 'lexcraft-crash-'));
  roots.push(root);
  mkdirSync(path.join(root, 'web'));
  writeFileSync(path.join(root, 'web', 'index.html'), '<!doctype html><title>LexCraft</title>');
  return { root, keyHex: randomBytes(32).toString('hex'), secret: randomBytes(32).toString('base64url'), port: 20000 + Math.floor(Math.random() * 25000) };
}

/** One process, not tsx's own child: a kill must reach the server itself. */
async function start(launch: Launch): Promise<Running> {
  const keep = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA'];
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(SERVER, 'src/local/main.ts')], {
    cwd: SERVER,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...Object.fromEntries(keep.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
      TSX_TSCONFIG_PATH: path.join(SERVER, 'tsconfig.json'), LEXCRAFT_DATA_DIR: path.join(launch.root, 'data'), LEXCRAFT_WEB_DIR: path.join(launch.root, 'web'), LEXCRAFT_PORT: String(launch.port),
    },
  });
  let out = '';
  let err = '';
  child.stderr!.on('data', (chunk) => { err += String(chunk); });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.stdin!.on('error', () => undefined);
  child.stdin!.write(`key=${launch.keyHex} launch=${launch.secret}\n`);
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout!.on('data', (chunk) => {
      out += String(chunk);
      const ready = /^LEXCRAFT_READY port=(\d+)/m.exec(out);
      if (ready) resolve(Number(ready[1]));
    });
    void exited.then(() => reject(new Error(`the server ended before READY: ${err.trim()}`)));
  });
  const session = await call(port, { method: 'POST', path: SESSION_PATH, headers: { authorization: `Bearer ${launch.secret}` } });
  expect(session.status).toBe(200);
  const headers = { cookie: cookieHeader((JSON.parse(session.text) as { cookies: Array<{ name: string; value: string }> }).cookies), 'x-visualex-client': 'web', origin: `http://127.0.0.1:${port}` };
  const one = { child, port, stderr: () => err, exited, headers };
  running.push(one);
  return one;
}

const json = async (server: Running, method: string, route: string, body?: unknown) => {
  const answer = await call(server.port, { method, path: `/api/work${route}`, headers: server.headers, body });
  return { status: answer.status, body: JSON.parse(answer.text) };
};

async function send(server: Running, method: string, route: string, fields: Record<string, string>, content: Buffer, name = 'atto.docx'): Promise<{ status: number; body: any }> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append('file', new Blob([new Uint8Array(content)]), name);
  const answer = await fetch(`http://127.0.0.1:${server.port}/api/work${route}`, { method, headers: server.headers, body: form });
  return { status: answer.status, body: await answer.json() };
}

const bytes = async (server: Running, route: string): Promise<Buffer> => {
  const answer = await fetch(`http://127.0.0.1:${server.port}/api/work${route}`, { headers: server.headers });
  expect(answer.status).toBe(200);
  return Buffer.from(await answer.arrayBuffer());
};

/** The text of save `n`, a few hundred kilobytes, so that a kill falls inside a write as well as between two. */
const text = (n: number): Buffer => Buffer.from(`[PROVA] salvataggio ${n}\n`.repeat(12_000));
const numberIn = (content: Buffer): number => {
  const n = Number(/salvataggio (\d+)/.exec(content.toString())?.[1]);
  expect(content.equals(text(n)), `save ${n} is whole`).toBe(true);
  return n;
};

async function until<T>(read: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const found = await read();
    if (found !== null) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('waited too long');
}

describe('an editor’s text when the app is killed', () => {
  it('is all there at the next launch, up to the last save answered, whenever the kill falls', async () => {
    const launch = newLaunch();
    let server = await start(launch);
    const dossier = JSON.parse((await call(server.port, { method: 'POST', path: '/api/dossiers', headers: server.headers, body: { name: '[PROVA] Pratica' } })).text) as { id: string };
    const practice = (await json(server, 'POST', '/practices', { dossierId: dossier.id })).body;
    const document = (await send(server, 'POST', '/documents', { practice: practice.code }, Buffer.from('[PROVA] prima stesura'))).body as { id: string };
    let version = 1;
    let n = 0;
    // The kill falls at other points of the write each time: while the file is sent, written, flushed, renamed, its row moved.
    for (const delay of [0, 3, 7, 12, 20, 33]) {
      const session = randomUUID();
      let answered = 0;
      const save = async (): Promise<void> => {
        n += 1;
        const mine = n;
        expect((await send(server, 'PUT', `/documents/${document.id}/draft`, { session, seq: String(mine), base: String(version) }, text(mine))).status).toBe(200);
        answered = mine;
      };
      for (let i = 0; i < 3; i++) await save();
      const underWay = save().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, delay));
      server.child.kill('SIGKILL');
      await server.exited;
      await underWay;

      server = await start(launch);
      const now = await until(async () => {
        const detail = (await json(server, 'GET', `/documents/${document.id}`)).body;
        return detail.currentVersion > version ? detail : null;
      });
      expect(now.currentVersion).toBe(version + 1);
      expect(now.versions[0]).toMatchObject({ source: 'editor-recovered', baseNumber: version });
      const kept = numberIn(await bytes(server, `/documents/${document.id}/content`));
      expect(kept).toBeGreaterThanOrEqual(answered);
      expect(kept).toBeLessThanOrEqual(n);
      expect((await json(server, 'GET', `/documents/${document.id}/editing`)).body).toMatchObject({ from: 'version', number: version + 1, readOnly: false });
      version = now.currentVersion;
    }
    // The versions before are what they were, and nothing of the text is on the disk in clear.
    expect(await bytes(server, `/documents/${document.id}/content?number=1`)).toEqual(Buffer.from('[PROVA] prima stesura'));
    const stored = path.join(launch.root, 'data', 'work-files');
    for (const name of readdirSync(stored)) expect(readFileSync(path.join(stored, name)).includes('[PROVA]')).toBe(false);
    expect(server.stderr()).not.toContain('PROVA');
  }, 120_000);

  it('is there when the kill falls while the draft becomes a version: once, whole, never twice', async () => {
    const launch = newLaunch();
    let server = await start(launch);
    const dossier = JSON.parse((await call(server.port, { method: 'POST', path: '/api/dossiers', headers: server.headers, body: { name: '[PROVA] Pratica' } })).text) as { id: string };
    const practice = (await json(server, 'POST', '/practices', { dossierId: dossier.id })).body;
    const document = (await send(server, 'POST', '/documents', { practice: practice.code }, Buffer.from('[PROVA] prima stesura'))).body as { id: string };
    let current = (await json(server, 'GET', `/documents/${document.id}`)).body;
    let n = 0;
    for (const delay of [0, 4, 9, 16, 28]) {
      n += 1;
      const session = randomUUID();
      expect((await send(server, 'PUT', `/documents/${document.id}/draft`, { session, seq: '1', base: String(current.currentVersion) }, text(n))).status).toBe(200);
      const commit = json(server, 'POST', `/documents/${document.id}/draft/commit`, { session, seq: 2, version: current.version, source: 'editor-close' }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, delay));
      server.child.kill('SIGKILL');
      await server.exited;
      await commit;
      server = await start(launch);
      const before = current.currentVersion as number;
      current = await until(async () => {
        const detail = (await json(server, 'GET', `/documents/${document.id}`)).body;
        return detail.currentVersion > before ? detail : null;
      });
      expect(current.currentVersion).toBe(before + 1);
      expect(['editor-close', 'editor-recovered']).toContain(current.versions[0].source);
      expect(numberIn(await bytes(server, `/documents/${document.id}/content`))).toBe(n);
      expect((await json(server, 'GET', `/documents/${document.id}/editing`)).body.from).toBe('version');
    }
  }, 120_000);
});
