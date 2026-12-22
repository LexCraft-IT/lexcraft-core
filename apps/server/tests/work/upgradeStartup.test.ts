import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENABLED_UPGRADES } from '../../src/work/upgrade';
import { app, authHeader, onLocalFile, prisma, request } from './support';
import { census, eventRow, ground, person, practiceRow, proceedingRow, type Ground } from './upgradeSupport';

/**
 * When the one-time steps of Work run (spec 2026-12-03-work-soggetti-members-design §4; `src/work/upgrade/startup.ts`):
 * behind a gate, once per launch, in a transaction of their own, reported after it has committed. Most tests name the
 * steps by hand, both of them, whatever is switched on (tests/work/upgrades.test.ts); those «by default» take the build's.
 *
 * `startup.ts` opens the database of Work, which loads only in the desktop app (`src/work/db.ts`): the whole file runs
 * on the local file, and the module is imported only there.
 */
const STEPS = ['members_from_names', 'subjects_from_names'] as const;
type Startup = typeof import('../../src/work/upgrade/startup');
const { UPGRADE_TX, WORK_UPGRADE_FAILED, setWorkUpgradeFailed, upgradeGate, upgradeWork } = (onLocalFile ? await import('../../src/work/upgrade/startup') : {}) as Startup;
const { TX_OPTIONS } = (onLocalFile ? await import('../../src/work/service/common') : {}) as typeof import('../../src/work/service/common');

afterEach(() => {
  if (onLocalFile) setWorkUpgradeFailed(false);
  vi.restoreAllMocks();
});

async function firm(): Promise<Ground> {
  const at = await ground();
  await person('Elena Marchetti', 0);
  const practice = await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' });
  const proceeding = await proceedingRow(at, practice.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri' });
  await eventRow(at, proceeding.id, 'E-0001', { responsible: 'Paolo Conti' });
  return at;
}

describe.skipIf(!onLocalFile)('the steps\' own transaction', () => {
  it('has a limit far above a request\'s: half an hour against 30 seconds', () => {
    expect(TX_OPTIONS.timeout).toBe(30_000);
    expect(UPGRADE_TX.timeout).toBe(30 * 60_000);
    expect(UPGRADE_TX.timeout).toBeGreaterThanOrEqual(TX_OPTIONS.timeout * 60);
  });

});

describe.skipIf(!onLocalFile)('with no step to run', () => {
  it('a build with none switched on has its gate open from the start, and reads nothing', async () => {
    const read = vi.spyOn(prisma.workUpgrade, 'findMany');
    const transaction = vi.spyOn(prisma, '$transaction');
    const gate = upgradeGate('whoever', []);
    expect(await gate.passed).toBe(true);
    await gate.pass();
    expect(await upgradeWork('whoever', [])).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('a file that has run them all costs one small read at a launch, and no transaction', async () => {
    const at = await firm();
    await upgradeWork(at.userId, undefined, () => undefined);
    const read = vi.spyOn(prisma.workUpgrade, 'findMany');
    const transaction = vi.spyOn(prisma, '$transaction');
    const gate = upgradeGate(at.userId, undefined, () => undefined);
    await gate.pass();
    expect(await gate.passed).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe.skipIf(!onLocalFile)('by default: the steps that are switched on', () => {
  it('the gate runs every step, the members first', async () => {
    expect([...ENABLED_UPGRADES]).toEqual(['members_from_names', 'subjects_from_names', 'event_tasks_from_events', 'draft_fees_without_expenses']);
    const at = await firm();
    const said: string[] = [];
    const gate = upgradeGate(at.userId, undefined, (line) => void said.push(line));
    await gate.pass();
    expect(await gate.passed).toBe(true);
    expect(said.map((line) => line.split(':')[0])).toEqual(['work upgrade members_from_names', 'work upgrade subjects_from_names', 'work upgrade event_tasks_from_events', 'work upgrade draft_fees_without_expenses']);
    expect((await prisma.workUpgrade.findMany({ select: { name: true }, orderBy: { name: 'asc' } })).map((row) => row.name)).toEqual(['draft_fees_without_expenses', 'event_tasks_from_events', 'members_from_names', 'subjects_from_names']);
    expect(await census()).toMatchObject({ organisations: 1, members: 3, subjects: 3, parties: 3, upgrades: 4, livePersons: 0 });
    // The firm's one event has its own task.
    expect(await prisma.task.count({ where: { isEventTask: true } })).toBe(1);
  });
});

describe.skipIf(!onLocalFile)('upgradeWork, with the steps named', () => {
  it('runs them once in one transaction of their own, and reports each after it has committed', async () => {
    const at = await firm();
    const order: string[] = [];
    const real = prisma.$transaction.bind(prisma);
    const transaction = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
      const result = await (real as (...a: unknown[]) => Promise<unknown>)(...args);
      order.push('commit');
      return result;
    }) as never);
    const runs = await upgradeWork(at.userId, STEPS, (line) => void order.push(line.split(':')[0]));
    expect(runs.map((run) => run.name)).toEqual(['members_from_names', 'subjects_from_names']);
    expect(order).toEqual(['commit', 'work upgrade members_from_names', 'work upgrade subjects_from_names']);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction.mock.calls[0][1]).toEqual(UPGRADE_TX);
    expect(await census()).toMatchObject({ organisations: 1, members: 3, subjects: 3, parties: 3, upgrades: 2, livePersons: 0 });
  });

  it('finds nothing left to run with one small read, and opens no transaction for it', async () => {
    const at = await firm();
    await upgradeWork(at.userId, STEPS, () => undefined);
    const after = await census();
    const transaction = vi.spyOn(prisma, '$transaction');
    const said: string[] = [];
    expect(await upgradeWork(at.userId, STEPS, (line) => void said.push(line))).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
    expect(said).toEqual([]);
    expect(await census()).toEqual(after);
  });

  it('makes the main register and seeds the catalogue itself: it needs no request before it', async () => {
    const { createTestUser } = await import('./support');
    const user = await createTestUser('avvocato');
    expect(await prisma.workRegister.count()).toBe(0);
    const runs = await upgradeWork(user.id, ['members_from_names'], () => undefined);
    expect(runs.map((run) => run.name)).toEqual(['members_from_names']);
    expect(await prisma.workRegister.count({ where: { userId: user.id, kind: 'main' } })).toBe(1);
    expect(await prisma.workRule.count()).toBeGreaterThan(0);
    expect(await census()).toMatchObject({ organisations: 1, members: 1, upgrades: 1 });
  });

  it('is not undone by a request that fails afterwards', async () => {
    const at = await firm();
    await upgradeWork(at.userId, STEPS, () => undefined);
    const after = await census();
    expect((await at.api.get('/practices/P-999')).status).toBe(404);
    expect((await at.api.patch('/practices/P-001', { version: 99, status: 'closed' })).status).toBe(409);
    expect(await census()).toEqual(after);
  });
});

describe.skipIf(!onLocalFile)('the gate of a launch', () => {
  it('starts the steps at its first pass, once however many requests arrive together, and lets them all through after', async () => {
    const at = await firm();
    const transaction = vi.spyOn(prisma, '$transaction');
    const said: string[] = [];
    const gate = upgradeGate(at.userId, STEPS, (line) => void said.push(line));
    let passed: boolean | null = null;
    void gate.passed.then((ready) => { passed = ready; });
    // Nothing runs until something passes: making the gate starts nothing.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(passed).toBeNull();
    expect(await census()).toMatchObject({ members: 0, upgrades: 0 });
    await Promise.all([gate.pass(), gate.pass(), gate.pass()]);
    // The file is ready: what waited on the steps may start (the alert job).
    expect(await gate.passed).toBe(true);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(said).toHaveLength(2);
    expect(await census()).toMatchObject({ members: 3, subjects: 3, upgrades: 2 });
    // Later passes cost nothing: the same settled promise.
    await gate.pass();
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('a step that fails leaves the file as it was and the gate open: Work answers 503, the rest of the app answers', async () => {
    const at = await firm();
    const before = await census();
    const said: string[] = [];
    // No such account: the steps cannot even make its register.
    const gate = upgradeGate('no-such-account', STEPS, (line) => void said.push(line));
    await expect(gate.pass()).resolves.toBeUndefined();
    // Passed, and not ready: what waited on the steps does not start (the alert job would read a file Work refuses).
    expect(await gate.passed).toBe(false);
    expect(await census()).toEqual(before);
    // One line, by the kind of the error: a class, a code, a model. Nothing a row holds, and no stack.
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^work upgrade failed: [A-Za-z]+[A-Za-z0-9_., ]*$/);
    expect(said[0]).not.toMatch(/\n|Mario|Rossi|Verdi|Marchetti|Conti|Neri/);

    for (const route of ['/status', '/practices', '/rules', '/classes', '/views/week']) {
      const res = await at.api.get(route);
      expect({ route, status: res.status, body: res.body }).toEqual({ route, status: 503, body: { detail: WORK_UPGRADE_FAILED, error: 'work_upgrade_failed' } });
    }
    expect((await at.api.post('/practices', {})).status).toBe(503);
    expect(await prisma.workPractice.count()).toBe(1);
    // The rest of the app is not Work's to stop.
    expect((await request(app).get('/api/dossiers').set(authHeader(at.api.user))).status).toBe(200);
    // And without a session it is still the session that is asked for first.
    expect((await request(app).get('/api/work/status')).status).toBe(401);

    // The next launch starts clean and tries again.
    setWorkUpgradeFailed(false);
    expect((await at.api.get('/status')).status).toBe(200);
    const again = upgradeGate(at.userId, STEPS, () => undefined);
    await again.pass();
    expect(await census()).toMatchObject({ members: 3, subjects: 3, upgrades: 2 });
    expect((await at.api.get('/status')).status).toBe(200);
  });

  it('never repeats what the error says: a message with a name in it is reported by its kind', async () => {
    const at = await firm();
    vi.spyOn(prisma, '$transaction').mockRejectedValue(Object.assign(new Error('Unique constraint failed: Mario Rossi, carlo.ferri@pec.example.invalid'), { name: 'Mario Rossi', code: 'Verdi S.r.l.' }));
    const said: string[] = [];
    await upgradeGate(at.userId, STEPS, (line) => void said.push(line)).pass();
    // Neither the message, nor a class name or a code that is not one.
    expect(said).toEqual(['work upgrade failed: Error']);
    expect((await at.api.get('/status')).status).toBe(503);
  });
});
