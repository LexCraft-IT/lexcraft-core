import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import type { Request, RequestHandler, Response } from 'express';
import { createTestUser, prisma } from '../helpers';
import { isLocalRun } from '../localRun';
import {
  CONFIRMATION_HEADER, EVENTS_PATH, MCP_REQUEST, MCP_STUDY_ROUTES, hashToken, isConfirmed, matchRoute, mcpListener,
  type McpEventInput, type McpStore,
} from '../../src/local/mcp';
import { generateAccessToken } from '../../src/utils/jwt';
import { channelDelegation } from '../../src/middleware/channelDelegation';
import expressApp from '../../src/app';

/**
 * The study dossiers on the AI applications' channel (T216, spec 2026-12-21-local-mcp-sources-design §2–3, phase 2):
 * which routes, what the request carries to `authenticate`, the trash behind the lawyer's yes; then, on the local file,
 * that the core treats the connection as a connected application online: study dossiers only, never a practice.
 */
const TOKEN = 'S'.repeat(43);

function memoryStore(access: 'full' | 'read') {
  const events: McpEventInput[] = [];
  const row = { id: '00000000-0000-4000-8000-000000000001', client: 'claude-code' as const, access, createdAt: new Date(), lastUsedAt: null };
  const store: McpStore = {
    grant: async () => row,
    findLive: async (hash) => (hash === hashToken(TOKEN) ? { id: row.id, client: row.client, access: row.access } : null),
    touch: async () => undefined,
    listLive: async () => [row],
    liveTokenHashes: async () => [hashToken(TOKEN)],
    revoke: async () => null,
    countLive: async () => 1,
    record: async (event) => void events.push(event),
    deletesSince: async (connectionId, since) => events.filter((e) => e.connectionId === connectionId && e.kind === 'delete' && e.outcome === 'ok' && e.at >= since).length,
    pipeName: async () => '\\\\.\\pipe\\lexcraft-mcp-test',
  };
  return { store, events, row };
}

const servers: http.Server[] = [];
const keptAgent = http.globalAgent;
beforeAll(() => {
  http.globalAgent = new http.Agent({ keepAlive: false });
});
afterAll(() => {
  http.globalAgent = keptAgent;
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function listen(api: RequestHandler, access: 'full' | 'read' = 'full', accessToken = () => 'profile-jwt') {
  const { store, events, row } = memoryStore(access);
  const listener = mcpListener({ store, api, accessToken }).listen(0, '127.0.0.1');
  servers.push(listener);
  if (!listener.listening) await new Promise<void>((resolve) => listener.once('listening', () => resolve()));
  return { listener, events, row, auth: { authorization: `Bearer ${TOKEN}` } };
}

describe('the study routes of the channel', () => {
  it('lets through exactly its routes, under /api, and nothing next to them', () => {
    expect(MCP_STUDY_ROUTES.map((r) => `${r.method} ${r.route}`)).toEqual([
      'GET /dossiers', 'GET /dossiers/:id', 'GET /dossiers/:id/items/:itemId/text',
      'GET /dossiers/:id/items/:itemId/segni', 'POST /dossiers/:id/items/:itemId/glosses', 'POST /dossiers',
      'POST /dossiers/:id/norms', 'POST /dossiers/:id/decisions', 'POST /dossiers/:id/notes',
      'POST /dossiers/:id/trash-items', 'POST /dossiers/:id/trash',
    ]);
    expect(matchRoute('GET', '/api/dossiers')).toEqual({ route: '/api/dossiers', target: null, read: true, study: true, deletes: false });
    expect(matchRoute('POST', '/api/dossiers/d1/norms')).toEqual({ route: '/api/dossiers/:id/norms', target: 'd1', read: false, study: true, deletes: false });
    expect(matchRoute('POST', '/api/dossiers/d1/trash')).toMatchObject({ route: '/api/dossiers/:id/trash', deletes: true });
    for (const [method, path] of [
      ['DELETE', '/api/dossiers/d1'], ['PUT', '/api/dossiers/d1'], ['PATCH', '/api/dossiers/d1'],
      ['DELETE', '/api/dossiers/d1/items/i1'], ['PUT', '/api/dossiers/d1/items/i1'], ['POST', '/api/dossiers/d1/items'],
      ['POST', '/api/dossiers/d1/items/bulk'], ['POST', '/api/dossiers/import-study'], ['POST', '/api/dossiers/d1/reorder'],
      ['POST', '/api/dossiers/d1/snapshots'], ['GET', '/api/dossiers/d1/snapshots'], ['POST', '/api/dossiers/d1/items/i1/move'],
      ['GET', '/api/dossiers/d1/items/i1/glosses'], ['POST', '/api/dossiers/d1/items/i1/segni'], ['POST', '/api/dossiers/d1/items/i1/passages'], ['GET', '/api/dossiers/d1/items/i1'],
      ['GET', '/api/trash'], ['POST', '/api/trash/t1/restore'], ['DELETE', '/api/trash/t1'],
      ['GET', '/api/dossiers/'], ['GET', '/api/dossiersx'], ['GET', '/api/dossiers/%2e%2e'], ['GET', '/api/dossiers/../auth/me'],
      ['GET', '/api/dossiers/d1/items/i1/text/x'], ['GET', '/dossiers'], ['GET', '/api/auth/me'], ['GET', '/api/highlights'],
      ['POST', '/api/dossiers/d1/share'], ['POST', '/api/dossiers/d1/publish'], ['GET', '/api/dossiers/d1/export'],
    ] as const) {
      expect(matchRoute(method, path), `${method} ${path}`).toBeNull();
    }
  });

  it('asks the lawyer\'s yes for the trash, and only for it', () => {
    expect(isConfirmed('POST', '/api/dossiers/:id/trash-items')).toBe(true);
    expect(isConfirmed('POST', '/api/dossiers/:id/trash')).toBe(true);
    for (const route of ['/api/dossiers', '/api/dossiers/:id/norms', '/api/dossiers/:id/decisions', '/api/dossiers/:id/notes']) {
      expect(isConfirmed('POST', route), route).toBe(false);
    }
  });

  it('marks a study route\'s request with the connection, and Work\'s and the sources\' without it', async () => {
    const seen: unknown[] = [];
    const api = (req: Request, res: Response) => {
      seen.push((req as unknown as Record<symbol, unknown>)[MCP_REQUEST]);
      res.json({ ok: true });
    };
    const { listener, auth, row } = await listen(api);
    expect((await request(listener).get('/api/dossiers').set(auth)).status).toBe(200);
    expect((await request(listener).get('/api/work/practices').set(auth)).status).toBe(200);
    expect(seen).toEqual([
      { connectionId: row.id, study: { connectionId: row.id, client: 'claude-code', access: 'full' } },
      { connectionId: row.id },
    ]);
  });

  it('a «Solo leggere» connection reads the study dossiers and writes nothing', async () => {
    const seen: string[] = [];
    const { listener, auth } = await listen((req, res) => { seen.push(`${req.method} ${req.url}`); res.json({}); }, 'read');
    expect((await request(listener).get('/api/dossiers/d1').set(auth)).status).toBe(200);
    expect((await request(listener).get('/api/dossiers/d1/items/i1/text?parte=2').set(auth)).status).toBe(200);
    for (const path of ['/api/dossiers', '/api/dossiers/d1/norms', '/api/dossiers/d1/notes']) {
      const answer = await request(listener).post(path).set(auth).send({});
      expect(answer.status, path).toBe(403);
      expect(answer.body.error).toBe('mcp_read_only');
    }
    expect(seen).toEqual(['GET /api/dossiers/d1', 'GET /api/dossiers/d1/items/i1/text?parte=2']);
  });

  it('sends to the trash only with the ticket of the lawyer\'s yes, and counts it as a deletion', async () => {
    const { listener, auth, events } = await listen((_req, res) => void res.json({ moved: ['i1'], notFound: [] }));
    const refused = await request(listener).post('/api/dossiers/d1/trash-items').set(auth).send({ itemIds: ['i1'] });
    expect(refused.status).toBe(428);
    const yes = await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'lexcraft_elimina_voci_dossier', method: 'POST', path: '/api/dossiers/d1/trash-items' });
    expect(yes.status).toBe(200);
    const moved = await request(listener).post('/api/dossiers/d1/trash-items').set(auth).set(CONFIRMATION_HEADER, yes.body.ticket as string).send({ itemIds: ['i1'] });
    expect(moved.status).toBe(200);
    // The ticket names one path: another dossier's trash is refused with it.
    const other = await request(listener).post('/api/dossiers/d2/trash-items').set(auth).set(CONFIRMATION_HEADER, yes.body.ticket as string).send({ itemIds: ['i1'] });
    expect(other.status).toBe(428);
    const kinds = events.filter((e) => e.route === '/api/dossiers/:id/trash-items' && e.kind !== 'confirm').map((e) => [e.kind, e.outcome]);
    expect(kinds).toEqual([['delete', 'refused'], ['delete', 'ok'], ['delete', 'refused']]);
  });
});

describe('the delegation of a study route', () => {
  const marked = (mark: unknown) => ({ [Symbol.for('lexcraft.mcp.request')]: mark }) as unknown as Request;
  const study = { connectionId: 'c1', client: 'claude-code', access: 'read' };

  it('is the connection\'s, in local mode only, and only from the channel\'s mark', () => {
    const saved = process.env.LEXCRAFT_MODE;
    try {
      process.env.LEXCRAFT_MODE = 'local';
      expect(channelDelegation(marked({ connectionId: 'c1', study }))).toMatchObject({
        grantId: 'mcp:c1', clientId: 'mcp:claude-code', clientName: 'Claude Code', scopes: ['dossier:read', 'dossier:text'], readsActs: false,
      });
      expect(channelDelegation(marked({ connectionId: 'c1', study: { ...study, client: 'cursor', access: 'full' } }))).toMatchObject({
        clientName: 'App AI collegata', scopes: ['dossier:read', 'dossier:text', 'dossier:write', 'content:delete'],
      });
      expect(channelDelegation(marked({ connectionId: 'c1' }))).toBeNull();
      expect(channelDelegation(marked({ connectionId: 'c1', study: { ...study, access: 'admin' } }))).toBeNull();
      expect(channelDelegation({ headers: { 'x-lexcraft-study': JSON.stringify(study) } } as unknown as Request)).toBeNull();
      process.env.LEXCRAFT_MODE = '';
      expect(channelDelegation(marked({ connectionId: 'c1', study }))).toBeNull();
    } finally {
      process.env.LEXCRAFT_MODE = saved;
    }
  });
});

describe.skipIf(!isLocalRun())('the study dossiers through the channel, on the local file', () => {
  async function setUp(access: 'full' | 'read' = 'full') {
    const user = await createTestUser('profilo-studio');
    const { upgradeGate } = await import('../../src/work/upgrade/startup');
    const gate = upgradeGate(user.id, undefined, () => undefined);
    const api: RequestHandler = (req, res, next) => void gate.pass().then(() => expressApp(req, res, next));
    const study = await prisma.dossier.create({ data: { userId: user.id, name: '[PROVA] Studio', kind: 'studio' } });
    const practice = await prisma.dossier.create({ data: { userId: user.id, name: '[PROVA] Rossi c. Bianchi', kind: 'lavoro' } });
    const { listener, auth, events } = await listen(api, access, () => generateAccessToken(user.id, user.email, 0));
    return { user, study, practice, listener, auth, events };
  }

  it('lists and reads the study dossiers only: a practice is not there', async () => {
    const { study, practice, listener, auth } = await setUp();
    const list = await request(listener).get('/api/dossiers').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([study.id]);
    expect(JSON.stringify(list.body)).not.toContain('Rossi');
    expect((await request(listener).get(`/api/dossiers/${study.id}`).set(auth)).status).toBe(200);
    const hidden = await request(listener).get(`/api/dossiers/${practice.id}`).set(auth);
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(hidden.body)).not.toContain('Rossi');
  });

  it('makes a study dossier, refuses a practice, and writes nothing to one', async () => {
    const { user, practice, listener, auth } = await setUp();
    const made = await request(listener).post('/api/dossiers').set(auth).send({ name: '[PROVA] Nuovo' });
    expect(made.status).toBe(201);
    expect(made.body.kind).toBe('studio');
    const asked = await request(listener).post('/api/dossiers').set(auth).send({ name: '[PROVA] Pratica', kind: 'lavoro' });
    expect(asked.status).toBe(403);
    expect(asked.body.code ?? asked.body.error).toBe('practice_in_app');
    const note = await request(listener).post(`/api/dossiers/${practice.id}/notes`).set(auth).send({ text: '[PROVA] nota' });
    expect(note.status).toBe(404);
    const rows = await prisma.dossier.findMany({ where: { userId: user.id }, select: { name: true, kind: true }, orderBy: { name: 'asc' } });
    expect(rows).toEqual([
      { name: '[PROVA] Nuovo', kind: 'studio' },
      { name: '[PROVA] Rossi c. Bianchi', kind: 'lavoro' },
      { name: '[PROVA] Studio', kind: 'studio' },
    ]);
    expect(await prisma.dossierItem.count({ where: { dossierId: practice.id } })).toBe(0);
  });

  it('adds a note as the application\'s proposal, with its name', async () => {
    const { study, listener, auth } = await setUp();
    const note = await request(listener).post(`/api/dossiers/${study.id}/notes`).set(auth).send({ text: '[PROVA] nota dell’app' });
    expect(note.status).toBe(201);
    const item = await prisma.dossierItem.findFirst({ where: { dossierId: study.id } });
    expect(item).toMatchObject({ createdByClientId: 'mcp:claude-code', createdByClientName: 'Claude Code' });
  });

  it('sends a study dossier\'s entries to the trash with the yes, with the application\'s name', async () => {
    const { study, practice, listener, auth } = await setUp();
    const note = await request(listener).post(`/api/dossiers/${study.id}/notes`).set(auth).send({ text: '[PROVA] da togliere' });
    const itemId = note.body.id as string;
    const path = `/api/dossiers/${study.id}/trash-items`;
    const yes = await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'lexcraft_elimina_voci_dossier', method: 'POST', path });
    const moved = await request(listener).post(path).set(auth).set(CONFIRMATION_HEADER, yes.body.ticket as string).send({ itemIds: [itemId] });
    expect(moved.status).toBe(200);
    expect(moved.body.moved).toEqual([itemId]);
    const entry = await prisma.trashEntry.findFirst({ where: { userId: study.userId } });
    expect(entry).toMatchObject({ clientId: 'mcp:claude-code', clientName: 'Claude Code' });
    // A practice's trash, even with a yes for its very path: its own 404.
    const practicePath = `/api/dossiers/${practice.id}/trash`;
    const yes2 = await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'lexcraft_elimina_dossier', method: 'POST', path: practicePath });
    const refused = await request(listener).post(practicePath).set(auth).set(CONFIRMATION_HEADER, yes2.body.ticket as string).send({ itemIds: [], taskCount: 0 });
    expect(refused.status).toBe(404);
    expect(await prisma.dossier.findUnique({ where: { id: practice.id }, select: { kind: true } })).toEqual({ kind: 'lavoro' });
  });

  it('answers a practice\'s own 404 on every study route, its entries\' text too', async () => {
    const { practice, listener, auth } = await setUp();
    const entry = await prisma.dossierItem.create({ data: { dossierId: practice.id, itemType: 'norm', title: 'Art. 2043 — codice civile', content: { tipo_atto: 'codice civile', numero_articolo: '2043' }, position: 0 } });
    const tries: Array<[string, string, unknown?]> = [
      ['POST', `/api/dossiers/${practice.id}/norms`, { references: ['art. 2043 c.c.'] }],
      ['POST', `/api/dossiers/${practice.id}/decisions`, { references: ['Cass. civ., n. 31310/2024'] }],
      ['GET', `/api/dossiers/${practice.id}/items/${entry.id}/text`],
      ['GET', `/api/dossiers/${practice.id}/items/${entry.id}/segni`],
      ['POST', `/api/dossiers/${practice.id}/items/${entry.id}/glosses`, { glosse: [{ testo: 'Qualunque fatto doloso o colposo', nota: '[PROVA] x' }] }],
    ];
    // With the glosses on, so that a 404 is the gate's and not the switches'.
    for (const key of ['assistant_glosses', 'assistant_passages']) await prisma.appSwitch.create({ data: { key, enabled: true } });
    for (const [method, path, body] of tries) {
      const answer = method === 'GET' ? await request(listener).get(path).set(auth) : await request(listener).post(path).set(auth).send(body as object);
      expect(answer.status, path).toBe(404);
    }
    const path = `/api/dossiers/${practice.id}/trash-items`;
    const yes = await request(listener).post(EVENTS_PATH).set(auth).send({ step: 'confirm_accepted', tool: 'lexcraft_elimina_voci_dossier', method: 'POST', path });
    const trashed = await request(listener).post(path).set(auth).set(CONFIRMATION_HEADER, yes.body.ticket as string).send({ itemIds: [entry.id] });
    expect(trashed.status).toBe(404);
    expect(await prisma.dossierItem.count({ where: { dossierId: practice.id } })).toBe(1);
  });

  it('keeps a practice of Work hidden even when its dossier\'s kind was changed to study', async () => {
    const { user, study, listener, auth } = await setUp();
    const made = await request(listener).post('/api/work/practices').set(auth).send({});
    expect(made.status).toBe(201);
    const held = await prisma.$queryRaw<Array<{ id: string }>>`SELECT "dossier_id" AS "id" FROM "work_practices" WHERE "code" = ${made.body.code as string}`;
    const dossierId = held[0].id;
    await prisma.dossier.update({ where: { id: dossierId }, data: { kind: 'studio' } });
    const list = await request(listener).get('/api/dossiers').set(auth);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([study.id]);
    expect((await request(listener).get(`/api/dossiers/${dossierId}`).set(auth)).status).toBe(404);
    expect((await request(listener).post(`/api/dossiers/${dossierId}/notes`).set(auth).send({ text: '[PROVA] nota' })).status).toBe(404);
    // Work's own routes are Work's, with no delegation: the practice is there for them.
    const practices = await request(listener).get('/api/work/practices').set(auth);
    expect(practices.status).toBe(200);
    expect(JSON.stringify(practices.body)).toContain(made.body.code as string);
    expect(user.id).toBeTruthy();
  });

  it('reads the lawyer\'s own marks on an entry, by the server\'s key, and nothing of another entry', async () => {
    const { user, study, listener, auth } = await setUp();
    const norm = { tipo_atto: 'legge', data: '1990-08-07', numero_atto: '241', numero_articolo: '3', urn: 'urn:nir:stato:legge:1990-08-07;241~art3', url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241' };
    const item = await prisma.dossierItem.create({ data: { dossierId: study.id, itemType: 'norm', title: 'Art. 3', content: norm, position: 0 } });
    const { wireKeyOfEntry } = await import('../../src/assistant/entryText');
    const key = wireKeyOfEntry('norm', norm)!;
    await prisma.highlight.create({ data: { userId: user.id, normaKey: key, text: 'Ogni provvedimento amministrativo', color: 'yellow', startOffset: 10, endOffset: 43, note: '[PROVA] motivazione' } });
    await prisma.highlight.create({ data: { userId: user.id, normaKey: 'altra-norma', text: 'Altro testo di altra norma', color: 'green', startOffset: 0, endOffset: 26 } });
    await prisma.annotation.create({ data: { userId: user.id, normaKey: key, content: '[PROVA] nota sull’articolo' } });
    // An application's gloss on the same article, on an entry of another dossier: that entry's, never this one's.
    const other = await prisma.dossier.create({ data: { userId: user.id, name: '[PROVA] Altro', kind: 'lavoro' } });
    const otherItem = await prisma.dossierItem.create({ data: { dossierId: other.id, itemType: 'norm', title: 'Art. 3', content: norm, position: 0 } });
    await prisma.highlight.create({ data: { userId: user.id, normaKey: key, kind: 'gloss', color: null, text: 'deve essere motivato', startOffset: 50, endOffset: 70, note: '[PROVA] fatti di Rossi', createdByClientId: 'mcp:claude-code', createdByClientName: 'Claude Code', dossierItemId: otherItem.id, assistantText: 'deve essere motivato', assistantStartOffset: 50, assistantNote: '[PROVA] fatti di Rossi', noteState: 'validated' } });
    const answer = await request(listener).get(`/api/dossiers/${study.id}/items/${item.id}/segni`).set(auth);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      voce: { id: item.id, tipo: 'norm' },
      evidenziazioni: [{ testo: 'Ogni provvedimento amministrativo', colore: 'yellow', nota: '[PROVA] motivazione', di: 'avvocato' }],
      note: [{ testo: '[PROVA] nota sull’articolo', tipo: 'note' }],
    });
    expect(JSON.stringify(answer.body)).not.toContain('Altro testo');
    expect(JSON.stringify(answer.body)).not.toContain('Rossi');
    // The window itself (no channel): the route is not there.
    const { app, authHeader } = await import('../helpers');
    expect((await request(app).get(`/api/dossiers/${study.id}/items/${item.id}/segni`).set(authHeader(user))).status).toBe(404);
  });

  it('a gloss reaches its route only while the glosses are on in the file', async () => {
    const { study, listener, auth } = await setUp();
    const item = await prisma.dossierItem.create({ data: { dossierId: study.id, itemType: 'norm', title: 'Art. 3', content: { tipo_atto: 'legge', data: '1990-08-07', numero_atto: '241', numero_articolo: '3' }, position: 0 } });
    const path = `/api/dossiers/${study.id}/items/${item.id}/glosses`;
    const glosse = [{ testo: 'Ogni provvedimento amministrativo deve essere motivato', nota: '[PROVA] obbligo di motivazione' }];
    // In local mode they are on with no row (G-839): only a row turns them off.
    const keys = { key: { in: ['assistant_glosses', 'assistant_passages'] } };
    await prisma.appSwitch.createMany({ data: keys.key.in.map((key) => ({ key, enabled: false })) });
    const off = await request(listener).post(path).set(auth).send({ glosse });
    expect(off.status).toBe(404);
    if (process.env.LEXCRAFT_MODE === 'local') await prisma.appSwitch.deleteMany({ where: keys });
    else await prisma.appSwitch.updateMany({ where: keys, data: { enabled: true } });
    const on = await request(listener).post(path).set(auth).send({ glosse });
    // No source in this run: the route read the text as a connected application's (never «Solo un’applicazione collegata»).
    expect(on.status).toBe(503);
    expect(await prisma.highlight.count()).toBe(0);
  });

  it('reads an entry\'s text as a connected application, not as the lawyer\'s window', async () => {
    const { study, listener, auth } = await setUp();
    const item = await prisma.dossierItem.create({
      data: { dossierId: study.id, itemType: 'norm', title: 'Art. 3 — legge 241/1990', content: { tipo_atto: 'legge', data: '1990-08-07', numero_atto: '241', numero_articolo: '3', urn: 'urn:nir:stato:legge:1990-08-07;241~art3', url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241' }, position: 0 },
    });
    const answer = await request(listener).get(`/api/dossiers/${study.id}/items/${item.id}/text`).set(auth);
    // No source in this run: never «Solo un’applicazione collegata» (403), the source's own 503 instead.
    expect(answer.status).toBe(503);
    expect(answer.body.detail).not.toMatch(/applicazione collegata/);
  });
});
