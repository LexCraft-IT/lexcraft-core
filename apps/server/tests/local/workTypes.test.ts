import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * `src/work/` is out of the online type check (`tsconfig.json`: the online build runs without the local client) and is
 * checked here against the client generated from the local schema (`tsconfig.work.json`), in the server job and in
 * the local job alike. `npm run typecheck:work` runs the same.
 */
const SERVER = path.resolve(__dirname, '../..');

describe('src/work/ against the local client', () => {
  it('type-checks (tsconfig.work.json)', () => {
    const tsc = path.join(path.dirname(createRequire(path.join(SERVER, 'package.json')).resolve('typescript/package.json')), 'bin/tsc');
    const run = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.work.json'], { cwd: SERVER, encoding: 'utf8' });
    expect({ status: run.status, output: `${run.stdout}${run.stderr}`.trim() }).toEqual({ status: 0, output: '' });
  }, 120_000);

  it('is left out of the online type check', () => {
    const config = JSON.parse(readFileSync(path.join(SERVER, 'tsconfig.json'), 'utf8')) as { exclude: string[] };
    expect(config.exclude).toContain('src/work');
  });
});
