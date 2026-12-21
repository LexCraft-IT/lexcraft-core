import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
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
 * (a read of every code ever given, once per row created) shows here as a timeout.
 */

afterEach(() => {
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

const EVENTS = 2000;
/** Generous for a slow CI runner: the figures on a laptop are a fraction of it. */
const BOUND_MS = 40_000;

describe.skipIf(!onLocalFile)('an import of two thousand events', () => {
  it('previews and applies in well under the time limit, and the codes are all there', async () => {
    const api = await lawyer();
    const events: Row[] = [];
    for (let at = 1; at <= EVENTS; at += 1) {
      const code = `E-${String(at).padStart(4, '0')}`;
      // Nine in ten by hand, one in ten computed from the hearing before it.
      if (at % 10 === 0) events.push({ code, proceeding: 'P-001-A', type: 'deadline', title: `Termine ${at}`, origin: `E-${String(at - 1).padStart(4, '0')}`, rule: 'MEM-171TER-1' });
      else events.push({ code, proceeding: 'P-001-A', type: 'hearing', title: `Udienza ${at}`, date: `2028-${String(1 + (at % 12)).padStart(2, '0')}-${String(1 + (at % 27)).padStart(2, '0')}` });
    }
    const file = path.join(tempFolder(), 'grande.xlsx');
    fs.writeFileSync(file, writeWorkbook({ practices: [{ code: 'P-001', notes: 'Cliente grande' }], proceedings: [{ code: 'P-001-A', practice: 'P-001', type: 'Giudizio', summerSuspension: 'yes' }], events }));
    const shell = fakeShell();

    const t0 = performance.now();
    const answered = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    shell.choose(file);
    const res = await answered;
    const previewMs = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals).toMatchObject({ create: EVENTS + 2, invalid: 0, conflict: 0 });

    const t1 = performance.now();
    const applied = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    const applyMs = performance.now() - t1;
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ applied: true, created: EVENTS + 2 });
    process.stdout.write(`import of ${EVENTS} events: preview ${Math.round(previewMs)} ms, apply ${Math.round(applyMs)} ms\n`);
    expect(previewMs).toBeLessThan(BOUND_MS);
    expect(applyMs).toBeLessThan(BOUND_MS);

    expect(await prisma.workEvent.count()).toBe(EVENTS);
    expect((await prisma.workEvent.count({ where: { originEventId: { not: null }, computedDate: { not: null } } }))).toBe(EVENTS / 10);
    // The codes are the file's, and the next one the app gives follows the highest.
    expect((await api.post('/events', { proceeding: 'P-001-A', type: 'check', title: 'Dopo', date: '2029-01-01' })).body.code).toBe('E-2001');
  }, 180_000);
});

/**
 * An import past the cap of 3,000 writes the import had until T199 (the owner's own register is 3,005 writes): one transaction, whose
 * time limit grows with the plan (`transactionMs`). The shape that costs most: every event in ONE practice (its dossier's tasks all in one
 * place), one in ten computed from the hearing before it. The figures are printed: the transaction limit for these writes is 30 s and
 * 15 ms a write, against about 1.5 ms a write measured here.
 */
const BEYOND_THE_OLD_CAP = 3_500;
const BIG_BOUND_MS = 25_000;

describe.skipIf(!onLocalFile)('an import of more writes than the old cap of 3,000', () => {
  it('previews and applies, events of one practice with computed ones, in one transaction well inside its limit', async () => {
    const api = await lawyer();
    const events: Row[] = [];
    for (let at = 1; at <= BEYOND_THE_OLD_CAP - 2; at += 1) {
      const code = `E-${String(at).padStart(4, '0')}`;
      if (at % 10 === 0) events.push({ code, proceeding: 'P-001-A', type: 'deadline', title: `Termine ${at}`, origin: `E-${String(at - 1).padStart(4, '0')}`, rule: 'MEM-171TER-1' });
      else events.push({ code, proceeding: 'P-001-A', type: 'hearing', title: `Udienza ${at}`, date: `2028-${String(1 + (at % 12)).padStart(2, '0')}-${String(1 + (at % 27)).padStart(2, '0')}` });
    }
    const file = path.join(tempFolder(), 'oltre-il-vecchio-limite.xlsx');
    fs.writeFileSync(file, writeWorkbook({ practices: [{ code: 'P-001', notes: 'Una pratica grande' }], proceedings: [{ code: 'P-001-A', practice: 'P-001', type: 'Giudizio', summerSuspension: 'yes' }], events }));
    const shell = fakeShell();

    const t0 = performance.now();
    const answered = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    shell.choose(file);
    const res = await answered;
    const previewMs = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(res.body.blocking).toEqual([]);
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals).toMatchObject({ create: BEYOND_THE_OLD_CAP, invalid: 0, conflict: 0 });

    const t1 = performance.now();
    const applied = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    const applyMs = performance.now() - t1;
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ applied: true, created: BEYOND_THE_OLD_CAP });
    process.stdout.write(`import of ${BEYOND_THE_OLD_CAP} writes in one practice, one transaction of up to ${transactionMs(BEYOND_THE_OLD_CAP)} ms: preview ${Math.round(previewMs)} ms, apply ${Math.round(applyMs)} ms\n`);
    expect(previewMs).toBeLessThan(BIG_BOUND_MS);
    expect(applyMs).toBeLessThan(BIG_BOUND_MS);
    expect(applyMs).toBeLessThan(transactionMs(BEYOND_THE_OLD_CAP));
    expect(await prisma.workEvent.count()).toBe(BEYOND_THE_OLD_CAP - 2);
    expect(await prisma.task.count({ where: { isEventTask: true, userId: api.user.id } })).toBe(BEYOND_THE_OLD_CAP - 2);
  }, 180_000);

  it('does the same for the firm\'s workbook, in its shape: practices with their parties, from a template with its prepared rows', async () => {
    const api = await lawyer();
    // 700 practices, each with a client and a counterparty: a practice, two subjects and two parties, 3,500 writes.
    const practices = Array.from({ length: 700 }, (_, at) => ({ Codice: `P-${String(at + 1).padStart(3, '0')}`, Cliente: `Cliente ${at + 1} [PROVA]`, Controparte: `Controparte ${at + 1} [PROVA]`, Stato: 'Attiva' }));
    const file = path.join(tempFolder(), 'scadenzario.xlsx');
    fs.writeFileSync(file, firmTemplate({ prepared: 800, cachedFormulas: true, filled: { practices } }));
    const shell = fakeShell();

    const t0 = performance.now();
    const answered = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    shell.choose(file);
    const res = await answered;
    const previewMs = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(res.body.blocking).toEqual([]);
    expect(res.body.format.id).toBe('firm');
    const sheet = res.body.sheets.find((entry: { id: string }) => entry.id === 'practices');
    // The 100 prepared rows that are left (and the other sheets') are no rows.
    expect(sheet.counts).toMatchObject({ create: 700, invalid: 0 });
    expect(res.body.totals.invalid).toBe(0);

    const t1 = performance.now();
    const applied = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    const applyMs = performance.now() - t1;
    expect(applied.status).toBe(200);
    process.stdout.write(`firm import of 700 practices with 1400 parties (about 3500 writes): preview ${Math.round(previewMs)} ms, apply ${Math.round(applyMs)} ms\n`);
    expect(previewMs).toBeLessThan(BIG_BOUND_MS);
    expect(applyMs).toBeLessThan(BIG_BOUND_MS);
    expect(await prisma.workPractice.count()).toBe(700);
    expect(await prisma.workParty.count()).toBe(1400);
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
