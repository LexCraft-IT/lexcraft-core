import { describe, expect, it } from 'vitest';
import { addMember, changesOf, handEvent, lawyer, made, onLocalFile, prisma, ref, selfMember, type Lawyer } from './support';
import { appliedRate, timeValue } from '../../src/work/money';

/**
 * Time and expense entries (spec 2026-12-07-work-time-fees-design §2, §3, §8, §11; `src/work/service/entries.ts`).
 * Invented names and figures only.
 */
type EntryRow = { id: string; version: number; kind: string; minutes: number | null; amountCents: number | null; rateCents: number | null; appliedRateCents: number | null; valueCents: number | null; billing: string; description: string; date: string };
const entries = async (api: Lawyer, query = '') => (await api.get(`/entries${query}`)).body.entries as EntryRow[];

describe('what a time entry is worth', () => {
  it('is its minutes by its rate, rounded half up to the cent, in whole numbers', () => {
    const cases: Array<[number, number, number]> = [
      [60, 22000, 22000],
      [90, 22000, 33000],
      [1, 22000, 367], // 366.67
      [7, 15000, 1750],
      [1, 30, 1], // 0.5 of a cent: up
      [1, 29, 0], // 0.48: down
      [1, 90, 2], // 1.5: up
      [50, 12345, 10288], // 10287.5: up
      [1440, 2_000_000_000, 48_000_000_000],
      [45, 0, 0],
    ];
    for (const [minutes, rate, cents] of cases) expect({ minutes, rate, cents: timeValue(minutes, rate) }).toEqual({ minutes, rate, cents });
  });

  it('takes the entry\'s own rate before the practice\'s, and the practice\'s before the member\'s (G-690)', () => {
    expect(appliedRate({ rateCents: 100 }, 200, 300)).toBe(100);
    expect(appliedRate({ rateCents: null }, 200, 300)).toBe(200);
    expect(appliedRate({ rateCents: null }, null, 300)).toBe(300);
    expect(appliedRate({ rateCents: null }, null, null)).toBeNull();
    // A rate of nothing is a rate: the work is not charged, and nothing behind it applies.
    expect(appliedRate({ rateCents: 0 }, 200, 300)).toBe(0);
    expect(appliedRate({ rateCents: null }, 0, 300)).toBe(0);
    // On an issued document it follows no rate but its own: the one the issue wrote on it, or none.
    expect(appliedRate({ rateCents: 100 }, 200, 300, true)).toBe(100);
    expect(appliedRate({ rateCents: null }, 200, 300, true)).toBeNull();
  });
});

describe.skipIf(!onLocalFile)('time and expense entries', () => {
  it('a fixed fee is worth its amount, has neither minutes nor a rate, and counts with the time (T169)', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const hearing = await handEvent(api, proceeding.code, '2027-03-10');
    const fee = await api.post('/entries', { kind: 'fee', practice: practice.code, date: '2027-03-10', amountCents: 80000, description: 'Atto di citazione', event: hearing.code });
    expect(fee.status).toBe(201);
    expect(fee.body).toMatchObject({ kind: 'fee', expenseKind: null, amountCents: 80000, valueCents: 80000, minutes: null, rateCents: null, appliedRateCents: null, event: { code: hearing.code }, billing: 'to_bill' });
    const base = { practice: practice.code, date: '2027-03-10', description: 'Fase di studio' };
    for (const body of [
      { ...base, kind: 'fee' },
      { ...base, kind: 'fee', amountCents: 0 },
      { ...base, kind: 'fee', amountCents: 100, minutes: 30 },
      { ...base, kind: 'fee', amountCents: 100, rateCents: 100 },
      { ...base, kind: 'fee', amountCents: 100, expenseKind: 'exempt' },
    ]) expect({ body, status: (await api.post('/entries', body)).status }).toEqual({ body, status: 400 });
    await api.post('/entries', { kind: 'fee', practice: practice.code, date: '2027-03-11', amountCents: 5000, description: 'Non addebitato', billable: false });
    const accounts = (await api.get(`/practices/${practice.code}/accounts`)).body.accounts;
    expect(accounts).toMatchObject({ timeCents: 80000, feesCents: 80000, toBillCents: 80000, minutes: 0 });
    const toBill = (await api.get('/views/to-bill')).body.practices.find((row: { practice: { code: string } }) => row.practice.code === practice.code);
    expect(toBill).toMatchObject({ timeCents: 80000, expensesCents: 0, totalCents: 80000 });
    // On a document it is worth its amount; issued, it is no longer to bill, and still worth it.
    const client = (await api.post('/subjects', { kind: 'person', name: 'Mario Rossi' })).body.id;
    const doc = (await api.post('/fee-documents', { practice: practice.code, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body;
    expect(doc).toMatchObject({ entriesCents: 80000, entriesCount: 1, entriesMinutes: 0 });
    expect((await api.post(`/fee-documents/${doc.id}/issue`, { version: doc.version, issuedOn: '2027-03-15' })).status).toBe(200);
    expect((await api.get(`/practices/${practice.code}/accounts`)).body.accounts).toMatchObject({ timeCents: 80000, feesCents: 80000, toBillCents: 0 });
    expect((await api.get(`/entries?practice=${practice.code}&kind=fee`)).body.entries.map((entry: { billing: string }) => entry.billing).sort()).toEqual(['billed', 'not_billable']);
  });

  it('an expense says whether it was advanced for the client or is taxable; it starts as advanced (T169)', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const base = { kind: 'expense', practice: practice.code, date: '2027-03-10' };
    const advanced = await api.post('/entries', { ...base, amountCents: 54500, description: 'Contributo unificato' });
    expect(advanced.body.expenseKind).toBe('exempt');
    const taxable = await api.post('/entries', { ...base, amountCents: 3000, description: 'Copie', expenseKind: 'taxable' });
    expect(taxable.body.expenseKind).toBe('taxable');
    expect((await api.patch(`/entries/${advanced.body.id}`, { version: 1, expenseKind: 'taxable' })).body.expenseKind).toBe('taxable');
    expect((await api.post('/entries', { ...base, amountCents: 100, description: 'x', expenseKind: 'altro' })).status).toBe(400);
    const time = await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 30, description: 'Studio' });
    expect((await api.patch(`/entries/${time.body.id}`, { version: 1, expenseKind: 'taxable' })).status).toBe(400);
  });

  it('a practice says how it is billed, and the firm its accounting (T169)', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const card = (await api.get(`/practices/${practice.code}`)).body;
    expect(card.billingMode).toBeNull();
    expect((await api.patch(`/practices/${practice.code}`, { version: card.version, billingMode: 'per_act' })).body.billingMode).toBe('per_act');
    expect((await api.patch(`/practices/${practice.code}`, { version: card.version + 1, billingMode: 'monthly' })).status).toBe(400);
    const org = (await api.get('/org')).body;
    expect(org).toMatchObject({ taxRegime: 'ordinary', generalExpensesBp: 1500, cpaBp: 400, vatBp: 2200, withholdingBp: 2000, billingMode: 'hourly', timeTracking: true });
    const changed = await api.patch('/org', { version: org.version, taxRegime: 'flat_rate', generalExpensesBp: 1000, timeTracking: false });
    expect(changed.body).toMatchObject({ name: org.name, taxRegime: 'flat_rate', generalExpensesBp: 1000, timeTracking: false, version: org.version + 1 });
    for (const body of [{ cpaBp: -1 }, { vatBp: 10001 }, { taxRegime: 'altro' }, { billingMode: 'x' }, { generalExpensesBp: 1.5 }]) {
      expect({ body, status: (await api.patch('/org', { version: org.version + 1, ...body })).status }).toEqual({ body, status: 400 });
    }
  });

  it('a time is the session\'s member\'s unless another is named, and is worth its minutes by the rate that applies', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const { practice, proceeding } = await made(api);
    const hearing = await handEvent(api, proceeding.code, '2027-03-10');
    const res = await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 90, description: '  Udienza di prima comparizione ', event: hearing.code });
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['amountCents', 'appliedRateCents', 'billable', 'billing', 'createdAt', 'date', 'description', 'event', 'expenseKind', 'feeDocument', 'id', 'kind', 'member', 'minutes', 'practice', 'proceeding', 'rateCents', 'updatedAt', 'valueCents', 'version']);
    // No rate anywhere: it counts its minutes and is worth nothing yet. Its event brings its proceeding.
    expect(res.body).toMatchObject({
      kind: 'time', practice: { code: practice.code }, proceeding: { code: proceeding.code }, event: { code: hearing.code }, date: '2027-03-10', minutes: 90, amountCents: null,
      rateCents: null, appliedRateCents: null, valueCents: null, member: { id: self }, description: 'Udienza di prima comparizione', billable: true, billing: 'to_bill', feeDocument: null, version: 1,
    });
    const id = res.body.id as string;
    const read = async () => (await entries(api)).find((entry) => entry.id === id) as EntryRow;
    // The member's rate, then the practice's over it, then the entry's own over both.
    const member = (await api.get('/members')).body.members[0];
    expect((await api.patch(`/members/${self}`, { version: member.version, hourlyRateCents: 20000 })).body.hourlyRateCents).toBe(20000);
    expect(await read()).toMatchObject({ rateCents: null, appliedRateCents: 20000, valueCents: 30000 });
    const card = (await api.get(`/practices/${practice.code}`)).body;
    expect((await api.patch(`/practices/${practice.code}`, { version: card.version, hourlyRateCents: 15000 })).body.hourlyRateCents).toBe(15000);
    expect(await read()).toMatchObject({ rateCents: null, appliedRateCents: 15000, valueCents: 22500 });
    const own = await api.patch(`/entries/${id}`, { version: 1, rateCents: 30000 });
    expect(own.body).toMatchObject({ rateCents: 30000, appliedRateCents: 30000, valueCents: 45000, version: 2 });
    // Cleared, it follows the practice's again; with the practice's gone, the member's.
    expect((await api.patch(`/entries/${id}`, { version: 2, rateCents: null })).body).toMatchObject({ rateCents: null, appliedRateCents: 15000 });
    expect((await api.patch(`/practices/${practice.code}`, { version: card.version + 1, hourlyRateCents: null })).status).toBe(200);
    expect(await read()).toMatchObject({ appliedRateCents: 20000, valueCents: 30000 });
    // Another member's time is worth that member's rate.
    const trainee = await addMember(api, 'Sara Greco', { role: 'trainee', hourlyRateCents: 8000 });
    const hers = await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-11', minutes: 45, description: 'Ricerca', memberId: trainee });
    expect(hers.body).toMatchObject({ member: ref(trainee, 'Sara Greco'), appliedRateCents: 8000, valueCents: 6000 });
  });

  it('an expense has its amount and is worth it; what cannot be is refused without repeating it', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const other = await made(api);
    const cost = await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-10', amountCents: 12300, description: 'Contributo unificato', proceeding: proceeding.code });
    expect(cost.status).toBe(201);
    expect(cost.body).toMatchObject({ kind: 'expense', amountCents: 12300, valueCents: 12300, minutes: null, rateCents: null, appliedRateCents: null, proceeding: { code: proceeding.code }, event: null, billing: 'to_bill' });
    // Nobody in particular paid it.
    expect((await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-10', amountCents: 2400, description: 'Diritti di copia', memberId: null })).body.member).toBeNull();
    const base = { practice: practice.code, date: '2027-03-10', description: 'Canarino Rossi, colloquio' };
    const left = await addMember(api, 'Paolo Conti', { state: 'left' });
    const refused: Array<[Record<string, unknown>, number]> = [
      [{ ...base, kind: 'time' }, 400],
      [{ ...base, kind: 'time', minutes: 0 }, 400],
      [{ ...base, kind: 'time', minutes: 1441 }, 400],
      [{ ...base, kind: 'time', minutes: 1.5 }, 400],
      [{ ...base, kind: 'time', minutes: 60, amountCents: 100 }, 400],
      [{ ...base, kind: 'time', minutes: 60, memberId: null }, 400],
      [{ ...base, kind: 'time', minutes: 60, memberId: left }, 400],
      [{ ...base, kind: 'time', minutes: 60, memberId: '00000000-0000-4000-8000-000000000000' }, 400],
      [{ ...base, kind: 'time', minutes: 60, rateCents: -1 }, 400],
      [{ ...base, kind: 'time', minutes: 60, rateCents: 1_000_000_001 }, 400],
      [{ ...base, kind: 'expense', amountCents: 100_000_000_000_001 }, 400],
      [{ ...base, kind: 'expense' }, 400],
      [{ ...base, kind: 'expense', amountCents: 0 }, 400],
      [{ ...base, kind: 'expense', amountCents: 100, minutes: 30 }, 400],
      [{ ...base, kind: 'expense', amountCents: 100, rateCents: 100 }, 400],
      [{ ...base, kind: 'travel', amountCents: 100 }, 400],
      [{ ...base, kind: 'time', minutes: 60, description: '   ' }, 400],
      [{ ...base, kind: 'time', minutes: 60, description: 'x'.repeat(501) }, 400],
      [{ ...base, kind: 'time', minutes: 60, date: '2027-02-30' }, 400],
      [{ ...base, kind: 'time', minutes: 60, proceeding: other.proceeding.code }, 400],
      [{ ...base, kind: 'time', minutes: 60, event: 'E-9999' }, 400],
      [{ ...base, kind: 'time', minutes: 60, value: 1 }, 400],
      [{ ...base, kind: 'time', minutes: 60, practice: 'P-999' }, 404],
    ];
    for (const [body, status] of refused) {
      const res = await api.post('/entries', body);
      expect({ body, status: res.status }).toEqual({ body, status });
      expect(JSON.stringify(res.body)).not.toContain('Canarino');
    }
    expect(await prisma.workEntry.count()).toBe(2);
    // The largest amount of time and fees is kept as it is, past what 32 bits hold, and so is a sum of them; a cent
    // more is refused (the database's sums of amounts must stay within what a number holds exactly).
    const largest = 100_000_000_000;
    expect((await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-12', amountCents: largest + 1, description: 'Troppo' })).status).toBe(400);
    const large = await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-12', amountCents: largest, description: 'Deposito cauzionale' });
    expect(large.body).toMatchObject({ amountCents: largest, valueCents: largest });
    expect((await prisma.workEntry.findUniqueOrThrow({ where: { id: large.body.id } })).amountCents).toBe(largest);
    expect((await prisma.workEntry.aggregate({ _sum: { amountCents: true } }))._sum.amountCents).toBe(largest + 12300 + 2400);
    // The largest rate, for a whole day: still exact.
    const worth = await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-12', minutes: 1439, rateCents: 1_000_000_000, description: 'Un giorno intero' });
    expect(worth.body.valueCents).toBe(23_983_333_333);
    const self = (await api.get('/members')).body.members[0];
    expect((await api.patch(`/members/${self.id}`, { version: self.version, hourlyRateCents: 1_000_000_001 })).status).toBe(400);
    expect((await api.patch(`/practices/${practice.code}`, { version: practice.version, hourlyRateCents: -1 })).status).toBe(400);
  });

  it('is changed under its version, with its place and its member; the log names it by its practice\'s code', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const second = (await api.post('/proceedings', { practice: practice.code })).body;
    const hearing = await handEvent(api, second.code, '2027-03-10');
    const colleague = await addMember(api, 'Paolo Conti');
    const made1 = (await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'Studio del fascicolo', proceeding: proceeding.code })).body;
    const moved = await api.patch(`/entries/${made1.id}`, { version: 1, event: hearing.code, minutes: 75, memberId: colleague, billable: false, date: '2027-03-11', description: 'Studio e udienza' });
    expect(moved.status).toBe(200);
    // The event brings its proceeding with it.
    expect(moved.body).toMatchObject({ proceeding: { code: second.code }, event: { code: hearing.code }, minutes: 75, member: ref(colleague, 'Paolo Conti'), billable: false, billing: 'not_billable', date: '2027-03-11', version: 2 });
    // A proceeding that is not the event's is refused, with the event named or kept; the event taken away leaves the proceeding.
    expect((await api.patch(`/entries/${made1.id}`, { version: 2, proceeding: proceeding.code, event: hearing.code })).status).toBe(400);
    expect((await api.patch(`/entries/${made1.id}`, { version: 2, proceeding: proceeding.code })).status).toBe(400);
    expect((await api.patch(`/entries/${made1.id}`, { version: 2, proceeding: null })).status).toBe(400);
    expect((await api.patch(`/entries/${made1.id}`, { version: 2, proceeding: second.code })).body.version).toBe(2);
    expect((await api.patch(`/entries/${made1.id}`, { version: 2, event: null })).body).toMatchObject({ proceeding: { code: second.code }, event: null, version: 3 });
    expect((await api.patch(`/entries/${made1.id}`, { version: 3, proceeding: null })).body).toMatchObject({ proceeding: null, event: null, version: 4 });
    // The same again keeps the version; an old one is a conflict; a kind and a practice are not fields to change.
    expect((await api.patch(`/entries/${made1.id}`, { version: 4, minutes: 75 })).body.version).toBe(4);
    const stale = await api.patch(`/entries/${made1.id}`, { version: 1, minutes: 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('version_conflict');
    for (const body of [{ kind: 'expense' }, { practice: 'P-002' }, { amountCents: 100 }, { minutes: 0 }, { memberId: null }]) {
      expect({ body, status: (await api.patch(`/entries/${made1.id}`, { version: 4, ...body })).status }).toEqual({ body, status: 400 });
    }
    expect((await api.patch(`/entries/${made1.id}`, { minutes: 5 })).status).toBe(400);
    expect((await api.patch('/entries/00000000-0000-4000-8000-000000000000', { version: 1, minutes: 5 })).status).toBe(404);
    expect((await api.patch('/entries/non-un-id', { version: 1, minutes: 5 })).status).toBe(404);
    const log = await changesOf('entry', practice.code);
    expect(log).toContainEqual(['minutes', null, '60']);
    expect(log).toContainEqual(['proceeding', null, proceeding.code]);
    expect(log).toContainEqual(['proceeding', proceeding.code, second.code]);
    expect(log).toContainEqual(['event', null, hearing.code]);
    expect(log).toContainEqual(['event', hearing.code, null]);
    expect(log).toContainEqual(['billable', 'true', 'false']);
    expect(log.map(([field]) => field)).not.toContain('proceedingId');
  });

  it('goes to the trash and comes back; an entry of a practice in the trash is neither listed nor counted', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const a = (await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'Colloquio' })).body;
    await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-09', amountCents: 5000, description: 'Notifica' });
    expect((await api.del(`/entries/${a.id}`)).status).toBe(400);
    expect((await api.del(`/entries/${a.id}?version=9`)).status).toBe(409);
    const gone = await api.del(`/entries/${a.id}?version=1`);
    expect(gone.body).toEqual({ id: a.id, version: 2 });
    expect((await entries(api)).map((entry) => entry.description)).toEqual(['Notifica']);
    expect((await entries(api, '?trashed=true')).map((entry) => entry.description)).toEqual(['Colloquio']);
    expect((await api.patch(`/entries/${a.id}`, { version: 2, minutes: 5 })).status).toBe(404);
    const back = await api.post(`/entries/${a.id}/restore`, { version: 2 });
    expect(back.body).toMatchObject({ id: a.id, version: 3, billing: 'to_bill' });
    expect((await api.post(`/entries/${a.id}/restore`, { version: 3 })).status).toBe(404);
    // The practice goes: its entries are neither listed nor counted, and no new one is written; it comes back with them.
    const hours = async () => (await api.get('/views/hours?from=2027-03-09&to=2027-03-11')).body.totalMinutes;
    expect(await hours()).toBe(60);
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    expect(await entries(api)).toEqual([]);
    expect(await hours()).toBe(0);
    expect((await api.patch(`/entries/${a.id}`, { version: 3, minutes: 5 })).status).toBe(404);
    expect((await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 10, description: 'x' })).status).toBe(404);
    expect((await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    expect(await entries(api)).toHaveLength(2);
    expect(await hours()).toBe(60);
  });

  it('is listed the newest day first, 100 a page, by practice, member, kind, days and scope', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const colleague = await addMember(api, 'Paolo Conti');
    const { practice } = await made(api);
    const other = (await api.post('/practices')).body;
    await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'Mio, prima pratica' });
    await api.post('/entries', { kind: 'time', practice: other.code, date: '2027-03-12', minutes: 30, description: 'Del collega, seconda pratica', memberId: colleague, billable: false });
    await api.post('/entries', { kind: 'expense', practice: other.code, date: '2027-03-11', amountCents: 900, description: 'Spesa, seconda pratica' });
    const said = async (query: string) => (await entries(api, query)).map((entry) => entry.description);
    expect(await said('')).toEqual(['Del collega, seconda pratica', 'Spesa, seconda pratica', 'Mio, prima pratica']);
    expect(await said(`?practice=${other.code}`)).toEqual(['Del collega, seconda pratica', 'Spesa, seconda pratica']);
    expect(await said(`?member=${colleague}`)).toEqual(['Del collega, seconda pratica']);
    expect(await said('?scope=mine')).toEqual(['Spesa, seconda pratica', 'Mio, prima pratica']);
    expect(await said('?kind=expense')).toEqual(['Spesa, seconda pratica']);
    expect(await said('?from=2027-03-11')).toEqual(['Del collega, seconda pratica', 'Spesa, seconda pratica']);
    expect(await said('?to=2027-03-11&from=2027-03-11')).toEqual(['Spesa, seconda pratica']);
    expect(await said('?billing=not_billable')).toEqual(['Del collega, seconda pratica']);
    expect(await said('?billing=to_bill')).toEqual(['Spesa, seconda pratica', 'Mio, prima pratica']);
    expect(await said('?billing=billed')).toEqual([]);
    for (const bad of ['kind=travel', 'billing=paid', 'scope=team', 'member=nessuno', 'from=ieri', 'cursor=ultimo', 'practice=pratica']) expect({ bad, status: (await api.get(`/entries?${bad}`)).status }).toEqual({ bad, status: 400 });
    // 230 more on one day: three pages, none twice, the cursor an id.
    const register = await prisma.workRegister.findFirstOrThrow();
    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code } });
    await prisma.workEntry.createMany({ data: Array.from({ length: 230 }, (_, i) => ({ registerId: register.id, practiceId: row.id, kind: 'time', date: '2027-02-01', minutes: 10, memberId: self, description: `Voce ${i + 1}` })) });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = (await api.get(`/entries${cursor ? `?cursor=${cursor}` : ''}`)).body as { entries: EntryRow[]; nextCursor: string | null };
      expect(page.entries.length).toBeLessThanOrEqual(100);
      if (page.nextCursor !== null) expect(page.nextCursor).toBe(page.entries[page.entries.length - 1].id);
      seen.push(...page.entries.map((entry) => entry.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(233);
    expect((await api.get('/entries?cursor=00000000-0000-4000-8000-0000000000ff')).status).toBe(400);
  });

  it('on a document it is drafted, then billed; billed, it is neither changed nor trashed; no longer to be charged, it leaves its draft', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const a = (await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'In bozza' })).body;
    const b = (await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-11', minutes: 30, description: 'Fatturata' })).body;
    // The documents' routes come with their own pull request: two rows written as they will write them.
    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code } });
    const document = (status: string, seq: number) => prisma.workFeeDocument.create({ data: { registerId: row.registerId, practiceId: row.id, kind: 'proforma', status, number: `${practice.code}/0${seq}`, seq } });
    const [draft, issued] = [await document('draft', 1), await document('issued', 2)];
    await prisma.workEntry.update({ where: { id: a.id }, data: { feeDocumentId: draft.id } });
    await prisma.workEntry.update({ where: { id: b.id }, data: { feeDocumentId: issued.id } });
    const byText = Object.fromEntries((await entries(api)).map((entry) => [entry.description, entry])) as Record<string, EntryRow & { feeDocument: { id: string; number: string; kind: string; state: string } | null }>;
    expect(byText['In bozza']).toMatchObject({ billing: 'drafted', feeDocument: { id: draft.id, number: `${practice.code}/01`, kind: 'proforma', state: 'draft' } });
    expect(byText['Fatturata']).toMatchObject({ billing: 'billed', feeDocument: { id: issued.id, state: 'issued' } });
    expect((await entries(api, '?billing=drafted')).map((entry) => entry.description)).toEqual(['In bozza']);
    expect((await entries(api, '?billing=billed')).map((entry) => entry.description)).toEqual(['Fatturata']);
    expect(await entries(api, '?billing=to_bill')).toEqual([]);
    // Billed: nothing of it moves until its document is reopened.
    for (const res of [await api.patch(`/entries/${b.id}`, { version: 1, minutes: 45 }), await api.del(`/entries/${b.id}?version=1`)]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('entry_billed');
    }
    // Drafted: it is changed; made not billable, it leaves the draft.
    expect((await api.patch(`/entries/${a.id}`, { version: 1, minutes: 45 })).body).toMatchObject({ minutes: 45, billing: 'drafted' });
    expect((await api.patch(`/entries/${a.id}`, { version: 2, billable: false })).body).toMatchObject({ billing: 'not_billable', feeDocument: null });
    expect((await prisma.workEntry.findUniqueOrThrow({ where: { id: a.id } })).feeDocumentId).toBeNull();
    // A document in the trash holds nothing: its entries are to bill again.
    await prisma.workFeeDocument.update({ where: { id: issued.id }, data: { deletedAt: new Date() } });
    expect((await entries(api, '?billing=to_bill')).map((entry) => entry.description)).toEqual(['Fatturata']);
    expect((await api.patch(`/entries/${b.id}`, { version: 1, minutes: 45 })).status).toBe(200);
    // Made not billable while its document is in the trash, it leaves it: the document would not come back with it.
    expect((await api.patch(`/entries/${b.id}`, { version: 2, billable: false })).body.billing).toBe('not_billable');
    expect((await prisma.workEntry.findUniqueOrThrow({ where: { id: b.id } })).feeDocumentId).toBeNull();
  });

  it('the hours: the minutes of each day of an interval, the empty days included, of the firm or mine', async () => {
    const api = await lawyer();
    const colleague = await addMember(api, 'Paolo Conti');
    const { practice } = await made(api);
    const time = (date: string, minutes: number, extra: Record<string, unknown> = {}) => api.post('/entries', { kind: 'time', practice: practice.code, date, minutes, description: 'Lavoro', ...extra });
    await time('2027-03-08', 60);
    await time('2027-03-08', 45, { billable: false });
    await time('2027-03-10', 120, { memberId: colleague });
    await time('2027-03-15', 30);
    await api.post('/entries', { kind: 'expense', practice: practice.code, date: '2027-03-09', amountCents: 500, description: 'Spesa' });
    const week = (await api.get('/views/hours?from=2027-03-08&to=2027-03-14')).body;
    expect(week).toEqual({
      from: '2027-03-08', to: '2027-03-14', totalMinutes: 225,
      days: [{ date: '2027-03-08', minutes: 105 }, { date: '2027-03-09', minutes: 0 }, { date: '2027-03-10', minutes: 120 }, { date: '2027-03-11', minutes: 0 }, { date: '2027-03-12', minutes: 0 }, { date: '2027-03-13', minutes: 0 }, { date: '2027-03-14', minutes: 0 }],
    });
    expect((await api.get('/views/hours?from=2027-03-08&to=2027-03-14&scope=mine')).body.totalMinutes).toBe(105);
    expect((await api.get('/views/hours?from=2027-03-01&to=2027-05-01')).status).toBe(200);
    for (const bad of ['from=2027-03-14&to=2027-03-08', 'from=2027-03-01&to=2027-05-02', 'from=2027-03-01', 'from=ieri&to=oggi']) expect({ bad, status: (await api.get(`/views/hours?${bad}`)).status }).toEqual({ bad, status: 400 });
  });

  it('a member an entry names is not trashed: it leaves the firm, and its time stays its own', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const colleague = await addMember(api, 'Paolo Conti');
    await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'Ricerca', memberId: colleague });
    const refused = await api.del(`/members/${colleague}?version=1`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('member_in_use');
    expect((await api.patch(`/members/${colleague}`, { version: 1, state: 'left' })).status).toBe(200);
    expect((await entries(api))[0]).toMatchObject({ description: 'Ricerca' });
    expect((await api.get('/entries')).body.entries[0].member).toEqual(ref(colleague, 'Paolo Conti', 'left'));
    // An entry in the trash names it still.
    const row = (await entries(api))[0];
    expect((await api.del(`/entries/${row.id}?version=${row.version}`)).status).toBe(200);
    expect((await api.del(`/members/${colleague}?version=2`)).status).toBe(409);
  });

  it('another account\'s entries are not reachable, and the list is the session\'s register\'s', async () => {
    const api = await lawyer();
    const other = await lawyer('un-altro');
    const { practice } = await made(api);
    const theirs = await made(other);
    const mine = (await api.post('/entries', { kind: 'time', practice: practice.code, date: '2027-03-10', minutes: 60, description: 'Mia' })).body;
    const hers = (await other.post('/entries', { kind: 'time', practice: theirs.practice.code, date: '2027-03-10', minutes: 30, description: 'Sua' })).body;
    expect((await entries(api)).map((entry) => entry.id)).toEqual([mine.id]);
    expect((await entries(other)).map((entry) => entry.id)).toEqual([hers.id]);
    expect((await api.patch(`/entries/${hers.id}`, { version: 1, minutes: 5 })).status).toBe(404);
    expect((await api.del(`/entries/${hers.id}?version=1`)).status).toBe(404);
    // Nor is one of hers a page of mine.
    expect((await api.get(`/entries?cursor=${hers.id}`)).status).toBe(400);
    expect((await api.get('/views/hours?from=2027-03-10&to=2027-03-10')).body.totalMinutes).toBe(60);
  });
});
