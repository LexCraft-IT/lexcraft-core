import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../src/middleware/errorHandler';
import { detachShellPicker } from '../../src/work/excel/pick';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { app, authHeader, lawyer, onLocalFile, prisma, request, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview, isTransactionExpired, TOO_BIG_COPY, transactionMs } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

// A write that fails on request, at the last operation of the plan: the diary's. Everything before it has been written by then.
const control = vi.hoisted(() => ({ fail: false, expired: null as Error | null, hold: null as Promise<void> | null, reached: () => undefined as void }));
vi.mock('../../src/work/service/diary', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/work/service/diary')>();
  return {
    ...original,
    createDiaryEntryIn: async (...args: Parameters<typeof original.createDiaryEntryIn>) => {
      if (control.fail) throw new AppError(409, 'Rifiutato dalla prova.');
      // The import is held inside its transaction, as a long one is, until the test lets it go.
      if (control.hold) {
        control.reached();
        await control.hold;
      }
      // The transaction ran out of its time at this write (a real error of Prisma's, made by the test).
      if (control.expired) throw control.expired;
      return original.createDiaryEntryIn(...args);
    },
  };
});

afterEach(() => {
  control.fail = false;
  control.expired = null;
  control.hold = null;
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

/**
 * The import is one transaction (spec §5.10): a refusal in the middle applies nothing, and the preview, a dry run, finds
 * such a refusal beforehand and says so.
 */

const FILE = () =>
  writeWorkbook({
    practices: [{ code: 'P-001', notes: 'Cliente Alfa' }],
    proceedings: [{ code: 'P-001-A', practice: 'P-001', type: 'Giudizio' }],
    events: [
      { code: 'E-0001', proceeding: 'P-001-A', type: 'hearing', title: 'Udienza', date: '2027-03-22' },
      { code: 'E-0002', proceeding: 'P-001-A', type: 'deadline', title: 'Memoria', origin: 'E-0001', rule: 'MEM-171TER-1' },
    ],
    rules: [{ code: 'NUOVA-REGOLA-7', description: 'Sette giorni', direction: 'forward', quantity: 7, unit: 'days' }],
    holidays: [{ date: '2027-12-08', label: 'Immacolata' }],
    diary: [{ practice: 'P-001', date: '2027-01-05', text: 'Una nota' }],
  });

async function preview(api: Lawyer, shell: ReturnType<typeof fakeShell>) {
  const file = path.join(tempFolder(), 'registro.xlsx');
  fs.writeFileSync(file, FILE());
  const before = shell.lines.length;
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  shell.choose(file);
  return answered;
}

/** What an import would leave behind. */
async function written() {
  return {
    practices: await prisma.workPractice.count(),
    proceedings: await prisma.workProceeding.count(),
    events: await prisma.workEvent.count(),
    rules: await prisma.workRule.count({ where: { code: 'NUOVA-REGOLA-7' } }),
    holidays: await prisma.workHoliday.count({ where: { date: '2027-12-08' } }),
    diary: await prisma.workDiaryEntry.count(),
    dossiers: await prisma.dossier.count(),
    // The members step also logs as an import, once, when the file is first used: only the rows of the sheets count.
    changes: await prisma.workChange.count({ where: { source: 'import', entity: { in: ['practice', 'proceeding', 'event', 'diary', 'rule', 'holiday', 'list'] } } }),
  };
}

describe.skipIf(!onLocalFile)('an import that is refused in the middle', () => {
  it('applies nothing: the practice, the proceeding, the events, the rule, the holiday and the dossier are all as they were', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const res = await preview(api, shell);
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(true);
    expect(res.body.totals.create).toBe(7);
    const before = await written();
    control.fail = true;
    const refused = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe('Importazione annullata, non è stato scritto nulla. Diario, riga 2: Rifiutato dalla prova.');
    expect(await written()).toEqual(before);
    expect(before).toEqual({ practices: 0, proceedings: 0, events: 0, rules: 0, holidays: 0, diary: 0, dossiers: 0, changes: 0 });
    // The preview is spent: a new one is needed, and with the cause gone it applies whole.
    control.fail = false;
    expect((await api.post(`/excel/import/${res.body.previewId}/apply`, {})).status).toBe(404);
    const again = await preview(api, shell);
    expect((await api.post(`/excel/import/${again.body.previewId}/apply`, {})).status).toBe(200);
    expect(await written()).toMatchObject({ practices: 1, proceedings: 1, events: 2, rules: 1, holidays: 1, diary: 1, dossiers: 1 });
    expect((await written()).changes).toBeGreaterThan(10);
  });

  it('is found by the preview, which is a dry run: it names the row, cannot be applied, and writes nothing', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    control.fail = true;
    const res = await preview(api, shell);
    expect(res.status).toBe(200);
    expect(res.body.canApply).toBe(false);
    expect(res.body.blocking).toEqual(['Diario, riga 2: Rifiutato dalla prova.']);
    expect(await written()).toEqual({ practices: 0, proceedings: 0, events: 0, rules: 0, holidays: 0, diary: 0, dossiers: 0, changes: 0 });
    control.fail = false;
    const refused = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("L'anteprima segnala problemi che impediscono l'importazione: correggere il file e rifare l'anteprima.");
    expect(await written()).toEqual({ practices: 0, proceedings: 0, events: 0, rules: 0, holidays: 0, diary: 0, dossiers: 0, changes: 0 });
  });

  /** The error Prisma gives a transaction that ran past its time, made by one that does (never invented). */
  async function expiredError(api: Lawyer): Promise<Error> {
    await api.get('/status');
    const { workDb } = await import('../../src/work/db');
    try {
      await workDb.$transaction(async (tx) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tx.workRule.count();
      }, { timeout: 50, maxWait: 5000 });
    } catch (error) {
      return error as Error;
    }
    throw new Error('the transaction did not expire');
  }

  it('answers 409 with a fixed text, and writes nothing, when the transaction runs out of its time: in the preview and in the apply', async () => {
    const api = await lawyer();
    const error = await expiredError(api);
    expect(isTransactionExpired(error)).toBe(true);
    const shell = fakeShell();
    const ok = await preview(api, shell);
    expect(ok.status).toBe(200);
    const before = await written();
    // In the apply.
    control.expired = error;
    const applied = await api.post(`/excel/import/${ok.body.previewId}/apply`, {});
    expect(applied.status).toBe(409);
    expect(applied.body.detail).toBe(TOO_BIG_COPY);
    expect(JSON.stringify(applied.body)).not.toContain('Invalid');
    expect(JSON.stringify(applied.body)).not.toContain(process.cwd());
    expect(await written()).toEqual(before);
    // In the preview.
    const previewed = await preview(api, shell);
    expect(previewed.status).toBe(409);
    expect(previewed.body.detail).toBe(TOO_BIG_COPY);
    expect(await written()).toEqual(before);
  });

  it('gives the dry run and the apply the time limit of the plan (30 s and 15 ms a write), and every other request of Work its 30 s', async () => {
    const api = await lawyer();
    await api.get('/status');
    const { workDb } = await import('../../src/work/db');
    const original = workDb.$transaction.bind(workDb) as (fn: unknown, options?: { timeout?: number }) => Promise<unknown>;
    const limits: number[] = [];
    const spy = vi.spyOn(workDb, '$transaction').mockImplementation(((fn: unknown, options?: { timeout?: number }) => {
      limits.push(options?.timeout as number);
      return original(fn, options);
    }) as never);
    try {
      const shown = await preview(api, fakeShell());
      expect(shown.status).toBe(200);
      // The register is made at first use (30 s), then the dry run: its limit is bounded by the rows read (7 rows, 2 writes at most each, `dryRunWrites`).
      expect(limits).toEqual([30_000, transactionMs(7 * 2)]);
      limits.length = 0;
      expect((await api.post(`/excel/import/${shown.body.previewId}/apply`, {})).status).toBe(200);
      // The apply: the plan's own count (7 writes).
      expect(limits).toEqual([transactionMs(7)]);
      limits.length = 0;
      await api.get('/practices');
      expect(limits.every((limit) => limit === 30_000)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('answers 503 «work_busy» when a transaction cannot start in time behind a long import, and only then', async () => {
    const api = await lawyer();
    await api.get('/status');
    const { workDb } = await import('../../src/work/db');
    const original = workDb.$transaction.bind(workDb) as (fn: unknown, options?: unknown) => Promise<unknown>;
    const named = (code: string, message: string) => Object.assign(new Error(message), { code });
    let next: Error | null = named('P2028', 'Transaction API error: Unable to start a transaction in the given time.');
    const spy = vi.spyOn(workDb, '$transaction').mockImplementation(((fn: unknown, options?: unknown) => (next ? Promise.reject(next) : original(fn, options))) as never);
    try {
      const busy = await api.get('/practices');
      expect(busy.status).toBe(503);
      // No import is running: another long transaction holds the file, and it is not called an import.
      expect(busy.body).toMatchObject({ error: 'work_busy', detail: "L'archivio è occupato: riprovare tra poco." });
      // While an import does run, the same wait says so.
      const { whileBusy } = await import('../../src/work/busy');
      const { inWork } = await import('../../src/work/service/common');
      const during = await whileBusy(() => inWork(api.user.id, async () => 1).catch((error: unknown) => error as { status?: number; code?: string; message?: string }));
      expect(during).toMatchObject({ statusCode: 503, code: 'work_busy', message: 'Importazione in corso: riprovare tra poco.' });
      // A transaction that began and ran out of its time is not «busy»: no 503 «work_busy».
      next = named('P2028', 'Transaction API error: A query cannot be executed on an expired transaction.');
      expect((await api.get('/practices')).body.error).not.toBe('work_busy');
      next = null;
      expect((await api.get('/practices')).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });

  it('answers 503 «work_busy» at once to a request that arrives while an import is inside its transaction, writes nothing for it, and the import goes on', async () => {
    const api = await lawyer();
    const { TX_OPTIONS } = await import('../../src/work/service/common');
    // Behind a long transaction a request would wait without a limit in the file's queue, in `authenticate`: the 20 s of `maxWait`
    // (under the page's 30) bound what waits for a transaction, and the gate of the router answers the rest.
    expect(TX_OPTIONS.maxWait).toBe(20_000);
    const ok = await preview(api, fakeShell());
    expect(ok.status).toBe(200);
    let release: () => void = () => undefined;
    control.hold = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (control.reached = resolve as () => void));
    const applying = api.post(`/excel/import/${ok.body.previewId}/apply`, {}).then((res) => res);
    await reached;
    const t0 = performance.now();
    const read = await api.get('/practices');
    const write = await api.post('/practices', {});
    expect(performance.now() - t0).toBeLessThan(2_000);
    for (const res of [read, write]) {
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ error: 'work_busy', detail: 'Importazione in corso: riprovare tra poco.' });
    }
    // Outside Work too: a task is a write that would queue on the same lock, and be committed after the page had given up. Nothing is written.
    const task = await request(app).post('/api/tasks').set(authHeader(api.user)).send({ title: 'Un compito [PROVA]' });
    expect(task.status).toBe(503);
    expect(task.body).toMatchObject({ error: 'work_busy' });
    // A route that never reads the database still answers.
    expect((await request(app).get('/api/health')).status).toBe(200);
    release();
    const done = await applying;
    expect(done.status).toBe(200);
    // Only the import's practice: the refused requests wrote nothing, and the gate is open again.
    // The task of the refused request is not there (the database is read only once the import is done); a new one is accepted.
    expect(await prisma.task.count({ where: { userId: api.user.id, title: 'Un compito [PROVA]' } })).toBe(0);
    expect((await request(app).post('/api/tasks').set(authHeader(api.user)).send({ title: 'Un compito [PROVA]' })).status).toBe(201);
    expect(await prisma.workPractice.count()).toBe(1);
    expect((await api.post('/practices', {})).status).toBe(201);
    expect(await prisma.workPractice.count()).toBe(2);
  });

  it('takes for «too big» only the transaction that expired, not the wait to start one, nor any other error', () => {
    const named = (code: string, message: string) => Object.assign(new Error(message), { code });
    expect(isTransactionExpired(named('P2028', 'Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 30000 ms'))).toBe(true);
    expect(isTransactionExpired(named('P2028', 'Transaction API error: Transaction already closed: A query cannot be executed on a committed transaction.'))).toBe(true);
    expect(isTransactionExpired(named('P2028', 'Transaction API error: Unable to start a transaction in the given time.'))).toBe(false);
    expect(isTransactionExpired(named('P2002', 'Unique constraint failed'))).toBe(false);
    expect(isTransactionExpired(new Error('expired transaction'))).toBe(false);
    expect(isTransactionExpired(null)).toBe(false);
    expect(isTransactionExpired('P2028')).toBe(false);
  });
});
