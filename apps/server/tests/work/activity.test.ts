import { describe, expect, it } from 'vitest';
import { lawyer, onLocalFile, prisma } from './support';

/**
 * The typed events of src/work/activity.ts (the granularity rule of 7 December 2026): a strict schema per type, so a
 * field that is not counts, codes or closed values is refused rather than stored, and recording never throws.
 */
describe.skipIf(!onLocalFile)('activity events', () => {
  const data = { trigger: 'run', names: 'codes', practices: 2, files: 10, written: 3, unchanged: 7, heldBack: 0, sourcesRestored: 0, stale: 0, setAside: 0, broughtBack: 0, errors: 0, errorCodes: [], failed: false, ms: 12 } as const;

  it('stores an event of its type with the schema version', async () => {
    const { recordActivity } = await import('../../src/work/activity');
    const { workDb } = await import('../../src/work/db');
    const api = await lawyer();
    await api.get('/practices'); // the first Work request makes the main register
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    expect(await recordActivity(workDb, register.id, 'folder_written', data)).toBe(true);
    const row = await prisma.workActivity.findFirstOrThrow({ where: { registerId: register.id } });
    expect(row).toMatchObject({ type: 'folder_written', schemaVersion: 2, data });
  });

  it('refuses a field outside the schema and an error code that is a message, and does not throw', async () => {
    const { recordActivity } = await import('../../src/work/activity');
    const { workDb } = await import('../../src/work/db');
    const api = await lawyer();
    await api.get('/practices'); // the first Work request makes the main register
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    expect(await recordActivity(workDb, register.id, 'folder_written', { ...data, path: '/Pratiche/Rossi' } as never)).toBe(false);
    expect(await recordActivity(workDb, register.id, 'folder_written', { ...data, errorCodes: ['EACCES: permission denied, open /Pratiche/Rossi'] })).toBe(false);
    expect(await recordActivity(workDb, 'no-such-register', 'folder_written', data)).toBe(false);
    expect(await prisma.workActivity.count({ where: { registerId: register.id } })).toBe(0);
  });
});
