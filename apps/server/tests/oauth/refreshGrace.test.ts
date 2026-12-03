// The grace for a retried refresh (tokens.ts, GRACE_MS): the immediately previous refresh token gets the same new pair
// within 30 s, and is a replay that revokes the grant after it, or once the server has forgotten the rotation.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, createTestUser, prisma, request, type TestUser } from '../helpers';
import {
  GRACE_MAX_ENTRIES,
  GRACE_MS,
  forgetRecentRotations,
  recentRotationCount,
  rememberRotationForTest,
  remembersChain,
} from '../../src/oauth/tokens';
import { connectedTokens, introspect, refresh, registeredClientId } from './oauthHelpers';

describe('the grace for a retried refresh', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('grace-alice');
    forgetRecentRotations();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the same new pair to the previous refresh token at 29 s, and leaves the grant live', async () => {
    const tokens = await connectedTokens(alice);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    expect(rotated.status).toBe(200);

    vi.setSystemTime(Date.now() + GRACE_MS - 1000);
    const retried = await refresh(tokens.clientId, tokens.refresh);
    expect(retried.status).toBe(200);
    expect(retried.body.access_token).toBe(rotated.body.access_token);
    expect(retried.body.refresh_token).toBe(rotated.body.refresh_token);
    expect(await prisma.oAuthToken.count({ where: { kind: 'REFRESH' } })).toBe(2);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).toBeNull();
    expect((await introspect(rotated.body.access_token)).body.active).toBe(true);
    // The new refresh token still rotates as usual.
    expect((await refresh(tokens.clientId, rotated.body.refresh_token)).status).toBe(200);
  });

  it('treats the previous refresh token at 31 s as a replay: the whole grant goes', async () => {
    const tokens = await connectedTokens(alice);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const rotated = await refresh(tokens.clientId, tokens.refresh);

    vi.setSystemTime(Date.now() + GRACE_MS + 1000);
    const replay = await refresh(tokens.clientId, tokens.refresh);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
    expect((await introspect(rotated.body.access_token)).body).toEqual({ active: false });
  });

  it('falls back to revoking when the server remembers nothing (a restart, another instance)', async () => {
    const tokens = await connectedTokens(alice);
    await refresh(tokens.clientId, tokens.refresh);
    forgetRecentRotations();
    expect((await refresh(tokens.clientId, tokens.refresh)).status).toBe(400);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
  });

  it('gives no grace to another client, nor to a retry that asks for other scopes', async () => {
    const tokens = await connectedTokens(alice);
    await refresh(tokens.clientId, tokens.refresh);
    const other = await registeredClientId();
    expect((await refresh(other, tokens.refresh)).status).toBe(400);
    // A foreign client is refused without touching the grant; the owner's narrowed retry is a replay.
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).toBeNull();
    expect((await refresh(tokens.clientId, tokens.refresh, { scope: 'dossier:read' })).status).toBe(400);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
  });

  it('gives the previous token nothing once the grant was revoked meanwhile', async () => {
    const tokens = await connectedTokens(alice);
    await refresh(tokens.clientId, tokens.refresh);
    await prisma.oAuthGrant.updateMany({ data: { revokedAt: new Date() } });
    expect((await refresh(tokens.clientId, tokens.refresh)).status).toBe(400);
  });

  it('keeps at most GRACE_MAX_ENTRIES rotations, dropping the oldest', () => {
    const rotation = { oldRefreshHash: 'h', clientId: 'c', grantId: 'g', resource: 'r', accessScopes: [], tokens: { access_token: 'a', token_type: 'Bearer' }, expiresAt: Date.now() + GRACE_MS };
    for (let i = 0; i < GRACE_MAX_ENTRIES + 50; i += 1) rememberRotationForTest(`chain-${i}`, rotation);
    expect(recentRotationCount()).toBe(GRACE_MAX_ENTRIES);
    expect(remembersChain('chain-0')).toBe(false);
    expect(remembersChain('chain-49')).toBe(false);
    expect(remembersChain('chain-50')).toBe(true);
    expect(remembersChain(`chain-${GRACE_MAX_ENTRIES + 49}`)).toBe(true);
    forgetRecentRotations();
  });

  it('never answers a token from two rotations back: it is a replay, and the grant goes', async () => {
    const tokens = await connectedTokens(alice);
    const first = await refresh(tokens.clientId, tokens.refresh);
    const second = await refresh(tokens.clientId, first.body.refresh_token);
    expect(second.status).toBe(200);
    const stale = await refresh(tokens.clientId, tokens.refresh);
    expect(stale.status).toBe(400);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
    expect((await introspect(second.body.access_token)).body).toEqual({ active: false });
  });

  it('gives nothing to the previous token once its chain was revoked (RFC 7009)', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    expect((await request(app).post('/oauth/revoke').type('form').send({ client_id: tokens.clientId, token: rotated.body.refresh_token })).status).toBe(200);
    expect((await refresh(tokens.clientId, tokens.refresh)).status).toBe(400);
  });

  it('gives no grace for another resource, and keeps it for the same scope or offline_access asked again', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    const same = await refresh(tokens.clientId, tokens.refresh, { scope: 'dossier:read dossier:write offline_access' });
    expect(same.status).toBe(200);
    expect(same.body.refresh_token).toBe(rotated.body.refresh_token);
    expect((await refresh(tokens.clientId, tokens.refresh, { resource: 'http://localhost:3001/sources' })).status).toBe(400);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
  });


});
