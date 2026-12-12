import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { request, app, createTestUser, authHeader, type TestUser } from '../helpers';
import { delegated } from '../delegatedHelper';
import { DELEGATED_ROUTES } from '../../src/oauth/delegatedRoutes';

// The Massimario's volumes for a connected application (design 2026-12-12-massimario-volumes; G-749): the server
// passes the Python API's three readings on. The Python API is stubbed; the volumes and texts are invented.
const API = 'http://legal-api.test';
const originalLegalApiUrl = process.env.LEGAL_API_URL;
const VOLUMI = { volumi: [{ id: 9001, anno: 2024, archivio: 'civile', numero: 1, titolo: 'Massimario 2024 CIVILE Vol. 1', passi: 6 }] };
const INDICE = { volume: VOLUMI.volumi[0], parti: [] };
const CAPITOLO = { volume: VOLUMI.volumi[0], sezioni: [{ id: 9111, items: [{ id: 'massimario|9001|9111|0', testo: 'Un passo inventato.' }] }] };

let bodies: Record<string, unknown[]> = {};
function stub(status = 200) {
  bodies = {};
  for (const [path, answer] of [['/fetch_rassegne_volumi', VOLUMI], ['/fetch_rassegne_indice', INDICE], ['/fetch_rassegne_capitolo', CAPITOLO]] as const) {
    nock(API).post(path).times(20).reply((_uri: string, body: unknown) => {
      (bodies[path] ??= []).push(body);
      return status === 200 ? [200, answer] : [status, { detail: status === 404 ? 'capitolo_non_presente' : 'rassegne_non_disponibili' }];
    });
  }
}

let alice: TestUser;
beforeAll(() => {
  process.env.LEGAL_API_URL = API;
  nock.activate();
});
afterAll(() => {
  nock.restore();
  if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
  else process.env.LEGAL_API_URL = originalLegalApiUrl;
});
beforeEach(async () => {
  alice = await createTestUser('rassegne_volumi');
});
afterEach(() => nock.cleanAll());

describe('the volumes read as books, through the server', () => {
  it('passes each reading on with only its numbers, and answers what the API answered', async () => {
    stub();
    const auth = authHeader(alice);
    const volumi = await request(app).post('/api/rassegne/volumi').set(auth).set('X-VisuaLex-Client', 'web').send({});
    expect(volumi.status).toBe(200);
    expect(volumi.body).toEqual(VOLUMI);
    const indice = await request(app).post('/api/rassegne/indice').set(auth).set('X-VisuaLex-Client', 'web').send({ volume: '9001' });
    expect(indice.body).toEqual(INDICE);
    const capitolo = await request(app).post('/api/rassegne/capitolo').set(auth).set('X-VisuaLex-Client', 'web').send({ volume: 9001, sezione: 9111 });
    expect(capitolo.body).toEqual(CAPITOLO);
    expect(bodies).toEqual({
      '/fetch_rassegne_volumi': [{}],
      '/fetch_rassegne_indice': [{ volume: 9001 }],
      '/fetch_rassegne_capitolo': [{ volume: 9001, sezione: 9111 }],
    });
  });

  it('refuses a body it does not read, and numbers that are not whole, without asking the API', async () => {
    stub();
    const auth = authHeader(alice);
    const post = (path: string, body: unknown) => request(app).post(`/api/rassegne/${path}`).set(auth).set('X-VisuaLex-Client', 'web').send(body as object);
    for (const [path, body] of [
      ['volumi', { q: 'danno' }],
      ['indice', {}],
      ['indice', { volume: -1 }],
      ['indice', { volume: 1.5 }],
      ['indice', { volume: true }],
      ['indice', { volume: '1234567890' }],
      ['indice', { volume: 9001, urn: 'x' }],
      ['capitolo', { volume: 9001 }],
      ['capitolo', { volume: 9001, sezione: '1 OR 1' }],
      ['capitolo', ['volume']],
    ] as const) {
      const answer = await post(path, body);
      expect({ path, body, status: answer.status, error: answer.body.error }).toEqual({ path, body, status: 400, error: 'richiesta_non_valida' });
    }
    expect(bodies).toEqual({});
  });

  it('says what is not there, and that the reviews are not available when the API fails', async () => {
    stub(404);
    const auth = authHeader(alice);
    const missing = await request(app).post('/api/rassegne/capitolo').set(auth).set('X-VisuaLex-Client', 'web').send({ volume: 9001, sezione: 4242 });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('capitolo_non_presente');
    nock.cleanAll();
    stub(503);
    const down = await request(app).post('/api/rassegne/volumi').set(auth).set('X-VisuaLex-Client', 'web').send({});
    expect(down.status).toBe(503);
    expect(down.body.error).toBe('rassegne_non_disponibili');
  });

  it('a volume that is not there keeps its reason, and an API that does not answer is the same 503', async () => {
    const auth = authHeader(alice);
    nock(API).post('/fetch_rassegne_indice').reply(404, { detail: 'volume_non_presente' });
    const missing = await request(app).post('/api/rassegne/indice').set(auth).set('X-VisuaLex-Client', 'web').send({ volume: 5 });
    expect([missing.status, missing.body.error]).toEqual([404, 'volume_non_presente']);
    nock(API).post('/fetch_rassegne_volumi').replyWithError('connection refused');
    const silent = await request(app).post('/api/rassegne/volumi').set(auth).set('X-VisuaLex-Client', 'web').send({});
    expect([silent.status, silent.body.error]).toEqual([503, 'rassegne_non_disponibili']);
  });

  it('asks for a login', async () => {
    stub();
    expect((await request(app).post('/api/rassegne/volumi').send({})).status).toBe(401);
    expect(bodies).toEqual({});
  });

  it('is reachable by a connected application under dossier:read, the three readings only', async () => {
    stub();
    expect(DELEGATED_ROUTES.filter((route) => route.path.startsWith('/rassegne')).map((route) => `${route.method} ${route.path} ${route.scope}`)).toEqual([
      'POST /rassegne/volumi dossier:read', 'POST /rassegne/indice dossier:read', 'POST /rassegne/capitolo dossier:read',
    ]);
    const auth = await delegated(alice, 'dossier:read');
    const answer = await request(app).post('/api/rassegne/capitolo').set(auth).send({ volume: 9001, sezione: 9111 });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual(CAPITOLO);
    // a token without the scope is refused before the API is asked
    const cards = await delegated(alice, 'lingo:cards:read');
    expect((await request(app).post('/api/rassegne/volumi').set(cards).send({})).status).toBe(403);
    expect(bodies['/fetch_rassegne_volumi']).toBeUndefined();
  });
});
