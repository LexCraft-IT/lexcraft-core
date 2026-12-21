import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { RequestHandler } from 'express';
import { app, authHeader, createTestUser, prisma } from '../helpers';
import { isLocalRun } from '../localRun';
import { hashToken, listenMcp, mcpListener, socketPath, type McpStore } from '../../src/local/mcp';
import { generateAccessToken } from '../../src/utils/jwt';
import expressApp from '../../src/app';

/**
 * The AI applications' channel on the desktop app's encrypted local file (spec
 * docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §3, §8): the store, the change log's source, the
 * events, and the socket. The listener's rules on their own are tests/local/mcpChannel.test.ts.
 */
describe.skipIf(!isLocalRun())('the AI applications\' channel, on the local file', () => {
  const TOKEN = 'Q'.repeat(43);
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function setUp() {
    const user = await createTestUser('profilo-locale');
    const { mcpStore } = await import('../../src/work/mcp');
    const { upgradeGate } = await import('../../src/work/upgrade/startup');
    const gate = upgradeGate(user.id, undefined, () => undefined);
    const store: McpStore = mcpStore();
    const connection = await store.grant('claude-desktop', 'full', hashToken(TOKEN), new Date());
    const api: RequestHandler = (req, res, next) => void gate.pass().then(() => expressApp(req, res, next));
    const listener = mcpListener({ store, api, accessToken: () => generateAccessToken(user.id, user.email, 0) });
    return { user, store, connection, listener, auth: { authorization: `Bearer ${TOKEN}` } };
  }

  it('writes as the lawyer, with the change log\'s source `mcp`, and records the event with no value', async () => {
    const { user, listener, auth, connection } = await setUp();
    const secret = 'Esito: transazione con Caio Sempronio';
    const made = await request(listener).post('/api/work/practices').set(auth).set('x-lexcraft-tool', 'work_crea_pratica').send({ outcome: secret });
    expect(made.status).toBe(201);
    const code = made.body.code as string;

    const byMcp = await prisma.$queryRaw<Array<{ source: string }>>`SELECT DISTINCT "source" FROM "work_changes" WHERE "code" = ${code}`;
    expect(byMcp.map((r) => r.source)).toEqual(['mcp']);
    const authors = await prisma.$queryRaw<Array<{ author: string | null }>>`SELECT DISTINCT "author" FROM "work_changes" WHERE "code" = ${code}`;
    expect(authors.map((r) => r.author)).toEqual([`mcp:${connection.id}`]);

    // The same route from the page writes as the app.
    const fromPage = await request(app).post('/api/work/practices').set(authHeader(user)).send({});
    expect(fromPage.status).toBe(201);
    const byApp = await prisma.$queryRaw<Array<{ source: string }>>`SELECT DISTINCT "source" FROM "work_changes" WHERE "code" = ${fromPage.body.code as string}`;
    expect(byApp.map((r) => r.source)).toEqual(['app']);

    const events = await prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT * FROM "work_mcp_events" WHERE "connection_id" = ${connection.id}`;
    expect(events).toEqual([expect.objectContaining({ tool: 'work_crea_pratica', kind: 'write', outcome: 'ok', status: 201, method: 'POST', route: '/practices', target: null, v: 1 })]);
    expect(JSON.stringify(events)).not.toContain('Sempronio');
  });

  it('leaves the folder\'s read-back its own source, even when an AI application\'s write woke it', async () => {
    const { user, connection } = await setUp();
    const { currentWriter, sourceOfRequest } = await import('../../src/work/author');
    const { inWork, withChangeSource } = await import('../../src/work/service/common');
    const writer = () => inWork(user.id, async () => ({ ...currentWriter() }));
    const marked = { [Symbol.for('lexcraft.mcp.request')]: { connectionId: connection.id } };
    const seen = await new Promise<Array<{ source: string; connectionId?: string | null }>>((resolve, reject) => {
      sourceOfRequest(marked, null, () => {
        void (async () => [await writer(), await withChangeSource('folder', writer), await writer()])().then(resolve, reject);
      });
    });
    expect(seen.map(({ source, connectionId }) => ({ source, connectionId }))).toEqual([
      { source: 'mcp', connectionId: connection.id },
      { source: 'folder', connectionId: null },
      { source: 'mcp', connectionId: connection.id },
    ]);
  });

  it('puts a file the lawyer said yes to into a practice, then a new version of it, as the connection\'s write', async () => {
    const { user, connection } = await setUp();
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'lxf-'));
    dirs.push(dir);
    Object.assign(process.env, { WORK_FILES_DIR: dir, WORK_FILES_KEY: Buffer.alloc(32, 7).toString('base64') });
    try {
      const { mcpFileTarget } = await import('../../src/work/mcp');
      const target = mcpFileTarget(user.id);
      const practice = (await request(app).post('/api/work/practices').set(authHeader(user)).send({})).body.code as string;
      expect(await target.destination('import', null, { practice })).toMatchObject({ practice, document: null });
      await expect(target.destination('import', null, { practice: 'P-999' })).rejects.toMatchObject({ statusCode: 404 });
      // The name is the file's, the one the lawyer saw: the application cannot give another.
      await expect(target.destination('import', null, { practice, name: 'Altro.pdf' })).rejects.toMatchObject({ statusCode: 400 });
      await expect(target.destination('version', '../x', { version: 1 })).rejects.toMatchObject({ statusCode: 400 });

      const first = (await target.save(connection.id, 'import', null, { practice, folder: 'Atti' }, { name: 'Atto di Sempronio.pdf', bytes: Buffer.from('uno') })) as { id: string; version: number; name: string };
      expect(first).toMatchObject({ name: 'Atto di Sempronio.pdf', folder: 'Atti', currentVersion: 1 });
      expect(await target.destination('version', first.id, { version: first.version })).toMatchObject({ practice, document: 'Atto di Sempronio.pdf' });
      await expect(target.destination('version', first.id, { version: 99 })).rejects.toMatchObject({ statusCode: 409 });
      expect(await target.save(connection.id, 'version', first.id, { version: first.version, note: 'corretto' }, { name: 'Atto 2.pdf', bytes: Buffer.from('due') })).toMatchObject({ currentVersion: 2, name: 'Atto di Sempronio.pdf' });

      const changes = await prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT * FROM "work_changes" WHERE "code" = ${practice} AND "entity" = 'document'`;
      expect(changes.length).toBeGreaterThan(0);
      expect(new Set(changes.map((row) => `${row.source} ${row.author}`))).toEqual(new Set([`mcp mcp:${connection.id}`]));
      expect(JSON.stringify(changes, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('Sempronio');
    } finally {
      delete process.env.WORK_FILES_DIR;
      delete process.env.WORK_FILES_KEY;
    }
  });

  it('reads through the channel, refuses the claim, asks a yes for a rule, and stops at revocation', async () => {
    const { listener, auth, store, connection } = await setUp();
    expect((await request(listener).get('/api/work/org').set(auth)).status).toBe(200);
    expect((await request(listener).post('/api/work/members/11111111-1111-4111-8111-111111111111/claim').set(auth).send({})).status).toBe(404);
    // A rule's change waits for the user's yes.
    expect((await request(listener).post('/api/work/rules').set(auth).send({})).status).toBe(428);
    expect(await store.revoke(connection.id, new Date())).toBe('claude-desktop');
    expect((await request(listener).get('/api/work/org').set(auth)).status).toBe(401);
    expect(await store.countLive()).toBe(0);
  });

  it('makes, reads, lists and dates an event with no date through the channel (T199), as the tools of an AI application do', async () => {
    const { listener, auth } = await setUp();
    const send = (method: 'get' | 'post' | 'patch', route: string, body?: Record<string, unknown>) => {
      const call = request(listener)[method](`/api/work${route}`).set(auth).set('x-lexcraft-tool', 'work_evento');
      return body ? call.send(body) : call;
    };
    const practice = (await send('post', '/practices', {})).body;
    const proceeding = (await send('post', '/proceedings', { practice: practice.code })).body;
    // No date and no origin: an undated event, which an application may now make as the app does.
    const made = await send('post', '/events', { proceeding: proceeding.code, type: 'deadline', title: 'Da datare' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ date: null, effectiveDate: null, daysLeft: null, alarm: { code: 'no_date', text: 'Senza data' } });
    // Read, listed, and in the week: a null date answers, never an error.
    expect((await send('get', `/events/${made.body.code}`)).body).toMatchObject({ code: made.body.code, date: null, effectiveDate: null });
    expect((await send('get', '/events')).body.events.map((event: { code: string }) => event.code)).toEqual([made.body.code]);
    expect((await send('get', '/views/week')).body.events.map((event: { code: string }) => event.code)).toEqual([made.body.code]);
    expect((await send('get', '/alerts')).body.alerts.map((alert: { id: string }) => alert.id)).toEqual([`${made.body.code}.none.to_do.no_date`]);
    // What it still refuses, in the core's words: a time with no day.
    expect((await send('post', '/events', { proceeding: proceeding.code, type: 'deadline', title: 'x', time: '10:00' })).status).toBe(400);
    const dated = await send('patch', `/events/${made.body.code}`, { version: 1, date: '2027-09-09' });
    expect(dated.status).toBe(200);
    expect(dated.body).toMatchObject({ date: '2027-09-09', effectiveDate: '2027-09-09' });
  });

  it('a new grant for the same application revokes the one before', async () => {
    const { store, connection } = await setUp();
    const next = await store.grant('claude-desktop', 'full', hashToken('R'.repeat(43)), new Date());
    expect((await store.listLive()).map((c) => c.id)).toEqual([next.id]);
    expect(await store.findLive(hashToken(TOKEN))).toBeNull();
    expect(connection.id).not.toBe(next.id);
  });

  it('keeps one pipe name in the file', async () => {
    const { mcpStore } = await import('../../src/work/mcp');
    const first = await mcpStore().pipeName();
    expect(first).toMatch(/^\\\\\.\\pipe\\lexcraft-mcp-[0-9a-f]{32}$/);
    expect(await mcpStore().pipeName()).toBe(first);
  });

  it.skipIf(process.platform === 'win32')('listens on a socket only its user can open, and never over another file', async () => {
    const { listener, auth } = await setUp();
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'lxm-'));
    dirs.push(dir);
    const file = socketPath(dir) as string;
    fs.writeFileSync(file, 'not a socket');
    const server = http.createServer(listener);
    await expect(listenMcp(server, file)).rejects.toThrow(/something else/);
    fs.rmSync(file);

    await listenMcp(server, file);
    try {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request({ socketPath: file, path: '/api/work/status', headers: auth }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
      expect(status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // A stale socket of an earlier launch (a process killed while it listened) is replaced.
    const { spawnSync } = await import('node:child_process');
    spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(file)}, () => process.kill(process.pid, 'SIGKILL'))`]);
    expect(fs.lstatSync(file).isSocket()).toBe(true);
    const again = http.createServer(listener);
    await listenMcp(again, file);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    await new Promise<void>((resolve) => again.close(() => resolve()));
  });
});
