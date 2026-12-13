import { beforeEach, describe, expect, it, vi } from 'vitest';

// Every bcrypt comparison the server makes, counted: a sign-in with an unknown email must spend one, as a wrong
// password does, so the time of the answer does not tell the two apart.
const compares = vi.hoisted(() => ({ count: 0 }));
vi.mock('bcryptjs', async (importOriginal) => {
  const actual = await importOriginal<{ default?: typeof import('bcryptjs') } & typeof import('bcryptjs')>();
  const lib = actual.default ?? actual;
  const compare = (async (...args: Parameters<typeof lib.compare>) => {
    compares.count += 1;
    return lib.compare(...args);
  }) as typeof lib.compare;
  const counted = { ...lib, compare };
  return { ...actual, ...counted, default: counted };
});

// The mails are captured, never sent (and never through `fetch`, which the suite's nock shim owns).
const mails = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; text: string }> }));
vi.mock('../src/auth/mailer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/auth/mailer')>();
  return { ...actual, sendMail: vi.fn(async (mail: { to: string; subject: string; text: string }) => { mails.sent.push(mail); }) };
});

import { app, createTestUser, prisma, request } from './helpers';
// The controller's own client: the helpers' is another instance, so a spy on it would never reach the route.
import { prisma as appPrisma } from '../src/lib/prisma';

/**
 * Registering and signing in, as to which emails have an account (item 9 of the security inventory; spec
 * 2026-12-13-auth-self-service-design). With sign-up open, registering answers alike for a new email and one that has
 * an account, confirmed or not; a taken username is said, whatever the email; a sign-in with an unknown email answers
 * and takes as long as a wrong password.
 */
const from = (address: string) => ({ 'X-Forwarded-For': address });
const PASSWORD = 'Abcdefg1';
const USERNAME_TAKEN = 'username_taken';
const register = (address: string, body: { email: string; username: string }) =>
  request(app).post('/api/auth/register').set(from(address)).send({ ...body, password: PASSWORD });

describe('registering', () => {
  beforeEach(() => {
    mails.sent = [];
    compares.count = 0;
  });

  it('answers a taken email exactly as a new one, and creates nothing', async () => {
    const existing = await createTestUser('enum-same');
    const fresh = await register('203.0.120.1', { email: 'enum-same-free@test.local', username: 'enum-same-free-name' });
    const emailTaken = await register('203.0.120.2', { email: existing.email, username: 'enum-same-other-name' });

    expect(fresh.status).toBe(200);
    expect(emailTaken.status).toBe(fresh.status);
    expect(emailTaken.body).toEqual(fresh.body);
    expect(emailTaken.text).toBe(fresh.text);
    expect(await prisma.user.count({ where: { username: 'enum-same-other-name' } })).toBe(0);
  });

  it('says a taken username whatever the email, so the email is never told by it', async () => {
    const existing = await createTestUser('enum-username');
    const withKnownEmail = await register('203.0.120.3', { email: existing.email, username: existing.username });
    const withNewEmail = await register('203.0.120.4', { email: 'enum-username-free@test.local', username: existing.username });

    expect(withNewEmail.status).toBe(400);
    expect(withNewEmail.body.error).toBe(USERNAME_TAKEN);
    expect(withKnownEmail.status).toBe(withNewEmail.status);
    expect(withKnownEmail.body).toEqual(withNewEmail.body);
    expect(await prisma.user.count({ where: { email: 'enum-username-free@test.local' } })).toBe(0);
  });

  it('changes nothing about the existing account when its email is registered again', async () => {
    const existing = await createTestUser('enum-untouched');
    const before = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    await register('203.0.120.5', { email: existing.email, username: 'enum-untouched-new' });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    expect(after.password).toBe(before.password);
    expect(after.username).toBe(before.username);
    expect(after.isActive).toBe(before.isActive);
  });

  it('answers a race at the unique email index as a new account', async () => {
    const existing = await createTestUser('enum-race');
    // The other registration lands between the check and the insert: the check sees no account, the insert meets one.
    const check = vi.spyOn(appPrisma.user, 'findUnique')
      .mockResolvedValueOnce(null) // the username
      .mockResolvedValueOnce(null); // the email
    const caseless = vi.spyOn(appPrisma.user, 'findFirst').mockResolvedValueOnce(null); // the email, in another case
    let response;
    try {
      response = await register('203.0.120.8', { email: existing.email, username: 'enum-race-new' });
    } finally {
      check.mockRestore();
      caseless.mockRestore();
    }
    expect(response.status).toBe(200);
    expect(await prisma.user.count({ where: { username: 'enum-race-new' } })).toBe(0);
  });
});

describe('signing in', () => {
  beforeEach(() => {
    compares.count = 0;
  });

  it('answers an unknown email exactly as a wrong password, after a password check of the same cost', async () => {
    const user = await createTestUser('enum-sign-in');
    const unknown = await request(app).post('/api/auth/login').set(from('203.0.121.1'))
      .send({ email: 'nobody-here@test.local', password: 'Whatever1' });
    expect(compares.count).toBe(1);
    const wrong = await request(app).post('/api/auth/login').set(from('203.0.121.2'))
      .send({ email: user.email, password: 'Whatever1' });
    expect(compares.count).toBe(2);
    expect(unknown.status).toBe(401);
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.body).toEqual(wrong.body);
  });
});
