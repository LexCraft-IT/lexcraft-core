/**
 * The server's check of a shared passage of a court decision (spec 2026-12-21-decision-passages-design §3.3, D7): is
 * the quotation still in the decision's current text? A court may obscure or correct words after a passage was
 * shared; the reader's panel checks that against the text it holds, but the Forum's lists hold no text, so the
 * server reads the decision, looks for the quotation as the panel does (`locatePassage`, the web's
 * `utils/threadPassages.ts`) and stores what it found: `present`, `gone` (the decision answered and the words are
 * not there, or the courts no longer have the decision), or `unread` (no answer). `forum/views.ts`
 * `isPassageWithheld` shows the quotation away from the text only while the last check is `present` and recent.
 *
 * Run once after a passage is shared, never inside the write, and every night (PR 2). Never throws; the log says the
 * outcome's kind only, never the decision or the words. Off with `PASSAGE_CHECKS=off` (the suite's default) and in
 * the desktop app, which reaches no source.
 */
import { prisma } from '../lib/prisma';
import { readDecisionKey } from '../norms/decisionKey';
import { fetchDecision, SourceHasNoText } from '../assistant/entryText';

export type PassageCheck = 'present' | 'gone' | 'unread';

const PASSAGE_CONTEXT = 32;
const MIN_CONTEXT_MATCH = 8;
const TIMEOUT_MS = 60_000;

export interface StoredPassage {
  quote: string;
  start: number;
  prefix: string;
  suffix: string;
}

function commonSuffixLength(a: string, b: string): number {
  let len = 0;
  const max = Math.min(a.length, b.length);
  while (len < max && a[a.length - 1 - len] === b[b.length - 1 - len]) len++;
  return len;
}

function commonPrefixLength(a: string, b: string): number {
  let len = 0;
  const max = Math.min(a.length, b.length);
  while (len < max && a[len] === b[len]) len++;
  return len;
}

/**
 * Whether the panel would place the passage in `projection`: the web's `locatePassage` (exact at its offset, or one
 * match tolerating only whitespace differences, or the one match among several whose context agrees), answering
 * only whether it lands. Keep the two in step.
 */
export function passageLands(projection: string, passage: StoredPassage): boolean {
  if (!passage.quote || passage.quote.trim().length === 0) return false;
  if (projection.startsWith(passage.quote, passage.start)) return true;
  const tokens = passage.quote.trim().split(/\s+/);
  const regex = new RegExp(tokens.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g');
  const matches: { start: number; end: number }[] = [];
  for (let match: RegExpExecArray | null; (match = regex.exec(projection)) !== null;) {
    matches.push({ start: match.index, end: regex.lastIndex });
  }
  if (matches.length === 0) return false;
  if (matches.length === 1) return true;
  let best = -1;
  let tie = false;
  for (const m of matches) {
    const score = commonSuffixLength(passage.prefix, projection.slice(Math.max(0, m.start - PASSAGE_CONTEXT), m.start))
      + commonPrefixLength(passage.suffix, projection.slice(m.end, m.end + PASSAGE_CONTEXT));
    if (score > best) {
      best = score;
      tie = false;
    } else if (score === best) tie = true;
  }
  return best >= MIN_CONTEXT_MATCH && !tie;
}

const checksOff = () => process.env.PASSAGE_CHECKS?.trim().toLowerCase() === 'off' || process.env.LEXCRAFT_MODE === 'local';

/** What the decision's current text says of the passage. Never throws. */
export async function findPassage(decisionKey: string, passage: StoredPassage): Promise<PassageCheck> {
  const identity = readDecisionKey(decisionKey);
  if (!identity) return 'unread';
  try {
    const { projection } = await fetchDecision({ ...identity }, AbortSignal.timeout(TIMEOUT_MS));
    return passageLands(projection, passage) ? 'present' : 'gone';
  } catch (error) {
    if (error instanceof SourceHasNoText) return 'gone';
    return 'unread';
  }
}

/**
 * Checks one glossa's passage and stores the outcome; null when there is nothing to check (not a decision's passage,
 * emptied, gone) or checks are off. Never throws.
 */
export async function checkThreadPassage(threadId: string, now: () => Date = () => new Date()): Promise<PassageCheck | null> {
  if (checksOff()) return null;
  try {
    const thread = await prisma.articleThread.findUnique({
      where: { id: threadId },
      select: { targetKind: true, decisionKey: true, passageQuote: true, passageStart: true, passagePrefix: true, passageSuffix: true, deletedAt: true },
    });
    if (!thread || thread.targetKind !== 'decision' || !thread.decisionKey || thread.passageQuote === null
      || thread.passageStart === null || thread.deletedAt !== null) return null;
    // The time the reading starts: a slower check begun earlier never overwrites a later one's finding.
    const startedAt = now();
    const outcome = await findPassage(thread.decisionKey, {
      quote: thread.passageQuote, start: thread.passageStart, prefix: thread.passagePrefix ?? '', suffix: thread.passageSuffix ?? '',
    });
    // The glossa may have gone meanwhile, or a check begun later may have stored its finding: nothing to store then.
    await prisma.articleThread.updateMany({
      where: { id: threadId, OR: [{ passageCheckedAt: null }, { passageCheckedAt: { lt: startedAt } }] },
      data: { passageCheck: outcome, passageCheckedAt: startedAt },
    });
    if (outcome !== 'present') console.warn(`[forum] passage check: ${outcome}`);
    return outcome;
  } catch (error) {
    // A database error may quote what it was reading: the kind only.
    console.warn(`[forum] passage check failed: ${error instanceof Error ? error.name : 'error'}`);
    return null;
  }
}
