// Publishing in the community from the desktop app (G-850, G-851; spec 2026-12-22-app-community-writes-design): the
// permission, given only by the box on the consent page, its live check at each write, its withdrawal, and who else is
// refused.
import { beforeEach, describe, expect, it } from 'vitest';
import { app, authHeader, communityLicenceForNewUsers, createTestUser, prisma, request, type TestUser } from '../helpers';
import { COMMUNITY_CONSENT } from '../../src/oauth/communityConsent';
import { COMMUNITY_READ_SCOPE, COMMUNITY_WRITE_SCOPE, DESKTOP_SOFTWARE_ID, SCOPES, SOURCES_SCOPE } from '../../src/oauth/config';
import { DESKTOP_WITHDRAW_PATH } from '../../src/middleware/desktopToken';
import { RESOURCE, connectedTokens, pkcePair } from './oauthHelpers';

communityLicenceForNewUsers();
const SOURCES = 'http://localhost:3001/sources';
const REDIRECT = 'http://127.0.0.1:51234/callback';
const ALL = `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE} ${COMMUNITY_WRITE_SCOPE}`;
const TICKED = { communityConsentVersion: COMMUNITY_CONSENT.version };

async function register(): Promise<string> {
  const response = await request(app).post('/oauth/register').send({ client_name: 'LexCraft — Mac', software_id: DESKTOP_SOFTWARE_ID, redirect_uris: [REDIRECT] });
  return response.body.client_id as string;
}

async function connect(user: TestUser, decision: Record<string, unknown> = {}, scope = ALL, existing?: string) {
  const clientId = existing ?? (await register());
  const { verifier, challenge } = pkcePair();
  const started = await request(app).get('/oauth/authorize').query({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope, state: 's', resource: SOURCES,
  });
  const requestId = new URL(started.headers.location).searchParams.get('request')!;
  const consent = await request(app).get(`/api/oauth/requests/${requestId}`).set(authHeader(user));
  const decided = await request(app).post(`/api/oauth/requests/${requestId}/decision`).set(authHeader(user)).send({ approve: true, ...decision });
  if (decided.status !== 200) return { clientId, consent: consent.body, decided, access: '', refresh: '', scopes: [] as string[] };
  const tokens = await request(app).post('/oauth/token').type('form').send({
    grant_type: 'authorization_code', client_id: clientId, code: new URL(decided.body.redirectTo).searchParams.get('code'), code_verifier: verifier, redirect_uri: REDIRECT, resource: SOURCES,
  });
  return { clientId, consent: consent.body, decided, access: tokens.body.access_token as string, refresh: tokens.body.refresh_token as string, scopes: (tokens.body.scope as string).split(' ') };
}

const renew = (clientId: string, refresh: string) =>
  request(app).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh, resource: SOURCES });
const post = (token: string, path: string, body: object = {}) => request(app).post(path).set('Authorization', `Bearer ${token}`).send(body);
const GLOSSA = { normaKey: 'codice-civile-art-1453', articleId: '1453', title: '[PROVA] titolo', body: '[PROVA] testo della glossa' };

let alice: TestUser;
let bob: TestUser;
beforeEach(async () => {
  alice = await createTestUser('desktop-publish-alice');
  bob = await createTestUser('desktop-publish-bob');
});

describe('the consent', () => {
  it('is offered apart with the approved words, and given only by the ticked box', async () => {
    const unticked = await connect(alice);
    expect(unticked.consent.community).toEqual(JSON.parse(JSON.stringify(COMMUNITY_CONSENT)));
    expect(unticked.consent.scopes.map((s: { scope: string }) => s.scope)).toEqual([SOURCES_SCOPE, COMMUNITY_READ_SCOPE]);
    expect(unticked.scopes).not.toContain(COMMUNITY_WRITE_SCOPE);

    const ticked = await connect(alice, TICKED);
    expect(ticked.scopes).toContain(COMMUNITY_WRITE_SCOPE);
    const grant = await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: ticked.clientId } });
    expect(grant.communityConsentVersion).toBe(COMMUNITY_CONSENT.version);
    expect(Date.now() - grant.communityConsentAt!.getTime()).toBeLessThan(60_000);
  });

  it('is not given to an app that did not ask, nor on words that are not the current ones, nor by a refusal', async () => {
    expect((await connect(alice, TICKED, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`)).scopes).not.toContain(COMMUNITY_WRITE_SCOPE);
    const stale = await connect(alice, { communityConsentVersion: COMMUNITY_CONSENT.version + 1 });
    expect(stale.decided.status).toBe(409);
    expect(stale.decided.body.error).toBe('community_consent_stale');
    expect(await prisma.oAuthGrant.count({ where: { clientId: stale.clientId } })).toBe(0);
    await connect(alice, { ...TICKED, approve: false }).catch(() => undefined);
    expect(await prisma.oAuthGrant.count({ where: { scopes: { has: COMMUNITY_WRITE_SCOPE } } })).toBe(0);
  });

  it('is taken away by going through the page again without the box, on the old token too', async () => {
    const first = await connect(alice, TICKED);
    await connect(alice, {}, ALL, first.clientId);
    expect((await post(first.access, '/api/article-discussions', GLOSSA)).status).toBe(403);
  });

  it('is never an MCP client\'s, asked or ticked, and is not among the scopes advertised', async () => {
    expect(SCOPES as readonly string[]).not.toContain(COMMUNITY_WRITE_SCOPE);
    const other = await request(app).post('/oauth/register').send({ client_name: 'Claude Code', redirect_uris: [REDIRECT] });
    const asked = await request(app).get('/oauth/authorize').query({
      response_type: 'code', client_id: other.body.client_id, redirect_uri: REDIRECT, code_challenge: pkcePair().challenge, code_challenge_method: 'S256', scope: COMMUNITY_WRITE_SCOPE, resource: RESOURCE,
    });
    expect(new URL(asked.headers.location).searchParams.get('error')).toBe('invalid_scope');
  });
});

describe('the five writes', () => {
  it('publish with the permission, as the account', async () => {
    const mine = await connect(alice, TICKED);
    const theirs = await request(app).post('/api/article-discussions').set(authHeader(bob)).send(GLOSSA);
    const created = await post(mine.access, '/api/article-discussions', GLOSSA);
    expect(created.status).toBe(201);
    expect((await prisma.articleThread.findUniqueOrThrow({ where: { id: created.body.id } })).userId).toBe(alice.id);
    const id = theirs.body.id as string;
    expect((await post(mine.access, `/api/article-discussions/${id}/comments`, { body: '[PROVA] risposta' })).status).toBe(201);
    expect((await post(mine.access, `/api/article-discussions/${id}/vote`)).body).toEqual({ voted: true, voteCount: 1 });
    expect((await post(mine.access, `/api/article-discussions/${id}/report`, { reason: 'spam' })).status).toBe(204);
    const reply = await request(app).post(`/api/article-discussions/${id}/comments`).set(authHeader(bob)).send({ body: '[PROVA] di Bob' });
    expect((await post(mine.access, `/api/article-discussion-comments/${reply.body.id}/vote`)).status).toBe(200);
  });

  it('are refused without it (403), and the token opens no other write: edit, delete, accept, moderate', async () => {
    const reader = await connect(alice);
    const refused = await post(reader.access, '/api/article-discussions', GLOSSA);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('community_write_required');

    await prisma.user.update({ where: { id: alice.id }, data: { isAdmin: true } });
    const writer = await connect(alice, TICKED);
    const id = (await post(writer.access, '/api/article-discussions', GLOSSA)).body.id as string;
    const bearer = { Authorization: `Bearer ${writer.access}` };
    const others = [
      await request(app).patch(`/api/article-discussions/${id}`).set(bearer).send({ body: 'altro testo' }),
      await request(app).delete(`/api/article-discussions/${id}`).set(bearer),
      await request(app).post(`/api/article-discussions/${id}/accept`).set(bearer).send({ commentId: null }),
      await request(app).put(`/api/article-discussions/${id}/vote`).set(bearer).send({ value: 1 }),
      await request(app).patch(`/api/admin/article-discussions/${id}`).set(bearer).send({ passageReleased: true }),
      await request(app).post('/api/dossiers').set(bearer).send({ title: 'x' }),
    ];
    expect(others.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401]);
  });

  it('refuse an MCP client\'s token and a made-up one', async () => {
    const mcp = await connectedTokens(alice);
    const token = (mcp as { access_token?: string; access?: string }).access_token ?? (mcp as { access?: string }).access!;
    expect(typeof token).toBe('string');
    expect((await post(token, '/api/article-discussions', GLOSSA)).status).toBe(401);
    expect((await post('made-up', '/api/article-discussions', GLOSSA)).status).toBe(401);
    expect(await prisma.articleThread.count()).toBe(0);
  });
});

describe('the withdrawal', () => {
  it('holds from the next call on the same token, keeps the readings, and no renewal brings it back', async () => {
    const mine = await connect(alice, TICKED);
    expect((await post(mine.access, '/api/article-discussions', GLOSSA)).status).toBe(201);
    expect((await post(mine.access, DESKTOP_WITHDRAW_PATH)).status).toBe(204);
    expect((await post(mine.access, '/api/article-discussions', GLOSSA)).body.code).toBe('community_write_required');
    expect((await request(app).get('/api/article-discussions?normaKey=k&articleId=1').set('Authorization', `Bearer ${mine.access}`)).status).toBe(200);
    const renewed = await renew(mine.clientId, mine.refresh);
    expect(renewed.body.scope.split(' ').sort()).toEqual([COMMUNITY_READ_SCOPE, SOURCES_SCOPE].sort());
    expect((await post(renewed.body.access_token, '/api/article-discussions', GLOSSA)).status).toBe(403);
    expect((await post(mine.access, DESKTOP_WITHDRAW_PATH)).status).toBe(204);
    expect(await prisma.articleThread.count()).toBe(1);
  });

  it('takes nothing from another computer or another person, and is not a web session\'s or an MCP client\'s to call', async () => {
    const mac = await connect(alice, TICKED);
    const pc = await connect(alice, TICKED);
    await post(mac.access, DESKTOP_WITHDRAW_PATH);
    expect((await post(pc.access, '/api/article-discussions', GLOSSA)).status).toBe(201);
    expect((await request(app).post(DESKTOP_WITHDRAW_PATH).set(authHeader(alice))).status).toBe(401);
    expect((await request(app).post(DESKTOP_WITHDRAW_PATH)).status).toBe(401);
  });

  it('removing the computer from the web ends it too', async () => {
    const mine = await connect(alice, TICKED);
    const grant = await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: mine.clientId } });
    await request(app).delete(`/api/oauth/grants/${grant.id}`).set(authHeader(alice));
    expect((await post(mine.access, '/api/article-discussions', GLOSSA)).status).toBe(401);
  });
});

describe('who would publish', () => {
  const writer = (token: string) => request(app).get('/api/article-discussions/writer').set('Authorization', `Bearer ${token}`);

  it('names the account, and says what keeps it from writing before it writes', async () => {
    const mine = await connect(alice, TICKED);
    expect((await writer(mine.access)).body).toEqual({ name: alice.username, glossa: null, reply: null });
    await prisma.appSwitch.create({ data: { key: 'forum_identity', enabled: true } });
    const required = (await writer(mine.access)).body;
    expect([required.glossa.error, required.reply.error]).toEqual(['real_name_required', 'profile_required']);
    await prisma.forumProfile.create({ data: { userId: alice.id, identity: 'pseudonym', pseudonym: 'prova.alice', qualification: 'avvocato' } });
    const pseudonym = (await writer(mine.access)).body;
    expect([pseudonym.name, pseudonym.glossa.error, pseudonym.reply]).toEqual(['prova.alice', 'real_name_required', null]);
    expect((await post(mine.access, '/api/article-discussions', GLOSSA)).body.error).toBe('real_name_required');
  });
});
