import { describe, expect, it } from 'vitest';
import { indexOfLetters, letterOf, nextEventCodeAfter, nextPracticeCodeAfter, nextProceedingCodeAfter } from '../../src/work/codes';
import { lawyer, made, handEvent, changesOf, onLocalFile, prisma, noLostDates } from './support';

noLostDates();

describe('the codes (spec §2)', () => {
  it('starts at P-001, P-001-A and E-0001, and goes on from the highest', () => {
    expect(nextPracticeCodeAfter([])).toBe('P-001');
    expect(nextPracticeCodeAfter(['P-001', 'P-004', 'P-002'])).toBe('P-005');
    expect(nextProceedingCodeAfter('P-001', [])).toBe('P-001-A');
    expect(nextProceedingCodeAfter('P-001', ['P-001-A', 'P-001-C', 'P-002-D'])).toBe('P-001-D');
    expect(nextEventCodeAfter([])).toBe('E-0001');
    expect(nextEventCodeAfter(['E-0001', 'E-0009'])).toBe('E-0010');
  });

  it('grows past 999 practices, past Z proceedings and past 9999 events', () => {
    expect(nextPracticeCodeAfter(['P-999'])).toBe('P-1000');
    expect(nextEventCodeAfter(['E-9999'])).toBe('E-10000');
    expect(nextProceedingCodeAfter('P-007', ['P-007-Z'])).toBe('P-007-AA');
    expect(nextProceedingCodeAfter('P-007', ['P-007-AZ'])).toBe('P-007-BA');
    expect([1, 26, 27, 52, 53, 702, 703].map(letterOf)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
    for (const n of [1, 25, 26, 27, 600, 703, 18278]) expect(indexOfLetters(letterOf(n))).toBe(n);
  });

  it('keeps a practice\'s proceedings apart from another\'s, and ignores what is not a code', () => {
    expect(nextProceedingCodeAfter('P-001', ['P-0010-B', 'P-001-B'])).toBe('P-001-C');
    expect(nextPracticeCodeAfter(['junk', 'P-00x', 'P-003-A'])).toBe('P-001');
  });
});

describe.skipIf(!onLocalFile)('the codes on the register', () => {
  it('gives the sequence, and never gives a code again after it went to the trash', async () => {
    const api = await lawyer();
    const first = await made(api);
    const second = await made(api);
    expect([first.practice.code, second.practice.code]).toEqual(['P-001', 'P-002']);
    expect(first.proceeding.code).toBe('P-001-A');
    expect(second.proceeding.code).toBe('P-002-A');
    const b = await api.post('/proceedings', { practice: 'P-001' });
    expect(b.body.code).toBe('P-001-B');
    const e1 = await handEvent(api, 'P-001-A', '2027-01-10');
    const e2 = await handEvent(api, 'P-001-A', '2027-01-11');
    expect([e1.code, e2.code]).toEqual(['E-0001', 'E-0002']);

    // The highest of each goes to the trash: its code is not given again.
    expect((await api.del(`/events/E-0002?version=${e2.version}`)).status).toBe(200);
    expect((await api.del(`/proceedings/P-001-B?version=${b.body.version}`)).status).toBe(200);
    expect((await api.del(`/practices/P-002?version=${second.practice.version}`)).status).toBe(200);
    expect((await api.post('/practices')).body.code).toBe('P-003');
    expect((await api.post('/proceedings', { practice: 'P-001' })).body.code).toBe('P-001-C');
    expect((await handEvent(api, 'P-001-A', '2027-01-12')).code).toBe('E-0003');
  });

  it('keeps the codes in the change log even if the rows are gone, so they are not reused', async () => {
    const api = await lawyer();
    await made(api);
    await handEvent(api, 'P-001-A', '2027-01-10');
    // Nothing purges Work rows yet; were they gone, the log still holds every code given.
    await prisma.workEvent.deleteMany();
    await prisma.workProceeding.deleteMany();
    await prisma.workPractice.deleteMany();
    expect((await changesOf('practice', 'P-001')).some(([field]) => field === 'code')).toBe(true);
    expect((await api.post('/practices')).body.code).toBe('P-002');
    expect((await api.post('/proceedings', { practice: 'P-002' })).body.code).toBe('P-002-A');
    expect((await handEvent(api, 'P-002-A', '2027-02-01')).code).toBe('E-0002');
  });

  it('writes the width only as far as the number needs, and refuses leading zeros beyond it', async () => {
    const api = await lawyer();
    expect((await api.post('/practices', { code: 'P-0001' })).status).toBe(400);
    expect((await api.post('/practices', { code: 'P-01' })).status).toBe(400);
    expect((await api.post('/practices', { code: 'P-01000' })).status).toBe(400);
    expect((await api.post('/practices', { code: 'P-999' })).status).toBe(201);
    expect((await api.post('/practices')).body.code).toBe('P-1000');
    expect((await api.post('/practices', { code: 'P-1001' })).status).toBe(201);
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const body = { proceeding: proceeding.code, type: 'deadline', title: 'x', rule: 'COST-CONV-70' };
    expect((await api.post('/events', { ...body, origin: 'E-00001' })).status).toBe(400);
    expect((await api.post('/events', { ...body, origin: 'E-001' })).status).toBe(400);
    expect((await api.post('/events', { ...body, origin: h.code })).status).toBe(201);
    expect((await api.post('/events', { proceeding: 'P-001-A0', type: 'deadline', title: 'x', date: '2027-01-01' })).status).toBe(400);
  });

  it('lets the lawyer name a code, once', async () => {
    const api = await lawyer();
    expect((await api.post('/practices', { code: 'P-120' })).body.code).toBe('P-120');
    expect((await api.post('/practices')).body.code).toBe('P-121');
    expect((await api.post('/practices', { code: 'P-120' })).status).toBe(409);
    expect((await api.post('/practices', { code: 'X-1' })).status).toBe(400);
  });
});
