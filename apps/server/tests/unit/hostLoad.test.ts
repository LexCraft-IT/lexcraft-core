import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOAD_CLOSES_AFTER_MS, LOAD_REOPENS_AFTER_MS, LOAD_STALE_MS, LoadGate, readHostLoad } from '../../src/auth/hostLoad';

const STEP = 30_000;
/** Measures every thirty seconds for `ms`, and answers the time of the last one. */
function hold(gate: LoadGate, percent: number | null, limit: number | null, from: number, ms: number): number {
  let at = from;
  for (; at <= from + ms; at += STEP) gate.record(percent, limit, at);
  return at - STEP;
}

describe('the load closes sign-up only when it lasts', () => {
  it('stays open under a peak shorter than the time, and closes once it is reached', () => {
    const gate = new LoadGate();
    let now = hold(gate, 95, 80, 0, LOAD_CLOSES_AFTER_MS - STEP);
    expect(gate.isClosed(80, now)).toBe(false);
    gate.record(95, 80, now + STEP);
    expect(gate.isClosed(80, now + STEP)).toBe(true);

    const peaks = new LoadGate();
    now = hold(peaks, 95, 80, 0, LOAD_CLOSES_AFTER_MS - STEP);
    peaks.record(50, 80, now + STEP);
    now = hold(peaks, 95, 80, now + 2 * STEP, LOAD_CLOSES_AFTER_MS - STEP);
    expect(peaks.isClosed(80, now)).toBe(false);
  });

  it('reopens by itself, only well under the limit and only after a while', () => {
    const gate = new LoadGate();
    let now = hold(gate, 95, 80, 0, LOAD_CLOSES_AFTER_MS);
    now = hold(gate, 70, 80, now + STEP, 60 * 60_000);
    expect(gate.isClosed(80, now)).toBe(true);
    now = hold(gate, 60, 80, now + STEP, LOAD_REOPENS_AFTER_MS - STEP);
    expect(gate.isClosed(80, now)).toBe(true);
    gate.record(60, 80, now + STEP);
    expect(gate.isClosed(80, now + STEP)).toBe(false);
  });

  it('counts for nothing without a limit, without a fresh measurement, or after the limit changes', () => {
    const gate = new LoadGate();
    const now = hold(gate, 95, 80, 0, LOAD_CLOSES_AFTER_MS);
    expect(gate.isClosed(null, now)).toBe(false);
    expect(gate.isClosed(80, now + LOAD_STALE_MS + 1)).toBe(false);
    expect(gate.reading(now + LOAD_STALE_MS + 1)).toBeNull();
    // A stricter limit keeps it closed at once; a wider one opens it.
    expect(gate.isClosed(70, now)).toBe(true);
    gate.record(95, 70, now + STEP);
    expect(gate.isClosed(70, now + STEP)).toBe(true);
    gate.record(95, 90, now + 2 * STEP);
    expect(gate.isClosed(90, now + 2 * STEP)).toBe(false);
  });

  it('does not count as time over the limit the time nobody measured', () => {
    const gate = new LoadGate();
    gate.record(95, 80, 0);
    gate.record(95, 80, LOAD_CLOSES_AFTER_MS * 2);
    expect(gate.isClosed(80, LOAD_CLOSES_AFTER_MS * 2)).toBe(false);
  });
});

describe('after a gap in the measurements', () => {
  it('the gate that was closed starts again, open', () => {
    const gate = new LoadGate();
    const now = hold(gate, 95, 80, 0, LOAD_CLOSES_AFTER_MS);
    expect(gate.isClosed(80, now)).toBe(true);
    const later = now + LOAD_STALE_MS + STEP;
    gate.record(10, 80, later);
    expect(gate.isClosed(80, later)).toBe(false);
  });
});

describe('reading the load', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('is in percent of the processors, and null where the system has none', () => {
    vi.spyOn(os, 'cpus').mockReturnValue(Array(8).fill({}) as os.CpuInfo[]);
    vi.spyOn(os, 'loadavg').mockReturnValue([6, 1, 1]);
    expect(readHostLoad()).toBe(75);
    vi.spyOn(os, 'loadavg').mockReturnValue([0, 0, 0]);
    expect(readHostLoad()).toBeNull();
    vi.spyOn(os, 'loadavg').mockImplementation(() => { throw new Error('no'); });
    expect(readHostLoad()).toBeNull();
  });
});
