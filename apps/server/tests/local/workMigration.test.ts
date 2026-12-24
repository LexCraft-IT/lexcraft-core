import { describe, it, expect, afterEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { configure } from '../../src/local/database';
import { migrateLocal, shippedMigrations } from '../../src/local/migrate';
import { WORK_FRAGMENT } from '../../scripts/local-schema';
import { SQL_DIR, localPaths, type LocalDatabase } from './client';

/**
 * The local migrations of Work, on a file an earlier release made.
 *
 * - The first (Work spec §3): the `work_*` tables and `tasks.work_event_id`. SQLite changes `tasks` by rebuilding it,
 *   so a file as the first release of the desktop app made it (`m1-init.sql`, the local schema as it was before Work
 *   in three levels, kept as it was) must come out with every task row, its links and its CHECKs.
 * - The second (spec 2026-12-03-work-soggetti-members-design §4): subjects, parties, the organisation, members, groups
 *   and the one-time steps, with the links to a member on six tables it rebuilds.
 * - Every one, in order: a file of the first release taken through all the migrations shipped has the schema a new
 *   file gets from `init.sql`. A migration that rebuilds a table copies only the columns its author's schema knew, so
 *   two of them written side by side on two branches lose each other's columns: this is the test that fails then, and
 *   the one that merges second is made again from develop (`npm run local:migration`).
 */
const M1_INIT = path.join(__dirname, 'm1-init.sql');
const SHIPPED = shippedMigrations(SQL_DIR);
const MIGRATION = SHIPPED.find((name) => name.endsWith('_work_three_levels')) ?? 'no work_three_levels migration';
const MEMBERS = SHIPPED.find((name) => name.endsWith('_work_subjects_members')) ?? 'no work_subjects_members migration';
const NOW = '2026-12-02T09:00:00.000+00:00';
/** The local-only tables, as the fragment names them. */
const WORK_TABLES = [...readFileSync(WORK_FRAGMENT, 'utf8').matchAll(/@@map\("(work_\w+)"\)/g)].map((m) => m[1]).sort();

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

/** Copies these shipped migrations into a test's own SQL folder, as a later release brings them. */
function shipInto(sqlDir: string, names: string[]): void {
  for (const name of names) cpSync(path.join(SQL_DIR, 'migrations', name), path.join(sqlDir, 'migrations', name), { recursive: true });
}

const db_integrity = (db: Database.Database): unknown => db.pragma('integrity_check', { simple: true });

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
  it('is the first one shipped, and it creates only work_ tables, their indexes and tasks.work_event_id', () => {
    expect(MIGRATION).toMatch(/^\d{14}_work_three_levels$/);
    expect(SHIPPED[0]).toBe(MIGRATION);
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

});

describe('every local migration shipped, in order, on a file the first release made', () => {
  it('gives the schema a new file gets from init.sql: same tables, columns, indexes, foreign keys and CHECKs', () => {
    const sqlDir = m1SqlDir();
    const migrated = localPaths(sqlDir);
    cleanups.push(() => migrated.remove());
    migrateLocal(migrated);
    shipInto(sqlDir, SHIPPED);
    expect(migrateLocal(migrated).applied).toEqual(SHIPPED);
    const fresh = localPaths();
    cleanups.push(() => fresh.remove());
    migrateLocal(fresh);

    const a = open(migrated);
    const b = open(fresh);
    expect(tableNames(a)).toEqual(tableNames(b));
    expect(tableNames(a).filter((t) => t.startsWith('work_'))).toEqual(WORK_TABLES);
    for (const table of tableNames(b)) {
      expect({ table, columns: columns(a, table) }).toEqual({ table, columns: columns(b, table) });
      const keys = (db: Database.Database) => db.prepare(`SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list('${table}') ORDER BY "from", "table"`).all();
      expect({ table, keys: keys(a) }).toEqual({ table, keys: keys(b) });
    }
    // The indexes with what they cover, a unique one told from a plain one.
    const indexes = (db: Database.Database) => db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    expect(indexes(a)).toEqual(indexes(b));
    // Every table keeps the same CHECKs, by name and by rule: a rebuilt table carries today's, never an older list.
    const checksOf = (db: Database.Database) => (db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string; sql: string | null }[])
      .flatMap((row) => (row.sql ?? '').split('\n').map((line) => line.trim().replace(/,$/, '')).filter((line) => /^CONSTRAINT "\w+" CHECK/.test(line)).map((line) => `${row.name}: ${line}`));
    expect(checksOf(a)).toEqual(checksOf(b));
    expect(checksOf(b).length).toBeGreaterThan(60);
    expect(db_integrity(a)).toBe('ok');
    expect(a.pragma('foreign_key_check')).toEqual([]);
    // Every folder of prisma/local/migrations is a migration: none is left without its SQL.
    expect(readdirSync(path.join(SQL_DIR, 'migrations')).sort()).toEqual(SHIPPED);
    a.close();
    b.close();
  });

  it('are named by their time, so they apply in the order they were written', () => {
    for (const name of SHIPPED) expect(name).toMatch(/^\d{14}_[a-z0-9_]+$/);
    expect([...SHIPPED].sort()).toEqual(SHIPPED);
    expect(new Set(SHIPPED.map((name) => name.slice(0, 14))).size).toBe(SHIPPED.length);
  });
});

/**
 * The second migration (spec 2026-12-03-work-soggetti-members-design §4), on a file as the release before it left it:
 * the first release's schema plus Work in three levels, with a firm's practices, events, rules, diary and log in it.
 * It rebuilds six tables to give them their link to a member; no row and no value may be lost on the way.
 */
describe('the migration of the billable event (T169), on a file with entries, a practice and the firm in it', () => {
  const BILLABLE = SHIPPED.find((name) => name.endsWith('_work_billable_event')) ?? 'no work_billable_event migration';
  const rows = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];

  it('keeps every row of the three tables it rebuilds, value by value, and gives the new columns their value', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    const before = SHIPPED.filter((name) => name < BILLABLE);
    shipInto(sqlDir, before);
    expect(migrateLocal(local).applied).toEqual(before);
    seed(local);
    const db0 = open(local);
    insert(db0, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(db0, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', status: 'active', hourly_rate_cents: 15000, quote_amount_cents: 250000, version: 3, updated_at: NOW });
    insert(db0, 'work_organisations', { id: 'o-1', name: 'Studio Esempio', version: 2, updated_at: NOW });
    insert(db0, 'work_entries', { id: 'e-1', register_id: 'r-1', practice_id: 'p-1', kind: 'time', date: '2026-12-10', minutes: 150, rate_cents: 15000, description: 'Studio', updated_at: NOW });
    insert(db0, 'work_entries', { id: 'e-2', register_id: 'r-1', practice_id: 'p-1', kind: 'expense', date: '2026-12-11', amount_cents: 54500, description: 'Contributo unificato', billable: 0, updated_at: NOW });
    const kept = { work_practices: rows(db0, 'work_practices'), work_entries: rows(db0, 'work_entries'), work_organisations: rows(db0, 'work_organisations') };
    db0.close();

    shipInto(sqlDir, [BILLABLE]);
    expect(migrateLocal(local).applied).toEqual([BILLABLE]);
    const db = open(local);
    const added: Record<string, Record<string, unknown>> = {
      work_practices: { billing_mode: null },
      work_entries: { expense_kind: null },
      work_organisations: { tax_regime: 'ordinary', general_expenses_bp: 1500, cpa_bp: 400, vat_bp: 2200, withholding_bp: 2000, billing_mode: 'hourly', time_tracking: 1 },
    };
    for (const table of Object.keys(kept) as Array<keyof typeof kept>) {
      expect({ table, rows: rows(db, table) }).toEqual({ table, rows: kept[table].map((row) => ({ ...row, ...added[table] })) });
    }
    // The rebuilt tables take a fixed fee and guard an expense's kind.
    insert(db, 'work_entries', { id: 'e-3', register_id: 'r-1', practice_id: 'p-1', kind: 'fee', date: '2026-12-12', amount_cents: 80000, description: 'Atto', updated_at: NOW });
    expect(() => insert(db, 'work_entries', { id: 'e-4', register_id: 'r-1', practice_id: 'p-1', kind: 'fee', date: '2026-12-12', minutes: 30, amount_cents: 100, description: 'x', updated_at: NOW })).toThrow(/CHECK/);
    expect(() => insert(db, 'work_entries', { id: 'e-5', register_id: 'r-1', practice_id: 'p-1', kind: 'time', expense_kind: 'exempt', date: '2026-12-12', minutes: 30, description: 'x', updated_at: NOW })).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_practices SET billing_mode = 'monthly' WHERE id = 'p-1'`).run()).toThrow(/CHECK/);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db_integrity(db)).toBe('ok');
    db.close();
  });
});

describe('the migration of a document\'s lines (T169), on a file with documents in it', () => {
  const LINES = SHIPPED.find((name) => name.endsWith('_work_document_lines')) ?? 'no work_document_lines migration';
  const rows = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];

  it('keeps every document, value by value; one issued keeps its amount as its total and net, a draft has none', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    const before = SHIPPED.filter((name) => name < LINES);
    shipInto(sqlDir, before);
    expect(migrateLocal(local).applied).toEqual(before);
    seed(local);
    const db0 = open(local);
    insert(db0, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(db0, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', status: 'active', updated_at: NOW });
    insert(db0, 'work_fee_documents', { id: 'f-1', register_id: 'r-1', practice_id: 'p-1', kind: 'proforma', status: 'issued', number: 'P-001/01', seq: 1, amount_cents: 92000, issued_on: '2026-12-10', updated_at: NOW });
    insert(db0, 'work_fee_documents', { id: 'f-2', register_id: 'r-1', practice_id: 'p-1', kind: 'proforma', status: 'draft', number: 'P-001/02', seq: 2, updated_at: NOW });
    const kept = rows(db0, 'work_fee_documents');
    db0.close();

    shipInto(sqlDir, [LINES]);
    expect(migrateLocal(local).applied).toEqual([LINES]);
    const db = open(local);
    const empty = { withholding: 0, stamp: 1, general_expenses_bp: null, cpa_bp: null, vat_bp: null, withholding_bp: null, tax_regime: null, lines_json: null, advance: 0, settled_cents: 0, deductions_json: null };
    expect(rows(db, 'work_fee_documents')).toEqual([
      { ...kept[0], ...empty, total_cents: 92000, net_cents: 92000 },
      { ...kept[1], ...empty, total_cents: null, net_cents: null },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db_integrity(db)).toBe('ok');
    db.close();
  });
});

describe('the migration of the firm\'s workbook (T199), on a file with a firm\'s work in it', () => {
  const FIRM = SHIPPED.find((name) => name.endsWith('_work_firm_workbook')) ?? 'no work_firm_workbook migration';
  const rows = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];

  it('keeps every row of the four tables it rebuilds, value by value, gives the new columns their empty value, and takes the new values', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    const before = SHIPPED.filter((name) => name < FIRM);
    shipInto(sqlDir, before);
    expect(migrateLocal(local).applied).toEqual(before);
    seed(local);
    const db0 = open(local);
    insert(db0, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(db0, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', status: 'waiting', quote_status: 'sent', quote_amount_cents: 120000, notes: '[PROVA] nota', version: 4, updated_at: NOW });
    insert(db0, 'work_proceedings', { id: 'a-1', register_id: 'r-1', practice_id: 'p-1', code: 'P-001-A', updated_at: NOW });
    insert(db0, 'work_events', { id: 'e-1', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0001', type: 'deadline', title: '[PROVA] Deposito', date: '2026-12-10', status: 'filed', channel: 'telematic', receipts_complete: 1, done_date: '2026-12-10', version: 2, updated_at: NOW });
    insert(db0, 'work_subjects', { id: 's-1', kind: 'person', name: '[PROVA] Rossi', search_name: 'prova rossi', updated_at: NOW });
    insert(db0, 'work_parties', { id: 'pa-1', register_id: 'r-1', practice_id: 'p-1', subject_id: 's-1', role: 'client', side: 'ours', position: 0, updated_at: NOW });
    insert(db0, 'work_fee_documents', { id: 'f-1', register_id: 'r-1', practice_id: 'p-1', kind: 'proforma', status: 'issued', number: 'P-001/01', seq: 1, amount_cents: 92000, total_cents: 92000, net_cents: 92000, issued_on: '2026-12-10', updated_at: NOW });
    const tables = ['work_practices', 'work_events', 'work_parties', 'work_fee_documents'] as const;
    const kept = Object.fromEntries(tables.map((table) => [table, rows(db0, table)]));
    db0.close();

    shipInto(sqlDir, [FIRM]);
    expect(migrateLocal(local).applied).toEqual([FIRM]);
    const db = open(local);
    const added: Record<string, Record<string, unknown>> = {
      work_practices: {},
      work_events: { receipts_anomaly: 0 },
      work_parties: {},
      work_fee_documents: { proceeding_id: null, due_on: null, responsible_member_id: null },
    };
    for (const table of tables) expect({ table, rows: rows(db, table) }).toEqual({ table, rows: kept[table].map((row) => ({ ...row, ...added[table] })) });
    // The new values are taken, and the old guards hold.
    db.prepare(`UPDATE work_practices SET quote_status = 'rejected' WHERE id = 'p-1'`).run();
    db.prepare(`UPDATE work_events SET channel = 'unep', receipts_anomaly = 1 WHERE id = 'e-1'`).run();
    db.prepare(`UPDATE work_parties SET role = 'trustee' WHERE id = 'pa-1'`).run();
    db.prepare(`UPDATE work_fee_documents SET status = 'cancelled', proceeding_id = 'a-1', due_on = '2027-01-10' WHERE id = 'f-1'`).run();
    expect(() => db.prepare(`UPDATE work_practices SET quote_status = 'lost' WHERE id = 'p-1'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_events SET channel = 'fax' WHERE id = 'e-1'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_parties SET role = 'witness' WHERE id = 'pa-1'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_fee_documents SET due_on = '10/01/2027' WHERE id = 'f-1'`).run()).toThrow(/CHECK/);
    insert(db, 'work_quotes', { id: 'q-1', register_id: 'r-1', practice_id: 'p-1', number: 'PP-001', seq: 1, status: 'accepted', updated_at: NOW });
    insert(db, 'work_insolvencies', { id: 'i-1', register_id: 'r-1', proceeding_id: 'a-1', claim_status: 'filed', updated_at: NOW });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db_integrity(db)).toBe('ok');
    db.close();
  });
});

describe('the migration of the undated events (T199), on a file with a firm\'s work in it', () => {
  const UNDATED = SHIPPED.find((name) => name.endsWith('_work_undated_events')) ?? 'no work_undated_events migration';
  const rows = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];

  it('rebuilds work_events only, keeps every row value by value and every link, and then takes an event with neither a date nor an origin', () => {
    const sql = readFileSync(path.join(SQL_DIR, 'migrations', UNDATED, 'migration.sql'), 'utf8');
    expect([...sql.matchAll(/^CREATE TABLE "(\w+)"/gm)].map((m) => m[1])).toEqual(['new_work_events']);
    expect([...sql.matchAll(/^DROP TABLE "(\w+)"/gm)].map((m) => m[1])).toEqual(['work_events']);
    expect(sql).not.toMatch(/^\s*(?:DELETE|UPDATE)\b/m);
    expect(sql).toContain('CHECK (NOT ("date" IS NOT NULL AND "origin_event_id" IS NOT NULL))');
    expect(sql).not.toContain('work_events_date_xor_check');

    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    const before = SHIPPED.filter((name) => name < UNDATED);
    shipInto(sqlDir, before);
    expect(migrateLocal(local).applied).toEqual(before);
    seed(local);
    const db0 = open(local);
    insert(db0, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(db0, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', status: 'active', updated_at: NOW });
    insert(db0, 'work_proceedings', { id: 'a-1', register_id: 'r-1', practice_id: 'p-1', code: 'P-001-A', updated_at: NOW });
    insert(db0, 'work_events', { id: 'e-1', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0001', type: 'hearing', title: '[PROVA] Prima udienza', date: '2026-12-10', time: '09:30', mode: 'in_person', notice_days: 3, to_verify: 1, notes: 'Aula 4', status: 'held', hearing_outcome: 'Rinvio', version: 2, updated_at: NOW });
    insert(db0, 'work_events', {
      id: 'e-2', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0002', type: 'deadline', title: '[PROVA] Memoria', origin_event_id: 'e-1', rule_code: 'R-TEST',
      computed_date: '2026-12-30', computed_by: '{"engine":1}', manual_override: '2026-12-29', peremptory: 1, channel: 'telematic', receipts_complete: 1, receipts_anomaly: 1, expected_amount_cents: 9800, updated_at: NOW,
    });
    insert(db0, 'work_events', { id: 'e-3', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0003', type: 'check', title: '[PROVA] Verifica', date: '2026-12-12', recheck_on: '2027-01-12', deleted_at: NOW, updated_at: NOW });
    db0.prepare(`UPDATE tasks SET work_event_id = 'e-2' WHERE id = 't-4'`).run();
    const kept = rows(db0, 'work_events');
    const keptTasks = rows(db0, 'tasks');
    expect(kept).toHaveLength(3);
    // The old rule: an event with neither a date nor an origin is refused.
    expect(() => insert(db0, 'work_events', { id: 'e-9', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0009', type: 'deadline', title: 'x', updated_at: NOW })).toThrow(/CHECK/);
    db0.close();

    shipInto(sqlDir, [UNDATED]);
    const result = migrateLocal(local);
    expect(result.applied).toEqual([UNDATED]);
    expect(result.backup).not.toBeNull();
    const db = open(local);
    expect(rows(db, 'work_events')).toEqual(kept);
    expect(rows(db, 'tasks')).toEqual(keptTasks);
    // The new rule: neither a date nor an origin is an undated event; a date and an origin together are still refused.
    insert(db, 'work_events', { id: 'e-4', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0004', type: 'deadline', title: '[PROVA] Senza data', updated_at: NOW });
    expect(db.prepare(`SELECT "date", "origin_event_id", "rule_code" FROM work_events WHERE id = 'e-4'`).get()).toEqual({ date: null, origin_event_id: null, rule_code: null });
    expect(() => insert(db, 'work_events', { id: 'e-5', register_id: 'r-1', proceeding_id: 'a-1', code: 'E-0005', type: 'deadline', title: 'x', date: '2026-12-20', origin_event_id: 'e-1', rule_code: 'R', updated_at: NOW })).toThrow(/CHECK/);
    // The other guards are as they were.
    expect(() => db.prepare(`UPDATE work_events SET time = '10:00' WHERE id = 'e-4'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_events SET rule_code = 'R' WHERE id = 'e-4'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_events SET manual_override = '2026-12-31' WHERE id = 'e-4'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_events SET origin_event_id = 'e-4', rule_code = 'R', date = NULL WHERE id = 'e-4'`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE work_events SET channel = 'fax' WHERE id = 'e-1'`).run()).toThrow(/CHECK/);
    // The links held: the task keeps its event, a computed event still blocks the delete of its origin, an event goes with its practice.
    expect(() => db.prepare(`DELETE FROM work_events WHERE id = 'e-1'`).run()).toThrow(/FOREIGN KEY/);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db_integrity(db)).toBe('ok');
    db.close();
  });
});

describe('the migration of subjects and members, on a file with a firm\'s work in it', () => {
  const REBUILT = ['tasks', 'work_practices', 'work_events', 'work_rules', 'work_diary_entries', 'work_changes'];
  /** What each rebuilt table gains, with the value an old row gets. */
  const ADDED: Record<string, Record<string, unknown>> = {
    tasks: { work_assignee_member_id: null },
    work_practices: { responsible_member_id: null, collaborator_member_id: null, visibility: 'firm', group_id: null, mirror_id: null },
    work_events: { responsible_member_id: null },
    work_rules: { validated_by_member_id: null },
    work_diary_entries: { author_member_id: null },
    work_changes: { author_member_id: null },
  };
  const rows = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];

  /** A file of the release before: the first release's schema and Work in three levels, nothing later. */
  function releaseBefore(): { local: LocalDatabase; sqlDir: string } {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    expect(migrateLocal(local).created).toBe(true);
    shipInto(sqlDir, [MIGRATION]);
    expect(migrateLocal(local).applied).toEqual([MIGRATION]);
    return { local, sqlDir };
  }

  /** A firm's work as the release before wrote it: every name is a written text. Invented names only. */
  function seedWork(local: LocalDatabase): void {
    seed(local);
    const db = open(local);
    insert(db, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(db, 'work_practices', {
      id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', client: 'Mario Rossi', counterparty: 'Verdi S.r.l.',
      counterparty_lawyer: 'Avv. Carlo Ferri', counterparty_lawyer_pec: 'carlo.ferri@pec.example.invalid', responsible: 'Elena Marchetti',
      collaborator: 'Paolo Conti', status: 'in_decision', outcome: 'In attesa', quote_status: 'sent', quote_amount_cents: 250000,
      notes: 'Sfratto per morosità', insolvency_procedure: 1, version: 4, created_at: '2026-11-30T08:00:00.000+00:00', updated_at: NOW,
    });
    insert(db, 'dossiers', { id: 'd-2', name: 'Seconda pratica', user_id: 'u-1', updated_at: NOW });
    insert(db, 'work_practices', { id: 'p-2', register_id: 'r-1', dossier_id: 'd-2', code: 'P-002', client: 'Bianchi S.p.A.', deleted_at: NOW, updated_at: NOW });
    insert(db, 'work_proceedings', { id: 'c-1', register_id: 'r-1', practice_id: 'p-1', code: 'P-001-A', judge: 'Dott.ssa Anna Neri', docket_number: '1234/2026', court: 'Tribunale di Roma', updated_at: NOW });
    insert(db, 'work_events', {
      id: 'e-1', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0001', type: 'hearing', title: 'Prima udienza', date: '2026-12-10', time: '09:30',
      mode: 'in_person', responsible: 'Paolo Conti', notice_days: 3, to_verify: 1, notes: 'Aula 4', status: 'held', hearing_outcome: 'Rinvio', version: 2, updated_at: NOW,
    });
    insert(db, 'work_events', {
      id: 'e-2', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0002', type: 'deadline', title: 'Memoria', origin_event_id: 'e-1', rule_code: 'R-TEST',
      computed_date: '2026-12-30', computed_by: '{"engine":1}', manual_override: '2026-12-29', peremptory: 1, channel: 'telematic', receipts_complete: 1,
      expected_amount_cents: 9800, updated_at: NOW,
    });
    insert(db, 'work_events', { id: 'e-3', register_id: 'r-1', proceeding_id: 'c-1', code: 'E-0003', type: 'check', title: 'Verifica', date: '2026-12-12', deleted_at: NOW, updated_at: NOW });
    insert(db, 'work_rules', {
      id: 'ru-1', code: 'R-TEST', description: 'Termine di prova', reference: 'art. 0', direction: 'forward', quantity: 20, unit: 'days', summer_suspension: 1,
      holiday_policy: 'anticipate', saturday_is_holiday: 1, follows_postponement: 1, validated_at: NOW, validated_by: 'Elena Marchetti', notes: 'Nota', origin: 'firm', version: 3, updated_at: NOW,
    });
    insert(db, 'work_rules', { id: 'ru-2', code: 'R-CATALOGUE', description: 'Dal catalogo', direction: 'backward', quantity: 10, unit: 'days', validated_at: NOW, validated_by: 'LexCraft (G-633)', origin: 'lexcraft', updated_at: NOW });
    insert(db, 'work_diary_entries', { id: 'di-1', register_id: 'r-1', practice_id: 'p-1', date: '2026-12-01', author: 'Elena Marchetti', text: 'Sentito il cliente', kind: 'note', updated_at: NOW });
    insert(db, 'work_diary_entries', { id: 'di-2', register_id: 'r-1', practice_id: 'p-1', date: '2026-12-02', text: 'Regola R-TEST validata da Elena Marchetti.', kind: 'rule_validation', deleted_at: NOW, updated_at: NOW });
    insert(db, 'work_changes', { id: 'ch-1', register_id: 'r-1', at: NOW, entity: 'practice', code: 'P-001', field: 'client', after: 'Mario Rossi', source: 'app', updated_at: NOW });
    insert(db, 'work_changes', { id: 'ch-2', register_id: 'r-1', at: NOW, author: 'Elena Marchetti', entity: 'event', code: 'E-0001', field: 'status', before: 'to_do', after: 'held', source: 'workbook', updated_at: NOW });
    insert(db, 'work_list_items', { id: 'li-1', list: 'persons', value: 'Elena Marchetti', updated_at: NOW });
    db.prepare(`UPDATE tasks SET work_event_id = 'e-2', assignee_id = 'u-1' WHERE id = 't-4'`).run();
    db.close();
  }

  it('is the second one shipped, creates the eight new tables and rebuilds six, and drops or alters nothing else', () => {
    expect(MEMBERS).toMatch(/^\d{14}_work_subjects_members$/);
    // Right after the first. A migration that sorts between the two was written on a branch that did not have this
    // one: on a file that has run this one already it would come after it, out of order. Make it again from develop
    // (`npm run local:migration`), which gives it today's time, and add it to this list after this one.
    expect(SHIPPED.indexOf(MEMBERS)).toBe(SHIPPED.indexOf(MIGRATION) + 1);
    const sql = readFileSync(path.join(SQL_DIR, 'migrations', MEMBERS, 'migration.sql'), 'utf8');
    const created = [...sql.matchAll(/^CREATE TABLE "(\w+)"/gm)].map((m) => m[1]);
    expect(created.filter((t) => !t.startsWith('new_')).sort()).toEqual(['work_group_members', 'work_groups', 'work_members', 'work_organisations', 'work_parties', 'work_subject_aliases', 'work_subjects', 'work_upgrades']);
    expect(created.filter((t) => t.startsWith('new_')).map((t) => t.slice(4)).sort()).toEqual([...REBUILT].sort());
    expect([...sql.matchAll(/^DROP TABLE "(\w+)"/gm)].map((m) => m[1]).sort()).toEqual([...REBUILT].sort());
    expect([...sql.matchAll(/^ALTER TABLE "(\w+)" RENAME TO "(\w+)"/gm)].map((m) => `${m[1]}>${m[2]}`).sort()).toEqual(REBUILT.map((t) => `new_${t}>${t}`).sort());
    expect(sql.match(/^ALTER TABLE /gm)).toHaveLength(REBUILT.length);
    // Every rebuilt table is copied whole before it is dropped: an INSERT … SELECT from it, and no DELETE or UPDATE.
    for (const table of REBUILT) expect(sql).toMatch(new RegExp(`^INSERT INTO "new_${table}" \\(.+\\) SELECT .+ FROM "${table}";\\r?$`, 'm'));
    expect(sql).not.toMatch(/^\s*(?:DELETE|UPDATE)\b/m);
    // No name, role or side is written by the migration: the steps do that, in code, once (spec §4).
    expect(sql).not.toMatch(/^INSERT INTO "work_/m);
  });

  it('keeps every row of the six tables it rebuilds, value by value, and gives the new columns their empty value', () => {
    const { local, sqlDir } = releaseBefore();
    seedWork(local);
    const before = open(local);
    const kept = Object.fromEntries(REBUILT.map((table) => [table, rows(before, table)]));
    const others = ['work_registers', 'work_proceedings', 'work_list_items', 'users', 'dossiers', 'dossier_items'];
    const untouched = Object.fromEntries(others.map((table) => [table, rows(before, table)]));
    for (const table of REBUILT) for (const column of Object.keys(ADDED[table])) expect(columns(before, table).map((c) => (c as { name: string }).name)).not.toContain(column);
    expect(kept.work_practices).toHaveLength(2);
    expect(kept.work_events).toHaveLength(3);
    expect(kept.tasks).toHaveLength(4);
    before.close();

    shipInto(sqlDir, [MEMBERS]);
    const result = migrateLocal(local);
    expect(result.applied).toEqual([MEMBERS]);
    expect(result.backup).not.toBeNull();

    const db = open(local);
    for (const table of REBUILT) {
      const after = rows(db, table);
      expect({ table, rows: after.length }).toEqual({ table, rows: kept[table].length });
      expect({ table, rows: after }).toEqual({ table, rows: kept[table].map((row) => ({ ...row, ...ADDED[table] })) });
      // Nothing but the columns named above was added, and none was lost.
      expect({ table, columns: Object.keys(after[0]).sort() }).toEqual({ table, columns: [...Object.keys(kept[table][0]), ...Object.keys(ADDED[table])].sort() });
    }
    for (const table of others) expect({ table, rows: rows(db, table) }).toEqual({ table, rows: untouched[table] });
    // The written names are all still there for the steps to read (spec §4): the migration moves none of them.
    expect(db.prepare(`SELECT client, counterparty, counterparty_lawyer, counterparty_lawyer_pec, responsible, collaborator FROM work_practices WHERE id = 'p-1'`).get())
      .toEqual({ client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', counterparty_lawyer: 'Avv. Carlo Ferri', counterparty_lawyer_pec: 'carlo.ferri@pec.example.invalid', responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' });
    expect(db.prepare(`SELECT judge FROM work_proceedings WHERE id = 'c-1'`).get()).toEqual({ judge: 'Dott.ssa Anna Neri' });
    for (const table of ['work_subjects', 'work_subject_aliases', 'work_parties', 'work_organisations', 'work_members', 'work_groups', 'work_group_members', 'work_upgrades']) {
      expect({ table, rows: db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() }).toEqual({ table, rows: { n: 0 } });
    }
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db_integrity(db)).toBe('ok');
    db.close();
  });

  it('leaves the rebuilt tables guarded: their CHECKs, their unique codes and their links', () => {
    const { local, sqlDir } = releaseBefore();
    seedWork(local);
    shipInto(sqlDir, [MEMBERS]);
    migrateLocal(local);
    const db = open(local);
    const event = { register_id: 'r-1', proceeding_id: 'c-1', type: 'hearing', title: 'x', date: '2026-12-11', updated_at: NOW };
    expect(() => insert(db, 'work_events', { ...event, id: 'e-9', code: 'E-0009', status: 'lost' })).toThrow(/CHECK constraint failed: work_events_status_check/);
    expect(() => insert(db, 'work_events', { ...event, id: 'e-9', code: 'E-0009', date: '2026-02-30' })).toThrow(/CHECK constraint failed: work_events_day_format_check/);
    expect(() => insert(db, 'work_events', { ...event, id: 'e-9', code: 'E-0001' })).toThrow(/UNIQUE constraint failed/);
    expect(() => insert(db, 'work_practices', { id: 'p-9', register_id: 'r-1', dossier_id: 'd-1', code: 'P-009', updated_at: NOW })).toThrow(/UNIQUE constraint failed/);
    expect(() => db.prepare(`UPDATE work_practices SET status = 'archived' WHERE id = 'p-1'`).run()).toThrow(/CHECK constraint failed: work_practices_status_check/);
    expect(() => db.prepare(`UPDATE work_practices SET visibility = 'group' WHERE id = 'p-1'`).run()).toThrow(/CHECK constraint failed: work_practices_group_visibility_check/);
    expect(() => db.prepare(`UPDATE work_rules SET unit = 'weeks' WHERE id = 'ru-1'`).run()).toThrow(/CHECK constraint failed: work_rules_unit_check/);
    expect(() => insert(db, 'work_rules', { id: 'ru-9', code: 'R-TEST', description: 'x', direction: 'forward', quantity: 1, unit: 'days', updated_at: NOW })).toThrow(/UNIQUE constraint failed/);
    expect(() => db.prepare(`UPDATE work_diary_entries SET kind = 'chat' WHERE id = 'di-1'`).run()).toThrow(/CHECK constraint failed: work_diary_entries_kind_check/);
    expect(() => db.prepare(`UPDATE work_changes SET source = 'dream' WHERE id = 'ch-1'`).run()).toThrow(/CHECK constraint failed: work_changes_source_check/);
    expect(() => db.prepare(`UPDATE tasks SET priority = 5 WHERE id = 't-1'`).run()).toThrow(/CHECK constraint failed: tasks_priority_check/);
    // The links the release before had still hold: an origin under its computed event, a task and its event, subtasks.
    expect(() => db.prepare(`DELETE FROM work_events WHERE id = 'e-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`DELETE FROM work_events WHERE id = 'e-2'`).run();
    expect(db.prepare(`SELECT work_event_id, assignee_id FROM tasks WHERE id = 't-4'`).get()).toEqual({ work_event_id: null, assignee_id: 'u-1' });
    db.prepare(`DELETE FROM tasks WHERE id = 't-1'`).run();
    expect(db.prepare('SELECT id FROM tasks ORDER BY id').all()).toEqual([{ id: 't-4' }]);
    db.prepare(`DELETE FROM work_practices WHERE id = 'p-1'`).run();
    for (const table of ['work_proceedings', 'work_events', 'work_diary_entries']) expect({ table, rows: db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() }).toEqual({ table, rows: { n: 0 } });
    db.close();
  });

  it('fails whole: a migration that breaks leaves the file as the release before left it, with its backup', () => {
    const { local, sqlDir } = releaseBefore();
    seedWork(local);
    const before = open(local);
    const kept = Object.fromEntries(REBUILT.map((table) => [table, rows(before, table)]));
    before.close();
    // The real migration, then a statement that cannot run: everything before it must be undone.
    shipInto(sqlDir, [MEMBERS]);
    const file = path.join(sqlDir, 'migrations', MEMBERS, 'migration.sql');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nINSERT INTO "work_no_such_table" ("id") VALUES ('x');\n`);
    expect(() => migrateLocal(local)).toThrow(/migration failed at \d{14}_work_subjects_members; the database is as it was/);
    const db = open(local);
    for (const table of REBUILT) expect({ table, rows: rows(db, table) }).toEqual({ table, rows: kept[table] });
    expect(tableNames(db).filter((t) => /^work_(?:subject|part|organisation|member|group|upgrade)/.test(t))).toEqual([]);
    expect(tableNames(db).filter((t) => t.startsWith('new_'))).toEqual([]);
    expect(db.prepare('SELECT name FROM "_lexcraft_migrations" ORDER BY name').all()).toEqual([{ name: MIGRATION }]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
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

  /** The firm around the chain: the organisation, two members (one with the account), a group, two subjects, parties. */
  function firm(db: Database.Database): void {
    chain(db);
    insert(db, 'work_organisations', { id: 'o-1', name: 'Studio', updated_at: NOW });
    insert(db, 'work_members', { id: 'm-1', organisation_id: 'o-1', user_id: 'u-1', name: 'Elena Marchetti', role: 'owner', updated_at: NOW });
    insert(db, 'work_members', { id: 'm-2', organisation_id: 'o-1', name: 'Paolo Conti', updated_at: NOW });
    insert(db, 'work_groups', { id: 'g-1', organisation_id: 'o-1', name: 'Contenzioso', updated_at: NOW });
    insert(db, 'work_group_members', { id: 'gm-1', group_id: 'g-1', member_id: 'm-2', updated_at: NOW });
    insert(db, 'work_subjects', { id: 's-1', kind: 'person', name: 'Mario Rossi', search_name: 'mario rossi', updated_at: NOW });
    insert(db, 'work_subjects', { id: 's-2', kind: 'person', name: 'Dott.ssa Anna Neri', search_name: 'anna neri', updated_at: NOW });
    insert(db, 'work_subject_aliases', { id: 'a-1', subject_id: 's-1', name: 'M. Rossi', search_name: 'm. rossi', updated_at: NOW });
    insert(db, 'work_parties', { id: 'pa-1', register_id: 'r-1', practice_id: 'p-1', subject_id: 's-1', role: 'client', side: 'ours', updated_at: NOW });
    insert(db, 'work_parties', { id: 'pa-2', register_id: 'r-1', practice_id: 'p-1', proceeding_id: 'c-1', subject_id: 's-2', role: 'judge', side: 'neutral', updated_at: NOW });
  }
  const count = (db: Database.Database, table: string, where = '1 = 1') => (db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`).get() as { n: number }).n;

  it('a member goes: the practice, the event, the diary, the rule, the log and the task stay, and lose the link', () => {
    const { db } = fresh();
    firm(db);
    db.prepare(`UPDATE work_practices SET responsible_member_id = 'm-2', collaborator_member_id = 'm-2' WHERE id = 'p-1'`).run();
    db.prepare(`UPDATE work_events SET responsible_member_id = 'm-2' WHERE id = 'e-1'`).run();
    insert(db, 'work_diary_entries', { id: 'di-1', register_id: 'r-1', practice_id: 'p-1', date: '2026-12-01', text: 'Nota', author_member_id: 'm-2', updated_at: NOW });
    insert(db, 'work_rules', { id: 'ru-1', code: 'R', description: 'x', direction: 'forward', quantity: 1, unit: 'days', validated_by_member_id: 'm-2', updated_at: NOW });
    insert(db, 'work_changes', { id: 'ch-1', register_id: 'r-1', at: NOW, entity: 'practice', code: 'P-001', field: 'status', source: 'app', author_member_id: 'm-2', updated_at: NOW });
    db.prepare(`UPDATE tasks SET work_assignee_member_id = 'm-2' WHERE id = 't-4'`).run();
    db.prepare(`DELETE FROM work_members WHERE id = 'm-2'`).run();
    expect(db.prepare(`SELECT responsible_member_id, collaborator_member_id FROM work_practices WHERE id = 'p-1'`).get()).toEqual({ responsible_member_id: null, collaborator_member_id: null });
    expect(db.prepare(`SELECT responsible_member_id FROM work_events WHERE id = 'e-1'`).get()).toEqual({ responsible_member_id: null });
    expect(db.prepare(`SELECT author_member_id FROM work_diary_entries WHERE id = 'di-1'`).get()).toEqual({ author_member_id: null });
    expect(db.prepare(`SELECT validated_by_member_id FROM work_rules WHERE id = 'ru-1'`).get()).toEqual({ validated_by_member_id: null });
    expect(db.prepare(`SELECT author_member_id FROM work_changes WHERE id = 'ch-1'`).get()).toEqual({ author_member_id: null });
    expect(db.prepare(`SELECT work_assignee_member_id FROM tasks WHERE id = 't-4'`).get()).toEqual({ work_assignee_member_id: null });
    // Its place in a group is nothing but the link: it goes with the member, the group stays.
    expect(count(db, 'work_group_members')).toBe(0);
    expect(count(db, 'work_groups')).toBe(1);
  });

  it('a link names a row that exists: no member, subject, group or organisation out of thin air', () => {
    const { db } = fresh();
    firm(db);
    expect(() => db.prepare(`UPDATE work_practices SET responsible_member_id = 'nobody' WHERE id = 'p-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => db.prepare(`UPDATE work_events SET responsible_member_id = 'nobody' WHERE id = 'e-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => db.prepare(`UPDATE tasks SET work_assignee_member_id = 'nobody' WHERE id = 't-4'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => db.prepare(`UPDATE work_practices SET visibility = 'group', group_id = 'no-group' WHERE id = 'p-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => insert(db, 'work_parties', { id: 'pa-9', register_id: 'r-1', practice_id: 'p-1', subject_id: 'nobody', role: 'client', side: 'ours', updated_at: NOW })).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => insert(db, 'work_members', { id: 'm-9', organisation_id: 'no-firm', name: 'x', updated_at: NOW })).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => insert(db, 'work_members', { id: 'm-9', organisation_id: 'o-1', user_id: 'no-account', name: 'x', updated_at: NOW })).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('a subject is never deleted from under a party, live or in the trash, nor from under the ones merged into it', () => {
    const { db } = fresh();
    firm(db);
    expect(() => db.prepare(`DELETE FROM work_subjects WHERE id = 's-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`UPDATE work_parties SET deleted_at = ? WHERE id = 'pa-1'`).run(NOW);
    expect(() => db.prepare(`DELETE FROM work_subjects WHERE id = 's-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`DELETE FROM work_parties WHERE id = 'pa-1'`).run();
    insert(db, 'work_subjects', { id: 's-3', kind: 'person', name: 'Rossi', search_name: 'rossi', merged_into_id: 's-1', deleted_at: NOW, updated_at: NOW });
    expect(() => db.prepare(`DELETE FROM work_subjects WHERE id = 's-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`DELETE FROM work_subjects WHERE id = 's-3'`).run();
    // Free at last: it goes, and its aliases with it.
    db.prepare(`DELETE FROM work_subjects WHERE id = 's-1'`).run();
    expect(count(db, 'work_subject_aliases')).toBe(0);
  });

  it('a practice takes its parties with it, a proceeding only its own; the subjects stay in the address book', () => {
    const { db } = fresh();
    firm(db);
    db.prepare(`DELETE FROM work_proceedings WHERE id = 'c-1'`).run();
    expect(db.prepare('SELECT id FROM work_parties ORDER BY id').all()).toEqual([{ id: 'pa-1' }]);
    db.prepare(`DELETE FROM work_practices WHERE id = 'p-1'`).run();
    expect(count(db, 'work_parties')).toBe(0);
    expect(count(db, 'work_subjects')).toBe(2);
  });

  it('a group is never deleted from under a practice visible to it', () => {
    const { db } = fresh();
    firm(db);
    db.prepare(`UPDATE work_practices SET visibility = 'group', group_id = 'g-1' WHERE id = 'p-1'`).run();
    expect(() => db.prepare(`DELETE FROM work_groups WHERE id = 'g-1'`).run()).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`UPDATE work_practices SET visibility = 'firm', group_id = NULL WHERE id = 'p-1'`).run();
    db.prepare(`DELETE FROM work_groups WHERE id = 'g-1'`).run();
    expect(count(db, 'work_group_members')).toBe(0);
  });

  it('an account has one member, a step is recorded once, a mirror id names one practice', () => {
    const { db } = fresh();
    firm(db);
    expect(() => insert(db, 'work_members', { id: 'm-3', organisation_id: 'o-1', user_id: 'u-1', name: 'Un altro', updated_at: NOW })).toThrow(/UNIQUE constraint failed: work_members.user_id/);
    // Members without an account are as many as the firm has.
    insert(db, 'work_members', { id: 'm-3', organisation_id: 'o-1', name: 'Un altro', updated_at: NOW });
    insert(db, 'work_upgrades', { id: 'up-1', name: 'members_from_names', done_at: NOW, updated_at: NOW });
    expect(() => insert(db, 'work_upgrades', { id: 'up-2', name: 'members_from_names', done_at: NOW, updated_at: NOW })).toThrow(/UNIQUE constraint failed: work_upgrades.name/);
    insert(db, 'dossiers', { id: 'd-2', name: 'Seconda', user_id: 'u-1', updated_at: NOW });
    insert(db, 'work_practices', { id: 'p-2', register_id: 'r-1', dossier_id: 'd-2', code: 'P-002', updated_at: NOW });
    db.prepare(`UPDATE work_practices SET mirror_id = 'mirror-a' WHERE id = 'p-1'`).run();
    expect(() => db.prepare(`UPDATE work_practices SET mirror_id = 'mirror-a' WHERE id = 'p-2'`).run()).toThrow(/UNIQUE constraint failed: work_practices.mirror_id/);
    // Two practices not mirrored yet both have none.
    expect(count(db, 'work_practices', 'mirror_id IS NULL')).toBe(1);
  });

  it('deleting the account still goes through with parties and members in place; the firm and its address book stay', () => {
    const { db } = fresh();
    firm(db);
    db.prepare(`UPDATE work_practices SET responsible_member_id = 'm-1', visibility = 'group', group_id = 'g-1' WHERE id = 'p-1'`).run();
    db.prepare(`UPDATE tasks SET work_assignee_member_id = 'm-1' WHERE id = 't-4'`).run();
    db.prepare(`DELETE FROM users WHERE id = 'u-1'`).run();
    for (const table of ['work_registers', 'work_practices', 'work_proceedings', 'work_events', 'work_parties', 'tasks']) {
      expect({ table, rows: count(db, table) }).toEqual({ table, rows: 0 });
    }
    // The member loses the account and stays, like the firm's rules and lists: they are the firm's, not the account's.
    expect(db.prepare(`SELECT id, user_id FROM work_members ORDER BY id`).all()).toEqual([{ id: 'm-1', user_id: null }, { id: 'm-2', user_id: null }]);
    expect(count(db, 'work_subjects')).toBe(2);
    expect(count(db, 'work_organisations')).toBe(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('the migration that keeps the notes and highlights of a deleted bookmark', () => {
  const NAME = SHIPPED.find((name) => name.endsWith('_bookmark_delete_keeps_notes')) ?? 'no bookmark_delete_keeps_notes migration';

  it('keeps every row it rebuilds, value by value, and then deleting the bookmark only unlinks them', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    shipInto(sqlDir, SHIPPED.slice(0, SHIPPED.indexOf(NAME)));
    migrateLocal(local);
    seed(local);
    const db = open(local);
    insert(db, 'bookmarks', { id: 'b-1', norma_key: 'codice-civile--art-1', norma_data: '{}', user_id: 'u-1', updated_at: NOW });
    insert(db, 'annotations', { id: 'a-1', norma_key: 'codice-civile--art-1', content: 'Nota\r\ncon «segni»', position: 3, bookmark_id: 'b-1', user_id: 'u-1', updated_at: NOW });
    insert(db, 'annotations', { id: 'a-2', norma_key: 'codice-civile--art-2', content: 'Senza segnalibro', user_id: 'u-1', updated_at: NOW });
    insert(db, 'highlights', { id: 'h-1', norma_key: 'codice-civile--art-1', text: 'La capacità', start_offset: 4, end_offset: 15, note: 'a margine', bookmark_id: 'b-1', user_id: 'u-1' });
    insert(db, 'highlights', {
      id: 'h-2', norma_key: 'codice-civile--art-1', text: 'glossa', color: null, start_offset: 0, end_offset: 6, note: 'x', bookmark_id: 'b-1', user_id: 'u-1', kind: 'gloss',
      created_by_client_id: 'c', dossier_item_id: 'i-1', assistant_text: 'glossa', assistant_start_offset: 0, assistant_note: 'x', note_state: 'proposed',
    });
    const read = (from: Database.Database) => ['annotations', 'highlights'].map((table) => from.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[]);
    const before = read(db);
    db.close();

    shipInto(sqlDir, [NAME]);
    expect(migrateLocal(local).applied).toEqual([NAME]);

    const after = open(local);
    expect(read(after)).toEqual(before);
    expect(before.map((rows) => rows.length)).toEqual([2, 2]);
    after.prepare(`DELETE FROM bookmarks WHERE id = 'b-1'`).run();
    expect(read(after)).toEqual(before.map((rows) => rows.map((row) => ({ ...row, bookmark_id: null }))));
    expect(after.pragma('foreign_key_check')).toEqual([]);
    after.close();
  });
});

describe('the migration of the document editor, on a file with documents in it', () => {
  const EDITOR = SHIPPED.find((name) => name.endsWith('_work_document_editor')) ?? 'no work_document_editor migration';

  it('keeps every document and version as it was, their links and their cascades, and guards the new columns', () => {
    const sqlDir = m1SqlDir();
    const local = localPaths(sqlDir);
    cleanups.push(() => local.remove());
    migrateLocal(local);
    shipInto(sqlDir, SHIPPED.slice(0, SHIPPED.indexOf(EDITOR)));
    migrateLocal(local);
    const key = Buffer.from([0, 1, 2, 255]);
    const before = open(local);
    insert(before, 'users', { id: 'u-1', email: 'a@example.invalid', username: 'a', password: 'x', updated_at: NOW });
    insert(before, 'dossiers', { id: 'd-1', name: 'Pratica', user_id: 'u-1', updated_at: NOW });
    insert(before, 'work_registers', { id: 'r-1', user_id: 'u-1', name: 'Registro principale', kind: 'main', updated_at: NOW });
    insert(before, 'work_practices', { id: 'p-1', register_id: 'r-1', dossier_id: 'd-1', code: 'P-001', updated_at: NOW });
    insert(before, 'work_documents', { id: 'doc-1', register_id: 'r-1', practice_id: 'p-1', name: '[PROVA] atto.docx', folder: 'Atti', date: '2026-12-14', version: 3, created_at: NOW, updated_at: NOW });
    insert(before, 'work_documents', { id: 'doc-2', register_id: 'r-1', practice_id: 'p-1', name: '[PROVA] nel cestino.pdf', date: '2026-12-14', deleted_at: NOW, updated_at: NOW });
    insert(before, 'work_document_versions', { id: 'v-1', register_id: 'r-1', document_id: 'doc-1', number: 1, file_name: 'atto.docx', size: 10, sha256: 'a'.repeat(64), wrapped_key: key, note: 'prima', preview: 'docx', template_key: 'diffida', template_number: 1, updated_at: NOW });
    insert(before, 'work_document_versions', { id: 'v-2', register_id: 'r-1', document_id: 'doc-1', number: 2, file_name: 'atto.docx', size: 11, sha256: 'b'.repeat(64), wrapped_key: key, updated_at: NOW });
    const all = (db: Database.Database, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all() as Record<string, unknown>[];
    const was = { documents: all(before, 'work_documents'), versions: all(before, 'work_document_versions') };
    before.close();

    shipInto(sqlDir, [EDITOR]);
    expect(migrateLocal(local).applied).toEqual([EDITOR]);
    const db = open(local);
    expect(all(db, 'work_documents')).toEqual(was.documents.map((row) => ({ ...row, copy_of_id: null, copy_of_number: null, made_by: null, act_type: null })));
    expect(all(db, 'work_document_versions')).toEqual(was.versions.map((row) => ({ ...row, source: null, base_number: null, signature: null })));
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(() => db.prepare(`UPDATE work_documents SET act_type = 'sentenza'`).run()).toThrow(/work_documents_act_type_check/);
    expect(() => db.prepare(`UPDATE work_document_versions SET source = 'altro'`).run()).toThrow(/work_document_versions_source_check/);
    expect(() => insert(db, 'work_document_versions', { id: 'v-3', register_id: 'r-1', document_id: 'doc-1', number: 2, file_name: 'x', size: 1, sha256: 'c', wrapped_key: key, updated_at: NOW })).toThrow(/UNIQUE/);
    db.prepare(`DELETE FROM work_documents WHERE id = 'doc-1'`).run();
    expect(all(db, 'work_document_versions')).toEqual([]);
    db.close();
  });
});
