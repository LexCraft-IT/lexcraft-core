import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailQuotaExceeded, sendMail } from '../../src/auth/mailer';

const MAIL = { to: 'a@example.test', subject: 's', text: 't', html: 'h' };
const answer = (status: number, name?: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ name, message: 'to a@example.test' }), { status, headers });

describe('what Resend refuses', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.RESEND_API_KEY = 'test-key';
    vi.stubGlobal('fetch', fetchMock.mockReset());
  });
  afterEach(() => {
    delete process.env.RESEND_API_KEY;
    vi.unstubAllGlobals();
  });

  it.each(['daily_quota_exceeded', 'monthly_quota_exceeded'])('%s is said as such, and not asked again', async (name) => {
    fetchMock.mockImplementation(async () => answer(429, name));
    await expect(sendMail(MAIL)).rejects.toBeInstanceOf(MailQuotaExceeded);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('too many in a second is asked again, and the mail goes', async () => {
    fetchMock.mockResolvedValueOnce(answer(429, 'rate_limit_exceeded', { 'retry-after': '0.01' })).mockResolvedValueOnce(answer(200));
    await sendMail(MAIL);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('any other refusal names its status, never the body', async () => {
    fetchMock.mockResolvedValue(answer(422, 'validation_error'));
    await expect(sendMail(MAIL)).rejects.toThrow(/^Resend answered 422$/);
  });
});
