import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app, authHeader, createTestUser, onLocalFile, request } from './support';

const SERVER = path.resolve(__dirname, '../..');

describe('where /api/work answers (spec §7.1)', () => {
  // The server job: the app as the online server builds it, with no LEXCRAFT_MODE=local, has no such route.
  it.skipIf(onLocalFile)('does not exist online: an authenticated request gets the 404 of an unknown route', async () => {
    const user = await createTestUser('online-work');
    for (const route of ['/api/work/status', '/api/work/classes', '/api/work/practices', '/api/work/views/week', '/api/work/excel']) {
      const res = await request(app).get(route).set(authHeader(user));
      expect({ route, status: res.status }).toEqual({ route, status: 404 });
    }
    expect((await request(app).post('/api/work/practices').set(authHeader(user)).send({})).status).toBe(404);
    expect((await request(app).post('/api/work/excel/export').set(authHeader(user)).send({})).status).toBe(404);
  });

  // In both jobs: the mount is conditional on the local mode, by a loose require, and the router is never imported online.
  it('is mounted by app.ts only under LEXCRAFT_MODE=local', () => {
    const source = readFileSync(path.join(SERVER, 'src/app.ts'), 'utf8');
    const mounts = source.split('\n').filter((line) => line.includes('/api/work'));
    expect(mounts.filter((line) => line.trimStart().startsWith('if (LOCAL_MODE) app.use('))).toHaveLength(1);
    expect(mounts.filter((line) => !line.trimStart().startsWith('//'))).toHaveLength(1);
    expect(source).toContain("const LOCAL_MODE = process.env.LEXCRAFT_MODE === 'local';");
    expect(source).not.toMatch(/from '\.\/work\//);
    const seam = readFileSync(path.join(SERVER, 'src/local/work.ts'), 'utf8');
    expect(seam).toContain("require('../work/router')");
    expect(seam).toContain("require('../work/excel/pick')");
    expect(seam).not.toMatch(/^import .* from '\.\.\/work\//m);
  });

  it.skipIf(!onLocalFile)('answers in the desktop app\'s local mode', async () => {
    const user = await createTestUser('local-work');
    expect((await request(app).get('/api/work/status').set(authHeader(user))).status).toBe(200);
    expect((await request(app).get('/api/work/nowhere').set(authHeader(user))).status).toBe(404);
  });
});
