import { describe, it, expect, vi, afterEach } from 'vitest';
import { isLocalRun } from '../localRun';

/** `src/work/db.ts`: the local client of `lib/prisma.ts`, and a refusal to load anywhere else. */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('src/work/db.ts', () => {
  it('refuses to load outside the desktop app\'s local mode', async () => {
    vi.stubEnv('LEXCRAFT_MODE', '');
    vi.resetModules();
    await expect(import('../../src/work/db')).rejects.toThrow(/\[work\] .*LEXCRAFT_MODE=local/);
  });

  it.skipIf(!isLocalRun())('exports the instance lib/prisma.ts builds, on the local file', async () => {
    vi.stubEnv('LEXCRAFT_MODE', 'local');
    vi.resetModules();
    const { workDb } = await import('../../src/work/db');
    const { prisma } = await import('../../src/lib/prisma');
    expect(workDb).toBe(prisma);
    expect(await workDb.workEvent.count()).toBe(0);
    expect(await workDb.workRule.count()).toBe(0);
  });
});
