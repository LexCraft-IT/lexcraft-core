import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderDocument } from '../../src/work/folder/frontMatter';
import { readRegular } from '../../src/work/folder/safeRead';

/**
 * Reading a file of the practice folder that anyone may have changed (the attack review of #796): no link, no second name
 * of a file elsewhere, no FIFO, never past a bound; and the text of a document is trimmed in linear time.
 */
const made: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-read-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const codeOf = async (promise: Promise<unknown>) => promise.then(() => 'read', (error: NodeJS.ErrnoException) => error.code);

describe('readRegular', () => {
  it('reads a regular file, and refuses one past the bound however it grew', async () => {
    const dir = temp();
    const file = path.join(dir, 'a.md');
    fs.writeFileSync(file, 'testo');
    expect(await readRegular(file)).toBe('testo');
    fs.writeFileSync(file, 'x'.repeat(2048));
    expect(await codeOf(readRegular(file, { maxBytes: 1024 }))).toBe('ETOOBIG');
  });

  it('never reads through a link or a second name of a file outside', async () => {
    const dir = temp();
    const outside = path.join(temp(), 'segreto.txt');
    fs.writeFileSync(outside, 'SEGRETO');
    const hard = path.join(dir, 'duro.md');
    fs.linkSync(outside, hard);
    expect(await codeOf(readRegular(hard))).toBe('ELINK');
    if (process.platform === 'win32') return;
    const soft = path.join(dir, 'link.md');
    fs.symlinkSync(outside, soft);
    expect(await codeOf(readRegular(soft))).toBe('ELINK');
  });

  it.skipIf(process.platform === 'win32')('does not wait on a FIFO', async () => {
    const fifo = path.join(temp(), 'tubo.md');
    execFileSync('mkfifo', [fifo]);
    const started = Date.now();
    expect(await codeOf(readRegular(fifo))).toBe('ENOTFILE');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('renderDocument', () => {
  it('trims a megabyte of spaces in linear time', () => {
    const started = Date.now();
    expect(renderDocument({ a: 1 }, `${' '.repeat(1024 * 1024)}x${' '.repeat(1024 * 1024)}`)).toContain('x\n');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
