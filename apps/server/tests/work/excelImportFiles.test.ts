import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { PATH_COPY } from '../../src/work/excel/file';
import { detachShellPicker } from '../../src/work/excel/pick';
import { MAX_ENTRIES, MAX_FILE_BYTES, MAX_INFLATED_BYTES, REFUSALS } from '../../src/work/excel/read';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { lawyer, onLocalFile, prisma, type Lawyer } from './support';
import { b64, cleanFolders, craft, fakeShell, rewrite, tempFolder, textRow, wait } from './support.excel';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const { clearHeldPreview } = onLocalFile ? await import('../../src/work/excel/import') : ({} as typeof import('../../src/work/excel/import'));

/**
 * What the import refuses before it plans anything (spec §5.2, §5.8, §5.9): the file the shell hands over, as the shell hands it
 * over, and the page's attempts to name a path. Files made in the test, in folders of their own, never a firm's file.
 */

afterEach(() => {
  detachShellPicker();
  clearHeldPreview();
  cleanFolders();
});

const GOOD = () => writeWorkbook({ practices: [{ code: 'P-001', notes: 'Cliente Alfa' }] });

/** Answers the shell's «Open» dialog with `target`, whatever it is. */
async function previewAt(api: Lawyer, shell: ReturnType<typeof fakeShell>, target: string) {
  const before = shell.lines.length;
  const answered = api.post('/excel/import/preview', {}).then((res) => res);
  await wait(() => shell.lines.length === before + 1, 'the pick line');
  shell.choose(target);
  return answered;
}

async function previewOfBytes(api: Lawyer, shell: ReturnType<typeof fakeShell>, bytes: Uint8Array, name = 'da-importare.xlsx') {
  const file = path.join(tempFolder(), name);
  fs.writeFileSync(file, bytes);
  return previewAt(api, shell, file);
}

describe.skipIf(!onLocalFile)('the path of the file to import', () => {
  it('is refused as the shell\'s answer when it is not an .xlsx, with the reason for a macro or binary workbook', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = tempFolder();
    const refuse = async (target: string) => {
      const res = await previewAt(api, shell, target);
      expect(res.status).toBe(409);
      return res.body.detail as string;
    };
    expect(await refuse(path.join(dir, 'registro.xlsm'))).toBe(REFUSALS.macro);
    expect(await refuse(path.join(dir, 'REGISTRO.XLSM'))).toBe(REFUSALS.macro);
    expect(await refuse(path.join(dir, 'registro.xlsb'))).toBe(REFUSALS.binary);
    expect(await refuse(path.join(dir, 'registro.xls'))).toBe(REFUSALS.binary);
    expect(await refuse(path.join(dir, 'registro.csv'))).toBe(PATH_COPY);
    expect(await refuse(path.join(dir, 'registro.xlsx.exe'))).toBe(PATH_COPY);
    expect(await refuse('registro.xlsx')).toBe(PATH_COPY);
    expect(await refuse(`${dir}${path.sep}..${path.sep}registro.xlsx`)).toBe(PATH_COPY);
  });

  it('is refused when the file is not there, is a folder, or is a symbolic link; and what the link points to is not read', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const dir = tempFolder();
    expect((await previewAt(api, shell, path.join(dir, 'non-c-e.xlsx'))).body.detail).toBe('Il file scelto non esiste.');
    fs.mkdirSync(path.join(dir, 'cartella.xlsx'));
    expect((await previewAt(api, shell, path.join(dir, 'cartella.xlsx'))).body.detail).toBe(PATH_COPY);
    if (process.platform !== 'win32') {
      const real = path.join(dir, 'vero.xlsx');
      fs.writeFileSync(real, GOOD());
      fs.symlinkSync(real, path.join(dir, 'collegamento.xlsx'));
      const res = await previewAt(api, shell, path.join(dir, 'collegamento.xlsx'));
      expect(res.status).toBe(409);
      expect(res.body.detail).toBe('Il file scelto è un collegamento: sceglierne uno vero.');
      fs.symlinkSync(path.join(dir, 'altrove.xlsx'), path.join(dir, 'pendente.xlsx'));
      expect((await previewAt(api, shell, path.join(dir, 'pendente.xlsx'))).status).toBe(409);
    }
  });

  it('is refused as not available when it has no bytes, which is what a file kept online-only by a sync client looks like', async () => {
    const api = await lawyer();
    const res = await previewOfBytes(api, fakeShell(), new Uint8Array(0));
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe(REFUSALS.empty);
    expect(res.body.detail).toContain('non è disponibile');
    // Not an empty workbook: no preview exists, no row would look deleted.
    expect(res.body.previewId).toBeUndefined();
  });

  it('is refused over 20 MB without being read into a workbook', async () => {
    const api = await lawyer();
    const res = await previewOfBytes(api, fakeShell(), new Uint8Array(MAX_FILE_BYTES + 1));
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe(REFUSALS.tooBig);
  });

  it('is read once: the file may change or go after the preview, and the apply holds to what was shown', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const file = path.join(tempFolder(), 'registro.xlsx');
    fs.writeFileSync(file, GOOD());
    const res = await previewAt(api, shell, file);
    expect(res.status).toBe(200);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    expect(res.body.file.sha256).toBe(sha);
    fs.writeFileSync(file, writeWorkbook({ practices: [{ code: 'P-099', notes: 'Altro' }] }));
    expect((await api.post(`/excel/import/${res.body.previewId}/apply`, {})).status).toBe(200);
    expect(await prisma.workPractice.count({ where: { code: 'P-001' } })).toBe(1);
    expect(await prisma.workPractice.count({ where: { code: 'P-099' } })).toBe(0);
    // The import never writes the file it reads.
    expect(fs.readFileSync(file).equals(Buffer.from(writeWorkbook({ practices: [{ code: 'P-099', notes: 'Altro' }] })))).toBe(true);
  });
});

describe.skipIf(!onLocalFile)('the content of the file to import', () => {
  // The tables are emptied before each test: a lawyer lasts one test.
  let api: Lawyer | null = null;
  beforeEach(() => {
    api = null;
  });
  const refuses = async (bytes: Uint8Array, reason: string) => {
    api ??= await lawyer();
    const res = await previewOfBytes(api, fakeShell(), bytes);
    expect({ status: res.status, detail: res.body.detail }).toEqual({ status: 409, detail: reason });
    expect(await prisma.workPractice.count()).toBe(0);
  };

  it('refuses what is not a workbook, an old .xls and a macro workbook renamed .xlsx, each with its reason', async () => {
    await refuses(new TextEncoder().encode('Codice;Cliente\nP-001;Rossi'), REFUSALS.notZip);
    await refuses(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), REFUSALS.binary);
    await refuses(craft({ sheets: [['Pratiche', textRow(1, ['Codice'])]], extraParts: { 'xl/vbaProject.bin': new Uint8Array([1]) } }), REFUSALS.macro);
  });

  it('refuses a document type definition and an external entity, whatever part holds it', async () => {
    const xxe = '<!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>';
    const bad = rewrite(GOOD(), (parts) => {
      const xml = new TextDecoder().decode(parts['xl/worksheets/sheet1.xml']);
      parts['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(xml.replace('?>', `?>\n${xxe}`).replace('Cliente Alfa', '&xxe;'));
    });
    await refuses(bad, REFUSALS.dtd);
  });

  it('refuses a zip bomb of too many entries and one that is more than 200 MB once inflated', async () => {
    const many: Record<string, Uint8Array> = {};
    for (let at = 0; at <= MAX_ENTRIES; at += 1) many[`bomb/${at}.txt`] = new Uint8Array([120]);
    await refuses(zipSync(many, { level: 0 }), REFUSALS.entries);
    await refuses(zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(MAX_INFLATED_BYTES + 1024) }, { level: 1 }), REFUSALS.inflated);
  }, 60_000);
});

describe.skipIf(!onLocalFile)('the shell\'s dialog for the import', () => {
  it('ends with a 409 «Importazione annullata.» on a cancel, and the preview is not made', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const answered = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    shell.cancel();
    const res = await answered;
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe('Importazione annullata.');
  });

  it('ends with a 409 «Nessun file scelto.» when nobody answers in time, and refuses a second request while one waits', async () => {
    const api = await lawyer();
    const shell = fakeShell({ timeoutMs: 400 });
    const first = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    const second = await api.post('/excel/import/preview', {});
    expect(second.status).toBe(409);
    expect(second.body.detail).toBe('Una scelta di file è già in corso: completarla o annullarla.');
    expect(shell.lines).toHaveLength(1);
    const res = await first;
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe('Nessun file scelto.');
    // An export and an import share the one channel: the export too waits its turn.
    const exporting = api.post('/excel/export', {}).then((out) => out);
    await wait(() => shell.lines.length === 2, 'the second pick line');
    expect((await api.post('/excel/import/preview', {})).status).toBe(409);
    shell.cancel();
    expect((await exporting).status).toBe(409);
  });

  it('answers 503 when there is no shell to ask', async () => {
    const api = await lawyer();
    detachShellPicker();
    expect((await api.post('/excel/import/preview', {})).status).toBe(503);
  });

  it('never takes a path from the page: a path anywhere in the body or the query is a 400, nothing is asked, nothing is read', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const file = path.join(tempFolder(), 'dalla-pagina.xlsx');
    fs.writeFileSync(file, GOOD());
    for (const body of [{ path: file }, { file }, { filePath: file }, { target: file }, { source: file }, { name: file }, { includeLog: true }, [file], file]) {
      const res = await api.post('/excel/import/preview', body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    expect((await api.post(`/excel/import/preview?path=${encodeURIComponent(file)}`, {})).status).toBe(400);
    // The apply names a preview and nothing else.
    const id = crypto.randomUUID();
    expect((await api.post(`/excel/import/${id}/apply`, { path: file })).status).toBe(400);
    expect((await api.post(`/excel/import/${id}/apply?path=${encodeURIComponent(file)}`, {})).status).toBe(400);
    expect(shell.lines).toEqual([]);
    expect(await prisma.workPractice.count()).toBe(0);
  });

  it('writes a pick line with mode=open and a hint, no client name; the answer is the same as for a save', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const answered = api.post('/excel/import/preview', {}).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    const { id, mode, name } = shell.pick();
    expect(mode).toBe('open');
    expect(shell.lines[0]).toBe(`LEXCRAFT_PICK id=${id} mode=open name=${b64(name)} ext=xlsx\n`);
    expect(name).toBe('LexCraft-registro.xlsx');
    const file = path.join(tempFolder(), 'registro.xlsx');
    fs.writeFileSync(file, GOOD());
    expect(shell.picker.handleLine(`pick id=${id} path=${b64(file)}`)).toBe(true);
    expect((await answered).status).toBe(200);
  });
});
