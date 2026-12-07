import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOCAL_SCHEMA, SOURCE, WORK_FRAGMENT, deriveLocalSchema, parseFragment } from '../../scripts/local-schema';
import { prisma } from '../helpers';
import { isLocalRun } from '../localRun';

/**
 * Work in three levels lives only in the local fragment (spec §1, §10 «Schema»): the server's schema never names a
 * model of it, Postgres has none of its tables, and the derived local schema has all of it.
 */
const source = readFileSync(SOURCE, 'utf8');
const fragment = readFileSync(WORK_FRAGMENT, 'utf8');
const names = (text: string) => [...text.matchAll(/^(?:model|enum) (\w+) \{/gm)].map((m) => m[1]);
const body = (schema: string, model: string): string => {
  const lines = schema.split('\n');
  const start = lines.findIndex((line) => line === `model ${model} {`);
  return lines.slice(start + 1, start + 1 + lines.slice(start + 1).findIndex((line) => line.startsWith('}'))).join('\n');
};

describe('the online schema stays clean', () => {
  it('names no Work model, no work_ table and none of the fragment\'s directives\' fields', () => {
    expect(names(source).filter((name) => /^Work/.test(name))).toEqual([]);
    expect(source).not.toMatch(/@@map\("work_/);
    expect(source).not.toMatch(/\bwork(?:Event|Practices|Registers|Member|AssigneeMember)(?:Id)?\b/);
    expect(source).not.toMatch(/work_(?:event|assignee_member)_id/);
    expect(source).not.toMatch(/\/\/\/ (?:back-relation|local-field)/);
  });

  it('is not what the fragment names: every fragment model is new', () => {
    const fragmentModels = names(fragment);
    expect(fragmentModels.length).toBeGreaterThan(0);
    for (const name of fragmentModels) expect(names(source)).not.toContain(name);
  });

  it.skipIf(isLocalRun())('leaves Postgres without a work_ table and without the local columns of tasks (server job)', async () => {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name::text FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'work\\_%'`;
    expect(tables).toEqual([]);
    // No column of any table online is named after Work: neither the task's event nor the member it is assigned to.
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name::text FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE 'work\\_%'`;
    expect(columns).toEqual([]);
  });

  it.skipIf(!isLocalRun())('has them all in the local file (the desktop app)', async () => {
    const rows = await prisma.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'work\\_%' ESCAPE '\\'`);
    expect(rows.map((row) => row.name).sort()).toEqual([...fragment.matchAll(/@@map\("(work_\w+)"\)/g)].map((m) => m[1]).sort());
    const columns = await prisma.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM pragma_table_info('tasks') WHERE name LIKE 'work\\_%' ESCAPE '\\' ORDER BY name`);
    expect(columns.map((column) => column.name)).toEqual(['work_assignee_member_id', 'work_event_id']);
  });
});

describe('the derived local schema holds the fragment', () => {
  const derived = deriveLocalSchema(source, fragment);

  it('is the committed prisma/local/schema.prisma', () => {
    expect(readFileSync(LOCAL_SCHEMA, 'utf8')).toBe(derived);
  });

  it('has every model and enum of the fragment, once', () => {
    const local = names(derived);
    for (const name of names(fragment)) expect(local.filter((n) => n === name)).toEqual([name]);
  });

  it('has the field of every directive in its model', () => {
    const { directives } = parseFragment(fragment);
    // This list grows on purpose: each directive gives a server model something that exists only locally.
    expect(directives.map((d) => `${d.model}.${d.field}`)).toEqual([
      'User.workRegisters', 'Dossier.workPractices', 'Task.workEventId', 'Task.workEvent',
      'User.workMember', 'Task.workAssigneeMemberId', 'Task.workAssigneeMember', 'Task.isEventTask',
    ]);
    for (const { model, field, rest } of directives) {
      expect(body(derived, model)).toMatch(new RegExp(`^\\s+${field} ${rest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    }
  });

  it('has the fragment\'s models only after the server\'s, so the server\'s part is unchanged', () => {
    const plain = deriveLocalSchema(source);
    const at = derived.indexOf('// ---- prisma/local/work.prisma');
    expect(at).toBeGreaterThan(0);
    expect(names(derived.slice(0, at))).toEqual(names(plain));
  });
});
