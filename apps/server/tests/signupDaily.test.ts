import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.SIGNUPS_PER_ADDRESS_PER_DAY = '3'; });
vi.mock('../src/auth/mailer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/auth/mailer')>()),
  sendMail: vi.fn(async () => undefined),
}));

import { app, createTestUser, request } from './helpers';

/** The sign-ups of a day from one address, and from one IPv6 network (G-874). */
const PASSWORD = 'Abcdefg1';
const signUp = (name: string, ip: string, email = `${name}@test.local`) =>
  request(app).post('/api/auth/register').set({ 'X-Forwarded-For': ip }).send({ email, username: name, password: PASSWORD });

describe('sign-ups in a day', () => {
  it('stop at the address’s count, in Italian and for a day; another address and signing in go on', async () => {
    const ip = '198.51.100.10';
    const user = await createTestUser('resident');
    for (let i = 0; i < 3; i++) expect((await signUp(`day-${i}`, ip)).status).toBe(200);
    const refused = await signUp('day-3', ip);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe('signup_daily_limit');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(3600);
    expect((await signUp('day-4', '198.51.100.11')).status).toBe(200);
    expect((await request(app).post('/api/auth/login').set({ 'X-Forwarded-For': ip }).send({ email: user.email, password: 'test-password' })).status).toBe(200);
  });

  it('count an address with an account as a new one, and not a refused sign-up', async () => {
    const ip = '198.51.100.20';
    const user = await createTestUser('counted');
    for (let i = 0; i < 4; i++) expect((await signUp('counted', ip, `other-${i}@test.local`)).status).toBe(400);
    for (let i = 0; i < 3; i++) expect((await signUp(`again-${i}`, ip, user.email)).status).toBe(200);
    expect((await signUp('again-3', ip, user.email)).status).toBe(429);
  });

  it('are wider for an IPv6 /64, and end there whatever the address inside it', async () => {
    const answers: number[] = [];
    for (let i = 1; i <= 7; i++) answers.push((await signUp(`six-${i}`, `2001:db8:7:7::${i}`)).status);
    expect(answers).toEqual([200, 200, 200, 200, 200, 200, 429]);
    expect((await signUp('six-other', '2001:db8:7:8::1')).status).toBe(200);
  });
});
