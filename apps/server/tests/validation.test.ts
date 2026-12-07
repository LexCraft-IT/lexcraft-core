import { describe, it, expect, vi } from 'vitest';
import { z, ZodError } from 'zod';
import { issueMessage, validationDetail } from '../src/middleware/errorHandler';
import { request, app, createTestUser, authHeader } from './helpers';

/**
 * Every write endpoint validates its body with `schema.parse()` — 41 call sites
 * across 13 controllers — and Zod throws on a bad one. The central error
 * handler only knew `AppError`, so all 41 answered 500 "Internal server error":
 * a mistake the CALLER made, reported as a server fault, with no indication of
 * which field was wrong. The frontend renders `detail` straight to the user, so
 * a lawyer typing a short password was told the server had broken.
 *
 * These pin the 400, the field names, and that nothing else changed status.
 */
describe('malformed request bodies', () => {
  it('answers 400, not 500, and names the missing fields', async () => {
    const res = await request(app).post('/api/auth/login').send({});

    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/email/);
    expect(res.body.detail).toMatch(/password/);
  });

  it('names a field once even when it breaks several rules', async () => {
    // A short password fails both the length check and the complexity regex.
    // Ungrouped, `detail` read "password (...), password (...)".
    const res = await request(app).post('/api/auth/register').send({
      email: 'grouping@test.local',
      username: 'grouping',
      password: 'x',
    });

    expect(res.status).toBe(400);
    expect(res.body.detail.match(/password \(/g)).toHaveLength(1);
    // The structured form still carries every violation separately.
    expect(res.body.errors.filter((e: { field: string }) => e.field === 'password').length)
      .toBeGreaterThan(1);
  });

  it('reports the rule that was broken, not just the field', async () => {
    // The case found in production: a password below the minimum length.
    const res = await request(app).post('/api/auth/register').send({
      email: 'someone@test.local',
      username: 'someone',
      password: 'x',
    });

    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/password/);
    expect(res.body.errors).toContainEqual(
      expect.objectContaining({ field: 'password' }),
    );
  });

  it('covers authenticated writes too, not only the auth endpoints', async () => {
    const user = await createTestUser('validation-user');

    const res = await request(app)
      .post('/api/dossiers')
      .set(authHeader(user))
      .send({ name: '' }); // min(1)

    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/name/);
  });

  it('keeps `detail` a string, which is what the frontend renders', async () => {
    const res = await request(app).post('/api/auth/login').send({});

    // Pinned together with the 400 on purpose: the old 500 also returned a
    // string ("Internal server error"), so the type alone proves nothing.
    // services/api.ts renders `detail` verbatim, so an object would reach the
    // user as "[object Object]"; the structured form lives in `errors`.
    expect(res.status).toBe(400);
    expect(typeof res.body.detail).toBe('string');
    expect(Array.isArray(res.body.errors)).toBe(true);
  });
});

describe('a key the schema does not know', () => {
  const CANARY = 'Canarino Rossi deve 5000 euro';
  const strict = z.object({ name: z.string() }).strict();
  const refusalOf = (body: unknown): ZodError => {
    const parsed = strict.safeParse(body);
    if (parsed.success) throw new Error('the body was accepted');
    return parsed.error;
  };

  it('is refused without its name: a key is text the caller chose', () => {
    const one = refusalOf({ name: 'x', [CANARY]: 1 });
    // Zod itself names it: the reason the handler does not answer zod's message as it is.
    expect(one.issues[0].message).toContain(CANARY);
    expect(one.issues.map(issueMessage)).toEqual(['Unrecognized key']);
    expect(validationDetail(one)).toBe('Invalid request: (body) (Unrecognized key)');
    const two = refusalOf({ name: 'x', [CANARY]: 1, 'Canarina Verdi': 2 });
    expect(two.issues.map(issueMessage)).toEqual(['Unrecognized keys']);
    expect(validationDetail(two)).not.toMatch(/Canarin/);
  });

  it('keeps every other message as zod wrote it, and a schema\'s own message for an unknown key', () => {
    const wrong = refusalOf({ name: 7 });
    expect(wrong.issues.map(issueMessage)).toEqual(wrong.issues.map((issue) => issue.message));
    const own = z.strictObject({ name: z.string() }, { error: 'Campo non previsto.' }).safeParse({ name: 'x', [CANARY]: 1 });
    expect(own.success ? [] : own.error.issues.map(issueMessage)).toEqual(['Campo non previsto.']);
  });

  it('is not in the answer of a route, nor in the line the server logs', async () => {
    const user = await createTestUser('unknown-key');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const res = await request(app).post('/api/lingo/cards/a-card/proponi').set(authHeader(user)).send({ [CANARY]: 1 });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain('Canarino');
      expect(res.body.detail).toContain('Unrecognized key');
      expect(res.body.errors).toContainEqual({ field: '(body)', message: 'Unrecognized key' });
      const logged = warn.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(logged).toContain('Validation rejected');
      expect(logged).not.toContain('Canarino');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('statuses that must not have moved', () => {
  it('still rejects a well-formed login with wrong credentials as 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@test.local', password: 'wrong-password' });

    expect(res.status).toBe(401);
  });

  it('still accepts a valid body', async () => {
    const user = await createTestUser('validation-happy');

    const res = await request(app)
      .post('/api/dossiers')
      .set(authHeader(user))
      .send({ name: 'Un dossier valido' });

    expect(res.status).toBeLessThan(300);
  });
});
