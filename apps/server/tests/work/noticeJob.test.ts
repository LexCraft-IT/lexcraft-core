import { describe, expect, it, vi } from 'vitest';
import type { startNoticeJob as StartNoticeJob } from '../../src/work/noticeJob';
import { addMember, addParty, addSubject, fixClock, handEvent, lawyer, type Lawyer, made, onLocalFile, resetClockAfterEach } from './support';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const startNoticeJob: typeof StartNoticeJob = onLocalFile
  ? (await import('../../src/work/noticeJob')).startNoticeJob
  : (() => { throw new Error('local mode only'); });

resetClockAfterEach();

/**
 * The sidecar's alert job (spec §6.3) on the local file: one line on the injected writer for new alerts only, never a
 * name in it, a check after each write, stopped on shutdown. Nothing here writes to the real stdout.
 */

const NOW = new Date('2027-03-10T09:00:00Z'); // 10:00 in Rome
const CANARIES = ['CANARIO-CLIENTE-Rossi', 'CANARIO-CONTROPARTE-Bianchi', 'CANARIO-TITOLO-Memoria', 'CANARIO-RESPONSABILE-Verdi', 'CANARIO-NOME-PRATICA'];

function harness(api: Lawyer, start = NOW) {
  const lines: string[] = [];
  const reports: string[] = [];
  const clock = { now: start };
  const job = startNoticeJob({ userId: api.user.id, write: (line) => lines.push(line), intervalMs: 3_600_000, now: () => clock.now, report: (message) => reports.push(message) });
  const parsed = () => lines.map((line) => {
    const match = /^LEXCRAFT_NOTIFY count=(\d+) text=([A-Za-z0-9+/]+={0,2})\n$/.exec(line);
    expect(match).not.toBeNull();
    return { count: Number(match![1]), text: Buffer.from(match![2], 'base64').toString('utf8') };
  });
  return { job, lines, reports, clock, parsed };
}

describe.skipIf(!onLocalFile)('the alert job', () => {
  it('writes one line for the new alerts, with counts and no name of a client, a counterparty or an event', async () => {
    const api = await lawyer();
    // The responsible is a member of the firm, with a canary for a name.
    const canaryMember = await addMember(api, CANARIES[3]);
    const { practice, proceeding } = await made(api, { responsibleMemberId: canaryMember, notes: CANARIES[4] }, { subject: CANARIES[4] });
    // Its client and its counterparty are subjects of the address book, each with a canary for a name.
    await addParty(api, practice.code, await addSubject(api, CANARIES[0]), 'client');
    await addParty(api, practice.code, await addSubject(api, CANARIES[1]), 'counterparty');
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline', title: CANARIES[2], responsibleMemberId: canaryMember });
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline', title: CANARIES[2] });
    await handEvent(api, proceeding.code, '2027-03-11', { type: 'hearing', title: CANARIES[2], notes: CANARIES[0] });
    await handEvent(api, proceeding.code, '2027-03-08', { type: 'deadline', title: CANARIES[2] });
    const { job, lines, parsed } = harness(api);
    expect(await job.check()).toBe(4);
    expect(lines).toHaveLength(1);
    expect(parsed()).toEqual([{ count: 4, text: '1 scadenza scaduta, 2 scadenze oggi, 1 udienza domani' }]);
    for (const canary of CANARIES) expect(lines[0]).not.toContain(canary);
    job.stop();
  });

  it('writes nothing when no alert is new, and one line again only for the ones that are', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    const { job, lines, parsed } = harness(api);
    expect(await job.check()).toBe(1);
    expect(await job.check()).toBe(0);
    expect(await job.check()).toBe(0);
    expect(lines).toHaveLength(1);
    // The write itself makes the job check (below), so the new alert is told without a call of ours.
    await handEvent(api, proceeding.code, '2027-03-11', { type: 'deadline' });
    await vi.waitFor(() => expect(lines).toHaveLength(2), { timeout: 5000 });
    expect(await job.check()).toBe(0);
    expect(parsed().map((line) => line.text)).toEqual(['1 scadenza oggi', '1 scadenza domani']);
    expect(lines).toHaveLength(2);
    job.stop();
  });

  it('writes nothing for an empty register', async () => {
    const api = await lawyer();
    const { job, lines } = harness(api);
    expect(await job.check()).toBe(0);
    expect(lines).toEqual([]);
    job.stop();
  });

  it('tells the same alert again on a new day, not within the day', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-03-12', { type: 'deadline' });
    const { job, lines, clock, parsed } = harness(api);
    await job.check();
    clock.now = new Date('2027-03-10T17:00:00Z');
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-11T09:00:00Z');
    expect(await job.check()).toBe(1);
    clock.now = new Date('2027-03-12T09:00:00Z');
    expect(await job.check()).toBe(1);
    expect(lines).toHaveLength(3);
    expect(parsed().map((line) => line.text)).toEqual(['1 scadenza nei prossimi giorni', '1 scadenza domani', '1 scadenza oggi']);
    job.stop();
  });

  it('leaves out a snoozed alert until its snooze ends', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    expect((fixClock(NOW.toISOString()), await api.post(`/alerts/${e.code}.2027-03-10.to_do.due/snooze`, { until: '2027-03-10T14:00:00Z' })).status).toBe(200);
    const { job, lines, clock, parsed } = harness(api);
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-10T13:59:59Z');
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-10T14:00:01Z');
    expect(await job.check()).toBe(1);
    expect(lines).toHaveLength(1);
    expect(parsed()[0].text).toBe('1 scadenza oggi');
    job.stop();
  });

  it('tells an alert again once its snooze has ended: notified, snoozed, then exactly one new line', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const e = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    const { job, lines, clock, parsed } = harness(api);
    expect(await job.check()).toBe(1);
    fixClock(NOW.toISOString());
    expect((await api.post(`/alerts/${e.code}.2027-03-10.to_do.due/snooze`, { until: '2027-03-10T14:00:00Z' })).status).toBe(200);
    // The snooze itself made the job check: the alert is snoozed, nothing is written.
    clock.now = new Date('2027-03-10T13:00:00Z');
    expect(await job.check()).toBe(0);
    expect(lines).toHaveLength(1);
    clock.now = new Date('2027-03-10T14:00:01Z');
    expect(await job.check()).toBe(1);
    expect(await job.check()).toBe(0);
    expect(lines).toHaveLength(2);
    expect(parsed().map((line) => line.text)).toEqual(['1 scadenza oggi', '1 scadenza oggi']);
    // A second snooze, a second return: one more line, no more.
    fixClock('2027-03-10T14:10:00Z');
    expect((await api.post(`/alerts/${e.code}.2027-03-10.to_do.due/snooze`, { until: '2027-03-10T16:00:00Z' })).status).toBe(200);
    clock.now = new Date('2027-03-10T16:00:01Z');
    expect(await job.check()).toBe(1);
    expect(lines).toHaveLength(3);
    job.stop();
  });

  it('is quiet between 00:00 and 07:00 in Rome: what became due at midnight is told from 07:00', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-03-11', { type: 'deadline' });
    // 00:00 in Rome on the 11th, then 06:59, then 07:00 (winter time: UTC+1).
    const { job, lines, clock, parsed } = harness(api, new Date('2027-03-10T23:00:00Z'));
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-11T05:59:00Z');
    expect(await job.check()).toBe(0);
    expect(lines).toEqual([]);
    clock.now = new Date('2027-03-11T06:00:00Z');
    expect(await job.check()).toBe(1);
    expect(parsed()).toEqual([{ count: 1, text: '1 scadenza oggi' }]);
    // The night comes again after the day: the same alert is told on the next morning, not at midnight.
    clock.now = new Date('2027-03-11T23:30:00Z');
    expect(await job.check()).toBe(0);
    expect(lines).toHaveLength(1);
    // A summer morning: 07:00 is 05:00 UTC.
    clock.now = new Date('2027-07-01T04:59:00Z');
    expect(await job.check()).toBe(0);
    job.stop();
  });

  it('opens the morning at 07:00 on the clock of Rome in summer time too: 05:00 UTC', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-07-01', { type: 'deadline' });
    const { job, lines, clock, parsed } = harness(api, new Date('2027-07-01T04:59:00Z'));
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-07-01T05:00:00Z');
    expect(await job.check()).toBe(1);
    expect(parsed()).toEqual([{ count: 1, text: '1 scadenza oggi' }]);
    expect(lines).toHaveLength(1);
    job.stop();
  });

  it('keeps 07:00 of Rome on the day the clocks change (28 March 2027, 02:00 becomes 03:00)', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-03-28', { type: 'deadline' });
    // Before the change Rome is UTC+1, after it UTC+2. 07:00 that day is already summer time: 05:00 UTC.
    const { job, lines, clock, parsed } = harness(api, new Date('2027-03-28T00:30:00Z')); // 01:30 CET, the night
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-28T01:30:00Z'); // 03:30 CEST, an hour after the jump: still the night
    expect(await job.check()).toBe(0);
    clock.now = new Date('2027-03-28T04:59:00Z'); // 06:59 CEST
    expect(await job.check()).toBe(0);
    expect(lines).toEqual([]);
    clock.now = new Date('2027-03-28T05:00:00Z'); // 07:00 CEST
    expect(await job.check()).toBe(1);
    expect(parsed()).toEqual([{ count: 1, text: '1 scadenza oggi' }]);
    job.stop();
  });

  it('keeps 07:00 of Rome on the day the clocks go back (31 October 2027)', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    await handEvent(api, proceeding.code, '2027-10-31', { type: 'deadline' });
    const { job, lines, clock } = harness(api, new Date('2027-10-31T05:59:00Z')); // 06:59 CET: the clocks went back at 03:00
    expect(await job.check()).toBe(0);
    expect(lines).toEqual([]);
    clock.now = new Date('2027-10-31T06:00:00Z'); // 07:00 CET
    expect(await job.check()).toBe(1);
    job.stop();
  });

  it('checks right after a write to Work, and not after a read or a refused write', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const { job, lines, parsed } = harness(api);
    await job.check();
    expect(lines).toEqual([]);
    await api.get('/events');
    expect((await api.post('/events', { proceeding: 'P-999-Z', type: 'deadline', title: 't', date: '2027-03-10' })).status).toBe(404);
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    await vi.waitFor(() => expect(lines).toHaveLength(1), { timeout: 5000 });
    expect(parsed()[0]).toEqual({ count: 1, text: '1 scadenza oggi' });
    job.stop();
  });

  it('stops on shutdown: no check after it, no listener, and a timer that does not keep the process alive', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const spy = vi.spyOn(globalThis, 'setInterval');
    const { job, lines } = harness(api);
    const timer = spy.mock.results[0].value as NodeJS.Timeout;
    spy.mockRestore();
    expect(timer.hasRef()).toBe(false);
    await job.check();
    job.stop();
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await job.check()).toBe(0);
    expect(lines).toEqual([]);
  });

  it('reports a failure by its kind only and goes on', async () => {
    const api = await lawyer();
    const { job, reports } = harness({ ...api, user: { ...api.user, id: 'nessun-profilo' } } as Lawyer);
    expect(await job.check()).toBe(0);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/^alert check failed: \w+$/);
    expect(reports[0]).not.toContain('nessun-profilo');
    job.stop();
  });
});
