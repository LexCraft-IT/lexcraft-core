/**
 * One-off: register the public glosse and replies written before citex read them (spec
 * docs/superpowers/specs/2026-12-17-citex-everywhere-design.md §5). Run once after the surface `community` is switched
 * on, in the server's container:
 *
 *   node dist/citex/registerExisting.js
 *
 * One text at a time: it registers a text, then waits until citex has read it (or gives up on it) before it takes the
 * next, so the Python API's queue is never flooded and a text it could not read is counted, not lost silently. A pause
 * between two texts (`CITEX_REGISTER_PAUSE_MS`, 500 by default) leaves the host to everyone else. It may be run again:
 * a text already read is answered at once. It prints counts only, never a text, a title or an author.
 */
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';
import { postLegalApi } from '../norms/resolveReference';
import { citationsFingerprint, registerCitations } from './community';

dotenv.config();

const PAGE = 50;
/** How long one text is waited for: a window of 12,000 characters takes up to a minute on the host. */
const WAIT_MS = 5 * 60_000;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type Counts = { texts: number; read: number; notRead: number; failed: number };

/** Waits for citex to have read a registered text: 'ready', 'off' (the surface is off), or 'not_read'. */
async function waitForReading(text: string): Promise<'ready' | 'off' | 'not_read'> {
  const sha256 = citationsFingerprint(text);
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const { status, data } = await postLegalApi(
      '/extract_citations_spans', { contract: 'citations/1', items: [{ sha256, context: { surface: 'community' } }] },
      { signal: AbortSignal.timeout(30_000) },
    );
    const item = status === 200 && Array.isArray(data.items) ? (data.items[0] as Record<string, unknown> | undefined) : undefined;
    if (!item) return 'not_read';
    if (item.status === 'ready') return 'ready';
    if (item.status === 'disabled') return 'off';
    if (item.status !== 'pending') return 'not_read'; // unavailable, busy, too_long, unknown: asked again by a later run
    await pause(typeof item.retry_after_ms === 'number' ? item.retry_after_ms : 1_500);
  }
  return 'not_read';
}

/** Every public body, oldest first, a page at a time: glosse, then replies and comments of glosse that are not hidden. */
async function* publicBodies(): AsyncGenerator<string> {
  for (let after: string | undefined; ;) {
    const page = await prisma.articleThread.findMany({
      where: { isHidden: false, deletedAt: null, body: { not: '' } },
      select: { id: true, body: true }, orderBy: { id: 'asc' }, take: PAGE, ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    if (!page.length) break;
    for (const row of page) yield row.body;
    after = page[page.length - 1].id;
  }
  for (let after: string | undefined; ;) {
    const page = await prisma.articleComment.findMany({
      where: { isHidden: false, deletedAt: null, body: { not: '' }, thread: { isHidden: false } },
      select: { id: true, body: true }, orderBy: { id: 'asc' }, take: PAGE, ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    if (!page.length) break;
    for (const row of page) yield row.body;
    after = page[page.length - 1].id;
  }
}

export async function registerExisting(pauseMs: number = Number(process.env.CITEX_REGISTER_PAUSE_MS ?? 500)): Promise<Counts> {
  const counts: Counts = { texts: 0, read: 0, notRead: 0, failed: 0 };
  for await (const body of publicBodies()) {
    counts.texts += 1;
    const outcome = await registerCitations(body);
    if (outcome === 'disabled') {
      console.error('[citex] the surface community is off: nothing registered');
      counts.notRead += 1;
      break;
    }
    if (outcome !== 'registered') {
      counts.failed += 1;
    } else {
      try {
        const reading = await waitForReading(body);
        if (reading === 'ready') counts.read += 1;
        else counts.notRead += 1;
      } catch {
        counts.failed += 1;
      }
    }
    if (counts.texts % 100 === 0) console.log(`[citex] ${JSON.stringify(counts)}`);
    await pause(pauseMs);
  }
  return counts;
}

if (require.main === module) {
  registerExisting()
    .then((counts) => console.log(`[citex] done ${JSON.stringify(counts)}`))
    .catch((error) => {
      console.error('[citex] stopped:', error instanceof Error ? error.name : 'error');
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
