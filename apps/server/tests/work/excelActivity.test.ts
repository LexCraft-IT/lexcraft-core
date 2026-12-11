import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ACTIVITY } from '../../src/work/activity';
import { SHEETS } from '../../src/work/excel/layout';
import { detachShellPicker } from '../../src/work/excel/pick';
import { REFUSALS, refusalCode } from '../../src/work/excel/read';
import { EXCEL_REFUSALS } from '../../src/work/excel/refusals';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { fixClock, handEvent, lawyer, made, onLocalFile, prisma, resetClockAfterEach, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

/**
 * The typed events of the workbook (`src/work/excel/record.ts`): one for each export, preview and import, however it ends,
 * with counts and closed names. The values of the file, its name and its folder are never in one.
 */

resetClockAfterEach();
afterEach(() => {
  if (!onLocalFile) return;
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

const CANARY = 'CANARIO';

type Shell = ReturnType<typeof fakeShell>;
/** Asks `route`, answers the dialog (a path, or a cancel) and gives the response. */
async function ask(api: Lawyer, shell: Shell, route: string, body: unknown, target: string | null) {
  const before = shell.lines.length;
  const answered = api.post(route, body).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  if (target === null) shell.cancel();
  else shell.choose(target);
  return answered;
}
function fileOf(bytes: Uint8Array): string {
  const folder = path.join(tempFolder(), `${CANARY}-cartella`);
  fs.mkdirSync(folder);
  const file = path.join(folder, `${CANARY}-file.xlsx`);
  fs.writeFileSync(file, bytes);
  return file;
}
const events = async (type: string) => (await prisma.workActivity.findMany({ where: { type }, orderBy: { createdAt: 'asc' } })).map((row) => row.data as Record<string, unknown>);

describe('the names of a refusal', () => {
  it('cover every text a file is refused with, and every sheet of the layout has its count', () => {
    for (const text of Object.values(REFUSALS)) expect(EXCEL_REFUSALS).toContain(refusalCode(text));
    const rows = Object.fromEntries(SHEETS.map((sheet) => [sheet.id, 1]));
    expect(ACTIVITY.excel_exported.schema.safeParse({ result: 'done', includeLog: true, rows, bytes: 1, ms: 1 }).success).toBe(true);
    expect(ACTIVITY.excel_exported.schema.safeParse({ result: 'done', includeLog: true, rows, bytes: 1, ms: 1, name: 'x' }).success).toBe(false);
    expect(ACTIVITY.excel_exported.schema.safeParse({ result: 'Esportazione annullata.', includeLog: true, rows, bytes: 1, ms: 1 }).success).toBe(false);
  });
});

describe.skipIf(!onLocalFile)('the typed events of the workbook', () => {
  it('records an export done, cancelled and refused, with the rows of each sheet', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, { notes: CANARY });
    await handEvent(api, proceeding.code, '2027-03-10', { title: CANARY });
    const shell = fakeShell();
    expect((await ask(api, shell, '/excel/export', { includeLog: true }, path.join(tempFolder(), `${CANARY}.xlsx`))).status).toBe(200);
    const cancelled = await ask(api, shell, '/excel/export', {}, null);
    expect(cancelled.status).toBe(409);
    expect(cancelled.body).toEqual({ detail: 'Esportazione annullata.', error: 'excel_cancelled' });
    expect((await ask(api, shell, '/excel/export', {}, path.join(tempFolder(), CANARY, 'x.xlsx'))).body.error).toBe('excel_missing');

    const recorded = await events('excel_exported');
    expect(recorded.map((data) => data.result)).toEqual(['done', 'excel_cancelled', 'excel_missing']);
    expect(recorded[0]).toMatchObject({ includeLog: true, rows: { practices: 1, proceedings: 1, events: 1, diary: 0 } });
    expect(recorded[0].bytes).toBeGreaterThan(0);
    expect(recorded[1]).toMatchObject({ includeLog: false, rows: {}, bytes: 0, ms: 0 });
    expect(JSON.stringify(recorded)).not.toContain(CANARY);
  });

  it('records a preview and its import under one random id, with what each sheet does and the fields that change', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10', { type: 'check', title: 'Controllo' });
    const file = fileOf(
      writeWorkbook({
        practices: [{ code: practice.code, notes: CANARY }, { code: 'P-002', notes: CANARY }],
        events: [{ code: event.code, proceeding: proceeding.code, type: 'check', title: CANARY, date: '2027-03-10', status: 'done' }, { code: null, proceeding: proceeding.code, type: 'check', title: CANARY, date: '2027-03-11' }],
      }),
    );
    const res = await ask(api, fakeShell(), '/excel/import/preview', {}, file);
    expect(res.body.canApply).toBe(true);
    const [shown] = await events('excel_import_previewed');
    expect(shown).toMatchObject({ result: 'done', preview: res.body.previewId, canApply: true, blocking: 0, unreadableSheets: 0, nextChecks: 0, bytes: fs.statSync(file).size });
    expect(shown.sheets).toMatchObject({ practices: { create: 1, update: 1 }, events: { update: 1, invalid: 1 } });
    expect(shown.fieldsChanged).toMatchObject({ 'practice.notes': 1, 'event.title': 1, 'event.status': 1 });

    const applied = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    expect(applied.status).toBe(200);
    const [done] = await events('excel_imported');
    expect(done).toMatchObject({ result: 'done', preview: res.body.previewId, created: applied.body.created, updated: applied.body.updated, invalid: 1, conflict: 0, nextChecks: 0 });

    // The same id again: no preview is held, and the event does not repeat what was asked.
    const again = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    expect(again.status).toBe(404);
    expect(again.body.error).toBe('excel_preview_gone');
    expect((await events('excel_imported'))[1]).toMatchObject({ result: 'excel_preview_gone', preview: null, created: 0 });
    expect(JSON.stringify(await prisma.workActivity.findMany())).not.toContain(CANARY);
  });

  it('records the apply of a preview left for weeks', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const res = await ask(api, fakeShell(), '/excel/import/preview', {}, fileOf(writeWorkbook({ practices: [{ code: practice.code, notes: CANARY }] })));
    fixClock(new Date(Date.now() + 30 * 86_400_000).toISOString());
    expect((await api.post(`/excel/import/${res.body.previewId}/apply`, {})).status).toBe(404);
    expect(await events('excel_imported')).toEqual([expect.objectContaining({ result: 'excel_preview_gone', preview: res.body.previewId, heldMs: 86_400_000 })]);
  });

  it('records a file that is refused, a dialog closed, and an import the register has moved past', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const shell = fakeShell();
    expect((await ask(api, shell, '/excel/import/preview', {}, fileOf(new TextEncoder().encode(CANARY)))).body.error).toBe('excel_not_workbook');
    expect((await ask(api, shell, '/excel/import/preview', {}, null)).body.error).toBe('excel_cancelled');
    const previews = await events('excel_import_previewed');
    expect(previews.map((data) => [data.result, data.preview, data.bytes])).toEqual([['excel_not_workbook', null, CANARY.length], ['excel_cancelled', null, 0]]);

    const res = await ask(api, shell, '/excel/import/preview', {}, fileOf(writeWorkbook({ practices: [{ code: practice.code, notes: CANARY }] })));
    expect((await api.post('/practices', {})).status).toBe(201);
    const stale = await api.post(`/excel/import/${res.body.previewId}/apply`, {});
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('excel_preview_stale');
    expect(await events('excel_imported')).toEqual([expect.objectContaining({ result: 'excel_preview_stale', preview: res.body.previewId, created: 0, updated: 0 })]);
    expect(JSON.stringify(await prisma.workActivity.findMany())).not.toContain(CANARY);
  });
});
