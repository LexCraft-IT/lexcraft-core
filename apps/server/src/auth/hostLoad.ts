import os from 'node:os';

/**
 * Whether the machine can take more people (spec 2026-12-23-signup-seats-design §1): the one-minute load of the whole
 * host, in percent of its processors. In a container `os.loadavg()` reads the host's own figure, the other containers'
 * work included. Kept in this process's memory: the online server is one process, and a restart starts open.
 */
export const LOAD_CLOSES_AFTER_MS = 5 * 60_000;
export const LOAD_REOPENS_AFTER_MS = 10 * 60_000;
/** Sign-up reopens only this many points under the limit, or a load that sits on it would open and close it all day. */
export const LOAD_REOPEN_MARGIN = 20;
/** A measurement older than this says nothing about now: only the seats count then. */
export const LOAD_STALE_MS = 2 * 60_000;

/** The load now, in percent of the processors; null where the system has none (Windows answers three zeros). */
export function readHostLoad(): number | null {
  try {
    const averages = os.loadavg();
    const processors = os.cpus().length;
    if (processors < 1 || averages.every((value) => value === 0) || !Number.isFinite(averages[0])) return null;
    return Math.round((averages[0] / processors) * 100);
  } catch {
    return null;
  }
}

export class LoadGate {
  private last: { percent: number; at: number } | null = null;
  private limit: number | null = null;
  private closed = false;
  /** Since when the load has been on the side that would change the gate; null while it is not. */
  private since: number | null = null;

  /** One measurement against the limit in force. */
  record(percent: number | null, limit: number | null, now: number): void {
    // Measurements apart by more than the stale time say nothing of what happened between them: the gate starts again,
    // open, as it has been answering since the last one went stale.
    if (this.last && now - this.last.at > LOAD_STALE_MS) {
      this.closed = false;
      this.since = null;
    }
    if (limit !== this.limit) {
      // Another limit is another question, and what was over the old one may be under this one: open, unless the new
      // one is stricter still.
      this.closed = this.closed && this.covers(limit);
      this.limit = limit;
      this.since = null;
    }
    if (percent === null) return;
    this.last = { percent, at: now };
    if (limit === null) return;
    const turning = this.closed ? percent <= limit - LOAD_REOPEN_MARGIN : percent > limit;
    if (!turning) {
      this.since = null;
      return;
    }
    this.since ??= now;
    if (now - this.since >= (this.closed ? LOAD_REOPENS_AFTER_MS : LOAD_CLOSES_AFTER_MS)) {
      this.closed = !this.closed;
      this.since = null;
    }
  }

  /** Whether what is over the limit measured against is over this one too. */
  private covers(limit: number | null): boolean {
    return limit !== null && this.limit !== null && limit <= this.limit;
  }

  /** The last measurement, while it still says something about now. */
  reading(now: number): number | null {
    return this.last && now - this.last.at <= LOAD_STALE_MS ? this.last.percent : null;
  }

  /** Whether the load closes sign-up, under the limit in force: never without a fresh measurement. */
  isClosed(limit: number | null, now: number): boolean {
    return this.closed && this.covers(limit) && this.reading(now) !== null;
  }
}

export const hostLoad = new LoadGate();
