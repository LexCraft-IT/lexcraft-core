import { prisma } from '../lib/prisma';
import { DESKTOP_SOFTWARE_ID } from './config';
import { errorForLog } from '../utils/errorForLog';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const UNUSED_CLIENT_LIFETIME_MS = 7 * DAY;
/**
 * A client known by the address of its metadata document (CIMD, `oauth/cimd/`) that has no grant and no sign-in
 * underway lives an hour from its document's last good reading (which is what its `created_at` holds): its row is
 * only a copy of a document that is read again at the next sign-in, and anyone who publishes documents can have rows
 * made, far faster than registration allows.
 */
export const UNUSED_CIMD_CLIENT_LIFETIME_MS = HOUR;
/** How long the dates of a rotated refresh token, and an expired access token, are kept: a day. */
export const SPENT_TOKEN_DATES_MS = DAY;
/** How long a dead chain, and a revoked connection with its device's registration, are kept: thirty days. */
export const DEAD_CONNECTION_LIFETIME_MS = 30 * DAY;
/** At most one sweep per process in this interval, whichever route triggers it. */
export const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The date written over a rotated refresh token's dates once they are a day old (G-684: «senza date, solo
 * l'impronta»). The columns are not nullable, so the date is a constant: it says nothing about when the token was
 * made, used or rotated. A non-null `rotatedAt` still marks the token as spent, so presenting it again is still a
 * replay that revokes the grant (`exchangeRefresh` reads `rotatedAt` before any date).
 */
export const BLANK_DATE = new Date(0);

/** Chain ids per statement: well under the bind-parameter limits of every database Prisma speaks to. */
const CHUNK = 500;

/**
 * Deletes what can never be used again, and forgets the dates of what is kept only to recognise a replay:
 *
 * - authorization requests past their life, and codes a day past theirs (a used code is kept that day so that its
 *   replay is still recognised and revokes what it produced);
 * - expired access tokens, a day after their expiry: nothing reads them, and an unknown token is as inactive as an
 *   expired one;
 * - a rotated refresh token keeps its hash and its chain while the chain is alive, so that presenting it again revokes
 *   the grant (spec 4.2); its dates are blanked a day after the rotation (the 30 s grace of `GRACE_MS` is long over);
 * - a dead chain (no refresh token of it can be used: its last one expired or revoked) goes thirty days after it died,
 *   with every token of it, the spent ones included;
 * - a revoked connection goes thirty days after its revocation, with its tokens and codes, and with the device's
 *   registration when it was the desktop app's, nothing else holds it and no sign-in is underway on it (G-678);
 * - a client registered more than seven days ago that never obtained a grant (spec 4.2), or whose last grant went;
 * - a CIMD client an hour past its document's last good reading, with no grant.
 */
export async function sweepOAuth(now = new Date()): Promise<void> {
  const dayAgo = new Date(now.getTime() - SPENT_TOKEN_DATES_MS);
  const monthAgo = new Date(now.getTime() - DEAD_CONNECTION_LIFETIME_MS);

  await prisma.$transaction([
    prisma.oAuthAuthorizationRequest.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: dayAgo } } }),
    prisma.oAuthToken.deleteMany({ where: { kind: 'ACCESS', expiresAt: { lt: dayAgo } } }),
    // Rotated more than a day ago and not blanked yet: the hash and the chain stay, the dates go.
    prisma.oAuthToken.updateMany({
      where: { kind: 'REFRESH', rotatedAt: { lt: dayAgo, gt: BLANK_DATE } },
      data: { createdAt: BLANK_DATE, expiresAt: BLANK_DATE, rotatedAt: BLANK_DATE },
    }),
    // A blanked token later revoked with its grant: that date goes too.
    prisma.oAuthToken.updateMany({
      where: { kind: 'REFRESH', rotatedAt: BLANK_DATE, revokedAt: { gt: BLANK_DATE } },
      data: { revokedAt: BLANK_DATE },
    }),
  ]);

  await deleteDeadChains(now, monthAgo);
  await deleteRevokedConnections(now, monthAgo);

  await prisma.oAuthClient.deleteMany({
    where: {
      createdAt: { lt: new Date(now.getTime() - UNUSED_CLIENT_LIFETIME_MS) },
      grants: { none: {} },
      ...noSignInUnderway(now),
    },
  });
  await prisma.oAuthClient.deleteMany({
    where: {
      id: { startsWith: 'https://' },
      createdAt: { lt: new Date(now.getTime() - UNUSED_CIMD_CLIENT_LIFETIME_MS) },
      grants: { none: {} },
      ...noSignInUnderway(now),
    },
  });
}

/** A registration whose sign-in is underway (a request on the consent page) is never deleted under it. */
const noSignInUnderway = (now: Date) => ({ authorizationRequests: { none: { expiresAt: { gt: now } } } });

/**
 * A chain's head is its refresh token not rotated (one per chain: each rotation writes the next in the same
 * transaction). The chain is dead when no head can be used any more, and it died when its head expired or was revoked;
 * thirty days on, every token of it goes. A chain with a live head is never touched, whatever its age.
 */
async function deleteDeadChains(now: Date, monthAgo: Date): Promise<void> {
  const deadHeads = await prisma.oAuthToken.findMany({
    where: {
      kind: 'REFRESH',
      rotatedAt: null,
      OR: [{ revokedAt: { lt: monthAgo } }, { expiresAt: { lt: monthAgo } }],
    },
    select: { chainId: true },
    distinct: ['chainId'],
  });
  // No transaction around a chunk: a dead chain never comes back to life (nothing renews from a dead head, and a new
  // chain has a new id), and one long transaction would outlive Prisma's five seconds on a large backlog.
  for (let i = 0; i < deadHeads.length; i += CHUNK) {
    const chainIds = deadHeads.slice(i, i + CHUNK).map((head) => head.chainId);
    // Belt and braces: a chain that still has a usable refresh token is alive, whatever else it holds.
    const alive = await prisma.oAuthToken.findMany({
      where: { chainId: { in: chainIds }, kind: 'REFRESH', rotatedAt: null, revokedAt: null, expiresAt: { gt: now } },
      select: { chainId: true },
      distinct: ['chainId'],
    });
    const keep = new Set(alive.map((row) => row.chainId));
    const dead = chainIds.filter((chainId) => !keep.has(chainId));
    if (dead.length > 0) await prisma.oAuthToken.deleteMany({ where: { chainId: { in: dead } } });
  }
}

/**
 * A connection revoked thirty days ago goes, its tokens and codes with it (the cascade). The desktop app's device
 * registration goes with it when no other connection holds it: the app registers again for a sign-in made when it
 * holds no refresh token (lexcraft-app). A
 * registration from an MCP client is left to the seven-day rule, which removes it once no grant holds it.
 */
async function deleteRevokedConnections(now: Date, monthAgo: Date): Promise<void> {
  const revoked = await prisma.oAuthGrant.findMany({
    where: { revokedAt: { lt: monthAgo } },
    select: { id: true, clientId: true },
  });
  // Chunk by chunk, each statement atomic on its own: a revoked grant never becomes live again, and the registration's
  // own condition (no grant, no sign-in underway) is checked by the statement that deletes it.
  for (let i = 0; i < revoked.length; i += CHUNK) {
    await prisma.oAuthGrant.deleteMany({ where: { id: { in: revoked.slice(i, i + CHUNK).map((grant) => grant.id) } } });
  }
  const clientIds = [...new Set(revoked.map((grant) => grant.clientId))];
  for (let i = 0; i < clientIds.length; i += CHUNK) {
    await prisma.oAuthClient.deleteMany({
      where: {
        id: { in: clientIds.slice(i, i + CHUNK) },
        grants: { none: {} },
        metadata: { path: ['software_id'], equals: DESKTOP_SOFTWARE_ID },
        ...noSignInUnderway(now),
      },
    });
  }
}

let lastSweep = 0;

/** Sweeps unless this process swept less than `intervalMs` ago; a failure is logged, never thrown. */
export async function sweepAtMostEvery(intervalMs: number = SWEEP_INTERVAL_MS): Promise<void> {
  const now = Date.now();
  if (now - lastSweep < intervalMs) return;
  lastSweep = now;
  try {
    await sweepOAuth(new Date(now));
  } catch (error) {
    console.error('oauth sweep failed:', errorForLog(error));
  }
}

/** Tests: the next `sweepAtMostEvery` sweeps whatever the interval. */
export function forgetLastSweep(): void {
  lastSweep = 0;
}
