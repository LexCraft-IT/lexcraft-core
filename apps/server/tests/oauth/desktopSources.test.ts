// The desktop app's sources token (G-659, spec 2026-12-03-desktop-sources-token): registration, authorization, the
// token's life, the one place it is accepted, and every place it is not.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, authHeader, cookieOnly, createTestUser, prisma, request, type TestUser, communityLicenceForNewUsers } from '../helpers';

// The Forum's licence is not this file's subject: everyone it makes has accepted it (T209).
communityLicenceForNewUsers();
import { COMMUNITY_READ_SCOPE, DESKTOP_SOFTWARE_ID, SOURCES_SCOPE } from '../../src/oauth/config';
import { LAST_USED_EVERY_MS, createScrapeGate } from '../../src/middleware/scrapeGate';
import { DESKTOP_COMMUNITY_READ, DESKTOP_COMMUNITY_WRITE, DESKTOP_WITHDRAW_PATH, desktopCommunityRead } from '../../src/middleware/desktopToken';
import { forgetRecentRotations } from '../../src/oauth/tokens';
import expressApp from '../../src/app';
import { RESOURCE, connectedTokens, introspect, mcpBasicAuth, pkcePair, startAuthorization, tokenExchange } from './oauthHelpers';

// The route walk sends hundreds of requests with two tokens that are not JWTs, which the general limiter counts as
// anonymous (100 a minute): it would answer 429 to most of them and compare nothing. In this file the general, the
// write and the session-check limiters let everything through; the quota at the gate is the gate's own and stays.
vi.mock('../../src/middleware/rateLimiter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/middleware/rateLimiter')>();
  const pass = async (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...actual, globalRateLimiter: pass, writeRateLimiter: pass, sessionCheckRateLimiter: pass, chargeWrites: async () => true };
});

const SOURCES = 'http://localhost:3001/sources';
const DESKTOP_REDIRECT = 'http://127.0.0.1:51234/callback';
const DEVICE = 'LexCraft — MacBook (macOS 27.2)';

async function registerDesktop(body: Record<string, unknown> = {}) {
  return request(app)
    .post('/oauth/register')
    .send({ client_name: DEVICE, software_id: DESKTOP_SOFTWARE_ID, redirect_uris: [DESKTOP_REDIRECT], ...body });
}

async function desktopClientId(): Promise<string> {
  const response = await registerDesktop();
  if (response.status !== 201) throw new Error(`registration failed: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.client_id as string;
}

function authorize(clientId: string, overrides: Record<string, string | undefined> = {}) {
  const query: Record<string, string | undefined> = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: DESKTOP_REDIRECT,
    code_challenge: pkcePair().challenge,
    code_challenge_method: 'S256',
    scope: SOURCES_SCOPE,
    state: 'desktop-state',
    resource: SOURCES,
    ...overrides,
  };
  return request(app)
    .get('/oauth/authorize')
    .query(Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)));
}

const errorOf = (location: string) => new URL(location).searchParams.get('error');

/** The whole flow for one device: registration, authorization, the user's approval, the code for tokens. */
async function connectDesktop(user: TestUser, decisionExtra: Record<string, unknown> = {}, scope: string = SOURCES_SCOPE, existingClientId?: string) {
  const clientId = existingClientId ?? (await desktopClientId());
  const { verifier, challenge } = pkcePair();
  const started = await authorize(clientId, { code_challenge: challenge, scope });
  const requestId = new URL(started.headers.location).searchParams.get('request');
  if (!requestId) throw new Error(`authorize did not reach the consent page: ${started.headers.location}`);
  const consent = await request(app).get(`/api/oauth/requests/${requestId}`).set(authHeader(user));
  const decision = await request(app).post(`/api/oauth/requests/${requestId}/decision`).set(authHeader(user)).send({ approve: true, ...decisionExtra });
  const redirect = new URL(decision.body.redirectTo);
  const tokens = await request(app).post('/oauth/token').type('form').send({
    grant_type: 'authorization_code',
    client_id: clientId,
    code: redirect.searchParams.get('code'),
    code_verifier: verifier,
    redirect_uri: DESKTOP_REDIRECT,
    resource: SOURCES,
  });
  if (tokens.status !== 200) throw new Error(`token failed: ${tokens.status} ${JSON.stringify(tokens.body)}`);
  return { clientId, consent: consent.body, redirect, access: tokens.body.access_token as string, refresh: tokens.body.refresh_token as string, body: tokens.body };
}

const verify = (token: string, uri = '/fetch_article_text') =>
  request(app).get('/api/auth/verify').set('Authorization', `Bearer ${token}`).set('X-Forwarded-Uri', uri);

describe('the desktop app registers one client per device', () => {
  it('with 127.0.0.1 redirects only: localhost, another loopback form and HTTPS are refused', async () => {
    expect((await registerDesktop()).status).toBe(201);
    for (const uri of ['http://localhost:51234/callback', 'http://[::1]:51234/callback', 'https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1:51234/callback?x=1']) {
      const response = await registerDesktop({ redirect_uris: [uri] });
      expect(response.status, uri).toBe(400);
      expect(response.body.error).toBe('invalid_redirect_uri');
    }
  });
});

describe("the device's name (G-679, D5)", () => {
  it("is the one the lawyer gives on the consent page, cleaned; empty keeps the registration's", async () => {
    const alice = await createTestUser('device-name-alice');
    const named = await connectDesktop(alice, { deviceName: '  Studio\u0007  —  portatile  ' });
    const listed = await request(app).get('/api/oauth/grants').set(authHeader(alice));
    expect(listed.body.map((grant: { clientName: string }) => grant.clientName)).toEqual(['Studio — portatile']);
    const client = await prisma.oAuthClient.findUniqueOrThrow({ where: { id: named.clientId } });
    expect(client.clientName).toBe('Studio — portatile');
    expect((client.metadata as { client_name?: string }).client_name).toBe('Studio — portatile');

    // Another account signing in on the same registration while Alice's connection lives renames nothing.
    const eve = await createTestUser('device-name-eve');
    await connectDesktop(eve, { deviceName: 'Rinominato da Eve' }, SOURCES_SCOPE, named.clientId);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: named.clientId } })).clientName).toBe('Studio — portatile');

    const bob = await createTestUser('device-name-bob');
    const kept = await connectDesktop(bob, { deviceName: '   ' });
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: kept.clientId } })).clientName).toBe(DEVICE);
  });

  it('is never changed for an MCP client, and a refusal changes nothing', async () => {
    const carol = await createTestUser('device-name-carol');
    const mcp = await startAuthorization();
    const decided = await request(app).post(`/api/oauth/requests/${mcp.requestId}/decision`).set(authHeader(carol)).send({ approve: true, deviceName: 'Rinominato' });
    expect(decided.status).toBe(200);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: mcp.clientId } })).clientName).toBe('Claude Code');

    const dave = await createTestUser('device-name-dave');
    const clientId = await desktopClientId();
    const started = await authorize(clientId);
    const requestId = new URL(started.headers.location).searchParams.get('request')!;
    await request(app).get(`/api/oauth/requests/${requestId}`).set(authHeader(dave));
    await request(app).post(`/api/oauth/requests/${requestId}/decision`).set(authHeader(dave)).send({ approve: false, deviceName: 'Mai' });
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: clientId } })).clientName).toBe(DEVICE);
  });
});

describe('authorization keeps the two resources apart', () => {
  it('sends a desktop request for the sources to the consent page', async () => {
    const response = await authorize(await desktopClientId());
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location).searchParams.get('request')).toBeTruthy();
  });

  it('refuses the MCP server as the desktop app\'s resource, and the sources to any other client', async () => {
    expect(errorOf((await authorize(await desktopClientId(), { resource: RESOURCE })).headers.location)).toBe('invalid_target');
    const other = await request(app).post('/oauth/register').send({ client_name: 'Claude Code', redirect_uris: [DESKTOP_REDIRECT] });
    expect(errorOf((await authorize(other.body.client_id)).headers.location)).toBe('invalid_target');
  });

  it('refuses any scope over the user\'s data for the desktop app, and the sources\' scope to MCP clients', async () => {
    expect(errorOf((await authorize(await desktopClientId(), { scope: 'sources:read dossier:read' })).headers.location)).toBe('invalid_scope');
    const other = await request(app).post('/oauth/register').send({ client_name: 'Claude Code', redirect_uris: [DESKTOP_REDIRECT] });
    expect(errorOf((await authorize(other.body.client_id, { resource: RESOURCE, scope: SOURCES_SCOPE })).headers.location)).toBe('invalid_scope');
  });

  it('refuses a PKCE downgrade: no challenge, or the plain method', async () => {
    const clientId = await desktopClientId();
    for (const overrides of [{ code_challenge: undefined, code_challenge_method: undefined }, { code_challenge_method: 'plain' }]) {
      const response = await authorize(clientId, overrides);
      const refused = response.status === 400 || (response.status === 302 && errorOf(response.headers.location) !== null);
      expect(refused, JSON.stringify(overrides)).toBe(true);
    }
  });

  it('refuses a redirect off 127.0.0.1 or on another path, without redirecting there', async () => {
    const clientId = await desktopClientId();
    for (const uri of ['http://localhost:51234/callback', 'http://127.0.0.1:51234/other', 'https://evil.example/callback']) {
      const response = await authorize(clientId, { redirect_uri: uri });
      expect(response.status, uri).toBe(400);
    }
  });
});

describe('the consent page and «App collegate» name the device plainly', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('desktop-consent');
  });

  it('shows the device\'s name, the desktop kind and the sources\' words, and the state comes back once', async () => {
    const connected = await connectDesktop(alice);
    expect(connected.consent.client).toMatchObject({ name: DEVICE, kind: 'desktop' });
    expect(connected.consent.scopes).toEqual([{ scope: SOURCES_SCOPE, label: expect.stringContaining('le parole che cerchi arrivano a LexCraft') }]);
    expect(connected.consent.scopes[0].label).toContain('i dati delle tue pratiche restano sul computer');
    expect(connected.redirect.searchParams.get('state')).toBe('desktop-state');
  });

  it('lists one connection per device, with its last use, and revokes each on its own', async () => {
    const mac = await connectDesktop(alice);
    const pc = await connectDesktop(alice);
    const list = await request(app).get('/api/oauth/grants').set(authHeader(alice));
    const desktops = list.body.filter((grant: { kind: string }) => grant.kind === 'desktop');
    expect(desktops).toHaveLength(2);
    expect(desktops[0]).toMatchObject({ clientName: DEVICE, scopes: [SOURCES_SCOPE], lastUsedAt: expect.any(String) });

    const macGrant = await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: mac.clientId } });
    expect((await request(app).delete(`/api/oauth/grants/${macGrant.id}`).set(authHeader(alice))).status).toBe(204);
    expect((await verify(mac.access)).status).toBe(401);
    expect((await verify(pc.access)).status).toBe(204);
  });

  it('never gives the desktop app deletion: not offered, not taken from the decision, not switchable afterwards', async () => {
    const connected = await connectDesktop(alice, { allowDelete: true });
    expect(connected.consent.deletion).toBeNull();
    expect(connected.body.scope).toBe(SOURCES_SCOPE);
    const grant = await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: connected.clientId } });
    expect(grant.scopes).toEqual([SOURCES_SCOPE]);
    const patched = await request(app).patch(`/api/oauth/grants/${grant.id}`).set(authHeader(alice)).send({ canDelete: true });
    expect(patched.status).toBe(409);
    expect((await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: grant.id } })).scopes).toEqual([SOURCES_SCOPE]);
  });

  it('refuses a consent decision made by another site with the cookie alone (CSRF)', async () => {
    const clientId = await desktopClientId();
    const started = await authorize(clientId);
    const requestId = new URL(started.headers.location).searchParams.get('request');
    const response = await request(app)
      .post(`/api/oauth/requests/${requestId}/decision`)
      .set(cookieOnly(alice))
      .set('Origin', 'https://evil.example')
      .send({ approve: true });
    expect(response.status).toBe(403);
    expect(await prisma.oAuthAuthorizationCode.count({ where: { clientId } })).toBe(0);
  });
});

describe('the glosse, read-only, with community:read (G-659, glosse (b))', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('desktop-glosse');
  });
  const glosse = (token: string, path: string) => request(app).get(path).set('Authorization', `Bearer ${token}`);

  it('names the reading on the consent page, and gives it only when the app asks for it', async () => {
    const both = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    expect(both.body.scope.split(' ').sort()).toEqual([COMMUNITY_READ_SCOPE, SOURCES_SCOPE].sort());
    expect(both.consent.scopes.map((s: { scope: string }) => s.scope)).toEqual([SOURCES_SCOPE, COMMUNITY_READ_SCOPE]);
    expect(both.consent.scopes[1].label).toBe('Leggere le glosse e le discussioni della comunità');
    expect(both.consent.community).toBeNull();
    const only = await connectDesktop(alice);
    expect(only.body.scope).toBe(SOURCES_SCOPE);
  });

  it('reads an article\'s glosse, its passages\' and one glossa with community:read; the token alone does not', async () => {
    const both = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const only = await connectDesktop(alice);
    const expected: Array<[string, number]> = [
      ['/api/article-discussions?normaKey=k&articleId=1', 200],
      ['/api/article-discussions/passages?normaKey=k&articleId=1', 200],
      ['/api/article-discussions/no-such-thread', 404],
    ];
    for (const [path, status] of expected) {
      expect((await glosse(both.access, path)).status, path).toBe(status);
      expect((await glosse(only.access, path)).status, path).toBe(401);
    }
  });

  it('reads the Forum\'s Community feed with community:read, however its path is cased; the token alone does not (G-677)', async () => {
    const both = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const only = await connectDesktop(alice);
    // Express routes without regard to case: every spelling reaches the same reading, under the same scope.
    for (const feed of ['/api/article-discussions/feed?page=1', '/api/article-discussions/FEED', '/api/article-discussions/Feed/']) {
      const read = await glosse(both.access, feed);
      expect(read.status, feed).toBe(200);
      expect(Array.isArray(read.body.data), feed).toBe(true);
      expect((await glosse(only.access, feed)).status, feed).toBe(401);
    }
  });

  it('reads as any member from the app, an admin too: no withheld quotation, no hidden glossa reaches the device (G-677, G-678)', async () => {
    await prisma.user.update({ where: { id: alice.id }, data: { isAdmin: true } });
    const bob = await createTestUser('desktop-glosse-bob');
    const opened = await request(app).post('/api/article-discussions').set(authHeader(bob)).send({
      normaKey: 'cassazione:civile:99999:2024', articleId: '', title: 'Sul principio di diritto', body: 'Una domanda.',
      passage: { quote: 'principio di diritto', start: 120, prefix: 'enuncia il ', suffix: ' secondo cui' }, textHash: 'b'.repeat(64),
    });
    expect(opened.status).toBe(201);
    const id = opened.body.id as string;
    const app_ = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const inFeed = (body: { data: Array<{ id: string; passage: unknown }> }) => body.data.find((item) => item.id === id)?.passage;

    // On the web the admin reads the quotation; from the app, as any member, it is withheld.
    const web = await request(app).get('/api/article-discussions/feed').set(authHeader(alice));
    expect(inFeed(web.body)).toEqual({ quote: 'principio di diritto', start: 120, withheld: false });
    const device = await glosse(app_.access, '/api/article-discussions/feed');
    expect(inFeed(device.body)).toEqual({ quote: null, start: 120, withheld: true });
    expect((await glosse(app_.access, `/api/article-discussions/${id}`)).body.passageWithheld).toBe(true);
    expect((await request(app).get(`/api/article-discussions/${id}`).set(authHeader(alice))).body.passageWithheld).toBe(false);

    // A hidden glossa: the admin reads it on the web, the app gets the member's 404.
    const hidden = await request(app).patch(`/api/moderation/threads/${id}`).set(authHeader(alice)).send({ hidden: true, category: 'spam', reason: 'Pubblicità ripetuta' });
    expect(hidden.status).toBe(200);
    expect((await request(app).get(`/api/article-discussions/${id}`).set(authHeader(alice))).status).toBe(200);
    expect((await glosse(app_.access, `/api/article-discussions/${id}`)).status).toBe(404);
  });

  it('never writes with it, on the feed\'s path either', async () => {
    const both = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const bearer = { Authorization: `Bearer ${both.access}` };
    const writes = [
      request(app).post('/api/article-discussions').set(bearer).send({ title: 'x', body: 'y' }),
      request(app).post('/api/article-discussions/feed').set(bearer).send({ title: 'x', body: 'y' }),
      request(app).patch('/api/article-discussions/FEED').set(bearer).send({ title: 'x' }),
      request(app).delete('/api/article-discussions/feed').set(bearer),
      request(app).post('/api/article-discussions/feed/comments').set(bearer).send({ body: 'y' }),
      request(app).put('/api/article-discussions/feed/vote').set(bearer).send({ value: 1 }),
    ];
    // The two among the five writes answer that the permission is missing (G-850); every other, as a made-up token.
    const statuses: number[] = [];
    for (const write of writes) statuses.push((await write).status);
    expect(statuses).toEqual([403, 401, 401, 401, 403, 401]);
    expect(await prisma.articleThread.count()).toBe(0);
  });

  it('keeps sources:read in every token: a refresh narrowed to community:read is refused, and a full one lives ten minutes', async () => {
    const both = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const refresh = (scope?: string) =>
      request(app).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: both.clientId, refresh_token: both.refresh, resource: SOURCES, ...(scope ? { scope } : {}) });
    const narrowed = await refresh(COMMUNITY_READ_SCOPE);
    expect(narrowed.status).toBe(400);
    expect(narrowed.body.error).toBe('invalid_scope');
    const full = await refresh();
    expect(full.status).toBe(200);
    expect(full.body.expires_in).toBe(600);
  });

  it('caps made-up tokens per address before reading them, as the scrape gate does', async () => {
    const gate = express();
    gate.get(DESKTOP_COMMUNITY_READ, desktopCommunityRead(SOURCES, 2), (_req, res) => void res.status(200).end());
    const server = gate.listen(0, '127.0.0.1');
    server.unref();
    const made = () => request(server).get('/api/article-discussions').set('Authorization', `Bearer ${randomBytes(32).toString('base64url')}`);
    expect([(await made()).status, (await made()).status, (await made()).status]).toEqual([401, 401, 429]);
    server.close();
  });

  it('is never offered to an MCP client', async () => {
    const other = await request(app).post('/oauth/register').send({ client_name: 'Claude Code', redirect_uris: [DESKTOP_REDIRECT] });
    expect(errorOf((await authorize(other.body.client_id, { resource: RESOURCE, scope: COMMUNITY_READ_SCOPE })).headers.location)).toBe('invalid_scope');
  });
});

describe('the desktop token\'s life', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('desktop-life');
  });

  it('lives ten minutes, and its refresh token rotates at each use; a reused one revokes the whole grant', async () => {
    const connected = await connectDesktop(alice);
    expect(connected.body).toMatchObject({ expires_in: 600, scope: SOURCES_SCOPE });

    const refresh = (token: string) =>
      request(app).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: connected.clientId, refresh_token: token, resource: SOURCES });
    const first = await refresh(connected.refresh);
    expect(first.status).toBe(200);
    expect(first.body.refresh_token).not.toBe(connected.refresh);

    // The old refresh token again, past the retry's grace (as a restarted server would, with nothing remembered): two
    // parties hold it. The whole grant goes, the new tokens with it.
    forgetRecentRotations();
    expect((await refresh(connected.refresh)).status).toBe(400);
    expect((await verify(first.body.access_token)).status).toBe(401);
    expect((await refresh(first.body.refresh_token)).status).toBe(400);
  });

  it('refuses a wrong verifier, and a code used twice', async () => {
    const clientId = await desktopClientId();
    const { verifier, challenge } = pkcePair();
    const started = await authorize(clientId, { code_challenge: challenge });
    const requestId = new URL(started.headers.location).searchParams.get('request');
    await request(app).get(`/api/oauth/requests/${requestId}`).set(authHeader(alice));
    const decision = await request(app).post(`/api/oauth/requests/${requestId}/decision`).set(authHeader(alice)).send({ approve: true });
    const code = new URL(decision.body.redirectTo).searchParams.get('code');
    const exchange = (codeVerifier: string) =>
      request(app).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: codeVerifier, redirect_uri: DESKTOP_REDIRECT, resource: SOURCES });
    expect((await exchange(pkcePair().verifier)).status).toBe(400);
    const good = await exchange(verifier);
    expect(good.status).toBe(200);
    expect((await exchange(verifier)).status).toBe(400);
    // The code replayed: the tokens it gave are revoked with it.
    expect((await verify(good.body.access_token)).status).toBe(401);
  });

  it('signing out of the app (revoking its refresh token) removes the device\'s connection', async () => {
    const connected = await connectDesktop(alice);
    const revoked = await request(app).post('/oauth/revoke').type('form').send({ client_id: connected.clientId, token: connected.refresh });
    expect(revoked.status).toBe(200);
    expect((await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: connected.clientId } })).revokedAt).not.toBeNull();
    const list = await request(app).get('/api/oauth/grants').set(authHeader(alice));
    expect(list.body.filter((grant: { kind: string }) => grant.kind === 'desktop')).toEqual([]);
    expect((await verify(connected.access)).status).toBe(401);
  });

  it('a second sign-in on the same device survives the app revoking the chain it replaces; signing out of the last chain removes the device', async () => {
    const first = await connectDesktop(alice);
    // The same device signs in again (it keeps its client id): the live grant is reused, a new chain is issued.
    const second = await connectDesktop(alice, {}, SOURCES_SCOPE, first.clientId);
    const grants = await prisma.oAuthGrant.findMany({ where: { clientId: first.clientId } });
    expect(grants).toHaveLength(1);
    // The app revokes the refresh token it replaced, as it does after every new sign-in.
    const revokeOld = await request(app).post('/oauth/revoke').type('form').send({ client_id: first.clientId, token: first.refresh });
    expect(revokeOld.status).toBe(200);
    expect((await verify(second.access)).status).toBe(204);
    expect((await verify(first.access)).status).toBe(401);
    expect((await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: grants[0].id } })).revokedAt).toBeNull();
    // «Esci da LexCraft online»: the last chain goes, and the device's connection with it.
    await request(app).post('/oauth/revoke').type('form').send({ client_id: first.clientId, token: second.refresh });
    expect((await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: grants[0].id } })).revokedAt).not.toBeNull();
    expect((await verify(second.access)).status).toBe(401);
  });

  it('stops working once expired', async () => {
    const connected = await connectDesktop(alice);
    await prisma.oAuthToken.updateMany({ where: { kind: 'ACCESS', grant: { clientId: connected.clientId } }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify(connected.access)).status).toBe(401);
  });
});

describe('the desktop token is accepted at the ingress\'s question only', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('desktop-gate');
  });
  afterEach(() => vi.restoreAllMocks());

  it('answers 204 at /api/auth/verify, notes the last use at most every five minutes, and keeps no search words', async () => {
    const connected = await connectDesktop(alice);
    const grant = await prisma.oAuthGrant.findFirstOrThrow({ where: { clientId: connected.clientId } });
    await prisma.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date(Date.now() - LAST_USED_EVERY_MS - 1000) } });

    expect((await verify(connected.access, '/parse_query?q=Mario%20Rossi%20contratto')).status).toBe(204);
    const touched = await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(Date.now() - touched.lastUsedAt!.getTime()).toBeLessThan(5000);

    expect((await verify(connected.access)).status).toBe(204);
    const again = await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(again.lastUsedAt!.getTime()).toBe(touched.lastUsedAt!.getTime());
  });

  it('refuses an MCP client\'s token at the gate', async () => {
    const mcp = await connectedTokens(alice);
    const response = await verify(mcp.access);
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('invalid_token');
  });

  it('logs the route of a search over the quota, never its words', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gate = express();
    gate.get('/verify', ...createScrapeGate({ userPoints: 1, windowSeconds: 60, ipPoints: 1000, sourcesResource: SOURCES }));
    const server = gate.listen(0, '127.0.0.1');
    server.unref();
    const connected = await connectDesktop(alice);
    const ask = () => request(server).get('/verify').set('Authorization', `Bearer ${connected.access}`).set('X-Forwarded-Uri', '/parse_query?q=Mario%20Rossi');
    expect((await ask()).status).toBe(204);
    expect((await ask()).status).toBe(429);
    const logged = warn.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('/parse_query');
    expect(logged).not.toContain('Mario');
    server.close();
  });

  it('is inactive for the MCP server, and cannot be exchanged for an API token', async () => {
    const connected = await connectDesktop(alice);
    expect((await introspect(connected.access, mcpBasicAuth())).body).toEqual({ active: false });
    const exchanged = await tokenExchange(connected.access);
    expect(exchanged.status).toBe(400);
  });

  it('authenticates nothing on any other route of the server: the answer is the one a made-up token gets', async () => {
    const connected = await connectDesktop(alice, {}, `${SOURCES_SCOPE} ${COMMUNITY_READ_SCOPE}`);
    const madeUp = randomBytes(32).toString('base64url');
    const routes = listRoutes();
    // The walk must really see the app: hundreds of routes, the source gate among them.
    expect(routes.length).toBeGreaterThan(150);
    expect(routes.some((route) => route.path === '/api/auth/verify')).toBe(true);
    // Routes under a mounted router, with their prefix: the delegated (MCP) table's and the account's.
    expect(routes).toContainEqual({ method: 'get', path: '/api/dossiers/:id' });
    expect(routes).toContainEqual({ method: 'delete', path: '/api/oauth/grants/:id' });

    const differences: string[] = [];
    let compared = 0;
    for (const route of routes) {
      if (acceptsDesktop(route)) continue;
      const path = route.path.replace(/:[A-Za-z_]+/g, 'x');
      const call = (token: string) => request(app)[route.method](path).set('Authorization', `Bearer ${token}`).send({});
      const real = await call(connected.access);
      const fake = await call(madeUp);
      // A limit reached would compare nothing: it is a failure of the walk, never a pass.
      if (real.status === 429 || fake.status === 429) {
        differences.push(`${route.method.toUpperCase()} ${route.path}: 429, not compared`);
        continue;
      }
      compared += 1;
      if (real.status !== fake.status) {
        differences.push(`${route.method.toUpperCase()} ${route.path}: ${real.status} with the token, ${fake.status} with a made-up one`);
      }
    }
    expect(differences).toEqual([]);
    expect(compared).toBe(routes.filter((route) => !acceptsDesktop(route)).length);
  });
});

/**
 * Where the desktop token may act: the ingress's question for the sources, and the community's readings with
 * `community:read` (G-659, G-677). Everywhere else it must get what a made-up token gets.
 */
const COMMUNITY_READINGS = ['/api/article-discussions', '/api/article-discussions/passages', '/api/article-discussions/feed', '/api/article-discussions/:threadId'];
const acceptsDesktop = (route: { method: string; path: string }) =>
  route.path === '/api/auth/verify' ||
  (route.method === 'get' && [...COMMUNITY_READINGS, '/api/article-discussions/writer'].includes(route.path)) ||
  (route.method === 'post' && [...COMMUNITY_WRITES, '/api/oauth/desktop/withdraw-community'].includes(route.path));

/** The five writes of `community:write` (G-850): refused without it (403), and tested in `desktopPublish.test.ts`. */
const COMMUNITY_WRITES = [
  '/api/article-discussions', '/api/article-discussions/:threadId/comments', '/api/article-discussions/:threadId/vote',
  '/api/article-discussions/:threadId/report', '/api/article-discussion-comments/:commentId/vote',
];
it('opens community:write on the five writes written here, and no other: widening the list must change this test', () => {
  expect([...DESKTOP_COMMUNITY_WRITE].sort()).toEqual([...COMMUNITY_WRITES].sort());
  expect(DESKTOP_WITHDRAW_PATH).toBe('/api/oauth/desktop/withdraw-community');
});

it('opens community:read on the four readings written here, and no other: widening the list must change this test', () => {
  expect([...DESKTOP_COMMUNITY_READ].sort()).toEqual([...COMMUNITY_READINGS].sort());
});

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface RouteEntry { method: Method; path: string }

/** Every route the Express app registers, with its mount prefix rebuilt from the router's pattern (Express 4). */
function listRoutes(): RouteEntry[] {
  const out: RouteEntry[] = [];
  const methods: Method[] = ['get', 'post', 'put', 'patch', 'delete'];
  const prefixOf = (layer: { regexp: RegExp; keys?: { name: string }[] }): string => {
    if ((layer.regexp as RegExp & { fast_slash?: boolean }).fast_slash) return '';
    let source = layer.regexp.source
      .replace(/^\^/, '')
      .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
      .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, ':param')
      .replace(/\\\//g, '/');
    if (source === '/?(?=/|$)') source = '';
    return source;
  };
  const walk = (stack: unknown[], prefix: string) => {
    for (const raw of stack) {
      const layer = raw as { route?: { path: unknown; methods: Record<string, boolean> }; name?: string; handle?: { stack?: unknown[] }; regexp: RegExp };
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          if (typeof p !== 'string') continue;
          for (const method of methods) if (layer.route.methods[method]) out.push({ method, path: `${prefix}${p}`.replace(/\/+/g, '/') });
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        walk(layer.handle.stack, `${prefix}${prefixOf(layer)}`);
      }
    }
  };
  walk((expressApp as unknown as { _router: { stack: unknown[] } })._router.stack, '');
  return out;
}
