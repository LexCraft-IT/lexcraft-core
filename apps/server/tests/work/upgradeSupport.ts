import { expect } from 'vitest';
import { runUpgrades, upgradeReport, type UpgradeName } from '../../src/work/upgrade';
import { lawyer, prisma } from './support';

/**
 * What the tests of the one-time steps start from (spec 2026-12-03-work-soggetti-members-design §4): a firm as the
 * release before left it, with every name written as text. The rows are written straight into the tables, not through
 * the routes, which stop taking these names in the pull requests that switch the steps on. Invented names only.
 */

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * A profile with its main register and the catalogue's rules, as a first request left it before any step: its lawyer
 * does not pass the gate, the test runs the steps itself.
 */
export async function ground(username = 'avvocato') {
  const api = await lawyer(username, { gate: false });
  expect((await api.get('/status')).status).toBe(200);
  const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
  return { api, userId: api.user.id, registerId: register.id };
}

export type Ground = Awaited<ReturnType<typeof ground>>;

/** A practice with its dossier, as the columns take it. */
export async function practiceRow(at: Ground, code: string, data: Record<string, unknown> = {}) {
  const dossier = await prisma.dossier.create({ data: { name: `Pratica ${code}`, userId: at.userId } });
  return prisma.workPractice.create({ data: { registerId: at.registerId, dossierId: dossier.id, code, ...data } });
}

export function proceedingRow(at: Ground, practiceId: string, code: string, data: Record<string, unknown> = {}) {
  return prisma.workProceeding.create({ data: { registerId: at.registerId, practiceId, code, ...data } });
}

export function eventRow(at: Ground, proceedingId: string, code: string, data: Record<string, unknown> = {}) {
  return prisma.workEvent.create({ data: { registerId: at.registerId, proceedingId, code, type: 'hearing', title: 'Udienza', date: '2027-01-12', ...data } });
}

export function diaryRow(at: Ground, practiceId: string, data: Record<string, unknown> = {}) {
  return prisma.workDiaryEntry.create({ data: { registerId: at.registerId, practiceId, date: '2026-12-01', text: 'Nota', ...data } });
}

export function ruleRow(code: string, data: Record<string, unknown> = {}) {
  return prisma.workRule.create({ data: { code, description: 'Regola dello studio', direction: 'forward', quantity: 10, unit: 'days', origin: 'firm', ...data } });
}

export function person(value: string, position = 0, data: Record<string, unknown> = {}) {
  return prisma.workListItem.create({ data: { list: 'persons', value, position, ...data } });
}

/** Runs the enabled steps in one transaction, as their caller will; answers the names that ran and what each reports. */
export async function upgrade(at: Ground, enabled: readonly UpgradeName[]) {
  const runs = await prisma.$transaction((tx: Tx) => runUpgrades(tx as never, { userId: at.userId, registerId: at.registerId }, enabled));
  return { ran: runs.map((run) => run.name), reports: runs.map((run) => upgradeReport(run.name, run.counts)) };
}

/** The change-log rows the steps wrote, as `entity code field before after`, sorted. */
export async function imported(where: Record<string, unknown> = {}) {
  const rows = await prisma.workChange.findMany({ where: { source: 'import', ...where } });
  return rows.map((row) => `${row.entity} ${row.code} ${row.field} ${row.before ?? '∅'} ${row.after ?? '∅'}`).sort();
}

/** No canary in what the mirror could carry of the log: the entity, the code, the field, the source. */
export async function expectNoNameInLogKeys(names: readonly string[]) {
  const rows = await prisma.workChange.findMany({ select: { entity: true, code: true, field: true, source: true } });
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const text = `${row.entity}|${row.code}|${row.field}|${row.source}`.toLowerCase();
    for (const name of names) expect({ row: text, has: text.includes(name.toLowerCase()) }).toEqual({ row: text, has: false });
    // Nor an id: a row without a code logs an empty one.
    expect(row.code).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  }
}

/** The rows of every table a step writes, counted: what a test compares before and after. */
export async function census() {
  const [organisations, members, subjects, aliases, parties, upgrades, changes, livePersons] = await Promise.all([
    prisma.workOrganisation.count(), prisma.workMember.count(), prisma.workSubject.count(), prisma.workSubjectAlias.count(), prisma.workParty.count(),
    prisma.workUpgrade.count(), prisma.workChange.count({ where: { source: 'import' } }), prisma.workListItem.count({ where: { list: 'persons', deletedAt: null } }),
  ]);
  return { organisations, members, subjects, aliases, parties, upgrades, changes, livePersons };
}
