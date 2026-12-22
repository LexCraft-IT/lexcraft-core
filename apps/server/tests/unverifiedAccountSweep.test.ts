import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/lib/prisma';
import {
  UNVERIFIED_ACCOUNT_DAYS,
  maybeSweepUnverifiedAccounts,
  startUnverifiedAccountSweeper,
  sweepUnverifiedAccounts,
} from '../src/auth/unverifiedSweep';
import { createTestUser } from './helpers';

/** The accounts nobody confirmed go after seven days (T196, the privacy notice); nothing else goes. */
const DAY_MS = 24 * 60 * 60 * 1000;

async function account(name: string, data: { createdAt: Date; isVerified?: boolean; lastLoginAt?: Date | null }) {
  return prisma.user.create({
    data: {
      email: `${name}@test.local`,
      username: name,
      password: 'x',
      isActive: true,
      isVerified: data.isVerified ?? false,
      lastLoginAt: data.lastLoginAt ?? null,
      createdAt: data.createdAt,
    },
  });
}

const link = (userId: string, createdAt: Date) =>
  prisma.authToken.create({
    data: {
      userId,
      purpose: 'email_verification',
      tokenHash: `${userId}-${createdAt.getTime()}`,
      expiresAt: new Date(createdAt.getTime() + DAY_MS),
      createdAt,
    },
  });

describe('sweepUnverifiedAccounts', () => {
  it('deletes an account unconfirmed for more than seven days, with its links, and spares the others', async () => {
    // A day well after self-service sign-up began, so that every date below falls after it.
    const now = new Date('2027-01-15T12:00:00Z');
    const old = new Date(now.getTime() - (UNVERIFIED_ACCOUNT_DAYS + 1) * DAY_MS);
    const recent = new Date(now.getTime() - (UNVERIFIED_ACCOUNT_DAYS - 1) * DAY_MS);

    const stale = await account('sweep-stale', { createdAt: old });
    await link(stale.id, old);
    const young = await account('sweep-young', { createdAt: recent });
    const confirmed = await account('sweep-confirmed', { createdAt: old, isVerified: true });
    const signedIn = await account('sweep-signed-in', { createdAt: old, lastLoginAt: old });
    // Signed up again yesterday with the same unconfirmed address: a new link, a new week.
    const relinked = await account('sweep-relinked', { createdAt: old });
    await link(relinked.id, new Date(now.getTime() - DAY_MS));
    await link(young.id, recent);
    // Waiting for an administrator's approval since before self-service sign-up: not this sweep's.
    const preSelfService = await account('sweep-pre-self-service', { createdAt: new Date('2026-12-01T00:00:00Z') });
    const regular = await createTestUser('sweep-regular');
    await prisma.user.update({ where: { id: regular.id }, data: { createdAt: old } });

    expect(await sweepUnverifiedAccounts(now)).toBe(1);

    const left = await prisma.user.findMany({ select: { id: true } });
    expect(left.map((u) => u.id).sort()).toEqual([young.id, confirmed.id, signedIn.id, relinked.id, preSelfService.id, regular.id].sort());
    expect(await prisma.authToken.count({ where: { userId: stale.id } })).toBe(0);
  });
});

describe('maybeSweepUnverifiedAccounts and the timer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sweeps at most once a day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
    const old = new Date(Date.now() - (UNVERIFIED_ACCOUNT_DAYS + 1) * DAY_MS);
    await account('sweep-once-a', { createdAt: old });
    await maybeSweepUnverifiedAccounts();
    expect(await prisma.user.count()).toBe(0);
    await account('sweep-once-b', { createdAt: old });
    await maybeSweepUnverifiedAccounts();
    expect(await prisma.user.count()).toBe(1);
  });

  it('runs a minute after boot and every hour, and logs a failure by its kind only', async () => {
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sweep = vi.fn().mockRejectedValue(Object.assign(new Error('mario@example.test'), { code: 'P2003' }));
    const stop = startUnverifiedAccountSweeper(sweep);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(sweep).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(sweep).toHaveBeenCalledTimes(2);
    expect(errors).toHaveBeenCalledWith('[auth] unverified account sweep failed:', 'Error P2003');
    expect(JSON.stringify(errors.mock.calls)).not.toContain('mario@example.test');
    errors.mockRestore();
  });
});
