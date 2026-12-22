import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { detachShellPicker } from '../../src/work/excel/pick';
import { writeWorkbook, type Row } from '../../src/work/excel/xlsx';
import { lawyer, onLocalFile, prisma } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';
import { firmTemplate } from './support.firmWorkbook';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));
const { MAX_OPS, tooManyOps } = onLocalFile ? await import('../../src/work/excel/plan') : ({} as typeof import('../../src/work/excel/plan'));
const { transactionMs, dryRunWrites } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

/**
 * An import of a real register's size (spec §5.10): a few thousand rows must preview and apply in seconds, not minutes. The
 * apply runs in one transaction that every other request waits behind, so a cost that grows with the square of the rows
 * (a read of every code ever given, once per row created) must not come back: each large import is measured against a small one.
 * The measure is the database's work, counted, not the time: the runners stall for seconds, and a limit on the time went red with
 * nothing wrong. A statement that searches many rows and returns few is not seen here; the last test holds that lookup.
 */

/** The statements the driver ran and the rows it handed over: `run` and `all` are the two the adapter calls. */
const work = { statements: 0, rows: 0 };
if (onLocalFile) {
  const probe = new Database(':memory:');
  const statement = Object.getPrototypeOf(probe.prepare('SELECT 1')) as { run: (...args: unknown[]) => unknown; all: (...args: unknown[]) => unknown[] };
  probe.close();
  const { run, all } = statement;
  beforeAll(() => {
    statement.run = function counted(...args) {
      work.statements += 1;
      return run.apply(this, args);
    };
    statement.all = function counted(...args) {
      const rows = all.apply(this, args);
      work.statements += 1;
      work.rows += rows.length;
      return rows;
    };
  });
  afterAll(() => Object.assign(statement, { run, all }));
}


afterEach(() => {
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

const EVENTS = 2000;
const SMALL = 400;
/** How many more statements, or rows read, a write may cost in the large import than in the small one: about 1 when they grow with the rows. */
const GROWTH = 1.5;

type Api = Awaited<ReturnType<typeof lawyer>>;

/** `count` events of one practice from code `first` on: nine in ten by hand, one in ten computed from the hearing before it. */
function eventsOf(proceeding: string, first: number, count: number): Row[] {
  return Array.from({ length: count }, (_, at) => {
    const n = first + at;
    const code = `E-${String(n).padStart(4, '0')}`;
    if (n % 10 === 0) return { code, proceeding, type: 'deadline', title: `Termine ${n}`, origin: `E-${String(n - 1).padStart(4, '0')}`, rule: 'MEM-171TER-1' };
    return { code, proceeding, type: 'hearing', title: `Udienza ${n}`, date: `2028-${String(1 + (n % 12)).padStart(2, '0')}-${String(1 + (n % 27)).padStart(2, '0')}` };
  });
}

const since = (from: typeof work, to: typeof work) => ({ statements: to.statements - from.statements, rows: to.rows - from.rows });

/** Previews and applies a file that creates `writes` rows and nothing else, and says what each step took. */
async function importFile(api: Api, bytes: Uint8Array, writes: number) {
  const file = path.join(tempFolder(), 'registro.xlsx');
  fs.writeFileSync(file, bytes);
  const shell = fakeShell();
  const t0 = performance.now();
  const w0 = { ...work };
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === 1, 'the pick line');
  shell.choose(file);
  const preview = await answered;
  const previewMs = performance.now() - t0;
  const w1 = { ...work };
  expect(preview.status).toBe(200);
  expect(preview.body.blocking).toEqual([]);
  expect(preview.body.canApply).toBe(true);
  const t1 = performance.now();
  const applied = await api.post(`/excel/import/${preview.body.previewId}/apply`, {});
  const applyMs = performance.now() - t1;
  const done = { preview: since(w0, w1), apply: since(w1, work) };
  expect(applied.status).toBe(200);
  detachShellPicker();
  return { preview, applied, writes, done, previewMs, applyMs };
}
type Imported = Awaited<ReturnType<typeof importFile>>;

/** The large import costs the database no more per write than the small one, `GROWTH` aside. The times are printed, not judged. */
function expectLinear(label: string, small: Imported, large: Imported): void {
  process.stdout.write(`${label}, ${large.writes} writes: preview ${Math.round(large.previewMs)} ms, apply ${Math.round(large.applyMs)} ms\n`);
  for (const step of ['preview', 'apply'] as const) {
    for (const what of ['statements', 'rows'] as const) {
      const perWrite = (of: Imported) => of.done[step][what] / of.writes;
      process.stdout.write(`  ${step}, ${what} a write: ${perWrite(small).toFixed(2)} for ${small.writes}, ${perWrite(large).toFixed(2)} for ${large.writes}\n`);
      // Counted at all: a driver that stopped calling these two would make any growth pass.
      expect(small.done[step][what]).toBeGreaterThan(0);
      expect(perWrite(large) / perWrite(small), `${label}: ${what} a write, ${step}`).toBeLessThan(GROWTH);
    }
  }
}

/** The register of one practice with `count` events, as LexCraft's own workbook. */
function register(practice: string, first: number, count: number): Uint8Array {
  return writeWorkbook({ practices: [{ code: practice, notes: 'Una pratica' }], proceedings: [{ code: `${practice}-A`, practice, type: 'Giudizio', summerSuspension: 'yes' }], events: eventsOf(`${practice}-A`, first, count) });
}

describe.skipIf(!onLocalFile)('an import of two thousand events', () => {
  it('previews and applies at a cost per write that does not grow with the rows, and the codes are all there', async () => {
    const api = await lawyer();
    const small = await importFile(api, register('P-001', 1, SMALL), SMALL + 2);
    const large = await importFile(api, register('P-002', SMALL + 1, EVENTS), EVENTS + 2);
    expect(large.preview.body.totals).toMatchObject({ create: EVENTS + 2, invalid: 0, conflict: 0 });
    expect(large.applied.body).toMatchObject({ applied: true, created: EVENTS + 2 });
    expectLinear('import of events', small, large);

    const all = SMALL + EVENTS;
    expect(await prisma.workEvent.count()).toBe(all);
    expect((await prisma.workEvent.count({ where: { originEventId: { not: null }, computedDate: { not: null } } }))).toBe(all / 10);
    // The codes are the file's, and the next one the app gives follows the highest.
    expect((await api.post('/events', { proceeding: 'P-002-A', type: 'check', title: 'Dopo', date: '2029-01-01' })).body.code).toBe(`E-${all + 1}`);
  }, 180_000);
});

/**
 * An import past the cap of 3,000 writes the import had until T199 (the owner's own register is 3,005 writes): one transaction, whose
 * time limit grows with the plan (`transactionMs`). The shape that costs most: every event in ONE practice (its dossier's tasks all in one
 * place), one in ten computed from the hearing before it. The figures are printed: the transaction limit for these writes is 30 s and
 * 15 ms a write, against about 1.5 ms a write measured here.
 */
const BEYOND_THE_OLD_CAP = 3_500;

describe.skipIf(!onLocalFile)('an import of more writes than the old cap of 3,000', () => {
  it('previews and applies, events of one practice with computed ones, in one transaction inside its limit', async () => {
    const api = await lawyer();
    const small = await importFile(api, register('P-001', 1, SMALL), SMALL + 2);
    const large = await importFile(api, register('P-002', SMALL + 1, BEYOND_THE_OLD_CAP - 2), BEYOND_THE_OLD_CAP);
    expect(large.preview.body.totals).toMatchObject({ create: BEYOND_THE_OLD_CAP, invalid: 0, conflict: 0 });
    expect(large.applied.body).toMatchObject({ applied: true, created: BEYOND_THE_OLD_CAP });
    expectLinear('import into one practice', small, large);
    expect(large.applyMs).toBeLessThan(transactionMs(BEYOND_THE_OLD_CAP));
    const all = SMALL + BEYOND_THE_OLD_CAP - 2;
    expect(await prisma.workEvent.count()).toBe(all);
    expect(await prisma.task.count({ where: { isEventTask: true, userId: api.user.id } })).toBe(all);
  }, 180_000);

  it('does the same for the firm\'s workbook, in its shape: practices with their parties, from a template with its prepared rows', async () => {
    const api = await lawyer();
    // Each practice with a client and a counterparty: a practice, two subjects and two parties, five writes.
    const practices = (first: number, count: number) => Array.from({ length: count }, (_, at) => ({ Codice: `P-${String(first + at).padStart(3, '0')}`, Cliente: `Cliente ${first + at} [PROVA]`, Controparte: `Controparte ${first + at} [PROVA]`, Stato: 'Attiva' }));
    const workbook = (first: number, count: number) => firmTemplate({ prepared: count + 100, cachedFormulas: true, filled: { practices: practices(first, count) } });
    const small = await importFile(api, workbook(1, 100), 500);
    const large = await importFile(api, workbook(101, 700), 3_500);
    expect(large.preview.body.format.id).toBe('firm');
    const sheet = large.preview.body.sheets.find((entry: { id: string }) => entry.id === 'practices');
    // The 100 prepared rows that are left (and the other sheets') are no rows.
    expect(sheet.counts).toMatchObject({ create: 700, invalid: 0 });
    expect(large.preview.body.totals.invalid).toBe(0);
    expectLinear('firm import of practices with their parties', small, large);
    expect(await prisma.workPractice.count()).toBe(800);
    expect(await prisma.workParty.count()).toBe(1600);
  }, 180_000);
});

describe.skipIf(!onLocalFile)('the limits of one import', () => {
  it('gives the transaction 30 s and 15 ms a write, at most ten minutes', () => {
    expect(transactionMs(0)).toBe(30_000);
    expect(transactionMs(3_500)).toBe(82_500);
    expect(transactionMs(MAX_OPS)).toBe(600_000);
    expect(transactionMs(10_000_000)).toBe(600_000);
    expect(transactionMs(-5)).toBe(30_000);
  });

  it('bounds the writes of a dry run by the rows and by the names of the party cells, split on «;»', async () => {
    const { interpretFirmWorkbook } = await import('../../src/work/excel/firmRows');
    const { readWorkbookBytes } = await import('../../src/work/excel/read');
    const sheets = interpretFirmWorkbook(
      readWorkbookBytes(
        firmTemplate({ prepared: 4, filled: { lists: [], practices: [{ Codice: 'P-001', Cliente: 'A [PROVA]; B [PROVA]; C [PROVA]', Controparte: 'D [PROVA]', Stato: 'Attiva' }, { Codice: 'P-002', Stato: 'Attiva' }] } }),
      ),
    );
    // P-001: 2 + 3 × 4 names; P-002: 2; the prepared rows are no rows.
    expect(dryRunWrites(sheets)).toBe(14 + 2);
  });

  it('blocks a plan only beyond the bound against abuse, with the number and the bound', () => {
    expect(MAX_OPS).toBe(50_000);
    expect(tooManyOps(MAX_OPS)).toBeNull();
    expect(tooManyOps(3_005)).toBeNull();
    expect(tooManyOps(MAX_OPS + 1)).toBe(`L'importazione scriverebbe 50001 righe: il massimo per volta è 50000. Dividere il file e importarlo in più volte.`);
  });
});

describe.skipIf(!onLocalFile)('the lookup of a code ever given', () => {
  it('does not read every code of the register: its cost does not grow with the rows', async () => {
    const { codeWasGiven } = await import('../../src/work/codes');
    const api = await lawyer();
    await api.get('/status');
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id } });
    const practice = await prisma.workPractice.create({ data: { registerId: register.id, dossierId: (await prisma.dossier.create({ data: { name: 'x', userId: api.user.id, kind: 'lavoro' } })).id, code: 'P-001' } });
    const proceeding = await prisma.workProceeding.create({ data: { registerId: register.id, practiceId: practice.id, code: 'P-001-A' } });
    const rows = 5000;
    await prisma.workEvent.createMany({ data: Array.from({ length: rows }, (_, at) => ({ registerId: register.id, proceedingId: proceeding.id, code: `E-${String(at + 1).padStart(4, '0')}`, type: 'check', title: 't', date: '2028-01-01' })) });
    await prisma.workChange.createMany({ data: Array.from({ length: rows * 6 }, (_, at) => ({ registerId: register.id, at: new Date(), entity: 'event', code: `E-${String((at % rows) + 1).padStart(4, '0')}`, field: `f${at % 6}`, after: 'x', source: 'app' })) });
    const { workDb } = await import('../../src/work/db');
    const asked = 300;
    const t0 = performance.now();
    await workDb.$transaction(async (tx) => {
      for (let at = 0; at < asked; at += 1) expect(await codeWasGiven(tx, register.id, 'event', `E-${String(at + 1).padStart(4, '0')}`)).toBe(true);
      expect(await codeWasGiven(tx, register.id, 'event', 'E-9999')).toBe(false);
      // A code only the change log still names (its row was deleted outside the trash) was given too.
      await tx.workEvent.deleteMany({ where: { registerId: register.id, code: 'E-0007' } });
      expect(await codeWasGiven(tx, register.id, 'event', 'E-0007')).toBe(true);
      expect(await codeWasGiven(tx, register.id, 'practice', 'P-001')).toBe(true);
      expect(await codeWasGiven(tx, register.id, 'proceeding', 'P-001-A')).toBe(true);
      expect(await codeWasGiven(tx, register.id, 'proceeding', 'P-001-B')).toBe(false);
    });
    const ms = performance.now() - t0;
    process.stdout.write(`codeWasGiven x${asked} over ${rows} events and ${rows * 6} log rows: ${Math.round(ms)} ms\n`);
    expect(ms).toBeLessThan(3000);
  }, 120_000);
});
