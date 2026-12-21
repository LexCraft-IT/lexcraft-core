import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The mails are captured, never sent (and never through `fetch`, which the suite's nock shim owns). A test reads the
// token out of the captured link, which also checks how the link is built.
const mails = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; text: string; html: string }> }));
vi.mock('../src/auth/mailer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/auth/mailer')>();
  return {
    ...actual,
    sendMail: vi.fn(async (mail: { to: string; subject: string; text: string; html: string }) => {
      mails.sent.push(mail);
    }),
  };
});

import jwt from 'jsonwebtoken';
import { app, createTestUser, prisma, request } from './helpers';
import { MAILS_PER_HOUR, issueToken } from '../src/auth/authTokens';

/**
 * The self-service sign-up and password recovery (spec 2026-12-13-auth-self-service-design): each test pins one
 * decision of the spec.
 */
const PASSWORD = 'Abcdefg1';
const NEW_PASSWORD = 'Nuova-Password1';
let address = 0;
// Each request from an address of its own: the limits per address are not what these tests are about.
const from = () => ({ 'X-Forwarded-For': `198.18.${Math.floor(address / 250)}.${(address++ % 250) + 1}` });
const web = { 'X-VisuaLex-Client': 'web' };

async function mailTo(to: string, count = 1) {
  await vi.waitFor(() => expect(mails.sent.filter((mail) => mail.to === to)).toHaveLength(count));
  return mails.sent.filter((mail) => mail.to === to)[count - 1];
}

const tokenIn = (mail: { text: string }, path: string): string => {
  const match = mail.text.match(new RegExp(`${path}#token=([0-9a-f]{64})`));
  if (!match) throw new Error(`no ${path} link in the mail`);
  return match[1];
};

const signUp = (email: string, username: string) =>
  request(app).post('/api/auth/register').set(from()).send({ email, username, password: PASSWORD });
const signIn = (email: string, password = PASSWORD) =>
  request(app).post('/api/auth/login').set(from()).send({ email, password });

beforeEach(() => {
  mails.sent = [];
  delete process.env.REQUIRE_ADMIN_APPROVAL;
});
afterEach(() => {
  delete process.env.REQUIRE_ADMIN_APPROVAL;
  delete process.env.APP_BASE_URL;
});

describe('signing up', () => {
  it('creates an account that cannot sign in until the address is confirmed, then the link signs it in', async () => {
    const email = 'self-signup@test.local';
    const answer = await signUp(email, 'self-signup');
    expect(answer.status).toBe(200);

    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(row.isVerified).toBe(false);
    expect(row.isActive).toBe(true);

    // Refused as a wrong password would be: a refusal of its own would say the address had no account before.
    const refused = await signIn(email);
    const wrong = await signIn(email, 'Sbagliata1');
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual(wrong.body);

    const token = tokenIn(await mailTo(email), '/verify-email');
    const verified = await request(app).post('/api/auth/verify-email').set(from()).set(web).send({ token, password: PASSWORD });
    expect(verified.status).toBe(200);
    expect(verified.body.verified).toBe(true);
    expect(verified.body.pending_approval).toBe(false);
    expect(verified.body.user.email).toBe(email);
    expect(verified.headers['set-cookie']?.join(';')).toMatch(/vx_session=/);
    expect(verified.body.access_token).toBeUndefined();

    expect((await signIn(email)).status).toBe(200);
  });

  it('stores only the hash of the token, and puts the token in the link’s fragment', async () => {
    process.env.APP_BASE_URL = 'https://app.example.test/';
    const email = 'self-hash@test.local';
    await signUp(email, 'self-hash');
    const mail = await mailTo(email);
    expect(mail.text).toContain('https://app.example.test/verify-email#token=');
    const token = tokenIn(mail, '/verify-email');
    const rows = await prisma.authToken.findMany({ where: { user: { email } } });
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('works a confirmation link once', async () => {
    const email = 'self-once@test.local';
    await signUp(email, 'self-once');
    const token = tokenIn(await mailTo(email), '/verify-email');
    expect((await request(app).post('/api/auth/verify-email').set(from()).send({ token, password: PASSWORD })).status).toBe(200);
    const again = await request(app).post('/api/auth/verify-email').set(from()).send({ token, password: PASSWORD });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_token');
  });

  it('refuses an expired link and a link of the other purpose', async () => {
    const user = await createTestUser('self-purpose');
    const reset = await issueToken(user.id, 'password_reset');
    expect(reset).not.toBeNull();
    const wrongPurpose = await request(app).post('/api/auth/verify-email').set(from()).send({ token: reset, password: 'test-password' });
    expect(wrongPurpose.status).toBe(400);

    const other = await createTestUser('self-expired');
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const expired = await issueToken(other.id, 'password_reset', past);
    const late = await request(app).post('/api/auth/reset-password').set(from()).send({ token: expired, new_password: NEW_PASSWORD });
    expect(late.status).toBe(400);
    expect(late.body.error).toBe('invalid_token');
  });

  it('mails the link again to an unconfirmed address registered twice, and kills the first link', async () => {
    const email = 'self-twice@test.local';
    await signUp(email, 'self-twice');
    const first = tokenIn(await mailTo(email), '/verify-email');
    // Past the one-minute floor between two mails.
    await prisma.authToken.updateMany({ where: { user: { email } }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    await signUp(email, 'self-twice-other');
    const second = tokenIn(await mailTo(email, 2), '/verify-email');
    expect(second).not.toBe(first);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
    expect((await request(app).post('/api/auth/verify-email').set(from()).send({ token: first, password: PASSWORD })).status).toBe(400);
    expect((await request(app).post('/api/auth/verify-email').set(from()).send({ token: second, password: PASSWORD })).status).toBe(200);
  });

  it('tells the owner of a confirmed address that it already has an account, with a reset link', async () => {
    const user = await createTestUser('self-known');
    await signUp(user.email, 'self-known-other');
    const mail = await mailTo(user.email);
    expect(mail.subject).toMatch(/già un account/);
    tokenIn(mail, '/reset-password');
  });

  it('holds a second mail within a minute and still answers the same', async () => {
    const email = 'self-floor@test.local';
    const first = await signUp(email, 'self-floor');
    await mailTo(email);
    const second = await request(app).post('/api/auth/resend-verification').set(from()).send({ email });
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mails.sent.filter((mail) => mail.to === email)).toHaveLength(1);
  });

  it('sends at most five mails of a kind an hour to one account', async () => {
    const user = await createTestUser('self-hourly');
    const now = Date.now();
    for (let i = 0; i < MAILS_PER_HOUR; i += 1) {
      expect(await issueToken(user.id, 'password_reset', new Date(now - (50 - i * 2) * 60_000))).not.toBeNull();
    }
    expect(await issueToken(user.id, 'password_reset', new Date(now))).toBeNull();
  });

  it('with administrator approval on, confirms the address but opens no session', async () => {
    process.env.REQUIRE_ADMIN_APPROVAL = 'true';
    const email = 'self-approval@test.local';
    await signUp(email, 'self-approval');
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).isActive).toBe(false);
    const token = tokenIn(await mailTo(email), '/verify-email');
    const verified = await request(app).post('/api/auth/verify-email').set(from()).set(web).send({ token, password: PASSWORD });
    expect(verified.status).toBe(200);
    expect(verified.body.pending_approval).toBe(true);
    expect(verified.body.user).toBeUndefined();
    expect(verified.headers['set-cookie']).toBeUndefined();
    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(row.isVerified).toBe(true);
    expect(row.isActive).toBe(false);
  });

  it('never activates an account an administrator disabled, confirmed or not, by either link', async () => {
    const user = await createTestUser('self-disabled');
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false, isVerified: false } });
    const token = await issueToken(user.id, 'email_verification');
    const answer = await request(app).post('/api/auth/verify-email').set(from()).set(web)
      .send({ token, password: 'test-password' });
    expect(answer.body.pending_approval).toBe(true);
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).isActive).toBe(false);

    await prisma.user.update({ where: { id: user.id }, data: { isVerified: false } });
    const reset = await issueToken(user.id, 'password_reset');
    expect((await request(app).post('/api/auth/reset-password').set(from()).send({ token: reset, new_password: NEW_PASSWORD })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).isActive).toBe(false);
  });

  it('asks for the password to confirm, so whoever registered the address first cannot share the account', async () => {
    const email = 'self-prehijack@test.local';
    // Someone else registers the address first, with a password of their own.
    await signUp(email, 'self-prehijack');
    await mailTo(email);
    await prisma.authToken.updateMany({ where: { user: { email } }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    // Its owner registers too, with their password: the account takes it.
    const own = 'Proprietario1';
    await request(app).post('/api/auth/register').set(from()).send({ email, username: 'self-prehijack-own', password: own });
    const token = tokenIn(await mailTo(email, 2), '/verify-email');

    const withTheirs = await request(app).post('/api/auth/verify-email').set(from()).send({ token, password: PASSWORD });
    expect(withTheirs.status).toBe(400);
    expect(withTheirs.body.error).toBe('wrong_password');
    // The wrong password did not spend the link.
    const withOwn = await request(app).post('/api/auth/verify-email').set(from()).send({ token, password: own });
    expect(withOwn.status).toBe(200);
    expect((await signIn(email)).status).toBe(401);
    expect((await signIn(email, own)).status).toBe(200);
  });

  it('holds a username asked for with a known email, so trying it again does not tell the email had an account', async () => {
    const known = await createTestUser('self-holds');
    await signUp(known.email, 'self-holds-probe-a');
    await signUp('self-holds-new@test.local', 'self-holds-probe-b');
    const afterKnown = await signUp('self-holds-other1@test.local', 'self-holds-probe-a');
    const afterNew = await signUp('self-holds-other2@test.local', 'self-holds-probe-b');
    expect(afterKnown.status).toBe(400);
    expect(afterKnown.body).toEqual(afterNew.body);
  });

  it('reads `_` and `%` in an address as themselves, never as wildcards', async () => {
    const user = await createTestUser('self-wildcard');
    for (const probe of ['_elf-wildcard@test.local', 'self-wildcar%@test.local', '%@test.local']) {
      // 401, or 400 where the address is not one at all: never a way in.
      expect([400, 401]).toContain((await signIn(probe, 'test-password')).status);
    }
    await request(app).post('/api/auth/forgot-password').set(from()).send({ email: '_elf-wildcard@test.local' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mails.sent.some((mail) => mail.to === user.email)).toBe(false);
  });

  it('gives a confirmed account the username its owner chose, holding the one it had', async () => {
    const email = 'self-rename@test.local';
    await signUp(email, 'self-rename-first');
    await mailTo(email);
    await prisma.authToken.updateMany({ where: { user: { email } }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    await signUp(email, 'self-rename-own');
    expect((await prisma.user.findFirstOrThrow({ where: { email } })).username).toBe('self-rename-own');
    expect((await signUp('self-rename-other@test.local', 'self-rename-first')).body.error).toBe('username_taken');
  });

  it('reads an address without regard to case', async () => {
    await signUp('Self.Case@Test.Local', 'self-case');
    const row = await prisma.user.findFirstOrThrow({ where: { username: 'self-case' } });
    expect(row.email).toBe('self.case@test.local');
    await prisma.user.update({ where: { id: row.id }, data: { isVerified: true } });
    await request(app).post('/api/auth/forgot-password').set(from()).send({ email: 'SELF.CASE@test.local' });
    await mailTo('self.case@test.local', 2);
    expect((await signIn('Self.Case@test.local')).status).toBe(200);
  });

  it('takes a JSON body only, so another site’s form cannot post to these routes', async () => {
    const form = await request(app).post('/api/auth/forgot-password').set(from())
      .type('form').send('email=victim%40test.local');
    expect(form.status).toBe(415);
  });
});

describe('recovering the password', () => {
  it('answers alike for an address with an account and one without', async () => {
    const user = await createTestUser('self-forgot');
    const known = await request(app).post('/api/auth/forgot-password').set(from()).send({ email: user.email });
    const unknown = await request(app).post('/api/auth/forgot-password').set(from()).send({ email: 'nobody-forgot@test.local' });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(unknown.text).toBe(known.text);
    await mailTo(user.email);
    expect(mails.sent.some((mail) => mail.to === 'nobody-forgot@test.local')).toBe(false);
  });

  it('sets the new password, ends every session and every signed token, and opens none', async () => {
    const user = await createTestUser('self-reset');
    const refreshToken = jwt.sign(
      { userId: user.id, email: user.email, type: 'refresh', tv: 0 },
      process.env.JWT_SECRET || 'test-secret',
      { expiresIn: '1h' },
    );
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`)).status).toBe(200);

    await request(app).post('/api/auth/forgot-password').set(from()).send({ email: user.email });
    const token = tokenIn(await mailTo(user.email), '/reset-password');
    const reset = await request(app).post('/api/auth/reset-password').set(from()).set(web)
      .send({ token, new_password: NEW_PASSWORD });
    expect(reset.status).toBe(200);
    expect(reset.headers['set-cookie']).toBeUndefined();
    expect(reset.body.user).toBeUndefined();

    expect(await prisma.webSession.count({ where: { userId: user.id } })).toBe(0);
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`)).status).toBe(401);
    expect((await request(app).post('/api/auth/refresh').set(from()).send({ refresh_token: refreshToken })).status).toBe(401);
    expect((await signIn(user.email)).status).toBe(401);
    expect((await signIn(user.email, NEW_PASSWORD)).status).toBe(200);
  });

  it('mails no reset link to an address not confirmed (registering again sets a new password)', async () => {
    const email = 'self-unconfirmed-forgot@test.local';
    await signUp(email, 'self-unconfirmed-forgot');
    await mailTo(email);
    await request(app).post('/api/auth/forgot-password').set(from()).send({ email });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mails.sent.filter((mail) => mail.to === email)).toHaveLength(1);
  });

  it('refuses a weak new password before spending the link', async () => {
    const user = await createTestUser('self-weak');
    const token = await issueToken(user.id, 'password_reset');
    const weak = await request(app).post('/api/auth/reset-password').set(from()).send({ token, new_password: 'short' });
    expect(weak.status).toBe(400);
    const strong = await request(app).post('/api/auth/reset-password').set(from()).send({ token, new_password: NEW_PASSWORD });
    expect(strong.status).toBe(200);
  });
});

describe('changing the password', () => {
  it('ends the signed tokens issued before', async () => {
    const user = await createTestUser('self-change');
    const changed = await request(app).put('/api/auth/change-password').set(from())
      .set('Authorization', `Bearer ${user.token}`)
      .send({ current_password: 'test-password', new_password: NEW_PASSWORD });
    expect(changed.status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`)).status).toBe(401);
  });

  it('spends the links mailed before', async () => {
    const user = await createTestUser('self-change-links');
    const reset = await issueToken(user.id, 'password_reset');
    await request(app).put('/api/auth/change-password').set(from())
      .set('Authorization', `Bearer ${user.token}`)
      .send({ current_password: 'test-password', new_password: NEW_PASSWORD });
    const late = await request(app).post('/api/auth/reset-password').set(from()).send({ token: reset, new_password: 'Altra-Password1' });
    expect(late.status).toBe(400);
  });

  it('refuses a signed token that carries no version', async () => {
    const user = await createTestUser('self-noversion');
    const old = jwt.sign({ userId: user.id, email: user.email, type: 'access' }, process.env.JWT_SECRET || 'test-secret', { expiresIn: '1h' });
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${old}`)).status).toBe(401);
  });
});

describe('administrators', () => {
  it('create accounts that sign in without confirming an address', async () => {
    const admin = await createTestUser('self-admin');
    await prisma.user.update({ where: { id: admin.id }, data: { isAdmin: true } });
    const made = await request(app).post('/api/admin/users').set(from()).set('Authorization', `Bearer ${admin.token}`)
      .send({ email: 'self-made@test.local', username: 'self-made', password: PASSWORD });
    expect(made.status).toBe(201);
    expect((await signIn('self-made@test.local')).status).toBe(200);
  });
});

describe('the mail routes’ limit per address', () => {
  it('counts successes too', async () => {
    const one = { 'X-Forwarded-For': '198.19.7.7' };
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await request(app).post('/api/auth/forgot-password').set(one).send({ email: `limit-${i}@test.local` })).status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
