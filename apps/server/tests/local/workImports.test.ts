import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Work in three levels is local-only code (spec §1): nothing outside `src/local/`, `src/work/` and the tests imports
 * `src/work/`. The online server never loads it, and `tsconfig.json` leaves it out. The scan reads every import
 * (`from`, `require`, dynamic `import`) of the other files in `src/` and `scripts/` and resolves it.
 */
const SERVER = path.resolve(__dirname, '../..');
const WORK = path.join(SERVER, 'src/work');

/** The module specifiers a source file names. */
function specifiers(source: string): string[] {
  return [...source.matchAll(/\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/** Whether a file at `from` imports something inside `src/work/`. */
function importsWork(from: string, source: string, work = WORK): boolean {
  return specifiers(source).some((spec) => {
    if (!spec.startsWith('.')) return false;
    const target = path.resolve(path.dirname(from), spec);
    return target === work || target.startsWith(work + path.sep);
  });
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' || entry.name === 'node_modules' ? [] : sources(full);
    return /\.(?:[cm]?[jt]s|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('who imports src/work/', () => {
  it('finds an import of src/work in each form, and none in an unrelated one', () => {
    const from = path.join(SERVER, 'src/app.ts');
    expect(importsWork(from, `import { workDb } from './work/db';`)).toBe(true);
    expect(importsWork(from, `import './work'`)).toBe(true);
    expect(importsWork(from, `const m = require('./work/router');`)).toBe(true);
    expect(importsWork(from, `const m = await import("./work/router");`)).toBe(true);
    expect(importsWork(path.join(SERVER, 'src/tasks/tasks.ts'), `import { x } from '../work/service/events';`)).toBe(true);
    expect(importsWork(from, `import { x } from './workflow/db';`)).toBe(false);
    expect(importsWork(from, `import { x } from 'work';`)).toBe(false);
    expect(importsWork(from, `import { x } from './local/main';`)).toBe(false);
  });

  it('is done by nothing outside src/local/, src/work/ and the tests', () => {
    const allowed = [path.join(SERVER, 'src/local'), WORK].map((dir) => dir + path.sep);
    const files = [...sources(path.join(SERVER, 'src')), ...sources(path.join(SERVER, 'scripts'))]
      .filter((file) => !allowed.some((dir) => file.startsWith(dir)));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((file) => importsWork(file, readFileSync(file, 'utf8'))).map((file) => path.relative(SERVER, file));
    expect(offenders).toEqual([]);
  });
});
