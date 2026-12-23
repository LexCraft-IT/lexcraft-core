import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/auth/mailer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/auth/mailer')>()),
  sendMail: vi.fn(async () => undefined),
}));
const alerts = vi.hoisted(() => ({ sent: [] as string[][], fail: false }));
vi.mock('../src/utils/ntfy', () => ({
  alertsConfigured: () => true,
  sendAlert: vi.fn(async (title: string, message: string) => {
    if (alerts.fail) throw new Error('ntfy answered 403');
    alerts.sent.push([title, message]);
  }),
}));

import { app, authHeader, createTestUser, prisma, request } from './helpers';
import { hostLoad, LOAD_CLOSES_AFTER_MS } from '../src/auth/hostLoad';
import { forgetSignupStatus } from '../src/auth/signupSeats';
import { checkSignup } from '../src/auth/signupMonitor';

/** The limited seats (G-874, spec 2026-12-23-signup-seats-design). */
const PASSWORD = 'Abcdefg1';
let address = 0;
const from = () => ({ 'X-Forwarded-For': `198.19.${Math.floor(address / 250)}.${(address++ % 250) + 1}` });
const signUp = (name: string, ip = from()) =>
  request(app).post('/api/auth/register').set(ip).send({ email: `${name}@test.local`, username: name, password: PASSWORD });
const setLimits = (seats: number | null, loadLimit: number | null = null) =>
  prisma.signupSettings.upsert({
    where: { id: 'signup' }, create: { id: 'signup', seats, loadLimit }, update: { seats, loadLimit },
  });
const status = async () => {
  forgetSignupStatus();
  return (await request(app).get('/api/auth/signup-status').set(from())).body;
};
/** A load over the limit for long enough, ending now. */
function overload(limit: number) {
  const now = Date.now();
  for (let at = now - LOAD_CLOSES_AFTER_MS; at <= now; at += 30_000) hostLoad.record(limit + 20, limit, at);
}

beforeEach(() => {
  alerts.sent = [];
  alerts.fail = false;
  hostLoad.record(null, null, Date.now()); // another limit: the gate starts again, open
  forgetSignupStatus();
});
afterEach(() => { vi.useRealTimers(); });

const admin = async () => {
  const user = await createTestUser('seats-admin');
  await prisma.user.update({ where: { id: user.id }, data: { isAdmin: true } });
  return user;
};

describe('the seats', () => {
  it('close nothing until they are set', async () => {
    expect((await signUp('free-1')).status).toBe(200);
    await setLimits(null);
    expect((await signUp('free-2')).status).toBe(200);
    expect(await status()).toEqual({ open: true });
  });

  it('close sign-up once taken, unconfirmed accounts included, and open again when raised', async () => {
    await setLimits(2);
    expect((await signUp('seat-1')).status).toBe(200);
    expect((await signUp('seat-2')).status).toBe(200);
    const refused = await signUp('seat-3');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('signup_closed');
    expect(await prisma.user.count()).toBe(2);
    expect(await status()).toEqual({ open: false });
    await setLimits(3);
    expect((await signUp('seat-3')).status).toBe(200);
  });

  it('are never passed by sign-ups at once', async () => {
    await setLimits(3);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => signUp(`race-${i}`)));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(3);
    expect(answers.filter((a) => a.status === 403 && a.body.error === 'signup_closed')).toHaveLength(9);
    expect(await prisma.user.count()).toBe(3);
  });

  it('answer the same to an address with an account and to one without', async () => {
    await createTestUser('known');
    await signUp('waiting');
    await setLimits(2);
    const send = (email: string, username: string) =>
      request(app).post('/api/auth/register').set(from()).send({ email, username, password: PASSWORD });
    const confirmed = await send('known@test.local', 'other-1');
    const unconfirmed = await send('waiting@test.local', 'other-2');
    const fresh = await send('nobody@test.local', 'other-3');
    expect(confirmed.status).toBe(403);
    for (const answer of [unconfirmed, fresh]) {
      expect(answer.status).toBe(confirmed.status);
      expect(answer.body).toEqual(confirmed.body);
    }
  });

  it.each(['confirmed', 'unconfirmed', 'new'])('the last seat goes the same way with an address that is %s', async (kind) => {
    if (kind === 'confirmed') await createTestUser('target');
    if (kind === 'unconfirmed') await signUp('target');
    const accounts = await prisma.user.count();
    await setLimits(accounts + 1);
    const answer = await request(app).post('/api/auth/register').set(from())
      .send({ email: 'target@test.local', username: 'last-seat', password: PASSWORD });
    expect(answer.status).toBe(200);
    // What the attacker looks at next: closed in all three cases.
    expect(await status()).toEqual({ open: false });
  });

  it('free a held username’s seat after seven days', async () => {
    await prisma.usernameHold.create({ data: { username: 'old-hold', createdAt: new Date(Date.now() - 8 * 24 * 3600_000) } });
    await setLimits(1);
    expect((await signUp('after-hold')).status).toBe(200);
  });

  it('leave those who have an account alone', async () => {
    const user = await createTestUser('inside');
    await signUp('to-confirm');
    await setLimits(0);
    const ip = from();
    // Refused sign-ups are not failed attempts: they would lock the whole address out of signing in.
    for (let i = 0; i < 12; i++) expect((await signUp(`refused-${i}`, ip)).status).toBe(403);
    const signIn = await request(app).post('/api/auth/login').set(ip).send({ email: user.email, password: 'test-password' });
    expect(signIn.status).toBe(200);
    for (const route of ['resend-verification', 'forgot-password']) {
      expect((await request(app).post(`/api/auth/${route}`).set(ip).send({ email: user.email })).status).toBe(200);
    }
    const { issueToken } = await import('../src/auth/authTokens');
    const waiting = await prisma.user.findUniqueOrThrow({ where: { email: 'to-confirm@test.local' } });
    await prisma.authToken.deleteMany({ where: { userId: waiting.id } });
    const token = await issueToken(waiting.id, 'email_verification');
    const confirmed = await request(app).post('/api/auth/verify-email').set(ip).send({ token, password: PASSWORD });
    expect(confirmed.status).toBe(200);
  });
});

describe('the load', () => {
  it('closes sign-up with the same answer as the seats', async () => {
    await setLimits(null, 80);
    overload(80);
    const refused = await signUp('loaded');
    expect(refused.status).toBe(403);
    expect(await status()).toEqual({ open: false });
    await setLimits(0, null);
    expect((await signUp('loaded')).body).toEqual(refused.body);
  });

  it('without a measurement leaves the seats alone to decide', async () => {
    await setLimits(5, 80);
    await checkSignup(new Date(), null);
    expect((await signUp('unmeasured')).status).toBe(200);
  });
});

describe('the administrator', () => {
  it('reads and sets the limits, and creates an account over them', async () => {
    const who = await admin();
    const set = await request(app).put('/api/admin/signup').set(authHeader(who)).send({ seats: 1, loadLimit: 85 });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ accounts: 1, taken: 1, seats: 1, loadLimit: 85, open: false, closedBy: ['seats'] });
    const invited = await request(app).post('/api/admin/users').set(authHeader(who))
      .send({ email: 'invited@test.local', username: 'invited', password: PASSWORD });
    expect(invited.status).toBe(201);
    const read = await request(app).get('/api/admin/signup').set(authHeader(who));
    expect(read.body).toMatchObject({ accounts: 2, unconfirmed: 0, open: false });
    expect((await prisma.signupSettings.findUniqueOrThrow({ where: { id: 'signup' } })).updatedBy).toBe(who.id);
  });

  it('is the only one', async () => {
    const user = await createTestUser('not-admin');
    expect((await request(app).get('/api/admin/signup')).status).toBe(401);
    expect((await request(app).put('/api/admin/signup').set(authHeader(user)).send({ seats: null, loadLimit: null })).status).toBe(403);
  });

  it.each([{ seats: -1, loadLimit: null }, { seats: 1.5, loadLimit: null }, { seats: 10 }, { seats: 10, loadLimit: 5 },
    { seats: '10', loadLimit: null }, { seats: 1, loadLimit: null, alerted: 'none' }])('refuses %j', async (body) => {
    expect((await request(app).put('/api/admin/signup').set(authHeader(await admin())).send(body)).status).toBe(400);
  });
});

describe('the alerts', () => {
  it('go once at 80% and once at the end, with counts only, and again after a failure', async () => {
    for (let i = 0; i < 4; i++) await createTestUser(`alert-${i}`);
    await setLimits(5);
    await checkSignup(new Date(), 10);
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toHaveLength(1);
    expect(alerts.sent[0].join(' ')).toContain('4 posti su 5');

    await createTestUser('alert-4');
    alerts.fail = true;
    await checkSignup(new Date(), 10);
    alerts.fail = false;
    await checkSignup(new Date(), 10);
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toHaveLength(2);
    expect(alerts.sent[1][0]).toContain('posti finiti');
    expect(alerts.sent.flat().join(' ')).not.toContain('@');
  });

  it('tell when the load closes sign-up and when it reopens', async () => {
    await setLimits(null, 80);
    const start = Date.now();
    let at = start;
    for (; at <= start + LOAD_CLOSES_AFTER_MS; at += 30_000) await checkSignup(new Date(at), 120);
    expect(alerts.sent.map(([title]) => title)).toEqual(['LexCraft: iscrizioni chiuse per carico']);
    for (const end = at + 11 * 60_000; at <= end; at += 30_000) await checkSignup(new Date(at), 20);
    expect(alerts.sent.map(([title]) => title)).toEqual(['LexCraft: iscrizioni chiuse per carico', 'LexCraft: iscrizioni riaperte']);
  });
});
