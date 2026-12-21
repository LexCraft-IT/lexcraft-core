/**
 * The nightly comparison (spec docs/superpowers/specs/2026-12-17-citex-everywhere-design.md §5): the scrapers' cache
 * keeps a public text beside its reading, and a forget that was lost on the way (the Python API down for longer than
 * the retries, a restart) would leave a deleted text there for a year. Once a night the server sends the SHA-256 of
 * every glossa and every reply that still exists and is public, in one call, and the Python API deletes the entries
 * of the others (`POST /citations_community_keep`): a lost forget lasts a day at most.
 *
 * The list is sent only whole: if reading the database fails midway nothing is sent, since the Python API would
 * delete what exists. Counts only in the log, never a text; never throws. A server instance that restarts the same
 * night sends it again: the call is idempotent. Texts written in the last hour are left alone by the Python API.
 */
import { prisma } from '../lib/prisma';
import { romeDay } from '../lingo/studyDay';
import { postLegalApi } from '../norms/resolveReference';
import { citationsFingerprint } from './community';
import { PUBLIC_REPLY, PUBLIC_THREAD } from './communityTexts';

const PAGE = 500;
/** What the Python API accepts in one call. */
export const MAX_FINGERPRINTS = 200_000;
/** The Python API reads its whole citex namespace, one entry at a time: it may take a while. */
const TIMEOUT_MS = 10 * 60_000;

export type SweepOutcome =
  | { status: 'skipped' | 'failed' | 'too_many' }
  | { status: 'done'; sent: number; kept: number; forgotten: number };

/**
 * The fingerprint of every public text: the glosse's bodies, then the replies' and comments', a page at a time. The
 * pages follow `id > last id seen`, never a Prisma cursor: a cursor on a row deleted meanwhile gives an empty page, and
 * a list that ends early, sent as complete, would make the Python API delete the entries of texts that exist.
 */
export async function publicFingerprints(pageSize: number = PAGE): Promise<Set<string>> {
  const found = new Set<string>();
  for (let after: string | undefined; ;) {
    const page = await prisma.articleThread.findMany({
      where: { ...PUBLIC_THREAD, ...(after ? { id: { gt: after } } : {}) }, select: { id: true, body: true }, orderBy: { id: 'asc' }, take: pageSize,
    });
    if (!page.length) break;
    for (const row of page) found.add(citationsFingerprint(row.body));
    after = page[page.length - 1].id;
  }
  for (let after: string | undefined; ;) {
    const page = await prisma.articleComment.findMany({
      where: { ...PUBLIC_REPLY, ...(after ? { id: { gt: after } } : {}) }, select: { id: true, body: true }, orderBy: { id: 'asc' }, take: pageSize,
    });
    if (!page.length) break;
    for (const row of page) found.add(citationsFingerprint(row.body));
    after = page[page.length - 1].id;
  }
  return found;
}

/** One comparison. Never throws; off with `CITEX_COMMUNITY_CALLS=off`. */
export async function sweepCommunityCitations(): Promise<SweepOutcome> {
  // Off, or the desktop app (it reaches no source, and has no scrapers' cache to compare).
  if (process.env.CITEX_COMMUNITY_CALLS?.trim().toLowerCase() === 'off' || process.env.LEXCRAFT_MODE === 'local') return { status: 'skipped' };
  try {
    const fingerprints = await publicFingerprints();
    if (fingerprints.size > MAX_FINGERPRINTS) {
      console.warn(`[citex] community comparison not sent: ${fingerprints.size} texts, more than one call holds`);
      return { status: 'too_many' };
    }
    const { status, data } = await postLegalApi(
      '/citations_community_keep', { sha256s: [...fingerprints], complete: true }, { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (status !== 200) {
      console.warn(`[citex] community comparison failed: status ${status}`);
      return { status: 'failed' };
    }
    const kept = typeof data.kept === 'number' ? data.kept : 0;
    const forgotten = typeof data.forgotten === 'number' ? data.forgotten : 0;
    console.log(`[citex] community comparison: ${fingerprints.size} sent, ${kept} kept, ${forgotten} forgotten`);
    return { status: 'done', sent: fingerprints.size, kept, forgotten };
  } catch (error) {
    // A database error may quote what it was reading: the kind only.
    console.warn(`[citex] community comparison failed: ${error instanceof Error ? error.name : 'error'}`);
    return { status: 'failed' };
  }
}

/** The hours, in Rome, in which the night's comparison runs: after the day's writing, before the morning's. */
export const NIGHT_HOURS = [3, 4];

const romeHour = (at: Date): number => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(at));

let lastNight: string | null = null;

/** Sweeps once per night, Rome time: the first check inside `NIGHT_HOURS` of a Rome day that has not been swept. */
export async function maybeSweepCommunityCitations(now: Date = new Date(), sweep: () => Promise<SweepOutcome> = sweepCommunityCitations): Promise<SweepOutcome | null> {
  if (!NIGHT_HOURS.includes(romeHour(now))) return null;
  const day = romeDay(now);
  if (lastNight === day) return null;
  lastNight = day;
  const outcome = await sweep();
  if (outcome.status === 'failed') lastNight = null; // tried again at the next check of the night
  return outcome;
}

/** Forgets that tonight was swept (the tests). */
export function resetNight(): void {
  lastNight = null;
}

const CHECK_MS = 20 * 60 * 1000;

/**
 * The timer `index.ts` starts on the online server: a check every twenty minutes, which sweeps once in the night. The
 * timer does not keep the process alive; the function returned stops it.
 */
export function startCommunityCitationSweeper(sweep: () => Promise<SweepOutcome | null> = () => maybeSweepCommunityCitations()): () => void {
  const timer = setInterval(() => {
    sweep().catch(() => undefined);
  }, CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
