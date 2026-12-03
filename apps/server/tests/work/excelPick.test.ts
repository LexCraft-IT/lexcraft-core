import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { AppError } from '../../src/middleware/errorHandler';
import { assertOpenPath, assertWorkbookPath, PATH_COPY, writeFileAtomic } from '../../src/work/excel/file';
import { REFUSALS } from '../../src/work/excel/read';
import { attachShellPicker, createShellPicker, detachShellPicker, PICK_TIMEOUT_MS, requestPick, type PickRequest } from '../../src/work/excel/pick';
import { MAX_SHELL_LINE, readShellLines } from '../../src/local/shellLines';

/**
 * The shell's pick channel and the one way Work writes the file it chose (spec §5.8, §5.10), with a fake stdin and stdout and a
 * temporary folder: pure, so it runs in the server job too.
 */

const ID = '3f2b8c1e-5a7d-4e90-8b1c-2d4e6f8a0b1c';
const OTHER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const REQUEST: PickRequest = { mode: 'save', name: 'LexCraft-registro-2026-12-03.xlsx', ext: 'xlsx', cancelled: 'Esportazione annullata.' };
const ABSOLUTE = path.join(os.tmpdir(), 'cartella', 'registro.xlsx');

/** What a rejected promise holds, as the status and the message a route would answer with. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { status: (error as AppError).statusCode, message: (error as AppError).message };
  }
  throw new Error('expected a refusal');
}

describe('the request line the server writes', () => {
  it('is LEXCRAFT_PICK with the id, the mode, the suggested name in base64 and the extension', () => {
    const lines: string[] = [];
    const picker = createShellPicker({ write: (line) => lines.push(line), newId: () => ID });
    void picker.request(REQUEST).catch(() => undefined);
    expect(lines).toEqual([`LEXCRAFT_PICK id=${ID} mode=save name=${b64(REQUEST.name)} ext=xlsx\n`]);
    expect(Buffer.from(/ name=(\S+) /.exec(lines[0])![1], 'base64').toString('utf8')).toBe('LexCraft-registro-2026-12-03.xlsx');
    expect(picker.pending()).toBe(true);
    picker.close();
  });

  it('encodes a name that is not ASCII as UTF-8', () => {
    const lines: string[] = [];
    const picker = createShellPicker({ write: (line) => lines.push(line), newId: () => ID });
    void picker.request({ ...REQUEST, name: 'Scadenzario – più è.xlsx' }).catch(() => undefined);
    expect(Buffer.from(/ name=(\S+) /.exec(lines[0])![1], 'base64').toString('utf8')).toBe('Scadenzario – più è.xlsx');
    picker.close();
  });
});

describe('an «open» request, for the import', () => {
  const OPEN: PickRequest = { mode: 'open', name: 'LexCraft-registro.xlsx', ext: 'xlsx', cancelled: 'Importazione annullata.' };

  it('writes mode=open on its line and takes the same answers', async () => {
    const lines: string[] = [];
    const picker = createShellPicker({ write: (line) => lines.push(line), newId: () => ID });
    const asked = picker.request(OPEN);
    expect(lines).toEqual([`LEXCRAFT_PICK id=${ID} mode=open name=${b64('LexCraft-registro.xlsx')} ext=xlsx\n`]);
    picker.handleLine(`pick id=${ID} path=${b64(ABSOLUTE)}`);
    await expect(asked).resolves.toBe(ABSOLUTE);
    const cancelled = picker.request(OPEN);
    picker.handleLine(`pick id=${ID} cancel`);
    expect(await refusal(cancelled)).toEqual({ status: 409, message: 'Importazione annullata.' });
  });

  it('names the reason for a macro or binary workbook, and the usual one for any other path that is not .xlsx', async () => {
    const reasonFor = async (name: string) => {
      const picker = createShellPicker({ write: () => undefined, newId: () => ID });
      const asked = picker.request(OPEN);
      picker.handleLine(`pick id=${ID} path=${b64(path.join(os.tmpdir(), name))}`);
      return (await refusal(asked)).message;
    };
    expect(await reasonFor('registro.xlsm')).toBe(REFUSALS.macro);
    expect(await reasonFor('registro.xlsb')).toBe(REFUSALS.binary);
    expect(await reasonFor('registro.xls')).toBe(REFUSALS.binary);
    expect(await reasonFor('registro.csv')).toBe(PATH_COPY);
    // The same names, as a request to save, are the usual refusal: only an open dialog has a reason to give.
    const saving = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = saving.request(REQUEST);
    saving.handleLine(`pick id=${ID} path=${b64(path.join(os.tmpdir(), 'registro.xlsm'))}`);
    expect((await refusal(asked)).message).toBe(PATH_COPY);
  });

  it('checks an absolute path of an .xlsx and nothing else', () => {
    expect(assertOpenPath(ABSOLUTE)).toBe(ABSOLUTE);
    for (const bad of ['', 'x.xlsx', path.join(os.tmpdir(), 'x.docx'), `${os.tmpdir()}${path.sep}..${path.sep}x.xlsx`, 42 as unknown, undefined as unknown]) expect(() => assertOpenPath(bad)).toThrow();
  });
});

describe('the shell\'s answer', () => {
  it('resolves with the path it chose, UTF-8 and all', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const chosen = path.join(os.tmpdir(), 'Università', 'registro 2026.xlsx');
    const asked = picker.request(REQUEST);
    expect(picker.handleLine(`pick id=${ID} path=${b64(chosen)}`)).toBe(true);
    await expect(asked).resolves.toBe(chosen);
    expect(picker.pending()).toBe(false);
  });

  it('accepts the line with a carriage return before its end', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = picker.request(REQUEST);
    picker.handleLine(`pick id=${ID} path=${b64(ABSOLUTE)}\r`);
    await expect(asked).resolves.toBe(ABSOLUTE);
  });

  it('ends a request with a 409 «Esportazione annullata.» on a cancel', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = picker.request(REQUEST);
    picker.handleLine(`pick id=${ID} cancel`);
    expect(await refusal(asked)).toEqual({ status: 409, message: 'Esportazione annullata.' });
    expect(picker.pending()).toBe(false);
  });

  it('ignores an answer for another id, and one that is not an answer at all', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = picker.request(REQUEST);
    expect(picker.handleLine(`pick id=${OTHER_ID} path=${b64(ABSOLUTE)}`)).toBe(true);
    for (const line of ['', 'hello', `pick id=${ID}`, `pick id=${ID} path=not base64!`, `PICK id=${ID} cancel`, `pick id=NOT-A-UUID cancel`, ` pick id=${ID} cancel`, `pick id=${ID} cancel extra`, `pick id=${ID.toUpperCase()} cancel`, `key=${'a'.repeat(64)} launch=x`]) {
      expect({ line, answer: picker.handleLine(line) }).toEqual({ line, answer: false });
    }
    expect(picker.pending()).toBe(true);
    picker.handleLine(`pick id=${ID} cancel`);
    await refusal(asked);
  });

  it('refuses a path that is not absolute, has a `..`, does not end in .xlsx, or is not base64 of UTF-8, and ends the request', async () => {
    const bad = ['registro.xlsx', 'cartella/registro.xlsx', path.join(os.tmpdir(), 'registro.xls'), path.join(os.tmpdir(), 'registro.xlsm'), path.join(os.tmpdir(), 'registro.xlsx.exe'), path.join(os.tmpdir(), '.xlsx'), `${os.tmpdir()}${path.sep}..${path.sep}registro.xlsx`, `${os.tmpdir()}/a/../registro.xlsx`, path.join(os.tmpdir(), 'x\0.xlsx'), ''];
    for (const chosen of bad) {
      const picker = createShellPicker({ write: () => undefined, newId: () => ID });
      const asked = picker.request(REQUEST);
      picker.handleLine(`pick id=${ID} path=${b64(chosen)}`);
      expect({ chosen, refusal: await refusal(asked) }).toEqual({ chosen, refusal: { status: 409, message: PATH_COPY } });
      expect(picker.pending()).toBe(false);
    }
    for (const encoded of ['AAAA', '/w==', b64(ABSOLUTE).replace(/=+$/, '')]) {
      const picker = createShellPicker({ write: () => undefined, newId: () => ID });
      const asked = picker.request(REQUEST);
      // «AAAA» is NULs, «/w==» a byte that is not UTF-8, and a path without its padding is not canonical base64.
      picker.handleLine(`pick id=${ID} path=${encoded}`);
      expect(await refusal(asked)).toEqual({ status: 409, message: PATH_COPY });
    }
  });

  it('never repeats the path, the name or the id in a message', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const chosen = path.join(os.tmpdir(), 'Rossi Mario', 'registro.txt');
    const asked = picker.request(REQUEST);
    picker.handleLine(`pick id=${ID} path=${b64(chosen)}`);
    const { message } = await refusal(asked);
    expect(message).not.toContain('Rossi');
    expect(message).not.toContain(ID);
  });
});

describe('one request at a time, and five minutes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses a second request while the first is pending, and serves it once the first is answered', async () => {
    const lines: string[] = [];
    const picker = createShellPicker({ write: (line) => lines.push(line), newId: () => ID });
    const first = picker.request(REQUEST);
    expect(await refusal(picker.request(REQUEST))).toEqual({ status: 409, message: 'Una scelta di file è già in corso: completarla o annullarla.' });
    // The refused one wrote nothing to the shell.
    expect(lines).toHaveLength(1);
    picker.handleLine(`pick id=${ID} path=${b64(ABSOLUTE)}`);
    await expect(first).resolves.toBe(ABSOLUTE);
    const third = picker.request(REQUEST);
    expect(lines).toHaveLength(2);
    picker.handleLine(`pick id=${ID} cancel`);
    await refusal(third);
  });

  it('ends a request nobody answered with a 409 «Nessun file scelto.» after five minutes, not before', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = picker.request(REQUEST);
    const outcome = refusal(asked);
    await vi.advanceTimersByTimeAsync(PICK_TIMEOUT_MS - 1);
    expect(picker.pending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toEqual({ status: 409, message: 'Nessun file scelto.' });
    expect(picker.pending()).toBe(false);
    expect(PICK_TIMEOUT_MS).toBe(300_000);
  });

  it('ignores a late answer, and accepts a new request after the timeout', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const first = refusal(picker.request(REQUEST));
    await vi.advanceTimersByTimeAsync(PICK_TIMEOUT_MS);
    await first;
    expect(picker.handleLine(`pick id=${ID} path=${b64(ABSOLUTE)}`)).toBe(true);
    expect(picker.pending()).toBe(false);
    const second = picker.request(REQUEST);
    expect(picker.pending()).toBe(true);
    picker.handleLine(`pick id=${ID} cancel`);
    await refusal(second);
  });

  it('does not run the timer after an answer', async () => {
    const picker = createShellPicker({ write: () => undefined, newId: () => ID });
    const asked = picker.request(REQUEST);
    picker.handleLine(`pick id=${ID} path=${b64(ABSOLUTE)}`);
    await asked;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers 503 when the shell\'s channel cannot be written, and is free again', async () => {
    let broken = true;
    const picker = createShellPicker({ write: () => { if (broken) throw new Error('EPIPE'); }, newId: () => ID });
    expect((await refusal(picker.request(REQUEST))).status).toBe(503);
    expect(picker.pending()).toBe(false);
    broken = false;
    const asked = picker.request(REQUEST);
    picker.handleLine(`pick id=${ID} cancel`);
    await refusal(asked);
  });
});

describe('the picker of the running server', () => {
  afterEach(() => detachShellPicker());

  it('refuses with a 503 when no shell is attached', async () => {
    detachShellPicker();
    expect((await refusal(requestPick(REQUEST))).status).toBe(503);
  });

  it('is the one a route asks, and ends the pending request when it is replaced or detached', async () => {
    const lines: string[] = [];
    const first = attachShellPicker((line) => lines.push(line));
    const asked = requestPick(REQUEST);
    expect(lines).toHaveLength(1);
    expect(first.pending()).toBe(true);
    attachShellPicker(() => undefined);
    expect(await refusal(asked)).toEqual({ status: 409, message: 'Esportazione annullata.' });
  });
});

describe('the stdin of the shell, after the launch line', () => {
  const read = (chunks: (string | Buffer)[], maxLine?: number) => {
    const input = new PassThrough();
    const lines: string[] = [];
    readShellLines(input, (line) => lines.push(line), maxLine);
    for (const chunk of chunks) input.write(chunk);
    return { input, lines };
  };

  it('reads whole lines, across chunks, with or without a carriage return', async () => {
    const { input, lines } = read(['pick id=1 can', 'cel\npick id=2 cancel\r\n', 'third\n', 'unfinished']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toEqual(['pick id=1 cancel', 'pick id=2 cancel', 'third']);
    input.end();
  });

  it('keeps a multi-byte character split across two chunks', async () => {
    const bytes = Buffer.from('pick path=Università/è€\n', 'utf8');
    const { lines } = read([bytes.subarray(0, 19), bytes.subarray(19, 22), bytes.subarray(22)]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toEqual(['pick path=Università/è€']);
  });

  it('drops a line longer than the limit to its end and goes on, never holding it', async () => {
    const { lines } = read(['x'.repeat(40), 'y'.repeat(40), '\nshort\n', `${'z'.repeat(11)}\nok\n`], 10);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toEqual(['short', 'ok']);
    expect(MAX_SHELL_LINE).toBe(65_536);
  });

  it('goes on after a handler that throws', async () => {
    const input = new PassThrough();
    const seen: string[] = [];
    readShellLines(input, (line) => {
      seen.push(line);
      if (line === 'bad') throw new Error('handler failed');
    });
    input.write('bad\ngood\n');
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual(['bad', 'good']);
  });

  it('leaves the end of the stream to whoever listens for it: «stdin end = stop» holds', async () => {
    const input = new PassThrough();
    const ended = vi.fn();
    const closed = vi.fn();
    input.once('end', ended);
    input.once('close', closed);
    readShellLines(input, () => undefined);
    input.write('a line\n');
    input.end();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('the path the shell chose', () => {
  it('is accepted when absolute, without `..`, ending in .xlsx in any case', () => {
    expect(assertWorkbookPath(ABSOLUTE)).toBe(ABSOLUTE);
    expect(assertWorkbookPath(path.join(os.tmpdir(), 'A B.XLSX'))).toContain('A B.XLSX');
    expect(assertWorkbookPath(path.join(os.tmpdir(), 'a.b.xlsx'))).toContain('a.b.xlsx');
  });

  it('is refused otherwise, with the fixed text', () => {
    for (const bad of ['', 'x.xlsx', './x.xlsx', '~/x.xlsx', path.join(os.tmpdir(), 'x.csv'), path.join(os.tmpdir(), 'x.xlsx '), path.join(os.tmpdir(), 'x.xlsx\n'), 'x'.repeat(5000), 42 as unknown, null as unknown, undefined as unknown]) {
      expect(() => assertWorkbookPath(bad)).toThrow(PATH_COPY);
    }
  });
});

describe('writing the file atomically', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-excel-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const bytes = (text: string) => new TextEncoder().encode(text);
  const leftovers = () => fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));

  it('creates the file with the bytes, and leaves no temporary file', () => {
    const target = path.join(dir, 'registro.xlsx');
    writeFileAtomic(target, bytes('new content'));
    expect(fs.readFileSync(target, 'utf8')).toBe('new content');
    expect(fs.readdirSync(dir)).toEqual(['registro.xlsx']);
  });

  it('replaces a regular file whole', () => {
    const target = path.join(dir, 'registro.xlsx');
    fs.writeFileSync(target, 'old content that is longer than the new one');
    writeFileAtomic(target, bytes('new'));
    expect(fs.readFileSync(target, 'utf8')).toBe('new');
    expect(fs.readdirSync(dir)).toEqual(['registro.xlsx']);
  });

  it('writes a large file in full', () => {
    const target = path.join(dir, 'big.xlsx');
    const big = Buffer.alloc(5_000_000, 7);
    writeFileAtomic(target, big);
    expect(fs.statSync(target).size).toBe(5_000_000);
    expect(fs.readFileSync(target).equals(big)).toBe(true);
  });

  it('leaves the old file untouched, and no temporary one, when the flush to disk fails', () => {
    const target = path.join(dir, 'registro.xlsx');
    fs.writeFileSync(target, 'old content');
    vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw Object.assign(new Error('EIO at /secret/client/path'), { code: 'EIO' });
    });
    let caught: unknown;
    try {
      writeFileAtomic(target, bytes('new content'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    // The message is fixed text: it names neither the error of the system nor a path.
    expect((caught as AppError).message).toBe('Scrittura del file non riuscita.');
    expect(fs.readFileSync(target, 'utf8')).toBe('old content');
    expect(leftovers()).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(['registro.xlsx']);
  });

  it('creates no file at all when the write fails and there was none', () => {
    const target = path.join(dir, 'registro.xlsx');
    vi.spyOn(fs, 'writeSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    });
    expect(() => writeFileAtomic(target, bytes('x'))).toThrow("Non c'è spazio sufficiente sul disco.");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('leaves the old file and no temporary one when the rename fails', () => {
    const target = path.join(dir, 'registro.xlsx');
    fs.writeFileSync(target, 'old content');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    });
    expect(() => writeFileAtomic(target, bytes('new content'))).toThrow('Il file è aperto in un altro programma: chiuderlo e riprovare.');
    expect(fs.readFileSync(target, 'utf8')).toBe('old content');
    expect(fs.readdirSync(dir)).toEqual(['registro.xlsx']);
  });

  it('refuses a folder that does not exist, and a target that is a folder', () => {
    expect(() => writeFileAtomic(path.join(dir, 'missing', 'registro.xlsx'), bytes('x'))).toThrow('La cartella scelta non esiste.');
    const asDirectory = path.join(dir, 'folder.xlsx');
    fs.mkdirSync(asDirectory);
    expect(() => writeFileAtomic(asDirectory, bytes('x'))).toThrow(PATH_COPY);
    expect(fs.readdirSync(asDirectory)).toEqual([]);
  });

  // File modes are POSIX only: Windows has none to keep.
  it.skipIf(process.platform === 'win32')('keeps the permissions of the file it replaces, and makes a new file private (0600)', () => {
    const target = path.join(dir, 'registro.xlsx');
    fs.writeFileSync(target, 'old');
    fs.chmodSync(target, 0o640);
    writeFileAtomic(target, bytes('new'));
    expect(fs.statSync(target).mode & 0o7777).toBe(0o640);
    expect(fs.readFileSync(target, 'utf8')).toBe('new');
    const readOnly = path.join(dir, 'sola-lettura.xlsx');
    fs.writeFileSync(readOnly, 'old');
    fs.chmodSync(readOnly, 0o444);
    writeFileAtomic(readOnly, bytes('new'));
    expect(fs.statSync(readOnly).mode & 0o7777).toBe(0o444);
    const fresh = path.join(dir, 'nuovo.xlsx');
    writeFileAtomic(fresh, bytes('x'));
    expect(fs.statSync(fresh).mode & 0o7777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('creates the temporary file private, whatever the umask', () => {
    const opened: { path: string; mode: unknown }[] = [];
    const open = fs.openSync.bind(fs);
    vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode | null) => {
      if (flags === 'wx') opened.push({ path: String(file), mode });
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    const previous = process.umask(0);
    try {
      writeFileAtomic(path.join(dir, 'registro.xlsx'), bytes('x'));
    } finally {
      process.umask(previous);
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].mode).toBe(0o600);
    expect(path.basename(opened[0].path)).toMatch(/^\.lexcraft-[0-9a-f]{16}\.tmp$/);
  });

  // Creating a symbolic link on Windows needs a privilege the CI runner may not give: the macOS job runs this one.
  it.skipIf(process.platform === 'win32')('never follows a symbolic link at the target: it is refused and what it points to is untouched', () => {
    const real = path.join(dir, 'real.xlsx');
    fs.writeFileSync(real, 'the linked file');
    const link = path.join(dir, 'link.xlsx');
    fs.symlinkSync(real, link);
    expect(() => writeFileAtomic(link, bytes('new content'))).toThrow('Il file scelto è un collegamento: sceglierne uno vero.');
    expect(fs.readFileSync(real, 'utf8')).toBe('the linked file');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(leftovers()).toEqual([]);
    // A dangling link is a link too.
    const dangling = path.join(dir, 'dangling.xlsx');
    fs.symlinkSync(path.join(dir, 'nowhere.xlsx'), dangling);
    expect(() => writeFileAtomic(dangling, bytes('x'))).toThrow('collegamento');
    expect(fs.existsSync(path.join(dir, 'nowhere.xlsx'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('does not write through a link made between the check and the rename: the rename replaces the link', () => {
    const real = path.join(dir, 'real.xlsx');
    fs.writeFileSync(real, 'the linked file');
    const target = path.join(dir, 'registro.xlsx');
    const rename = fs.renameSync.bind(fs);
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      fs.symlinkSync(real, to as string);
      rename(from, to);
    });
    // The link appears after the last check, at the very moment of the rename: the rename replaces the link, it never
    // writes through it, so what the link pointed to is untouched and the target is a regular file with the new content.
    expect(() => writeFileAtomic(target, bytes('new content'))).not.toThrow();
    expect(fs.readFileSync(real, 'utf8')).toBe('the linked file');
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('new content');
  });
});
