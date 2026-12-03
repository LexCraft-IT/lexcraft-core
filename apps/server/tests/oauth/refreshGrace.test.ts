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
    const rotation = { clientId: 'c', grantId: 'g', resource: 'r', accessScopes: [], tokens: { access_token: 'a', token_type: 'Bearer' }, expiresAt: Date.now() + GRACE_MS };
    for (let i = 0; i < GRACE_MAX_ENTRIES + 50; i += 1) rememberRotationForTest(`hash-${i}`, rotation);
    expect(recentRotationCount()).toBe(GRACE_MAX_ENTRIES);
    forgetRecentRotations();
  });
});
