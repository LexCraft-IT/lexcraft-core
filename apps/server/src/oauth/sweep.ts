import { prisma } from '../lib/prisma';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const UNUSED_CLIENT_LIFETIME_MS = 7 * DAY;
/**
 * A client known by the address of its metadata document (CIMD, `oauth/cimd/`) that has no grant and no request
 * under way lives an hour from its document's last good reading (which is what its `created_at` holds): its row
 * is only a copy of a document that is read again at the next sign-in, and anyone who publishes documents can
 * have rows made, far faster than registration allows.
 */
export const UNUSED_CIMD_CLIENT_LIFETIME_MS = HOUR;
/** How often, at most, the routes that anyone can call run the sweep (registration, and a CIMD client's first reading). */
export const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Deletes what has expired and can never be used again: authorization requests
 * and codes a day past their life (a used code is kept that day so that its
 * replay is still recognised and revokes what it produced), clients registered more than seven days ago that never
 * obtained a grant (spec 4.2), and CIMD clients an hour old with no grant and no request under way. Tokens are kept
 * with their grant: a revoked or expired one answers `active: false` either way.
 */
export async function sweepOAuth(now = new Date()): Promise<void> {
  await prisma.$transaction([
    prisma.oAuthAuthorizationRequest.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - DAY) } } }),
    // After the expired requests went, above: «no request» is «no request still open». A client with a consent
    // page open is not swept from under it.
    prisma.oAuthClient.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - UNUSED_CLIENT_LIFETIME_MS) }, grants: { none: {} }, authorizationRequests: { none: {} } },
    }),
    prisma.oAuthClient.deleteMany({
      where: {
        id: { startsWith: 'https://' },
        createdAt: { lt: new Date(now.getTime() - UNUSED_CIMD_CLIENT_LIFETIME_MS) },
        grants: { none: {} },
        authorizationRequests: { none: {} },
      },
    }),
  ]);
}

let lastSweep = 0;

/** Sweeps unless this process swept less than `intervalMs` ago; a failure is logged, never thrown. */
export async function sweepAtMostEvery(intervalMs: number): Promise<void> {
  const now = Date.now();
  if (now - lastSweep < intervalMs) return;
  lastSweep = now;
  try {
    await sweepOAuth(new Date(now));
  } catch (error) {
    console.error('oauth sweep failed:', error instanceof Error ? error.message : error);
  }
}
