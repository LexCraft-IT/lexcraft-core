import { describe, expect, it, vi } from 'vitest';
import { startNoticeJob } from '../../src/work/noticeJob';
import { handEvent, lawyer, made, onLocalFile, type Lawyer } from './support';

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
    const { proceeding } = await made(api, { client: CANARIES[0], counterparty: CANARIES[1], responsible: CANARIES[3], notes: CANARIES[4] }, { subject: CANARIES[4] });
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline', title: CANARIES[2], responsible: CANARIES[3] });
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
    expect((await api.post(`/alerts/${e.code}.2027-03-10.to_do.due/snooze`, { until: '2027-03-10T14:00:00Z', now: NOW.toISOString() })).status).toBe(200);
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
