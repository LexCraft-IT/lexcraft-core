import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderRootProblem } from '../../src/local/main';

/**
 * Which folder the shell may give as the practice folder (`LEXCRAFT_FOLDER_DIR`, the contract in src/local/main.ts): never
 * the filesystem root, the data folder, a folder inside it, or one that holds it, and always an absolute path.
 */
const DATA = path.resolve(path.sep, 'Users', 'lawyer', 'LexCraft', 'data');

describe('the practice folder the shell gives', () => {
  it('accepts a folder of its own, beside the data folder or elsewhere', () => {
    expect(folderRootProblem(path.resolve(path.sep, 'Users', 'lawyer', 'Documenti', 'LexCraft'), DATA)).toBeNull();
    expect(folderRootProblem(`${DATA}-pratiche`, DATA)).toBeNull();
  });

  it('refuses a relative path, the filesystem root, the data folder, a folder inside it and one around it', () => {
    expect(folderRootProblem('cartella/relativa', DATA)).toMatch(/not absolute/);
    expect(folderRootProblem(path.parse(DATA).root, DATA)).toMatch(/filesystem root/);
    expect(folderRootProblem(DATA, DATA)).toMatch(/data folder/);
    expect(folderRootProblem(path.join(DATA, 'pratiche'), DATA)).toMatch(/data folder/);
    expect(folderRootProblem(path.dirname(DATA), DATA)).toMatch(/data folder/);
    expect(folderRootProblem(path.join(DATA, '..', 'data', '.'), DATA)).toMatch(/data folder/);
  });

  it('sees through links and, where the filesystem ignores case, through other letters', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-root-'));
    try {
      const data = path.join(base, 'Dati');
      fs.mkdirSync(data);
      const link = path.join(base, 'ponte');
      fs.symlinkSync(data, link, process.platform === 'win32' ? 'junction' : 'dir');
      expect(folderRootProblem(path.join(link, 'pratiche'), data)).toMatch(/data folder/);
      if (process.platform === 'win32' || process.platform === 'darwin') expect(folderRootProblem(path.join(base, 'DATI', 'pratiche'), data)).toMatch(/data folder/);
      expect(folderRootProblem(path.join(base, 'Pratiche'), data)).toBeNull();
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('names no path in what it says', () => {
    for (const dir of [DATA, path.join(DATA, 'x'), path.dirname(DATA), 'relativa']) expect(folderRootProblem(dir, DATA) ?? '').not.toContain('lawyer');
  });
});
