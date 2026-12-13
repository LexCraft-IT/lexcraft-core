import { config } from '../config';
import type { Mail } from './mailer';

/**
 * The three mails of the self-service flow, in Italian, text and plain HTML. The link carries its token in the
 * fragment (`#token=`), never the query: a fragment is not sent to any server, so it is in no access log and in no
 * Referer. The page that opens asks for a click before it spends the token, so a mail scanner that opens links does
 * not use it up. No mail names the account's username or repeats anything a caller typed but the address it goes to.
 */
const baseUrl = (): string =>
  ((process.env.APP_BASE_URL ?? '').trim() || config.cors.origins[0] || 'http://localhost:5173').replace(/\/+$/, '');

export const verificationLink = (token: string): string => `${baseUrl()}/verify-email#token=${token}`;
export const resetLink = (token: string): string => `${baseUrl()}/reset-password#token=${token}`;

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function compose(to: string, subject: string, lines: string[], link: string, action: string, after: string[]): Mail {
  const text = [...lines, '', link, '', ...after, '', '— LexCraft'].join('\n');
  const paragraph = (line: string) => `<p style="margin:0 0 12px">${escapeHtml(line)}</p>`;
  const html = [
    '<!DOCTYPE html><html lang="it"><body style="font-family:Georgia,serif;color:#1f2937;max-width:560px;margin:0 auto;padding:24px">',
    ...lines.map(paragraph),
    `<p style="margin:20px 0"><a href="${escapeHtml(link)}" style="background:#1f2937;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(action)}</a></p>`,
    paragraph('Se il pulsante non funziona, copia questo indirizzo nel browser:'),
    `<p style="margin:0 0 12px;word-break:break-all;font-size:13px">${escapeHtml(link)}</p>`,
    ...after.map(paragraph),
    '<p style="margin:24px 0 0;color:#6b7280">— LexCraft</p>',
    '</body></html>',
  ].join('');
  return { to, subject, text, html };
}

export const verificationMail = (to: string, token: string): Mail =>
  compose(
    to,
    'Conferma il tuo indirizzo email — LexCraft',
    ['Benvenuto su LexCraft.', 'Per completare la registrazione conferma il tuo indirizzo email:'],
    verificationLink(token),
    'Conferma l’indirizzo',
    [
      'Il link vale 24 ore e si può usare una sola volta.',
      'Se non ti sei registrato tu, ignora questa email: senza conferma l’account non si attiva.',
    ],
  );

export const resetMail = (to: string, token: string): Mail =>
  compose(
    to,
    'Reimposta la password — LexCraft',
    ['Abbiamo ricevuto una richiesta di reimpostare la password del tuo account LexCraft.'],
    resetLink(token),
    'Scegli una nuova password',
    [
      'Il link vale un’ora e si può usare una sola volta. Quando avrai scelto la nuova password, tutte le sessioni aperte verranno chiuse.',
      'Se non l’hai chiesto tu, ignora questa email: la tua password resta quella di prima.',
    ],
  );

/** Someone tried to register an address that already has an account: its owner is told, with a way back in. */
export const alreadyRegisteredMail = (to: string, token: string): Mail =>
  compose(
    to,
    'Hai già un account LexCraft',
    [
      'Qualcuno ha chiesto di registrare un nuovo account LexCraft con questo indirizzo email, che ne ha già uno.',
      'Se sei stato tu e non ricordi la password, puoi sceglierne una nuova:',
    ],
    resetLink(token),
    'Scegli una nuova password',
    [
      'Il link vale un’ora e si può usare una sola volta.',
      'Se non sei stato tu, ignora questa email: il tuo account non è cambiato.',
    ],
  );
