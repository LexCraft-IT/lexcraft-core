// The OAuth sweep (sweep.ts, G-678 §6 #5, G-684): what is deleted, what is kept without its dates, and that a refresh
// token presented again after its dates were blanked still revokes the connection.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, createTestUser, prisma, request, type TestUser } from '../helpers';
import { BLANK_DATE, forgetLastSweep, sweepOAuth } from '../../src/oauth/sweep';
import { forgetRecentRotations, revokeGrant } from '../../src/oauth/tokens';
import { DESKTOP_SOFTWARE_ID } from '../../src/oauth/config';
import { LOOPBACK_REDIRECT, connectedTokens, refresh, tokenExchange } from './oauthHelpers';
import { sha256 } from '../../src/oauth/hash';
import { prisma as serverPrisma } from '../../src/lib/prisma';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(Date.now() + ms);
const ago = (ms: number) => new Date(Date.now() - ms);

const tokenRow = (token: string) => prisma.oAuthToken.findUnique({ where: { tokenHash: sha256(token) } });

describe('the OAuth sweep', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('sweep-alice');
    forgetLastSweep();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps a rotated refresh token for a day with its dates, then only its hash and chain', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    expect(rotated.status).toBe(200);

    await sweepOAuth(later(23 * HOUR));
    const within = await tokenRow(tokens.refresh);
    expect(within?.rotatedAt?.getTime()).toBeGreaterThan(BLANK_DATE.getTime());

    await sweepOAuth(later(25 * HOUR));
    const spent = await tokenRow(tokens.refresh);
    expect(spent).not.toBeNull();
    expect(spent!.chainId).toBe(within!.chainId);
    expect(spent!.createdAt).toEqual(BLANK_DATE);
    expect(spent!.expiresAt).toEqual(BLANK_DATE);
    expect(spent!.rotatedAt).toEqual(BLANK_DATE);
    // The chain's current refresh token is live and keeps its dates.
    const head = await tokenRow(rotated.body.refresh_token);
    expect(head!.rotatedAt).toBeNull();
    expect(head!.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('still revokes the connection when a refresh token whose dates were blanked comes back', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    expect(rotated.status).toBe(200);
    await sweepOAuth(later(25 * HOUR));
    expect((await tokenRow(tokens.refresh))!.rotatedAt).toEqual(BLANK_DATE);
    // A day on, the 30 s grace has long forgotten the rotation.
    forgetRecentRotations();

    const replay = await refresh(tokens.clientId, tokens.refresh);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
    // The live pair went with the connection.
    expect((await refresh(tokens.clientId, rotated.body.refresh_token)).status).toBe(400);
  });

  it('blanks the revocation date too of a spent token whose connection was revoked', async () => {
    const tokens = await connectedTokens(alice);
    await refresh(tokens.clientId, tokens.refresh);
    await sweepOAuth(later(25 * HOUR));
    await revokeGrant((await prisma.oAuthGrant.findFirstOrThrow()).id);

    await sweepOAuth(later(25 * HOUR));
    expect((await tokenRow(tokens.refresh))!.revokedAt).toEqual(BLANK_DATE);
  });

  it('deletes an access token a day after it expired, never a live one', async () => {
    const tokens = await connectedTokens(alice);
    const access = await tokenRow(tokens.access);
    const expiry = access!.expiresAt.getTime() - Date.now();

    await sweepOAuth(later(expiry + 23 * HOUR));
    expect(await tokenRow(tokens.access)).not.toBeNull();

    await sweepOAuth(later(expiry + 25 * HOUR));
    expect(await tokenRow(tokens.access)).toBeNull();
    // The refresh token of the same chain is still live and stays.
    expect(await tokenRow(tokens.refresh)).not.toBeNull();
  });

  it('deletes a dead chain thirty days after its last refresh token was revoked, spent tokens included', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    const chainId = (await tokenRow(tokens.refresh))!.chainId;
    const revoked = await request(app)
      .post('/oauth/revoke')
      .type('form')
      .send({ client_id: tokens.clientId, token: rotated.body.refresh_token });
    expect(revoked.status).toBe(200);

    await prisma.oAuthToken.updateMany({ where: { chainId, revokedAt: { not: null } }, data: { revokedAt: ago(29 * DAY) } });
    await sweepOAuth();
    expect(await prisma.oAuthToken.count({ where: { chainId } })).toBeGreaterThan(0);

    await prisma.oAuthToken.updateMany({ where: { chainId, revokedAt: { not: null } }, data: { revokedAt: ago(31 * DAY) } });
    await sweepOAuth();
    expect(await prisma.oAuthToken.count({ where: { chainId } })).toBe(0);
    // The connection itself was not revoked: it stays in the list.
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).toBeNull();
  });

  it('deletes a chain thirty days after its last refresh token expired, and keeps a live chain of the same grant', async () => {
    const old = await connectedTokens(alice);
    const oldChain = (await tokenRow(old.refresh))!.chainId;
    await prisma.oAuthToken.update({ where: { tokenHash: sha256(old.refresh) }, data: { expiresAt: ago(31 * DAY) } });
    // A second chain of another connection, live: never touched, however old its tokens.
    const live = await connectedTokens(alice);
    await prisma.oAuthToken.update({ where: { tokenHash: sha256(live.refresh) }, data: { createdAt: ago(400 * DAY) } });

    await sweepOAuth();
    expect(await prisma.oAuthToken.count({ where: { chainId: oldChain } })).toBe(0);
    expect(await tokenRow(live.refresh)).not.toBeNull();
    expect(await tokenRow(live.access)).not.toBeNull();
  });

  it('deletes a connection thirty days after its revocation, with the device registration of the desktop app', async () => {
    const desktop = { software_id: DESKTOP_SOFTWARE_ID };
    const client = (id: string, metadata: object) =>
      prisma.oAuthClient.create({ data: { id, redirectUris: [LOOPBACK_REDIRECT], metadata } });
    const grant = (clientId: string, revokedAt: Date | null) =>
      prisma.oAuthGrant.create({ data: { userId: alice.id, clientId, scopes: [], resource: 'r', revokedAt } });
    await client('device-gone', desktop);
    await client('device-recent', desktop);
    await client('device-shared', desktop);
    await client('device-signing-in', desktop);
    await client('mcp-client', {});
    const gone = await grant('device-gone', ago(31 * DAY));
    const recent = await grant('device-recent', ago(29 * DAY));
    await grant('device-shared', ago(31 * DAY));
    const otherLive = await grant('device-shared', null);
    const mcpGone = await grant('mcp-client', ago(31 * DAY));

    await sweepOAuth();
    const grants = (await prisma.oAuthGrant.findMany()).map((row) => row.id).sort();
    expect(grants).toEqual([recent.id, otherLive.id].sort());
    expect(grants).not.toContain(gone.id);
    expect(grants).not.toContain(mcpGone.id);
    const clients = (await prisma.oAuthClient.findMany({ orderBy: { id: 'asc' } })).map((row) => row.id);
    // The device whose connection went is gone; one registered a moment ago, still signing in, stays; an MCP client's
    // registration waits for the seven-day rule.
    expect(clients).toEqual(['device-recent', 'device-shared', 'device-signing-in', 'mcp-client']);
  });

  it('never deletes a registration while a sign-in is underway on it', async () => {
    const desktop = { software_id: DESKTOP_SOFTWARE_ID };
    const old = ago(8 * DAY);
    await prisma.oAuthClient.create({ data: { id: 'device-back', redirectUris: [LOOPBACK_REDIRECT], metadata: desktop, createdAt: old } });
    await prisma.oAuthClient.create({ data: { id: 'never-connected', redirectUris: [LOOPBACK_REDIRECT], metadata: {}, createdAt: old } });
    await prisma.oAuthGrant.create({ data: { userId: alice.id, clientId: 'device-back', scopes: [], resource: 'r', revokedAt: ago(31 * DAY) } });
    for (const clientId of ['device-back', 'never-connected']) {
      await prisma.oAuthAuthorizationRequest.create({
        data: { clientId, redirectUri: LOOPBACK_REDIRECT, codeChallenge: 'c', scopes: [], resource: 'r', expiresAt: later(5 * 60 * 1000) },
      });
    }

    await sweepOAuth();
    expect(await prisma.oAuthGrant.count()).toBe(0);
    expect((await prisma.oAuthClient.findMany({ orderBy: { id: 'asc' } })).map((row) => row.id)).toEqual(['device-back', 'never-connected']);
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(2);
  });

  it('tries a revocation lost to a deadlock once more: a replay still revokes the connection', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    expect(rotated.status).toBe(200);
    forgetRecentRotations();
    const original = serverPrisma.$transaction.bind(serverPrisma);
    let calls = 0;
    vi.spyOn(serverPrisma, '$transaction').mockImplementation(((arg: unknown, options?: unknown) => {
      calls += 1;
      if (calls === 1 && Array.isArray(arg)) {
        return Promise.reject(Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), { code: 'P2034' }));
      }
      return (original as (a: unknown, o?: unknown) => Promise<unknown>)(arg, options);
    }) as typeof serverPrisma.$transaction);

    const replay = await refresh(tokens.clientId, tokens.refresh);
    expect(replay.status).toBe(400);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect((await prisma.oAuthGrant.findFirstOrThrow()).revokedAt).not.toBeNull();
  });

  it('runs on the token exchange, once the MCP server is authenticated', async () => {
    const tokens = await connectedTokens(alice);
    const rotated = await refresh(tokens.clientId, tokens.refresh);
    await prisma.oAuthToken.update({ where: { tokenHash: sha256(tokens.refresh) }, data: { rotatedAt: ago(25 * HOUR) } });

    forgetLastSweep();
    const refused = await tokenExchange(rotated.body.access_token, {}, null);
    expect(refused.status).toBe(401);
    expect((await tokenRow(tokens.refresh))!.rotatedAt).not.toEqual(BLANK_DATE);

    const exchanged = await tokenExchange(rotated.body.access_token);
    expect(exchanged.status).toBe(200);
    expect((await tokenRow(tokens.refresh))!.rotatedAt).toEqual(BLANK_DATE);
  });
});
