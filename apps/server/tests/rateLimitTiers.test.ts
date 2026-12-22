import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

/**
 * The limits a signed-in user meets: the online ones, and the wider ones of the desktop app's local mode, where the
 * window and the AI applications share one user's count. The mode is read when the module loads, as `app.ts` reads it.
 */
async function limitsIn(mode: string): Promise<{ read: string; write: string; anonymous: string }> {
  vi.stubEnv('LEXCRAFT_MODE', mode);
  vi.resetModules();
  const { globalRateLimiter, writeRateLimiter } = await import('../src/middleware/rateLimiter');
  const app = express();
  app.use((req, _res, next) => {
    if (req.headers['x-test-user']) req.user = { id: 'rate-limit-tiers' } as typeof req.user;
    next();
  });
  app.get('/', globalRateLimiter, (_req, res) => void res.end());
  app.post('/', writeRateLimiter, (_req, res) => void res.end());
  const limit = async (call: request.Test) => (await call).headers['ratelimit-limit'];
  return {
    read: await limit(request(app).get('/').set('x-test-user', '1')),
    write: await limit(request(app).post('/').set('x-test-user', '1')),
    anonymous: await limit(request(app).get('/')),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('the limits a minute', () => {
  it('are 300 requests and 200 writes online', async () => {
    expect(await limitsIn('')).toEqual({ read: '300', write: '200', anonymous: '100' });
  });

  it('are 1500 requests and 1000 writes in local mode, still a limit', async () => {
    expect(await limitsIn('local')).toEqual({ read: '1500', write: '1000', anonymous: '100' });
  });
});
