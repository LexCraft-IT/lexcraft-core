import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma, createTestUser, type TestUser } from './helpers';
import { maybeSweepPassages, perNight, resetPassageNight, sweepPassages } from '../src/forum/passageSweep';
import type { PassageCheck } from '../src/forum/passageCheck';
import { prisma as serverPrisma } from '../src/lib/prisma';

// The nightly check of the decisions' shared passages (spec 2026-12-21-decision-passages-design §3.3, D7).

const KEY = 'cassazione:civile:12345:2024';

describe('the nightly check of the shared passages', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('sweep-alice');
    resetPassageNight();
    process.env.PASSAGE_CHECKS = 'on';
  });
  afterEach(() => {
    process.env.PASSAGE_CHECKS = 'off';
    delete process.env.PASSAGE_CHECKS_PER_NIGHT;
    vi.restoreAllMocks();
  });

  const thread = (data: Record<string, unknown> = {}) => prisma.articleThread.create({
    data: {
      targetKind: 'decision', decisionKey: KEY, normaKey: KEY, articleId: '', title: '', body: '',
      passageQuote: 'parole citate', passageStart: 0, passagePrefix: '', passageSuffix: '', userId: alice.id, ...data,
    },
  });

  it('checks the public passages, never checked or checked longest ago first, up to the night’s budget', async () => {
    const old = await thread({ passageCheck: 'present', passageCheckedAt: new Date('2026-12-01T00:00:00Z') });
    const recent = await thread({ passageCheck: 'present', passageCheckedAt: new Date('2026-12-20T00:00:00Z') });
    const never = await thread();
    await thread({ isHidden: true });
    await thread({ deletedAt: new Date() });
    await prisma.articleThread.create({ data: { targetKind: 'decision', decisionKey: KEY, normaKey: KEY, articleId: '', title: 'Senza passo', body: 'Testo.', userId: alice.id } });
    await prisma.articleThread.create({ data: { normaKey: 'codice_civile', articleId: '2043', title: '', body: 'Testo.', passageQuote: 'qualunque fatto', passageStart: 0, userId: alice.id } });

    const seen: string[] = [];
    const answers: Record<string, PassageCheck> = { [never.id]: 'present', [old.id]: 'gone', [recent.id]: 'unread' };
    const check = async (id: string) => { seen.push(id); return answers[id]; };
    expect(await sweepPassages(10, check)).toEqual({ status: 'done', checked: 3, present: 1, gone: 1, unread: 1 });
    expect(seen).toEqual([never.id, old.id, recent.id]);

    seen.length = 0;
    await sweepPassages(2, check);
    expect(seen).toEqual([never.id, old.id]);
  });

  it('does nothing when off, and swallows a failure', async () => {
    await thread();
    const check = vi.fn();
    process.env.PASSAGE_CHECKS = 'off';
    expect(await sweepPassages(10, check)).toEqual({ status: 'skipped' });
    expect(check).not.toHaveBeenCalled();
    process.env.PASSAGE_CHECKS = 'on';
    vi.spyOn(serverPrisma.articleThread, 'findMany').mockRejectedValueOnce(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await sweepPassages(10, check)).toEqual({ status: 'failed' });
    expect(warn.mock.calls.flat().join(' ')).not.toContain('boom');
  });

  it('reads its budget from the environment, a positive whole number or 500', () => {
    expect(perNight(undefined)).toBe(500);
    expect(perNight('200')).toBe(200);
    expect(perNight('0')).toBe(500);
    expect(perNight('abc')).toBe(500);
    expect(perNight('1.5')).toBe(500);
  });

  it('runs once a night at five, Rome time, and again after a failure', async () => {
    const at = (iso: string) => new Date(iso);
    const done = async () => ({ status: 'done' as const, checked: 0, present: 0, gone: 0, unread: 0 });
    expect(await maybeSweepPassages(at('2026-12-21T12:00:00Z'), done)).toBeNull();     // 13:00 in Rome
    expect(await maybeSweepPassages(at('2026-12-21T03:30:00Z'), done)).toBeNull();     // 04:30
    expect(await maybeSweepPassages(at('2026-12-21T04:10:00Z'), async () => ({ status: 'failed' }))).toEqual({ status: 'failed' }); // 05:10
    expect(await maybeSweepPassages(at('2026-12-21T04:30:00Z'), done)).not.toBeNull(); // 05:30, after the failure
    expect(await maybeSweepPassages(at('2026-12-21T04:50:00Z'), done)).toBeNull();     // already done tonight
    expect(await maybeSweepPassages(at('2026-12-22T04:10:00Z'), done)).not.toBeNull(); // the next night
  });
});
