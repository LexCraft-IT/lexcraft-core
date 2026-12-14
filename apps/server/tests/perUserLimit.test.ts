import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { MERLT_QUESTIONS_PER_HOUR, PRATICA_UPLOADS_PER_HOUR, perUserLimit } from '../src/middleware/rateLimiter';

/** The count of its own a costly route has (`perUserLimit`): per user, a 429 with Retry-After past it. */
function appWith(points: number, prefix: string) {
  const app = express();
  app.use((req, _res, next) => {
    const user = req.headers['x-test-user'];
    if (typeof user === 'string') req.user = { id: user } as typeof req.user;
    next();
  });
  app.post('/', perUserLimit(prefix, points, 3600), (_req, res) => void res.status(204).end());
  return app;
}

describe('perUserLimit', () => {
  it('lets a user through up to the limit, then answers 429 with Retry-After', async () => {
    const app = appWith(2, 'rl:test-per-user-a');
    expect((await request(app).post('/').set('x-test-user', 'u1')).status).toBe(204);
    const second = await request(app).post('/').set('x-test-user', 'u1');
    expect(second.status).toBe(204);
    expect(second.headers['ratelimit-limit']).toBe('2');
    const third = await request(app).post('/').set('x-test-user', 'u1');
    expect(third.status).toBe(429);
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('counts each user apart', async () => {
    const app = appWith(1, 'rl:test-per-user-b');
    expect((await request(app).post('/').set('x-test-user', 'u1')).status).toBe(204);
    expect((await request(app).post('/').set('x-test-user', 'u1')).status).toBe(429);
    expect((await request(app).post('/').set('x-test-user', 'u2')).status).toBe(204);
  });
});

describe('the costly routes have their count', () => {
  const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

  it('the assistant\'s question, its asynchronous twin and a refinement', () => {
    const experts = source('routes/merlt/experts.ts');
    for (const route of ["'/experts/query'", "'/experts/query/async'", "'/experts/refine'"]) {
      expect(experts).toContain(`router.post(${route}, authenticate, limitQuestions,`);
    }
    expect(MERLT_QUESTIONS_PER_HOUR).toBe(60);
  });

  it('a case\'s uploads, new versions and acts written as text', () => {
    const files = source('routes/praticaFiles.ts');
    expect(files).toContain('const uploads = [authenticate, limitUploads,');
    expect(files).toContain("router.post('/:dossierId/files/atto', [authenticate, limitUploads,");
    expect(files).toMatch(/router\.post\('\/:dossierId\/files', uploads,/);
    expect(files).toMatch(/router\.post\('\/:dossierId\/files\/:fileId\/versions', uploads,/);
    expect(PRATICA_UPLOADS_PER_HOUR).toBe(120);
  });
});
