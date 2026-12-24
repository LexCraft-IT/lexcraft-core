import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.MAILS_PER_DAY = '10'; }); // sign-ups 7, links 1, resets 2
const mail = vi.hoisted(() => ({ sent: [] as string[], refuse: '' }));
vi.mock('../src/auth/mailer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/auth/mailer')>();
  return {
    ...actual,
    sendMail: vi.fn(async ({ to }: { to: string }) => {
      if (mail.refuse) throw new actual.MailQuotaExceeded(mail.refuse);
      mail.sent.push(to);
    }),
  };
});
const alerts = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('../src/utils/ntfy', () => ({ alertsConfigured: () => true, sendAlert: vi.fn(async (title: string) => { alerts.sent.push(title); }) }));

import { app, createTestUser, prisma, request } from './helpers';
import { forgetQuotaRefusal, mailRefused, mailsToday, takeAccountReset } from '../src/auth/mailQuota';
import { checkSignup } from '../src/auth/signupMonitor';

/** The day's mails (G-874): the plan has a ceiling, and a sign-up without its mail is refused in words. */
let address = 0;
const from = () => ({ 'X-Forwarded-For': `198.18.200.${(address++ % 250) + 1}` });
const signUp = (name: string, email = `${name}@test.local`) =>
  request(app).post('/api/auth/register').set(from()).send({ email, username: name, password: 'Abcdefg1' });
const ask = (route: string, email: string) => request(app).post(`/api/auth/${route}`).set(from()).send({ email });

// Each test on a day of its own: the counters outlive a test, as they do a restart.
let day = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2027, 0, 1 + ++day, 12) });
  mail.sent = [];
  mail.refuse = '';
  alerts.sent = [];
  forgetQuotaRefusal();
  return () => { vi.useRealTimers(); };
});

describe('the mails of a day', () => {
  it('stop sign-up in words when its share is spent, with no account written; the passwords go on', async () => {
    const known = await createTestUser('known');
    for (let i = 0; i < 6; i++) expect((await signUp(`day-${i}`)).status).toBe(200);
    // An address with an account takes one as a new one does.
    expect((await signUp('day-6', known.email)).status).toBe(200);
    const refused = await signUp('day-7');
    expect(refused.status).toBe(503);
    expect(refused.body.error).toBe('mail_quota');
    expect(refused.body.detail).toContain('al massimo domani');
    expect(await prisma.user.count({ where: { username: 'day-7' } })).toBe(0);
    expect((await signUp('day-8', known.email)).body).toEqual(refused.body);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(7));

    await prisma.authToken.deleteMany();
    await ask('forgot-password', known.email);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(8));

    vi.setSystemTime(Date.UTC(2027, 0, 2 + day, 0, 1));
    day++;
    expect((await signUp('day-9')).status).toBe(200);
  });

  it('are never passed by sign-ups at once, and a refused sign-up gives its own back', async () => {
    await createTestUser('taken');
    for (let i = 0; i < 9; i++) expect((await signUp('taken', `none-${i}@test.local`)).status).toBe(400);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => signUp(`burst-${i}`)));
    expect(answers.filter((a) => a.status === 200).length).toBeLessThanOrEqual(7);
    expect(answers.filter((a) => a.status === 200).length + answers.filter((a) => a.status === 503).length).toBe(12);
    expect(await prisma.user.count({ where: { username: { startsWith: 'burst-' } } })).toBeLessThanOrEqual(7);
  });

  it('drop another link or a reset past their share, with the same answer as ever', async () => {
    const people = [];
    for (let i = 0; i < 3; i++) people.push(await createTestUser(`reset-${i}`));
    const answers = [];
    for (const [i, who] of people.entries()) {
      answers.push(await ask('forgot-password', who.email));
      if (i < 2) await vi.waitFor(() => expect(mail.sent).toHaveLength(i + 1));
    }
    answers.push(await ask('forgot-password', 'nobody@test.local'));
    expect(new Set(answers.map((a) => JSON.stringify([a.status, a.body]))).size).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mail.sent).toHaveLength(2);
    expect(await mailsToday()).toBe(2);
  });

  it('refused by the provider close sign-up for an hour at most, for every address alike, and say so to who minds', async () => {
    const known = await createTestUser('known');
    mail.refuse = 'daily_quota_exceeded';
    expect((await signUp('first')).status).toBe(200); // the one that finds out
    await vi.waitFor(() => expect(mailRefused()).toBe(true));
    expect((await signUp('second')).body.error).toBe('mail_quota');
    expect((await signUp('third', known.email)).body.error).toBe('mail_quota');
    expect((await ask('forgot-password', known.email)).body).toEqual((await ask('forgot-password', 'nobody@test.local')).body);
    await checkSignup(new Date(), 10);
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toEqual(['LexCraft: email finite, iscrizioni ferme']);
    vi.setSystemTime(Date.now() + 61 * 60_000);
    expect(mailRefused()).toBe(false);
  });

  it('refused for a reset change no answer: it would tell that the account is there', async () => {
    const known = await createTestUser('known');
    mail.refuse = 'monthly_quota_exceeded';
    const first = await ask('forgot-password', known.email);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(mailRefused()).toBe(false);
    expect((await ask('forgot-password', 'nobody@test.local')).body).toEqual(first.body);
  });

  it('for passwords, once finished, are told', async () => {
    for (let i = 0; i < 2; i++) {
      await ask('forgot-password', (await createTestUser(`gone-${i}`)).email);
      await vi.waitFor(() => expect(mail.sent).toHaveLength(i + 1));
    }
    await checkSignup(new Date(), 10);
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toEqual(['LexCraft: email per le password finite']);
  });

  it('for one account’s passwords are five a day', async () => {
    const answers = [];
    for (let i = 0; i < 7; i++) answers.push(await takeAccountReset('someone'));
    expect(answers).toEqual([true, true, true, true, true, false, false]);
    expect(await takeAccountReset('someone-else')).toBe(true);
  });

  it('are told once a day past half', async () => {
    for (let i = 0; i < 4; i++) await signUp(`many-${i}`);
    const known = await createTestUser('known');
    await vi.waitFor(() => expect(mail.sent).toHaveLength(4));
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toEqual([]);
    await ask('forgot-password', known.email);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(5));
    await checkSignup(new Date(), 10);
    await checkSignup(new Date(), 10);
    expect(alerts.sent).toEqual(['LexCraft: molte email oggi']);
  });
});
