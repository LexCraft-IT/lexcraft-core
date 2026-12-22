import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../../src/work/terms/catalogue';
import { lawyer, onLocalFile, prisma, noLostDates } from './support';

noLostDates();

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

describe.skipIf(!onLocalFile)('the main register and the catalogue (spec §2.1, §3)', () => {
  it('makes the main register at first use, once, whatever the number of requests', async () => {
    const api = await lawyer();
    expect(await prisma.workRegister.count()).toBe(0);
    const [a, b, c] = await Promise.all([api.get('/status'), api.get('/registers'), api.get('/status')]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    const rows = await prisma.workRegister.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: api.user.id, kind: 'main', state: 'active', parentId: null, name: 'Registro principale' });
    expect(a.body).toMatchObject({ register: { kind: 'main' }, branches: [], link: { state: 'none' }, alerts: 0 });
    expect(b.body.registers).toHaveLength(1);
  });

  it('refuses a second main register for the profile, and allows other kinds', async () => {
    const api = await lawyer();
    await api.get('/status');
    const { createRegister } = await import('../../src/work/registers');
    const main = await prisma.workRegister.findFirstOrThrow();
    await expect(prisma.$transaction((tx) => createRegister(tx as unknown as Parameters<typeof createRegister>[0], api.user.id, { kind: 'main', name: 'Altro' }))).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.workRegister.count()).toBe(1);
    await prisma.$transaction((tx) => createRegister(tx as unknown as Parameters<typeof createRegister>[0], api.user.id, { kind: 'branch', name: 'Ramo', parentId: main.id }));
    expect(await prisma.workRegister.count()).toBe(2);
    // One main per user: another user has his own.
    const other = await lawyer('altro-avvocato');
    await other.get('/status');
    expect(await prisma.workRegister.count({ where: { kind: 'main' } })).toBe(2);
    expect((await api.get('/status')).body.branches).toHaveLength(1);
  });

  it('seeds the catalogue once, validated, with each rule\'s settings', async () => {
    const api = await lawyer();
    const rules = (await api.get('/rules')).body.rules as Array<Record<string, unknown>>;
    expect(rules).toHaveLength(CATALOGUE.length);
    const cost = rules.find((rule) => rule.code === 'COST-CONV-70');
    expect(cost).toMatchObject({ direction: 'backward', quantity: 70, unit: 'days', summerSuspension: true, holidayPolicy: 'anticipate', saturdayIsHoliday: true, followsPostponement: false, validated: true, validatedBy: null, validatedByText: 'LexCraft (G-633)', origin: 'lexcraft', version: 1 });
    expect(rules.find((rule) => rule.code === 'PREVENTIVO-7')).toMatchObject({ origin: 'example', validated: true });
    expect(rules.every((rule) => rule.validated === true)).toBe(true);
    await api.get('/rules');
    await api.get('/status');
    expect(await prisma.workRule.count()).toBe(CATALOGUE.length);
  });

  it('never overwrites a rule that is there, changed or in the trash, and seeds only the missing ones', async () => {
    const api = await lawyer();
    const { ensureCatalogue } = await import('../../src/work/catalogueSeed');
    const run = () => prisma.$transaction((tx: Tx) => ensureCatalogue(tx as never));
    await api.get('/rules');
    const mem = (await api.get('/rules/MEM-171TER-1')).body;
    expect((await api.patch('/rules/MEM-171TER-1', { version: mem.version, quantity: 45, description: 'Nostra versione' })).status).toBe(200);
    const bozza = (await api.get('/rules/BOZZA-ATTI-10')).body;
    expect((await api.del(`/rules/BOZZA-ATTI-10?version=${bozza.version}`)).status).toBe(200);
    await prisma.workRule.delete({ where: { code: 'MORA-1454-15' } });
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    const kept = await prisma.workRule.findUniqueOrThrow({ where: { code: 'MEM-171TER-1' } });
    expect(kept).toMatchObject({ quantity: 45, description: 'Nostra versione', validatedAt: null, version: 2 });
    expect((await prisma.workRule.findUniqueOrThrow({ where: { code: 'BOZZA-ATTI-10' } })).deletedAt).not.toBeNull();
    expect(await prisma.workRule.count()).toBe(CATALOGUE.length);
  });
});
