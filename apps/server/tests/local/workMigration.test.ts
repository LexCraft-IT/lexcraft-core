import { describe, it, expect, afterEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { configure } from '../../src/local/database';
import { migrateLocal, shippedMigrations } from '../../src/local/migrate';
import { SQL_DIR, localPaths, type LocalDatabase } from './client';

/**
 * The first local migration (spec §3): the `work_*` tables and `tasks.work_event_id`. SQLite changes `tasks` by
 * rebuilding it, so a file as the first release of the desktop app made it (`m1-init.sql`, the local schema as it
 * was before Work in three levels, kept as it was) must come out with every task row, its links and its CHECKs.
 */
const M1_INIT = path.join(__dirname, 'm1-init.sql');
const MIGRATION = shippedMigrations(SQL_DIR).find((name) => name.endsWith('_work_three_levels')) ?? 'no work_three_levels migration';
const NEXT_MIGRATION = shippedMigrations(SQL_DIR).find((name) => name.endsWith('_impegno_event_task')) ?? 'no impegno_event_task migration';
const THIRD_MIGRATION = shippedMigrations(SQL_DIR).find((name) => name.endsWith('_impegno_responsible')) ?? 'no impegno_responsible migration';
const NOW = '2026-12-02T09:00:00.000+00:00';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

/** A copy of prisma/local whose `init.sql` is the first release's and whose migrations folder the test fills. */
function m1SqlDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lexcraft-sql-'));
  cpSync(SQL_DIR, dir, { recursive: true });
  rmSync(path.join(dir, 'migrations'), { recursive: true, force: true });
  mkdirSync(path.join(dir, 'migrations'));
  writeFileSync(path.join(dir, 'init.sql'), readFileSync(M1_INIT, 'utf8'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function open(local: LocalDatabase): Database.Database {
  const db = new Database(local.file);
  configure(db, local.keyHex);
  return db;
}

function insert(db: Database.Database, table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
}

/** A user, a dossier with an entry, and four tasks: a parent, two subtasks (a self-reference), one on the entry. */
function seed(local: LocalDatabase): void {
  const db = open(local);
  insert(db, 'users', { id: 'u-1', email: 'a@example.invalid', username: 'a', password: 'x', updated_at: NOW });
  insert(db, 'dossiers', { id: 'd-1', name: 'Pratica', user_id: 'u-1', updated_at: NOW });
  insert(db, 'dossier_items', { id: 'i-1', dossier_id: 'd-1', item_type: 'norm', title: 'art. 1' });
  insert(db, 'tasks', { id: 't-1', user_id: 'u-1', dossier_id: 'd-1', title: 'Redigere la memoria', priority: 2, due_date: '2026-12-20T00:00:00.000+00:00', labels: '["urgente"]', updated_at: NOW });
  insert(db, 'tasks', { id: 't-2', user_id: 'u-1', dossier_id: 'd-1', parent_id: 't-1', title: 'Bozza', position: 1, updated_at: NOW });
  insert(db, 'tasks', { id: 't-3', user_id: 'u-1', dossier_id: 'd-1', parent_id: 't-1', title: 'Revisione', position: 2, updated_at: NOW });
  insert(db, 'tasks', { id: 't-4', user_id: 'u-1', dossier_id: 'd-1', dossier_item_id: 'i-1', title: 'Leggere l\'articolo', updated_at: NOW });
  db.close();
}

const columns = (db: Database.Database, table: string) => db.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table}') ORDER BY cid`).all();
const tableNames = (db: Database.Database) => (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_lexcraft\\_%' ESCAPE '\\' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);

describe('the first local migration, on a file the first release made', () => {
  it('ships exactly this one, and it creates only work_ tables, their indexes and tasks.work_event_id', () => {
    expect(shippedMigrations(SQL_DIR)).toEqual([expect.stringMatching(/^\d{14}_work_three_levels$/), expect.stringMatching(/^\d{14}_impegno_event_task$/), expect.stringMatching(/^\d{14}_impegno_responsible$/)]);
    expect(shippedMigrations(SQL_DIR)).toEqual([MIGRATION, NEXT_MIGRATION, THIRD_MIGRATION]);
    const sql = readFileSync(path.join(SQL_DIR, 'migrations', MIGRATION, 'migration.sql'), 'utf8');
    const created = [...sql.matchAll(/^CREATE TABLE "(\w+)"/gm)].map((m) => m[1]);
    expect(created.filter((t) => !t.startsWith('work_'))).toEqual(['new_tasks']);
    expect(created.filter((t) => t.startsWith('work_'))).toHaveLength(11);
    expect(sql).not.toMatch(/^DROP TABLE "(?!tasks")/m);
    expect(sql).not.toMatch(/^ALTER TABLE "(?!new_tasks")/m);
    for (const index of sql.matchAll(/^CREATE (?:UNIQUE )?INDEX "(\w+)" ON "(\w+)"/gm)) expect(index[2]).toMatch(/^(?:work_|tasks$)/);
  });

  it('keeps every task row, its subtasks, its entry link and its CHECKs, and adds the column, empty', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    expect(migrateLocal(local).created).toBe(true);
    seed(local);
    const before = open(local);
    const tasksBefore = before.prepare('SELECT * FROM tasks ORDER BY id').all() as Record<string, unknown>[];
    expect(before.prepare(`SELECT count(*) AS n FROM pragma_table_info('tasks') WHERE name = 'work_event_id'`).get()).toEqual({ n: 0 });
    expect(tableNames(before).filter((t) => t.startsWith('work_'))).toEqual([]);
    before.close();

    cpSync(path.join(SQL_DIR, 'migrations', MIGRATION), path.join(sqlDir, 'migrations', MIGRATION), { recursive: true });
    const result = migrateLocal(local);
    expect(result.applied).toEqual([MIGRATION]);
    expect(result.backup).not.toBeNull();

    const db = open(local);
    const after = db.prepare('SELECT * FROM tasks ORDER BY id').all() as Record<string, unknown>[];
    expect(after).toHaveLength(4);
    expect(after.map(({ work_event_id, ...task }) => ({ ...task, work_event_id }))).toEqual(tasksBefore.map((task) => ({ ...task, work_event_id: null })));
    expect(db.prepare(`SELECT id, parent_id, dossier_item_id FROM tasks WHERE id IN ('t-2', 't-3', 't-4') ORDER BY id`).all())
      .toEqual([{ id: 't-2', parent_id: 't-1', dossier_item_id: null }, { id: 't-3', parent_id: 't-1', dossier_item_id: null }, { id: 't-4', parent_id: null, dossier_item_id: 'i-1' }]);
    expect(db.prepare('SELECT count(*) AS n FROM dossier_items').get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // The rebuilt table is still guarded: its CHECKs and its cascades.
    expect(() => insert(db, 'tasks', { id: 't-5', user_id: 'u-1', title: 'x', priority: 5, updated_at: NOW })).toThrow(/CHECK constraint failed: tasks_priority_check/);
    expect(() => insert(db, 'tasks', { id: 't-5', user_id: 'u-1', title: 'x', parent_id: 't-5', updated_at: NOW })).toThrow(/CHECK constraint failed: tasks_parent_not_self_check/);
    db.prepare(`DELETE FROM tasks WHERE id = 't-1'`).run();
    expect(db.prepare('SELECT id FROM tasks ORDER BY id').all()).toEqual([{ id: 't-4' }]);
    db.close();
  });

  it('gives the schema a new file gets from init.sql: same tables, columns, indexes and foreign keys', () => {
    const sqlDir = m1SqlDir();
    const migrated = localPaths(sqlDir);
    cleanups.push(() => migrated.remove());
    migrateLocal(migrated);
    cpSync(path.join(SQL_DIR, 'migrations', MIGRATION), path.join(sqlDir, 'migrations', MIGRATION), { recursive: true });
    cpSync(path.join(SQL_DIR, 'migrations', NEXT_MIGRATION), path.join(sqlDir, 'migrations', NEXT_MIGRATION), { recursive: true });
    cpSync(path.join(SQL_DIR, 'migrations', THIRD_MIGRATION), path.join(sqlDir, 'migrations', THIRD_MIGRATION), { recursive: true });
    expect(migrateLocal(migrated).applied).toEqual([MIGRATION, NEXT_MIGRATION, THIRD_MIGRATION]);
    const fresh = localPaths();
    cleanups.push(() => fresh.remove());
    migrateLocal(fresh);

    const a = open(migrated);
    const b = open(fresh);
    expect(tableNames(a)).toEqual(tableNames(b));
    expect(tableNames(a).filter((t) => t.startsWith('work_'))).toHaveLength(11);
    for (const table of tableNames(b)) {
      expect({ table, columns: columns(a, table) }).toEqual({ table, columns: columns(b, table) });
      const keys = (db: Database.Database) => db.prepare(`SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list('${table}') ORDER BY "from", "table"`).all();
      expect({ table, keys: keys(a) }).toEqual({ table, keys: keys(b) });
    }
    const indexes = (db: Database.Database) => db.prepare(`SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    expect(indexes(a)).toEqual(indexes(b));
    // Every table keeps the same CHECK names.
    const checkNames = (db: Database.Database) => (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table'`).all() as { sql: string | null }[])
      .flatMap((row) => [...(row.sql ?? '').matchAll(/CONSTRAINT "(\w+_(?:check|one_kind))" CHECK/g)].map((m) => m[1])).sort();
    expect(checkNames(a)).toEqual(checkNames(b));
    expect(readdirSync(path.join(SQL_DIR, 'migrations'))).toEqual([MIGRATION, NEXT_MIGRATION, THIRD_MIGRATION]);
    a.close();
    b.close();
  });
});

describe('the links the migration gives the file', () => {
  /** A migrated file with a user, a dossier and a task. */
  function fresh(): { db: Database.Database } {
    const local = localPaths();
    cleanups.push(() => local.remove());
    migrateLocal(local);
    seed(local);
    const db = open(local);
    cleanups.push(() => db.close());
    return { db };
  }
  function chain(db: Database.Database): void {
    insert(db, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Studio', kind: 'main', updated_at: NOW });
    insert(db, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', updated_at: NOW });
    insert(db, 'work_proceedings', { id: 'c-1', register_id: 'r-1', practice_id: 'p-1', code: 'P-001-A', updated_at: NOW });
    insert(db, 'work_events', { id: 'e-1', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0001', type: 'hearing', title: 'Udienza', date: '2026-12-10', updated_at: NOW });
    insert(db, 'work_events', { id: 'e-2', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0002', type: 'deadline', title: 'Memoria', origin_event_id: 'e-1', rule_code: 'R', updated_at: NOW });
  }

  it('a task\'s event goes away: the task stays and loses the link', () => {
    const { db } = fresh();
    chain(db);
    db.prepare(`UPDATE tasks SET work_event_id = 'e-2' WHERE id = 't-4'`).run();
    db.prepare(`DELETE FROM work_events WHERE id = 'e-2'`).run();
    expect(db.prepare(`SELECT work_event_id FROM tasks WHERE id = 't-4'`).get()).toEqual({ work_event_id: null });
  });

  it('an event with computed events cannot be deleted on its own', () => {
    const { db } = fresh();
    chain(db);
    expect(() => db.prepare(`DELETE FROM work_events WHERE id = 'e-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('a dossier with a practice cannot be deleted: the firm\'s practice never goes with it silently', () => {
    const { db } = fresh();
    chain(db);
    expect(() => db.prepare(`DELETE FROM dossiers WHERE id = 'd-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`DELETE FROM work_practices WHERE id = 'p-1'`).run();
    db.prepare(`DELETE FROM dossiers WHERE id = 'd-1'`).run();
  });

  it('deleting the account still goes through, with every practice, event and register', () => {
    const { db } = fresh();
    chain(db);
    insert(db, 'work_registers', { id: 'r-2', user_id: 'u-1', name: 'Ramo', kind: 'branch', parent_id: 'r-1', updated_at: NOW });
    db.prepare(`DELETE FROM users WHERE id = 'u-1'`).run();
    for (const table of ['work_registers', 'work_practices', 'work_proceedings', 'work_events', 'dossiers', 'tasks']) {
      expect({ table, rows: db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() }).toEqual({ table, rows: { n: 0 } });
    }
  });

  it('deleting a practice takes its proceedings and events, computed ones included', () => {
    const { db } = fresh();
    chain(db);
    db.prepare(`DELETE FROM work_practices WHERE id = 'p-1'`).run();
    expect(db.prepare('SELECT count(*) AS n FROM work_events').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM work_proceedings').get()).toEqual({ n: 0 });
  });

  it('a code is unique in its register, trashed or not, and a dossier has one practice per register', () => {
    const { db } = fresh();
    chain(db);
    expect(() => insert(db, 'work_events', { id: 'e-3', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0001', type: 'check', title: 'x', date: '2026-12-11', updated_at: NOW })).toThrow(/UNIQUE constraint failed/);
    db.prepare(`UPDATE work_events SET deleted_at = ? WHERE id = 'e-1'`).run(NOW);
    expect(() => insert(db, 'work_events', { id: 'e-3', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0001', type: 'check', title: 'x', date: '2026-12-11', updated_at: NOW })).toThrow(/UNIQUE constraint failed/);
    expect(() => insert(db, 'work_practices', { id: 'p-2', register_id: 'r-1', dossier_id: 'd-1', code: 'P-002', updated_at: NOW })).toThrow(/UNIQUE constraint failed/);
  });
});
