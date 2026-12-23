import { prisma } from '../lib/prisma';
import { sendAlert } from '../utils/ntfy';
import { hostLoad, readHostLoad } from './hostLoad';
import { MAILS_ALERT_SHARE, MAILS_ALERT_WITHOUT_LIMIT, mailRefused, mailRoom, mailsPerDay, mailsToday, utcDay } from './mailQuota';
import { SIGNUP_SETTINGS_ID, countSeats } from './signupSeats';

/** From this share of the seats on, the people who look after the machines are told. */
export const NEAR_FULL = 0.8;
const CHECK_MS = 30_000;

type SeatsLevel = 'none' | 'near' | 'full';

const levelOf = (taken: number, seats: number | null): SeatsLevel => {
  if (seats === null) return 'none';
  if (taken >= seats) return 'full';
  return taken >= seats * NEAR_FULL ? 'near' : 'none';
};
const RANK: Record<SeatsLevel, number> = { none: 0, near: 1, full: 2 };

/** The load's last state told; a restart starts open, as the gate does. */
let toldLoadClosed = false;
let failing = false;

async function alert(title: string, message: string): Promise<boolean> {
  try {
    await sendAlert(title, message);
    console.log(`[signup] ${title}. ${message}`);
    failing = false;
    return true;
  } catch (error) {
    // Tried again at the next check: said once, not every thirty seconds.
    if (!failing) console.error(`[signup] alert not sent: ${error instanceof Error ? error.message : 'unknown'}`);
    failing = true;
    return false;
  }
}

/** The mails' last alerts, each once a UTC day; in memory, so a restart may repeat one. */
const toldMails = { near: '', spent: '', reset: '' };

/** The day's mails: past their share, then when no confirmation can go any more. */
async function checkMails(now: Date): Promise<void> {
  const day = utcDay(now);
  const sent = await mailsToday(now);
  const limit = mailsPerDay();
  const spent = mailRefused(now) || !(await mailRoom('signup', now));
  if (spent && toldMails.spent !== day) {
    const why = mailRefused(now) ? 'Il servizio di posta ha rifiutato altre email: quota finita.' : 'È finita la parte di email riservata alle iscrizioni.';
    if (await alert('LexCraft: email finite, iscrizioni ferme', `${why} Oggi ne sono partite ${sent ?? '?'}${limit ? ` su ${limit}` : ''}.`)) toldMails.spent = day;
  }
  if (!(await mailRoom('reset', now)) && !mailRefused(now) && toldMails.reset !== day) {
    if (await alert('LexCraft: email per le password finite', 'Chi chiede una nuova password oggi non riceve il link. Guarda chi le ha chieste, o alza il piano di posta.')) toldMails.reset = day;
  }
  if (!spent && sent !== null && sent >= (limit === null ? MAILS_ALERT_WITHOUT_LIMIT : limit * MAILS_ALERT_SHARE) && toldMails.near !== day) {
    if (await alert('LexCraft: molte email oggi', `Ne sono partite ${sent}${limit ? ` su ${limit}` : ''}. La giornata del servizio riparte a mezzanotte UTC.`)) toldMails.near = day;
  }
}

/**
 * One check: measures the load, then sends what changed. The seats' level is kept in the row, so a restart does not
 * repeat an alert; it is written only once the alert has gone, so one that failed is tried again.
 */
export async function checkSignup(now: Date = new Date(), load: number | null = readHostLoad()): Promise<void> {
  await checkMails(now);
  const row = await prisma.signupSettings.findUnique({ where: { id: SIGNUP_SETTINGS_ID } });
  const seats = row?.seats ?? null;
  const loadLimit = row?.loadLimit ?? null;
  hostLoad.record(load, loadLimit, now.getTime());
  if (!row) return; // never set: nothing closes, nothing to tell

  const { taken, unconfirmed } = await countSeats();
  const level = levelOf(taken, seats);

  const loadClosed = hostLoad.isClosed(loadLimit, now.getTime());
  if (loadClosed !== toldLoadClosed) {
    let words = ['LexCraft: iscrizioni riaperte', 'Il carico non le tiene più chiuse.'];
    if (loadClosed) {
      words = ['LexCraft: iscrizioni chiuse per carico', `Carico al ${load ?? '?'}%, soglia ${loadLimit}%. Riaprono da sole quando scende.`];
    } else if (level === 'full') {
      words = ['LexCraft: carico rientrato', 'Le iscrizioni restano chiuse: i posti sono finiti.'];
    }
    if (await alert(words[0], words[1])) toldLoadClosed = loadClosed;
  }

  if (level === row.alerted) return;
  if (RANK[level] > RANK[row.alerted as SeatsLevel]) {
    const title = level === 'full' ? 'LexCraft: posti finiti, iscrizioni chiuse' : 'LexCraft: posti quasi finiti';
    if (!(await alert(title, `Occupati ${taken} posti su ${seats}. Altre ${unconfirmed} iscrizioni aspettano la conferma.`))) return;
  }
  await prisma.signupSettings.update({ where: { id: SIGNUP_SETTINGS_ID }, data: { alerted: level } });
}

/** The timer `index.ts` starts; the function returned stops it. One check at a time. */
export function startSignupMonitor(check: () => Promise<void> = checkSignup): () => void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    check()
      .catch((error: unknown) => {
        console.error(`[signup] check failed: ${error instanceof Error ? error.name : 'unknown'}`);
      })
      .finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
