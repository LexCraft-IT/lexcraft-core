/**
 * The nightly check of the shared passages of court decisions (spec 2026-12-21-decision-passages-design §3.3, D7): a
 * quotation is shown away from its decision only while the server's last check found it, at most seven days ago, so
 * every night the passages still public are checked again, those checked longest ago (or never) first, one at a time,
 * at most `PASSAGE_CHECKS_PER_NIGHT` (default 500). `checkThreadPassage` reads the decision and stores the finding;
 * this only chooses which and when.
 *
 * Never throws; logs counts only. Off with `PASSAGE_CHECKS=off` and in the desktop app (`checkThreadPassage` answers
 * null there, and nothing is read).
 */
import { prisma } from '../lib/prisma';
import { romeDay } from '../lingo/studyDay';
import { checkThreadPassage, type PassageCheck } from './passageCheck';

const DEFAULT_PER_NIGHT = 500;

export type PassageSweepOutcome =
  | { status: 'skipped' | 'failed' }
  | { status: 'done'; checked: number; present: number; gone: number; unread: number };

const checksOff = () => process.env.PASSAGE_CHECKS?.trim().toLowerCase() === 'off' || process.env.LEXCRAFT_MODE === 'local';

/** The night's budget: a positive whole number, or the default. */
export function perNight(raw: string | undefined = process.env.PASSAGE_CHECKS_PER_NIGHT): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_PER_NIGHT;
}

/** One night's checks. Never throws. */
export async function sweepPassages(
  limit: number = perNight(),
  check: (id: string) => Promise<PassageCheck | null> = (id) => checkThreadPassage(id),
): Promise<PassageSweepOutcome> {
  if (checksOff()) return { status: 'skipped' };
  try {
    const rows = await prisma.articleThread.findMany({
      where: { targetKind: 'decision', passageQuote: { not: null }, deletedAt: null, isHidden: false },
      select: { id: true },
      orderBy: [{ passageCheckedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: limit,
    });
    const counts = { present: 0, gone: 0, unread: 0 };
    let checked = 0;
    for (const row of rows) {
      const outcome = await check(row.id);
      if (outcome === null) continue;
      checked += 1;
      counts[outcome] += 1;
    }
    console.log(`[forum] passages checked: ${checked} (${counts.present} present, ${counts.gone} gone, ${counts.unread} unread)`);
    return { status: 'done', checked, ...counts };
  } catch (error) {
    // A database error may quote what it was reading: the kind only.
    console.warn(`[forum] passages check failed: ${error instanceof Error ? error.name : 'error'}`);
    return { status: 'failed' };
  }
}

/** The hours, in Rome, in which the night's checks run: after citex's comparison (3-4), before the morning. */
export const NIGHT_HOURS = [5];

const romeHour = (at: Date): number => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(at));

let lastNight: string | null = null;

/** Checks once per night, Rome time: the first tick inside `NIGHT_HOURS` of a Rome day not yet checked. */
export async function maybeSweepPassages(
  now: Date = new Date(),
  sweep: () => Promise<PassageSweepOutcome> = () => sweepPassages(),
): Promise<PassageSweepOutcome | null> {
  if (!NIGHT_HOURS.includes(romeHour(now))) return null;
  const day = romeDay(now);
  if (lastNight === day) return null;
  lastNight = day;
  const outcome = await sweep();
  if (outcome.status === 'failed') lastNight = null; // tried again at the next tick of the night
  return outcome;
}

/** Forgets that tonight was checked (the tests). */
export function resetPassageNight(): void {
  lastNight = null;
}

const TICK_MS = 20 * 60 * 1000;

/**
 * The timer `index.ts` starts on the online server: a tick every twenty minutes, which checks once in the night. A
 * tick does not start while the previous night's run is still going. The timer does not keep the process alive; the
 * function returned stops it.
 */
export function startPassageSweeper(sweep: () => Promise<PassageSweepOutcome | null> = () => maybeSweepPassages()): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    sweep().catch(() => undefined).finally(() => { running = false; });
  }, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
