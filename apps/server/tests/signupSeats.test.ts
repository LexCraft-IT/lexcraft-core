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
import { issueToken } from '../src/auth/authTokens';
import { hostLoad, LOAD_CLOSES_AFTER_MS } from '../src/auth/hostLoad';
import { countSeats, forgetSignupStatus } from '../src/auth/signupSeats';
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
/** Confirmed accounts, `n` of them: seats taken without a sign-up. */
const fill = (n: number) => prisma.user.createMany({
  data: Array.from({ length: n }, (_, i) => ({ email: `full-${i}@test.local`, username: `full-${i}`, password: 'x', isVerified: true })),
});
/** The link of an account not confirmed yet, to follow with its password. */
async function linkOf(name: string) {
  const { id } = await prisma.user.findUniqueOrThrow({ where: { email: `${name}@test.local` } });
  // The sign-up's own mail goes after its answer: once it has, a link of the test's own in its place.
  await vi.waitFor(async () => expect(await prisma.authToken.count({ where: { userId: id } })).toBeGreaterThan(0));
  await prisma.authToken.deleteMany({ where: { userId: id } });
  const token = await issueToken(id, 'email_verification');
  return (ip = from()) => request(app).post('/api/auth/verify-email').set(ip).send({ token, password: PASSWORD });
}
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
    expect(await status()).toEqual({ open: true, few: false });
  });

  it('go with the confirmation: a sign-up holds none, and sign-up closes when they are all confirmed', async () => {
    await fill(8);
    await setLimits(10);
    for (let i = 0; i < 5; i++) expect((await signUp(`seat-${i}`)).status).toBe(200);
    expect(await status()).toEqual({ open: true, few: true });
    expect((await (await linkOf('seat-0'))()).status).toBe(200);
    expect((await (await linkOf('seat-1'))()).status).toBe(200);
    expect(await status()).toEqual({ open: false, few: false });
    const refused = await signUp('seat-9');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('signup_closed');
    await setLimits(200);
    expect(await status()).toEqual({ open: true, few: false });
    expect((await signUp('seat-9')).status).toBe(200);
  });

  it('are never passed by confirmations at once; who finds none is told, and keeps the link', async () => {
    await fill(5);
    const links = [];
    for (let i = 0; i < 6; i++) {
      await signUp(`race-${i}`);
      links.push(await linkOf(`race-${i}`));
    }
    await setLimits(7);
    const answers = await Promise.all(links.map((confirm) => confirm()));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(2);
    expect(answers.filter((a) => a.status === 403 && a.body.error === 'seats_full')).toHaveLength(4);
    expect((await countSeats()).taken).toBe(7);

    const late = links[answers.findIndex((a) => a.status === 403)];
    const ip = from();
    for (let i = 0; i < 12; i++) expect((await late(ip)).status).toBe(403); // not failed links of the address
    await setLimits(8);
    expect((await late(ip)).status).toBe(200);
  });

  it('do not stop an account an administrator confirmed meanwhile', async () => {
    await signUp('helped');
    const confirm = await linkOf('helped');
    await fill(2);
    await setLimits(2);
    expect((await confirm()).status).toBe(403);
    await prisma.user.update({ where: { email: 'helped@test.local' }, data: { isVerified: true } });
    expect((await confirm()).status).toBe(200);
  });

  it('do not change with a sign-up, whatever its address: nothing to read there', async () => {
    await createTestUser('known');
    await signUp('waiting');
    await fill(3);
    await setLimits(5);
    for (const email of ['known', 'waiting', 'nobody']) {
      const answer = await request(app).post('/api/auth/register').set(from()).send({ email: `${email}@test.local`, username: `x-${email}`, password: PASSWORD });
      expect(answer.status).toBe(200);
      expect((await countSeats()).taken).toBe(4);
      expect(await status()).toEqual({ open: true, few: true });
    }
  });

  it('answer the same to every address once finished, and send no confirmation', async () => {
    const { sendMail } = await import('../src/auth/mailer');
    await createTestUser('full-known');
    await signUp('full-waiting');
    await vi.waitFor(() => expect(vi.mocked(sendMail).mock.calls.some(([mail]) => mail.to === 'full-waiting@test.local')).toBe(true));
    await prisma.authToken.deleteMany();
    await setLimits(1);
    vi.mocked(sendMail).mockClear();
    for (const route of ['register', 'resend-verification']) {
      const answers = [];
      for (const email of ['full-known', 'full-waiting', 'full-nobody']) {
        answers.push(await request(app).post(`/api/auth/${route}`).set(from())
          .send({ email: `${email}@test.local`, ...(route === 'register' ? { username: `y-${email}`, password: PASSWORD } : {}) }));
      }
      expect(new Set(answers.map((a) => JSON.stringify([a.status, a.body]))).size).toBe(1);
      expect(answers[0].status).toBe(403);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(vi.mocked(sendMail).mock.calls.map(([mail]) => [mail.to, mail.subject])).toEqual([]);
  });

  it.each(['confirmed', 'unconfirmed', 'new'])('one name asked twice at once is told the same with an address that is %s', async (kind) => {
    if (kind === 'confirmed') await createTestUser('target');
    if (kind === 'unconfirmed') await signUp('target');
    for (let round = 0; round < 5; round++) {
      const twice = () => request(app).post('/api/auth/register').set(from())
        .send({ email: kind === 'new' ? `fresh-${round}@test.local` : 'target@test.local', username: `twin-${round}`, password: PASSWORD });
      const answers = await Promise.all([twice(), twice()]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
    }
  });

  it('leave those who have an account alone', async () => {
    const user = await createTestUser('inside');
    await setLimits(0);
    const ip = from();
    // Refused sign-ups are not failed attempts: they would lock the whole address out of signing in.
    for (let i = 0; i < 12; i++) expect((await signUp(`refused-${i}`, ip)).status).toBe(403);
    const signIn = await request(app).post('/api/auth/login').set(ip).send({ email: user.email, password: 'test-password' });
    expect(signIn.status).toBe(200);
    expect((await request(app).post('/api/auth/forgot-password').set(ip).send({ email: user.email })).status).toBe(200);
  });
});

describe('the load', () => {
  it('closes sign-up with the same answer as the seats', async () => {
    await setLimits(null, 80);
    overload(80);
    const refused = await signUp('loaded');
    expect(refused.status).toBe(403);
    expect(await status()).toEqual({ open: false, few: false });
    await setLimits(0, null);
    expect((await signUp('loaded')).body).toEqual(refused.body);
  });

  it('does not stop who confirms', async () => {
    await signUp('confirming');
    const confirm = await linkOf('confirming');
    await setLimits(5, 80);
    overload(80);
    expect((await confirm()).status).toBe(200);
  });

  it('without a measurement leaves the seats alone to decide', async () => {
    await fill(8);
    await setLimits(8, 80);
    // Closed by the load, then no measurement for longer than one says anything.
    const start = Date.now() - 10 * 60_000;
    for (let at = start; at <= start + LOAD_CLOSES_AFTER_MS; at += 30_000) hostLoad.record(120, 80, at);
    expect(hostLoad.isClosed(80, start + LOAD_CLOSES_AFTER_MS)).toBe(true);
    await checkSignup(new Date(), null);
    expect((await signUp('unmeasured-1')).body.error).toBe('signup_closed'); // the seats
    await setLimits(9, 80);
    expect((await signUp('unmeasured-2')).status).toBe(200);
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

  it('do not say sign-up reopened while the seats are finished', async () => {
    await createTestUser('both');
    await setLimits(1, 80);
    let at = Date.now();
    for (const end = at + LOAD_CLOSES_AFTER_MS; at <= end; at += 30_000) await checkSignup(new Date(at), 120);
    for (const end = at + 11 * 60_000; at <= end; at += 30_000) await checkSignup(new Date(at), 20);
    const titles = alerts.sent.map(([title]) => title);
    expect(titles).toContain('LexCraft: carico rientrato');
    expect(titles).not.toContain('LexCraft: iscrizioni riaperte');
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
