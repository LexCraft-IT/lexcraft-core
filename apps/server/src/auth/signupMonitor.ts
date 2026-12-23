import { prisma } from '../lib/prisma';
import { sendAlert } from '../utils/ntfy';
import { hostLoad, readHostLoad } from './hostLoad';
import { SIGNUP_SETTINGS_ID, countSeats, pendingLimit } from './signupSeats';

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
/** The same for the pending share. Told once each time it fills: a flood of false sign-ups looks like this. */
let toldPendingFull = false;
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

/**
 * One check: measures the load, then sends what changed. The seats' level is kept in the row, so a restart does not
 * repeat an alert; it is written only once the alert has gone, so one that failed is tried again.
 */
export async function checkSignup(now: Date = new Date(), load: number | null = readHostLoad()): Promise<void> {
  const row = await prisma.signupSettings.findUnique({ where: { id: SIGNUP_SETTINGS_ID } });
  const seats = row?.seats ?? null;
  const loadLimit = row?.loadLimit ?? null;
  hostLoad.record(load, loadLimit, now.getTime());
  if (!row) return; // never set: nothing closes, nothing to tell

  const { taken, pending } = await countSeats(prisma, now);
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

  const pendingFull = seats !== null && taken < seats && pending >= pendingLimit(seats);
  if (pendingFull !== toldPendingFull) {
    const sent = !pendingFull || await alert('LexCraft: iscrizioni ferme, troppe da confermare',
      `${pending} iscrizioni aspettano la conferma: è il massimo su ${seats} posti. Possono essere finte. Riaprono con una conferma o entro 24 ore.`);
    if (sent) toldPendingFull = pendingFull;
  }

  if (level === row.alerted) return;
  if (RANK[level] > RANK[row.alerted as SeatsLevel]) {
    const title = level === 'full' ? 'LexCraft: posti finiti, iscrizioni chiuse' : 'LexCraft: posti quasi finiti';
    if (!(await alert(title, `Occupati ${taken} posti su ${seats}, di cui ${pending} da confermare.`))) return;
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
