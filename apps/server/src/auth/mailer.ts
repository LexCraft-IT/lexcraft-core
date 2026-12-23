/**
 * Mail for the self-service sign-up and password recovery (spec 2026-12-13-auth-self-service-design, WS2): Resend's
 * HTTP API through Node's own `fetch`, no package.
 *
 * - `RESEND_API_KEY` set: the mail is sent. A refusal or a network failure throws; the caller logs it and still
 *   answers as it would have (a mail that failed must not tell anyone whether the address has an account).
 * - Not set, outside production: nothing is sent; the mail, link included, goes to the log, so the whole flow can be
 *   tried on a development stack.
 * - Not set, in production: no mail can go, and the routes that need one say so (503) rather than leaving a new user
 *   waiting for a link that never comes (`mailAvailable`).
 *
 * The log never carries an address or a link in production.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 10_000;
export const DEFAULT_MAIL_FROM = 'LexCraft <noreply@lexcraft.it>';

const isProduction = (): boolean => process.env.NODE_ENV === 'production';
const apiKey = (): string => (process.env.RESEND_API_KEY ?? '').trim();

/** Whether a mail can reach anyone: a key, or a development stack where the log stands in for the mail. */
export const mailAvailable = (): boolean => apiKey() !== '' || !isProduction();

/** Said once at start-up (`index.ts`), so a production server without the key says why its sign-up is closed. */
export function warnAboutMail(): void {
  if (apiKey()) return;
  if (isProduction()) {
    console.error('[mail] RESEND_API_KEY is not set: sign-up, address confirmation and password recovery answer 503.');
  } else {
    console.warn('[mail] RESEND_API_KEY is not set: mails are written to this log, not sent.');
  }
}

export class MailUnavailable extends Error {
  constructor() {
    super('No mail transport configured');
    this.name = 'MailUnavailable';
  }
}

/** Resend's refusals that end only with its day or month: not worth asking again (`mailQuota.ts`). */
const QUOTA_ERRORS = new Set(['daily_quota_exceeded', 'monthly_quota_exceeded']);
export class MailQuotaExceeded extends Error {
  constructor(name: string) {
    super(`Resend answered ${name}`);
    this.name = 'MailQuotaExceeded';
  }
}
/** Over the requests a second Resend takes (ten), a mail is asked again a few times instead of being lost. */
const RATE_RETRIES = 4;
const MAX_RATE_WAIT_MS = 5_000;

export async function sendMail(mail: Mail, attempt = 0): Promise<void> {
  const key = apiKey();
  if (!key) {
    if (isProduction()) throw new MailUnavailable();
    console.info(`[mail] not sent (no RESEND_API_KEY) — to: ${mail.to}\nsubject: ${mail.subject}\n\n${mail.text}`);
    return;
  }
  const response = await fetch(RESEND_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: (process.env.MAIL_FROM ?? '').trim() || DEFAULT_MAIL_FROM,
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (response.status === 429) {
    // The error's name alone is read, against known ones: never logged as it came.
    const name: unknown = await response.json().then((body) => (body as { name?: unknown } | null)?.name, () => null);
    if (typeof name === 'string' && QUOTA_ERRORS.has(name)) throw new MailQuotaExceeded(name);
    if (attempt < RATE_RETRIES) {
      const asked = Number(response.headers.get('retry-after')) * 1000;
      const wait = Math.min(asked > 0 ? asked : 1000, MAX_RATE_WAIT_MS) + Math.random() * 500;
      await new Promise((resolve) => setTimeout(resolve, wait));
      return sendMail(mail, attempt + 1);
    }
  }
  if (!response.ok) {
    // The status only: Resend's body may repeat the address.
    throw new Error(`Resend answered ${response.status}`);
  }
}
