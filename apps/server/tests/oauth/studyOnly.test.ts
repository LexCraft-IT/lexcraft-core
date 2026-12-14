import { beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from '../helpers';
import { PRACTICES_IN_APP } from '../../src/middleware/delegated';
import { delegatedToken, exchangeCode, startAuthorization, tokenExchange } from './oauthHelpers';

/**
 * T170 (spec 2026-12-13-mcp-web-app-design §3): LexCraft (web) holds study dossiers only. A connected application,
 * whatever MCP client it is, creates a study dossier only and never reaches a practice (a dossier of kind `lavoro`),
 * which lives in the desktop app. Since G-800 the user's own session online sees the same (`tests/practicesOnline.test.ts`).
 */
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A token of a connection with deletion on (as `trash.test.ts` makes one). */
async function deleteToken(user: TestUser): Promise<string> {
  const flow = await startAuthorization({ scope: 'dossier:read dossier:write' });
  await request(app).get(`/api/oauth/requests/${flow.requestId}`).set(authHeader(user));
  const decision = await request(app).post(`/api/oauth/requests/${flow.requestId}/decision`).set(authHeader(user)).send({ approve: true, allowDelete: true });
  const code = new URL(decision.body.redirectTo).searchParams.get('code')!;
  const access = (await exchangeCode(flow.clientId, code, flow.verifier)).body.access_token as string;
  const exchanged = await tokenExchange(access, { scope: 'content:delete' });
  if (exchanged.status !== 200) throw new Error(`exchange failed: ${JSON.stringify(exchanged.body)}`);
  return exchanged.body.access_token as string;
}

describe('a connected application and the kinds of dossier (T170)', () => {
  let alice: TestUser;
  let token: string;
  let practiceId: string;
  let studyId: string;

  beforeEach(async () => {
    alice = await createTestUser('study-only-alice');
    token = (await delegatedToken(alice)).apiToken;
    practiceId = (await prisma.dossier.create({ data: { name: 'Rossi c. Bianchi', userId: alice.id, kind: 'lavoro' } })).id;
    studyId = (await prisma.dossier.create({ data: { name: 'GDPR', userId: alice.id, kind: 'studio' } })).id;
  });

  it('lists the study dossiers only, as the user session does online (G-800)', async () => {
    const listed = await request(app).get('/api/dossiers').set(bearer(token));
    expect(listed.status).toBe(200);
    expect(listed.body.map((d: { id: string }) => d.id)).toEqual([studyId]);
    const own = await request(app).get('/api/dossiers').set(authHeader(alice));
    expect(own.body.map((d: { id: string }) => d.id)).toEqual([studyId]);
  });

  it('creates a study dossier, and refuses a practice or a dossier with no kind, creating nothing', async () => {
    const study = await request(app).post('/api/dossiers').set(bearer(token)).send({ name: 'Tema', kind: 'studio' });
    expect(study.status).toBe(201);
    expect(study.body.kind).toBe('studio');
    for (const body of [{ name: 'Pratica', kind: 'lavoro' }, { name: 'Senza tipo' }]) {
      const refused = await request(app).post('/api/dossiers').set(bearer(token)).send(body);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ detail: PRACTICES_IN_APP, error: 'practice_in_app' });
    }
    expect(await prisma.dossier.count({ where: { userId: alice.id } })).toBe(3);
  });

  it('answers a practice as not found on every dossier route, and changes nothing in it', async () => {
    const base = `/api/dossiers/${practiceId}`;
    const deleting = await deleteToken(alice);
    const answers = [
      await request(app).get(base).set(bearer(token)),
      await request(app).post(`${base}/norms`).set(bearer(token)).send({ references: ['art. 2043 c.c.'] }),
      await request(app).post(`${base}/decisions`).set(bearer(token)).send({ references: ['Cass. civ., n. 31310/2024'] }),
      await request(app).post(`${base}/notes`).set(bearer(token)).send({ text: 'x' }),
      await request(app).post(`${base}/trash`).set(bearer(deleting)).send({}),
      await request(app).post(`${base}/trash-items`).set(bearer(deleting)).send({ itemIds: ['x'] }),
    ];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(answers.every((a) => !JSON.stringify(a.body).includes('Rossi'))).toBe(true);
    const practice = await prisma.dossier.findUnique({ where: { id: practiceId }, include: { items: true } });
    expect(practice).toMatchObject({ name: 'Rossi c. Bianchi', kind: 'lavoro' });
    expect(practice?.items).toEqual([]);
  });

  it('still reaches a study dossier as before', async () => {
    const read = await request(app).get(`/api/dossiers/${studyId}`).set(bearer(token));
    expect(read.status).toBe(200);
    const note = await request(app).post(`/api/dossiers/${studyId}/notes`).set(bearer(token)).send({ text: 'Appunto' });
    expect(note.status).toBe(201);
  });
});
