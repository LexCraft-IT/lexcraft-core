import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidScopeError, InvalidTargetError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthGrant, OAuthToken, Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';
import { randomSecret, sha256 } from './hash';
import { COMMUNITY_WRITE_SCOPE, DELETE_SCOPE, IGNORED_SCOPES, SOURCES_ACCESS_TOKEN_LIFETIME_MS, SOURCES_SCOPE } from './config';

export const ACCESS_TOKEN_LIFETIME_MS = 8 * 60 * 60 * 1000;
export const REFRESH_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

type Tx = Prisma.TransactionClient;

async function issuePair(
  tx: Tx,
  grant: Pick<OAuthGrant, 'id'>,
  chainId: string,
  scopes: { access: string[]; refresh: string[] },
  resource: string,
): Promise<OAuthTokens> {
  const access = randomSecret();
  const refresh = randomSecret();
  const now = Date.now();
  // The desktop app's token (G-659) lives ten minutes: one taken from the computer's memory soon stops working.
  // Read on the chain's scopes (the refresh token's), not the access token's: a narrowed desktop token is still one.
  const accessLifetime = scopes.refresh.includes(SOURCES_SCOPE) ? SOURCES_ACCESS_TOKEN_LIFETIME_MS : ACCESS_TOKEN_LIFETIME_MS;
  const base = { grantId: grant.id, chainId, resource };
  await tx.oAuthToken.createMany({
    data: [
      { ...base, kind: 'ACCESS', scopes: scopes.access, tokenHash: sha256(access), expiresAt: new Date(now + accessLifetime) },
      // The refresh token keeps what the chain was granted: asking for less on
      // one refresh narrows that access token only (RFC 6749 §6).
      { ...base, kind: 'REFRESH', scopes: scopes.refresh, tokenHash: sha256(refresh), expiresAt: new Date(now + REFRESH_TOKEN_LIFETIME_MS) },
    ],
  });
  await tx.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date(now) } });
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: accessLifetime / 1000,
    refresh_token: refresh,
    scope: scopes.access.join(' '),
  };
}

const revokeChain = (chainId: string) =>
  prisma.oAuthToken.updateMany({ where: { chainId, revokedAt: null }, data: { revokedAt: new Date() } });

export async function revokeGrant(grantId: string): Promise<void> {
  const revoke = () => {
    const now = new Date();
    return prisma.$transaction([
      prisma.oAuthGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: now } }),
      prisma.oAuthToken.updateMany({ where: { grantId, revokedAt: null }, data: { revokedAt: now } }),
    ]);
  };
  try {
    await revoke();
  } catch (error) {
    // A revocation is what answers a replayed token: one lost to a deadlock with the sweep (which writes many token rows
    // in another order) is tried once more, never dropped.
    if (!isWriteConflict(error)) throw error;
    await revoke();
  }
}

/** Prisma's P2034 (a write conflict or a deadlock), or Postgres' own codes for them. */
const isWriteConflict = (error: unknown): boolean => {
  const text = error instanceof Error ? `${(error as { code?: unknown }).code ?? ''} ${error.message}` : '';
  return /P2034|40P01|40001|deadlock/i.test(text);
};

/**
 * Every connection of a user, revoked with its tokens (A.1, D3: an administrator's password reset means a forgotten or
 * compromised password). Inside the caller's transaction when it passes one.
 */
export async function revokeUserGrants(userId: string, tx: Prisma.TransactionClient = prisma): Promise<void> {
  const now = new Date();
  await tx.oAuthToken.updateMany({ where: { grant: { userId }, revokedAt: null }, data: { revokedAt: now } });
  await tx.oAuthGrant.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
}

/**
 * The challenge the SDK verifies the PKCE verifier against. A code that is
 * unknown, foreign, or expired without ever being used is `invalid_grant`
 * here; a used one still answers, even past its expiry, so that its replay
 * reaches `exchangeAuthorizationCode` and is recognised there.
 */
export async function challengeForCode(client: OAuthClientInformationFull, code: string): Promise<string> {
  const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash: sha256(code) } });
  if (!row || row.clientId !== client.client_id || (!row.usedAt && row.expiresAt.getTime() <= Date.now())) {
    throw new InvalidGrantError('Invalid authorization code');
  }
  return row.codeChallenge;
}

const REPLAY = Symbol('replay');

/**
 * The grace for a retried refresh (OAuth 2.0 Security BCP, refresh token rotation). A client whose refresh timed out
 * after the server had already rotated the token presents the old one again: without grace that is a replay and the
 * whole grant goes, and the lawyer must sign in again. Within GRACE_MS of a rotation, the immediately previous refresh
 * token, presented by the same client for the same grant and resource and asking for no other scope, gets the same new
 * pair again (idempotent), never another one. Anything else, or later, is still a replay that revokes the grant.
 *
 * The pair is kept in this process's memory only, never in the database or Redis (tokens are stored only as hashes):
 * a restarted server, or a second instance that did not do the rotation, finds nothing and falls back to revoking the
 * grant, the safe side. At most GRACE_MAX_ENTRIES are kept, the oldest dropped first, so a flood cannot grow it; each
 * entry goes at GRACE_MS.
 */
export const GRACE_MS = 30 * 1000;
export const GRACE_MAX_ENTRIES = 1000;

interface RecentRotation {
  /** The refresh token this rotation consumed: the only one the grace answers. */
  oldRefreshHash: string;
  clientId: string;
  grantId: string;
  resource: string;
  accessScopes: string[];
  tokens: OAuthTokens;
  expiresAt: number;
}

/**
 * One entry per refresh chain: each rotation replaces its chain's entry, so only the immediately previous refresh token
 * of a chain can ever be answered, never one from two rotations back.
 */
const recentRotations = new Map<string, RecentRotation>();

function rememberRotation(chainId: string, rotation: RecentRotation): void {
  recentRotations.delete(chainId);
  while (recentRotations.size >= GRACE_MAX_ENTRIES) {
    const oldest = recentRotations.keys().next().value;
    if (oldest === undefined) break;
    recentRotations.delete(oldest);
  }
  recentRotations.set(chainId, rotation);
  setTimeout(() => {
    if (recentRotations.get(chainId) === rotation) recentRotations.delete(chainId);
  }, GRACE_MS).unref();
}

/**
 * The pair a retry within the grace receives, or null. The presented token must be the one the chain's last rotation
 * consumed, by the same client, for a live grant and the same resource, asking no other scope; and the pair it got must
 * still be current: its refresh token neither rotated since nor revoked (a chain revoked by RFC 7009, say).
 */
async function graceFor(
  row: OAuthToken & { grant: OAuthGrant },
  client: OAuthClientInformationFull,
  scopes: string[] | undefined,
  resource: URL | undefined,
): Promise<OAuthTokens | null> {
  const recent = recentRotations.get(row.chainId);
  if (!recent || recent.oldRefreshHash !== row.tokenHash || recent.expiresAt <= Date.now()) return null;
  if (recent.clientId !== client.client_id || recent.grantId !== row.grantId || row.grant.revokedAt) return null;
  if (resource && resource.href !== recent.resource) return null;
  const askedAgain = scopes?.filter((scope) => scope && !IGNORED_SCOPES.has(scope) && scope !== DELETE_SCOPE);
  if (askedAgain && askedAgain.length > 0 && !sameSet(askedAgain, recent.accessScopes)) return null;
  if (!recent.tokens.refresh_token) return null;
  const current = await prisma.oAuthToken.findUnique({ where: { tokenHash: sha256(recent.tokens.refresh_token) } });
  if (!current || current.rotatedAt || current.revokedAt) return null;
  return recent.tokens;
}


/** Tests: forget every remembered rotation (as a restarted server would), and count them. */
export function forgetRecentRotations(): void {
  recentRotations.clear();
}
export const recentRotationCount = (): number => recentRotations.size;
/** Tests: remember a rotation under a chain, to fill the map, and whether a chain is remembered. */
export const rememberRotationForTest = rememberRotation;
export const remembersChain = (chainId: string): boolean => recentRotations.has(chainId);

/**
 * Code → tokens, after the SDK verified PKCE. The request is checked first;
 * then the code is consumed by a conditional update and the tokens written in
 * the same transaction. A second presentation racing the first waits on the
 * row lock until the first commits, finds the code used, and revokes the
 * chain the first one produced (OAuth 2.1 §4.1.3): nothing it produced can
 * be committed after the revocation ran.
 */
export async function exchangeCode(
  client: OAuthClientInformationFull,
  code: string,
  redirectUri: string | undefined,
  resource: URL | undefined,
): Promise<OAuthTokens> {
  const codeHash = sha256(code);
  const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash }, include: { grant: true } });
  if (!row || row.clientId !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
  if (row.usedAt) {
    await revokeChain(row.id);
    throw new InvalidGrantError('Invalid authorization code');
  }
  if (row.expiresAt.getTime() <= Date.now()) throw new InvalidGrantError('Invalid authorization code');
  if (redirectUri !== undefined && redirectUri !== row.redirectUri) {
    throw new InvalidGrantError('redirect_uri does not match the authorization request');
  }
  if (!resource) throw new InvalidTargetError('resource is required (RFC 8707)');
  if (resource.href !== row.resource) throw new InvalidTargetError('resource does not match the authorization request');
  if (row.grant.revokedAt) throw new InvalidGrantError('The authorization was revoked');

  const result = await prisma.$transaction(async (tx) => {
    const consumed = await tx.oAuthAuthorizationCode.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count === 0) return REPLAY;
    return issuePair(tx, row.grant, row.id, { access: row.scopes, refresh: row.scopes }, row.resource);
  });
  if (result === REPLAY) {
    await revokeChain(row.id);
    throw new InvalidGrantError('Invalid authorization code');
  }
  return result;
}

/**
 * Refresh with rotation. A refresh token already rotated and presented again
 * means two parties hold it: the whole grant is revoked (spec 4.2), except a
 * retry within the grace (GRACE_MS), which gets the same pair again. Rotation
 * and the new pair are one transaction, so a failure between them leaves the
 * old token usable rather than burning it. Every other failure is
 * `invalid_grant`, which is what Claude expects of a dead refresh token.
 */
export async function exchangeRefresh(
  client: OAuthClientInformationFull,
  refreshToken: string,
  scopes: string[] | undefined,
  resource: URL | undefined,
): Promise<OAuthTokens> {
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { grant: true },
  });
  if (!row || row.kind !== 'REFRESH' || row.grant.clientId !== client.client_id) {
    throw new InvalidGrantError('Invalid refresh token');
  }
  if (row.rotatedAt) {
    // A retry within the grace gets the same pair again (see GRACE_MS); anything else is a replay.
    const again = await graceFor(row, client, scopes, resource);
    if (again) return again;
    recentRotations.delete(row.chainId);
    await revokeGrant(row.grantId);
    throw new InvalidGrantError('Invalid refresh token');
  }
  if (row.revokedAt || row.grant.revokedAt || row.expiresAt.getTime() <= Date.now()) {
    throw new InvalidGrantError('Invalid refresh token');
  }
  if (resource && resource.href !== row.resource) throw new InvalidTargetError('resource does not match the grant');
  // Deletion is the grant's to decide, read live elsewhere: a client that asks for it again
  // on refresh (every scope it once asked) is not refused, it simply does not get it here.
  const asked = scopes?.filter((scope) => scope && !IGNORED_SCOPES.has(scope) && scope !== DELETE_SCOPE);
  // A desktop chain keeps `sources:read` in every token: `community:read` never goes alone (G-659).
  if (asked && asked.length > 0 && row.scopes.includes(SOURCES_SCOPE) && !asked.includes(SOURCES_SCOPE)) {
    throw new InvalidScopeError('the desktop app keeps sources:read in every token');
  }
  if (asked && asked.some((scope) => !row.scopes.includes(scope))) {
    throw new InvalidScopeError('scope exceeds what was granted');
  }
  // Publishing in the community is read live from the grant (G-850): once withdrawn, a renewal no longer names it, so the
  // app knows; the routes check the grant anyway.
  const accessScopes = (asked && asked.length > 0 ? [...new Set(asked)] : row.scopes)
    .filter((scope) => scope !== COMMUNITY_WRITE_SCOPE || row.grant.scopes.includes(COMMUNITY_WRITE_SCOPE));

  const result = await prisma.$transaction(async (tx) => {
    const rotated = await tx.oAuthToken.updateMany({
      where: { id: row.id, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    // Rotated by a concurrent request with the same token: the same replay.
    if (rotated.count === 0) return REPLAY;
    return issuePair(tx, row.grant, row.chainId, { access: accessScopes, refresh: row.scopes }, row.resource);
  });
  if (result === REPLAY) {
    // Rotated by a concurrent request with the same token: two presentations at once are a replay and the grant goes
    // (finding 1b of the PR #53 review, kept). The grace answers only a retry that comes after the rotation it repeats.
    await revokeGrant(row.grantId);
    throw new InvalidGrantError('Invalid refresh token');
  }
  rememberRotation(row.chainId, {
    oldRefreshHash: row.tokenHash,
    clientId: client.client_id,
    grantId: row.grantId,
    resource: row.resource,
    accessScopes,
    tokens: result,
    expiresAt: Date.now() + GRACE_MS,
  });
  return result;
}

export interface ActiveAccessToken {
  token: OAuthToken;
  grant: OAuthGrant;
}

/**
 * A live access token: known, of kind access, not expired, not revoked, its
 * grant live and its user active. Anything else is `null`, said the same way
 * whatever the reason (RFC 7662: inactive).
 */
export async function findActiveAccessToken(accessToken: string): Promise<ActiveAccessToken | null> {
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: sha256(accessToken) },
    include: { grant: { include: { user: { select: { isActive: true } } } } },
  });
  if (
    !row ||
    row.kind !== 'ACCESS' ||
    row.revokedAt ||
    row.expiresAt.getTime() <= Date.now() ||
    row.grant.revokedAt ||
    !row.grant.user.isActive
  ) {
    return null;
  }
  const { grant, ...token } = row;
  const { user: _user, ...grantRow } = grant;
  return { token, grant: grantRow };
}

/**
 * Revocation by a client (RFC 7009): only the client's own tokens; a refresh
 * token takes its chain with it, and a desktop app's (G-659) its whole grant. Unknown or foreign tokens are ignored, as the
 * RFC asks.
 */
export async function revokeClientToken(client: OAuthClientInformationFull, token: string): Promise<void> {
  const row = await prisma.oAuthToken.findUnique({ where: { tokenHash: sha256(token) }, include: { grant: true } });
  if (!row || row.grant.clientId !== client.client_id) return;
  if (row.kind === 'REFRESH' && row.scopes.includes(SOURCES_SCOPE)) {
    // The desktop app (G-659). Its chain goes; the device's connection goes too when no other chain of it is alive, so
    // «Esci da LexCraft online» removes the device from «App collegate». A new sign-in on the same device reuses the
    // grant (consent.ts) and then revokes the chain it replaces: that must not take the new chain with it, or every
    // second sign-in would leave the lawyer signed out. An MCP client's revoked refresh token takes its chain only.
    await revokeChain(row.chainId);
    const otherLive = await prisma.oAuthToken.count({
      where: {
        grantId: row.grantId,
        kind: 'REFRESH',
        chainId: { not: row.chainId },
        revokedAt: null,
        rotatedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (otherLive === 0) await revokeGrant(row.grantId);
  } else if (row.kind === 'REFRESH') {
    await revokeChain(row.chainId);
  } else {
    await prisma.oAuthToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}

const sameSet = (a: string[], b: string[]): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
};
