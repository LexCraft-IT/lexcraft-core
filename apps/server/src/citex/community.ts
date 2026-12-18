/**
 * The texts users write for others, handed to citex (spec docs/superpowers/specs/2026-12-17-citex-everywhere-design.md §5):
 * a glossa's body and a reply's or comment's, public. When one is saved the Python API is asked to read it at once, in
 * the background (`POST /citations_register`); when it is edited, emptied, deleted or hidden, the old text is forgotten
 * (`POST /citations_forget`), so nothing of it stays in the reading's cache. Both routes are internal: the ingress does
 * not route them, and the browser never sends a text to citex: the server does, when it saves one.
 *
 * Never part of the user's write. Each call is short (`TIMEOUT_MS`), never throws, and logs the outcome only: a text is
 * never logged, nor in a failure. A write that ends in a transaction asks for its calls after the commit
 * (`CitationEffects`), never inside it: a rolled-back write registers nothing and forgets nothing.
 */
import { createHash } from 'node:crypto';
import { postLegalApi } from '../norms/resolveReference';

/** The Python API answers at once (the reading goes on in the background); a slow answer is a failure, not a wait. */
export const TIMEOUT_MS = 3_000;

/**
 * A forget that fails is tried again in this process, after each of these waits, before it is given up (the lead's
 * decision, 17 December 2026). An object so that a test can shorten the waits.
 */
export const FORGET_BACKOFF = { ms: [1_000, 5_000, 30_000] };
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type CitationsOutcome = 'registered' | 'disabled' | 'forgotten' | 'absent' | 'skipped' | 'failed';

/** The text's fingerprint as the Python API computes it: SHA-256 of its UTF-8 bytes, lower-case hexadecimal. */
export const citationsFingerprint = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * `CITEX_COMMUNITY_CALLS=off` makes both calls no-ops (outcome 'skipped'), read at call time: a way to stop the server
 * reaching the Python API for this, and what the test suite's setup does so that no test reaches a real one
 * (`tests/setup.ts`; `tests/citexCommunity.test.ts` turns it back on with its own recorder).
 */
const callsOff = (): boolean => process.env.CITEX_COMMUNITY_CALLS?.trim().toLowerCase() === 'off';

/**
 * The calls of one text go to the Python API in the order they were asked, whatever request they come from: a create
 * and a delete in quick succession, or a text edited away and back again (A, B, A), would otherwise cross on the way.
 * One chain per fingerprint, in this process; an entry is dropped when its chain is idle. (Several server instances
 * would need the order kept on the Python side: there is one.)
 */
const chains = new Map<string, Promise<unknown>>();

function inOrder<T>(sha256: string, task: () => Promise<T>): Promise<T> {
  const run = (chains.get(sha256) ?? Promise.resolve()).then(task);
  const tail = run.then(() => undefined, () => undefined);
  chains.set(sha256, tail);
  void tail.then(() => {
    if (chains.get(sha256) === tail) chains.delete(sha256);
  });
  return run;
}

function failed(action: string, reason: string): CitationsOutcome {
  console.warn(`[citex] ${action} failed: ${reason}`);
  return 'failed';
}

/** Asks the Python API to read a text. Never rejects; the outcome is for the tests and the one-off command. */
export async function registerCitations(text: string): Promise<CitationsOutcome> {
  if (!text || callsOff()) return 'skipped';
  return inOrder(citationsFingerprint(text), async () => {
    try {
      const { status, data } = await postLegalApi('/citations_register', { text }, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (status !== 200) return failed('register', `status ${status}`);
      return data.status === 'disabled' ? 'disabled' : 'registered';
    } catch (error) {
      return failed('register', error instanceof Error ? error.name : 'error');
    }
  });
}

/** One attempt to forget: the outcome, or the reason it failed. */
async function forgetOnce(sha256: string): Promise<CitationsOutcome | { reason: string }> {
  try {
    const { status, data } = await postLegalApi('/citations_forget', { sha256 }, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (status !== 200) return { reason: `status ${status}` };
    return data.forgotten === true ? 'forgotten' : 'absent';
  } catch (error) {
    return { reason: error instanceof Error ? error.name : 'error' };
  }
}

/**
 * Asks the Python API to forget a text that is no longer there. A failed attempt is tried again after each wait of
 * `FORGET_BACKOFF` (1 s, 5 s, 30 s), then given up: the outcome is logged once, with the number of attempts, never the
 * text. Never rejects. Retries live in this process: one lost to a restart is not made up (see apps/server/CLAUDE.md).
 */
export async function forgetCitations(text: string): Promise<CitationsOutcome> {
  if (!text || callsOff()) return 'skipped';
  const sha256 = citationsFingerprint(text);
  // The retries stay in the text's chain: a text written again meanwhile is registered after the forget has ended.
  return inOrder(sha256, async () => {
    const waits = FORGET_BACKOFF.ms;
    let last = await forgetOnce(sha256);
    for (let attempt = 0; typeof last !== 'string' && attempt < waits.length; attempt += 1) {
      await wait(waits[attempt]);
      last = await forgetOnce(sha256);
    }
    if (typeof last === 'string') return last;
    return failed('forget', `${last.reason} after ${waits.length + 1} attempts`);
  });
}

/**
 * What a write wants of citex, collected while it runs and asked after it has committed. A text both forgotten and
 * registered (an edit that puts back what another text had) stays registered: forgetting goes first.
 */
export class CitationEffects {
  private readonly toForget = new Set<string>();
  private readonly toRegister = new Set<string>();

  /** A text now public. Empty texts are not texts. */
  register(text: string | null | undefined): void {
    if (text) this.toRegister.add(text);
  }

  /** A text that has left: edited away, emptied, deleted, hidden. */
  forget(text: string | null | undefined): void {
    if (text) this.toForget.add(text);
  }

  /** An edit: the old text goes, the new one is read. Nothing when the text did not change. */
  replace(before: string | null | undefined, after: string | null | undefined): void {
    if (before === after) return;
    this.forget(before);
    this.register(after);
  }

  /**
   * Asks for everything collected, in the background: a caller does not wait for it, and a failure of it is
   * logged by the calls themselves. The returned promise never rejects; the tests wait for it.
   */
  flush(): Promise<void> {
    const forgets = [...this.toForget].filter((text) => !this.toRegister.has(text));
    const registers = [...this.toRegister];
    this.toForget.clear();
    this.toRegister.clear();
    // Side by side: a forget that is being retried never holds a new text back.
    return Promise.all([
      (async () => { for (const text of forgets) await forgetCitations(text); })(),
      (async () => { for (const text of registers) await registerCitations(text); })(),
    ]).then(() => undefined);
  }
}
