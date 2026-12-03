import { romeDay, romeMinutes } from './clock';
import { isSnoozed, raisedAlerts } from './service/alerts';
import { inWork } from './service/common';
import { noticeItems, noticeLine, noticeText } from './notice';
import { onWorkWrite } from './notifier';

/**
 * The sidecar's alert job (spec §6.3), started by the local entry and stopped on shutdown: every minute, and right after
 * any Work write, it computes the alerts and, when some are new, writes ONE line for the shell on stdout
 * (`LEXCRAFT_NOTIFY count=<n> text=<base64>`, see `src/local/main.ts`). New: not snoozed, and not already notified for the
 * same alert on the same day (so a term inside its notice window is told again on a new day, not each minute). An alert
 * whose snooze has ended is new again: the snooze it came back from is part of what was notified. Nothing goes out
 * between 00:00 and 07:00 in Rome: a screen locked for the night must not light up, so what became due at midnight waits
 * for the morning (the alerts are still computed, and the first check from 07:00 tells them). The memory of what was
 * notified lives in the process: after a restart the alerts due are told once more, which is what the lawyer wants when
 * the app starts at login. The timer is unref'd, so it never keeps the process alive.
 *
 * Nothing here names a client: the text is `noticeText`, counts only. Failures are logged by their kind, never by their message.
 */

export const NOTICE_EVERY_MS = 60_000;
/** The first minute of the day, in Rome, from which a notice may go out: 07:00. */
export const NOTICE_FROM_MINUTES = 7 * 60;

export type NoticeJobOptions = {
  /** The local profile's id. */
  userId: string;
  /** Where the line goes: stdout in the app; a test passes its own. Called once per notice, with the line and its newline. */
  write: (line: string) => void;
  intervalMs?: number;
  now?: () => Date;
  /** Where a failure is reported, by kind. */
  report?: (message: string) => void;
};

export type NoticeJob = {
  /** Computes and, if some alert is new, writes the line. Overlapping calls are folded into one run and one rerun. Resolves to the number notified. */
  check: () => Promise<number>;
  stop: () => void;
};

export function startNoticeJob(options: NoticeJobOptions): NoticeJob {
  const { userId, write, intervalMs = NOTICE_EVERY_MS, now = () => new Date(), report = (message) => process.stderr.write(`[lexcraft] ${message}\n`) } = options;
  const notified = new Set<string>();
  let stopped = false;
  let running: Promise<number> | null = null;
  let again = false;

  async function run(): Promise<number> {
    const at = now();
    const today = romeDay(at);
    // The night is quiet: nothing is computed for the shell, nothing is marked as told, the morning's first check tells it all.
    if (romeMinutes(at) < NOTICE_FROM_MINUTES) return 0;
    const alerts = await inWork(userId, (tx) => raisedAlerts(tx, userId, at));
    // Yesterday's marks are forgotten: the same alert is told again on a new day.
    for (const key of notified) if (!key.startsWith(`${today}|`)) notified.delete(key);
    // The day, the alert and the snooze it came back from (a snooze that has ended leaves its end behind: a new key).
    const keyOf = (alert: (typeof alerts)[number]) => `${today}|${alert.id}|${alert.snoozedUntil?.toISOString() ?? ''}`;
    const fresh = alerts.filter((alert) => !isSnoozed(alert, at) && !notified.has(keyOf(alert)));
    if (stopped || fresh.length === 0) return 0;
    for (const alert of fresh) notified.add(keyOf(alert));
    write(noticeLine(fresh.length, noticeText(noticeItems(fresh))));
    return fresh.length;
  }

  function check(): Promise<number> {
    if (stopped) return Promise.resolve(0);
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let total = 0;
      try {
        do {
          again = false;
          total += await run();
        } while (again && !stopped);
      } catch (error) {
        report(`alert check failed: ${error instanceof Error ? error.name : typeof error}`);
      } finally {
        running = null;
      }
      return total;
    })();
    return running;
  }

  const timer = setInterval(() => void check(), intervalMs);
  timer.unref();
  const unsubscribe = onWorkWrite(() => void check());
  void check();

  return {
    check,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
    },
  };
}
