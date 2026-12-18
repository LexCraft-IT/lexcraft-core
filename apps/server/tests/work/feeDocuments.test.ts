import { describe, expect, it } from 'vitest';
import { addMember, addSubject, changesOf, lawyer as firmLawyer, made, onLocalFile, prisma, selfMember, type Lawyer } from './support';

/**
 * Fee documents, collections and the totals (spec 2026-12-07-work-time-fees-design §4–§6, §8, §11;
 * `src/work/service/feeDocuments.ts`, `collections.ts`, `accounts.ts`). Invented names and figures only.
 */
type Doc = Record<string, unknown> & { id: string; version: number; number: string; state: string; amountCents: number; missing: string[]; entries: Array<{ id: string; billing: string; rateCents: number | null; valueCents: number | null }> };
/**
 * A lawyer whose firm asks no general expenses, CPA or VAT, and whose expenses here are taxable: a document's total is
 * then its fee and its expenses, the one amount of B3 these tests describe. The lines themselves are
 * `feeDocumentLines.test.ts`'s (spec 2026-12-13-work-contabilita-design §3).
 */
async function lawyer(...args: Parameters<typeof firmLawyer>): Promise<Lawyer> {
  const api = await firmLawyer(...args);
  const org = (await api.get('/org')).body;
  await api.patch('/org', { version: org.version, generalExpensesBp: 0, cpaBp: 0, vatBp: 0 });
  return api;
}
const time = async (api: Lawyer, practice: string, minutes: number, extra: Record<string, unknown> = {}) =>
  (await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes, description: 'Lavoro', ...extra })).body as { id: string; version: number };
const expense = async (api: Lawyer, practice: string, amountCents: number, extra: Record<string, unknown> = {}) =>
  (await api.post('/entries', { kind: 'expense', practice, date: '2027-03-09', amountCents, description: 'Spesa', expenseKind: 'taxable', ...extra })).body as { id: string; version: number };
const accounts = async (api: Lawyer, practice: string) => (await api.get(`/practices/${practice}/accounts`)).body.accounts as Record<string, number>;
/** A firm whose one member is charged 200 euro an hour, a practice and its client. */
async function firm() {
  const api = await lawyer();
  const self = await selfMember(api);
  const member = (await api.get('/members')).body.members[0];
  await api.patch(`/members/${self}`, { version: member.version, hourlyRateCents: 20000 });
  const { practice } = await made(api);
  const client = await addSubject(api, 'Mario Rossi');
  return { api, self, practice: practice.code as string, client };
}
/** A document of the practice, ready and issued. */
async function issued(api: Lawyer, practice: string, client: string, body: Record<string, unknown> = {}) {
  const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', recipientSubjectId: client, reason: 'Compenso', ...body })).body as Doc;
  const res = await api.post(`/fee-documents/${draft.id}/issue`, { version: draft.version, issuedOn: '2027-03-15' });
  expect(res.status).toBe(200);
  return res.body as Doc;
}

describe.skipIf(!onLocalFile)('a fee document', () => {
  it('a draft follows its entries; issued, its amount and the rates that applied are written, and neither moves again', async () => {
    const { api, self, practice, client } = await firm();
    const a = await time(api, practice, 90);
    const b = await time(api, practice, 30, { rateCents: 30000 });
    const c = await expense(api, practice, 12300);
    await time(api, practice, 60, { billable: false });
    const made1 = await api.post('/fee-documents', { practice, kind: 'proforma', take: true });
    expect(made1.status).toBe(201);
    const draft = made1.body as Doc;
    // 90 minutes at 200 and 30 at 300 are the fee, 450 euro; the expense, 123, is a line of its own (spec 2026-12-13 §3.3).
    expect(draft).toMatchObject({
      kind: 'proforma', status: 'draft', state: 'draft', number: `${practice}/01`, practice: { code: practice }, proforma: null, invoice: null, recipient: null, reason: null,
      amountCents: 45000, totalCents: 57300, netCents: 57300, amountSet: false, entriesCents: 57300, entriesMinutes: 120, entriesCount: 3, issuedOn: null, collectedCents: 0, collectedOn: null, outstandingCents: 0,
      missing: ['recipient', 'reason'], version: 1,
    });
    expect(draft.entries.map((entry) => entry.billing)).toEqual(['drafted', 'drafted', 'drafted']);
    expect(Object.keys(draft).sort()).toEqual([
      'advance', 'advanceLeftCents', 'advanceSettledCents', 'amountCents', 'amountSet', 'collectedCents', 'collectedOn', 'collections', 'createdAt', 'deductions', 'dueOn', 'entries', 'entriesCents', 'entriesCount', 'entriesMinutes', 'id', 'invoice', 'invoiceNumber', 'invoicedOn',
      'issuedOn', 'kind', 'lines', 'missing', 'netCents', 'notes', 'number', 'outstandingCents', 'ownRates', 'practice', 'proceeding', 'proforma', 'rates', 'reason', 'recipient', 'regime', 'responsible', 'stamp', 'state', 'status', 'totalCents', 'updatedAt', 'version', 'withholding',
    ]);
    // The list answers the same document, without its entries and its collections.
    const page = (await api.get('/fee-documents')).body;
    expect(Object.keys(page).sort()).toEqual(['documents', 'nextCursor']);
    const { entries: _entries, collections: _collections, ...row } = draft as Doc & { collections: unknown[] };
    expect(page.documents).toEqual([row]);
    // With something missing it is not issued, and the refusal says what by name.
    const refused = await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ detail: expect.any(String), error: 'fee_document_incomplete', missing: ['recipient', 'reason'] });
    const ready = await api.patch(`/fee-documents/${draft.id}`, { version: 1, recipientSubjectId: client, reason: 'Compenso per la fase introduttiva' });
    expect(ready.body).toMatchObject({ recipient: { id: client, name: 'Mario Rossi' }, missing: [], version: 2 });
    // The rate changes before it is issued: the draft follows.
    const member = (await api.get('/members')).body.members[0];
    await api.patch(`/members/${self}`, { version: member.version, hourlyRateCents: 24000 });
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ amountCents: 36000 + 15000, totalCents: 36000 + 15000 + 12300 });
    const done = await api.post(`/fee-documents/${draft.id}/issue`, { version: 2, issuedOn: '2027-03-15' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'issued', state: 'issued', amountCents: 51000, totalCents: 63300, netCents: 63300, amountSet: true, issuedOn: '2027-03-15', outstandingCents: 63300, missing: [], version: 3 });
    // The rate that applied is on each time entry now; the expense has none.
    expect(Object.fromEntries((done.body as Doc).entries.map((entry) => [entry.id, entry.rateCents]))).toEqual({ [a.id]: 24000, [b.id]: 30000, [c.id]: null });
    // Issued, nothing of it moves: not with the member's rate, not by a change of its entries.
    const now = (await api.get('/members')).body.members[0];
    await api.patch(`/members/${self}`, { version: now.version, hourlyRateCents: 10000 });
    const after = (await api.get(`/fee-documents/${draft.id}`)).body as Doc;
    expect(after).toMatchObject({ amountCents: 51000, totalCents: 63300, entriesCents: 63300 });
    expect(after.entries.every((entry) => entry.billing === 'billed')).toBe(true);
    for (const res of [await api.patch(`/entries/${a.id}`, { version: 3, minutes: 5 }), await api.del(`/entries/${a.id}?version=3`)]) expect(res.body.error).toBe('entry_billed');
    // Reopened, it is a draft with what it was issued with; its amount given back to the entries follows them again.
    const reopened = await api.post(`/fee-documents/${draft.id}/reopen`, { version: 3 });
    expect(reopened.body).toMatchObject({ status: 'draft', state: 'draft', amountCents: 51000, totalCents: 63300, amountSet: true, issuedOn: null, version: 4 });
    expect((await api.patch(`/fee-documents/${draft.id}`, { version: 4, amountCents: null })).body).toMatchObject({ amountSet: false, amountCents: 51000 });
    expect((await api.patch(`/entries/${a.id}`, { version: 3, rateCents: null })).body.appliedRateCents).toBe(10000);
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ amountCents: 15000 + 15000, totalCents: 15000 + 15000 + 12300 });
    // The log names it by its practice's code, and no name.
    const log = await changesOf('feeDocument', practice);
    expect(log).toContainEqual(['number', null, `${practice}/01`]);
    expect(log).toContainEqual(['status', 'draft', 'issued']);
    expect(JSON.stringify(log)).not.toContain('Rossi');
  });

  it('its number is the practice\'s code and a counter never given twice, the trash included', async () => {
    const { api, practice } = await firm();
    const other = (await api.post('/practices')).body.code as string;
    const first = (await api.post('/fee-documents', { practice, kind: 'proforma' })).body as Doc;
    expect((await api.del(`/fee-documents/${first.id}?version=1`)).status).toBe(200);
    const second = (await api.post('/fee-documents', { practice, kind: 'invoice' })).body as Doc;
    expect([first.number, second.number]).toEqual([`${practice}/01`, `${practice}/02`]);
    expect(((await api.post('/fee-documents', { practice: other, kind: 'proforma' })).body as Doc).number).toBe(`${other}/01`);
    expect((await api.post(`/fee-documents/${first.id}/restore`, { version: 2 })).body).toMatchObject({ number: `${practice}/01`, state: 'draft' });
    expect(((await api.post('/fee-documents', { practice, kind: 'proforma' })).body as Doc).number).toBe(`${practice}/03`);
  });

  it('its entries are the practice\'s, to be charged, and on no other document; the set is written whole, or taken', async () => {
    const { api, practice } = await firm();
    const other = (await api.post('/practices')).body.code as string;
    const [a, b, c] = [await time(api, practice, 60), await time(api, practice, 30), await expense(api, practice, 5000)];
    const free = await time(api, practice, 15, { billable: false });
    const foreign = await time(api, other, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', entryIds: [a.id] })).body as Doc;
    expect(draft.entriesCount).toBe(1);
    const second = (await api.post('/fee-documents', { practice, kind: 'proforma', entryIds: [b.id] })).body as Doc;
    for (const entryIds of [[free.id], [foreign.id], [b.id], ['00000000-0000-4000-8000-000000000000']]) {
      expect({ entryIds, status: (await api.patch(`/fee-documents/${draft.id}`, { version: 1, entryIds })).status }).toEqual({ entryIds, status: 400 });
    }
    expect((await api.post('/fee-documents', { practice, kind: 'proforma', take: true, entryIds: [c.id] })).status).toBe(400);
    // The whole set: one leaves, one joins.
    const set = await api.patch(`/fee-documents/${draft.id}`, { version: 1, entryIds: [c.id] });
    expect(set.body).toMatchObject({ entriesCount: 1, entriesCents: 5000, version: 2 });
    expect((await api.get(`/entries?billing=to_bill&practice=${practice}`)).body.entries.map((entry: { id: string }) => entry.id)).toEqual([a.id]);
    // «Prepara il proforma dai tempi», on the draft that is there: what is to bill joins it, the other draft's stays.
    const taken = await api.post(`/fee-documents/${draft.id}/take`, { version: 2 });
    expect(taken.body).toMatchObject({ entriesCount: 2, version: 3 });
    expect((await api.get(`/fee-documents/${second.id}`)).body.entriesCount).toBe(1);
    // A draft in the trash holds nothing: its entries are to bill, and another draft may take them.
    expect((await api.del(`/fee-documents/${second.id}?version=1`)).status).toBe(200);
    expect((await api.post(`/fee-documents/${draft.id}/take`, { version: 3 })).body.entriesCount).toBe(3);
    expect((await api.post(`/fee-documents/${second.id}/restore`, { version: 2 })).body.entriesCount).toBe(0);
    // A draft that comes back before another took its entries has them again.
    const d = await time(api, practice, 45);
    const third = (await api.post('/fee-documents', { practice, kind: 'proforma', entryIds: [d.id] })).body as Doc;
    expect((await api.del(`/fee-documents/${third.id}?version=1`)).status).toBe(200);
    expect((await api.get(`/entries?billing=to_bill&practice=${practice}`)).body.entries.map((entry: { id: string }) => entry.id)).toEqual([d.id]);
    expect((await api.post(`/fee-documents/${third.id}/restore`, { version: 2 })).body).toMatchObject({ entriesCount: 1, entriesMinutes: 45 });
    // The set a draft already has is no write: the same version.
    expect((await api.patch(`/fee-documents/${third.id}`, { version: 3, entryIds: [d.id] })).body.version).toBe(3);
  });

  it('a write on an entry of a draft is a write on the draft: the version a page read no longer issues it', async () => {
    const { api, practice, client } = await firm();
    const [a, b, c] = [await time(api, practice, 60), await time(api, practice, 30), await time(api, practice, 15)];
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    expect(draft).toMatchObject({ version: 1, amountCents: 35000 });
    // An entry goes to the trash: the draft covers less, and is another version of itself.
    expect((await api.del(`/entries/${b.id}?version=2`)).status).toBe(200);
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ version: 2, amountCents: 25000, entriesCount: 2 });
    const stale = await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' });
    expect({ status: stale.status, error: stale.body.error }).toEqual({ status: 409, error: 'version_conflict' });
    // One is no longer to be charged, another changes its minutes: each time, another version.
    expect((await api.patch(`/entries/${c.id}`, { version: 2, billable: false })).body.billing).toBe('not_billable');
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ version: 3, amountCents: 20000, entriesCount: 1 });
    expect((await api.patch(`/entries/${a.id}`, { version: 2, minutes: 90 })).body.valueCents).toBe(30000);
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ version: 4, amountCents: 30000 });
    // A PATCH of an entry that changes nothing is no write.
    expect((await api.patch(`/entries/${a.id}`, { version: 3, minutes: 90 })).status).toBe(200);
    expect((await api.post(`/fee-documents/${draft.id}/issue`, { version: 3, issuedOn: '2027-03-15' })).body.error).toBe('version_conflict');
    const doc = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 4, issuedOn: '2027-03-15' })).body as Doc;
    expect(doc).toMatchObject({ state: 'issued', amountCents: 30000, version: 5 });
    // Every write names the version it read.
    const other = (await api.post('/fee-documents', { practice, kind: 'proforma' })).body as Doc;
    expect((await api.del(`/fee-documents/${other.id}?version=1`)).status).toBe(200);
    for (const res of [
      await api.post(`/fee-documents/${doc.id}/reopen`, { version: 4 }),
      await api.post(`/fee-documents/${doc.id}/take`, { version: 4 }),
      await api.del(`/fee-documents/${doc.id}?version=4`),
      await api.post(`/fee-documents/${doc.id}/issue`, { version: 4, issuedOn: '2027-03-16' }),
      await api.post(`/fee-documents/${other.id}/restore`, { version: 1 }),
    ]) expect({ status: res.status, error: res.body.error }).toEqual({ status: 409, error: 'version_conflict' });
    // Issued twice: the second is told that it is issued.
    expect((await api.post(`/fee-documents/${doc.id}/issue`, { version: 5, issuedOn: '2027-03-16' })).body.error).toBe('fee_document_issued');
  });

  it('an entry with no rate stays without one at the issue: worth nothing while issued, following the rates again once reopened', async () => {
    const { api, practice, client } = await firm();
    const trainee = await addMember(api, 'Sara Greco', { role: 'trainee' });
    const hers = await time(api, practice, 45, { memberId: trainee });
    const mine = await time(api, practice, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso', amountCents: 50000 })).body as Doc;
    const doc = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' })).body as Doc;
    expect(doc).toMatchObject({ amountCents: 50000, entriesCents: 20000, entriesMinutes: 105 });
    expect(Object.fromEntries(doc.entries.map((entry) => [entry.id, [entry.rateCents, entry.valueCents]]))).toEqual({ [hers.id]: [null, null], [mine.id]: [20000, 20000] });
    // She is given a rate: nothing of the issued document moves, and nothing of the totals.
    const member = (await api.get('/members')).body.members.find((row: { id: string }) => row.id === trainee);
    expect((await api.patch(`/members/${trainee}`, { version: member.version, hourlyRateCents: 8000 })).status).toBe(200);
    const still = (await api.get(`/fee-documents/${doc.id}`)).body as Doc;
    expect(still.entriesCents).toBe(20000);
    expect(still.entries.find((entry) => entry.id === hers.id)).toMatchObject({ rateCents: null, appliedRateCents: null, valueCents: null, billing: 'billed' });
    expect((await api.get(`/entries?practice=${practice}&member=${trainee}`)).body.entries[0]).toMatchObject({ appliedRateCents: null, valueCents: null });
    expect(await accounts(api, practice)).toMatchObject({ minutes: 105, timeCents: 20000, toBillCents: 0, toBillMinutes: 0, unratedMinutes: 0 });
    // Reopened, her time follows her rate; the lawyer's keeps the rate the issue wrote, whatever his is now.
    const self = (await api.get('/members')).body.members.find((row: { isSelf: boolean }) => row.isSelf);
    expect((await api.patch(`/members/${self.id}`, { version: self.version, hourlyRateCents: 30000 })).status).toBe(200);
    const reopened = (await api.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version })).body as Doc;
    expect(reopened.entriesCents).toBe(20000 + 6000);
    expect(reopened.entries.find((entry) => entry.id === hers.id)).toMatchObject({ rateCents: null, appliedRateCents: 8000, valueCents: 6000, billing: 'drafted' });
    expect(reopened.entries.find((entry) => entry.id === mine.id)).toMatchObject({ rateCents: 20000, valueCents: 20000 });
    expect(await accounts(api, practice)).toMatchObject({ timeCents: 26000, toBillCents: 26000, toBillMinutes: 105, unratedMinutes: 0 });
  });

  it('the change log holds each entry that joins or leaves a document, and each rate the issue writes', async () => {
    const { api, practice, client } = await firm();
    const [a, b] = [await time(api, practice, 60), await time(api, practice, 30)];
    await expense(api, practice, 5000);
    const count = async (field: string, before: string | null, after: string | null) =>
      (await changesOf('entry', practice)).filter(([name, was, is]) => name === field && was === before && is === after).length;
    // A first draft takes the three, and goes to the trash with them: it holds nothing there.
    const old = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true })).body as Doc;
    expect(await count('feeDocument', null, old.number)).toBe(3);
    expect((await api.del(`/fee-documents/${old.id}?version=1`)).status).toBe(200);
    // The draft that takes them next says where each came from.
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    expect(await count('feeDocument', old.number, draft.number)).toBe(3);
    // Two leave by the document's own PATCH, the third by its own trash.
    expect((await api.patch(`/fee-documents/${draft.id}`, { version: 1, entryIds: [a.id] })).body).toMatchObject({ entriesCount: 1, version: 2 });
    expect(await count('feeDocument', draft.number, null)).toBe(2);
    expect((await api.del(`/entries/${a.id}?version=3`)).status).toBe(200);
    expect(await count('feeDocument', draft.number, null)).toBe(3);
    expect((await api.post(`/entries/${a.id}/restore`, { version: 4 })).body.billing).toBe('to_bill');
    // The three join again, by `take`; issued, the two of time are written their rate, and the expense none.
    expect((await api.post(`/fee-documents/${draft.id}/take`, { version: 3 })).body).toMatchObject({ entriesCount: 3, version: 4 });
    expect(await count('feeDocument', null, draft.number)).toBe(3);
    expect(await count('rateCents', null, '20000')).toBe(0);
    expect((await api.post(`/fee-documents/${draft.id}/issue`, { version: 4, issuedOn: '2027-03-15' })).status).toBe(200);
    expect(await count('rateCents', null, '20000')).toBe(2);
    // No key of these rows is an id or a name: an entry is logged under its practice's code.
    const rows = await prisma.workChange.findMany({ where: { entity: 'entry' }, select: { code: true } });
    expect(new Set(rows.map((row) => row.code))).toEqual(new Set([practice]));
  });

  it('issued, it takes its notes and an invoice\'s number and date, and nothing else; only a draft goes to the trash', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'invoice', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    expect(draft.missing).toEqual(['invoiceNumber']);
    expect((await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' })).body.missing).toEqual(['invoiceNumber']);
    const numbered = await api.patch(`/fee-documents/${draft.id}`, { version: 1, invoiceNumber: '14/2027', invoicedOn: '2027-03-15' });
    const doc = (await api.post(`/fee-documents/${draft.id}/issue`, { version: numbered.body.version, issuedOn: '2027-03-15' })).body as Doc;
    expect(doc).toMatchObject({ kind: 'invoice', state: 'issued', invoiceNumber: '14/2027', amountCents: 20000 });
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: doc.version, notes: 'Inviata per PEC', invoiceNumber: '15/2027' })).body).toMatchObject({ notes: 'Inviata per PEC', invoiceNumber: '15/2027' });
    for (const body of [{ amountCents: 1 }, { reason: 'Altro' }, { recipientSubjectId: null }, { entryIds: [] }]) {
      const res = await api.patch(`/fee-documents/${doc.id}`, { version: doc.version + 1, ...body });
      expect({ body, status: res.status, error: res.body.error }).toEqual({ body, status: 409, error: 'fee_document_issued' });
    }
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: doc.version + 1, invoiceNumber: '' })).body.error).toBe('fee_document_incomplete');
    expect((await api.post(`/fee-documents/${doc.id}/take`, { version: doc.version + 1 })).body.error).toBe('fee_document_issued');
    expect((await api.del(`/fee-documents/${doc.id}?version=${doc.version + 1}`)).body.error).toBe('fee_document_issued');
    // What cannot be, and what is not there. A due day is no longer refused: the owner asked for the firm's «Entro il» (T199,
    // 17 December), after G-687; a quote is a document of its own (`/quotes`), never a fee document's kind.
    for (const body of [{ practice, kind: 'quote' }, { practice, kind: 'proforma', amountCents: -1 }, { practice, kind: 'proforma', dueOn: '15/04/2027' }, { kind: 'proforma' }, { practice, kind: 'proforma', recipientSubjectId: '00000000-0000-4000-8000-000000000000' }]) {
      expect({ body, status: (await api.post('/fee-documents', body)).status }).toEqual({ body, status: 400 });
    }
    expect((await api.post('/fee-documents', { practice: 'P-999', kind: 'proforma' })).status).toBe(404);
    expect((await api.get('/fee-documents/non-un-id')).status).toBe(404);
    expect((await api.get('/fee-documents/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: 1, notes: 'x' })).body.error).toBe('version_conflict');
  });
});

describe.skipIf(!onLocalFile)('a document and the address book', () => {
  it('its recipient is in use: not trashed while the document is live; merged into another, the document follows', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const doc = await issued(api, practice, client, { take: true });
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', recipientSubjectId: client })).body as Doc;
    const refused = await api.del(`/subjects/${client}?version=1`);
    expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 409, error: 'subject_in_use' });
    expect(JSON.stringify(refused.body)).not.toContain('Rossi');
    // Merged into his twin: both documents name the twin, the issued one too, and each is another version of itself.
    const twin = await addSubject(api, 'MARIO ROSSI');
    expect((await api.post(`/subjects/${client}/merge`, { into: twin, version: 1, intoVersion: 1 })).status).toBe(200);
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ recipient: { id: twin, name: 'MARIO ROSSI' }, state: 'issued', version: doc.version + 1 });
    expect((await api.get(`/fee-documents/${draft.id}`)).body).toMatchObject({ recipient: { id: twin }, version: 2 });
    expect(await changesOf('feeDocument', practice)).toContainEqual(['recipientSubjectId', client, twin]);
    // The twin is in use now; with no live document naming it, it goes.
    expect((await api.del(`/subjects/${twin}?version=2`)).body.error).toBe('subject_in_use');
    expect((await api.del(`/fee-documents/${draft.id}?version=2`)).status).toBe(200);
    expect((await api.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version + 1 })).status).toBe(200);
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: doc.version + 2, recipientSubjectId: null })).body).toMatchObject({ recipient: null, missing: ['recipient'] });
    expect((await api.del(`/subjects/${twin}?version=2`)).status).toBe(200);
    // A draft that comes back from the trash with its recipient gone says who it was, and that it is missing.
    expect((await api.post(`/fee-documents/${draft.id}/restore`, { version: 3 })).body).toMatchObject({ recipient: { id: twin }, missing: expect.arrayContaining(['recipient']) });
    // And a subject in the trash is not given to a document.
    expect((await api.patch(`/fee-documents/${draft.id}`, { version: 4, recipientSubjectId: client })).status).toBe(400);
  });

  it('a practice that comes back from the trash brings back the recipient of its documents', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const doc = await issued(api, practice, client, { take: true });
    const card = (await api.get(`/practices/${practice}`)).body;
    expect((await api.del(`/practices/${practice}?version=${card.version}`)).status).toBe(200);
    // With its practice in the trash the document is not reachable, and its recipient is free to go.
    expect((await api.get(`/fee-documents/${doc.id}`)).status).toBe(404);
    expect((await api.del(`/subjects/${client}?version=1`)).status).toBe(200);
    expect((await api.post(`/practices/${practice}/restore`, { version: card.version + 1 })).status).toBe(200);
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ recipient: { id: client, name: 'Mario Rossi' }, state: 'issued' });
    expect((await api.get(`/subjects/${client}`)).status).toBe(200);
  });
});

describe.skipIf(!onLocalFile)('a proforma and its invoice: two records of one request (G-689)', () => {
  it('the invoice starts as the proforma\'s copy, has no entries of its own, and the pair counts once', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 300);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    // From a proforma that is still a draft there is no invoice; nor from another practice's, nor for a proforma.
    expect((await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: draft.id })).body.error).toBe('fee_document_draft');
    const proforma = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' })).body as Doc;
    expect(proforma.amountCents).toBe(100000);
    expect((await api.post('/fee-documents', { practice, kind: 'proforma', proformaId: proforma.id })).status).toBe(400);
    expect((await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id, take: true })).status).toBe(400);
    expect((await api.post('/fee-documents', { practice: (await api.post('/practices')).body.code, kind: 'invoice', proformaId: proforma.id })).status).toBe(400);
    // The client pays a part on the proforma.
    expect((await api.post('/collections', { feeDocumentId: proforma.id, date: '2027-03-20', amountCents: 40000 })).status).toBe(201);
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 100000, collectedCents: 40000, outstandingCents: 60000, toBillCents: 0 });

    const made1 = await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id });
    expect(made1.status).toBe(201);
    const invoice = made1.body as Doc;
    expect(invoice).toMatchObject({
      kind: 'invoice', state: 'draft', number: `${practice}/02`, proforma: { id: proforma.id, number: `${practice}/01`, state: 'part_collected' }, recipient: { id: client }, reason: 'Compenso',
      amountCents: 100000, amountSet: true, entriesCount: 1, entriesCents: 100000, collectedCents: 40000, missing: ['invoiceNumber'],
    });
    // A second one is refused; and its entries are the proforma's, not a set of its own.
    expect((await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id })).body.error).toBe('proforma_invoiced');
    expect((await api.patch(`/fee-documents/${invoice.id}`, { version: 1, entryIds: [] })).status).toBe(400);
    expect((await api.post(`/fee-documents/${invoice.id}/take`, { version: 1 })).status).toBe(400);
    // While the invoice is a draft the proforma is what counts.
    expect((await api.get(`/fee-documents/${proforma.id}`)).body).toMatchObject({ state: 'part_collected', invoice: { id: invoice.id, state: 'draft' }, outstandingCents: 60000 });
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 100000, outstandingCents: 60000 });

    // Issued, with the amount the lawyer's program said: the invoice counts, and the proforma no more.
    const numbered = await api.patch(`/fee-documents/${invoice.id}`, { version: 1, invoiceNumber: '21/2027', invoicedOn: '2027-03-25', amountCents: 104000 });
    const done = (await api.post(`/fee-documents/${invoice.id}/issue`, { version: numbered.body.version, issuedOn: '2027-03-25' })).body as Doc;
    expect(done).toMatchObject({ state: 'part_collected', amountCents: 104000, collectedCents: 40000, collectedOn: '2027-03-20', outstandingCents: 64000, proforma: { state: 'invoiced' } });
    expect((await api.get(`/fee-documents/${proforma.id}`)).body).toMatchObject({ state: 'invoiced', outstandingCents: 0, collectedCents: 40000, invoice: { id: invoice.id, state: 'part_collected' } });
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 104000, collectedCents: 40000, outstandingCents: 64000 });
    expect((await api.get('/fee-documents?state=invoiced')).body.documents.map((document: Doc) => document.id)).toEqual([proforma.id]);
    // The rest is collected on the invoice: the pair is paid.
    expect((await api.post('/collections', { feeDocumentId: invoice.id, date: '2027-04-02', amountCents: 64000 })).status).toBe(201);
    expect((await api.get(`/fee-documents/${invoice.id}`)).body).toMatchObject({ state: 'collected', collectedCents: 104000, collectedOn: '2027-04-02', outstandingCents: 0 });
    expect(((await api.get(`/fee-documents/${invoice.id}`)).body as Doc & { collections: unknown[] }).collections).toHaveLength(2);
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 104000, collectedCents: 104000, outstandingCents: 0 });
    // The proforma is not reopened from under its invoice; the entries stay billed.
    expect((await api.post(`/fee-documents/${proforma.id}/reopen`, { version: proforma.version })).body.error).toBe('proforma_invoiced');
    expect((await api.get(`/entries?practice=${practice}&billing=billed`)).body.entries).toHaveLength(1);
  });

  it('an invoice in the trash leaves its proforma as it was, and comes back only while the proforma has no other', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const proforma = await issued(api, practice, client, { take: true });
    const invoice = (await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id })).body as Doc;
    expect((await api.del(`/fee-documents/${invoice.id}?version=1`)).status).toBe(200);
    expect((await api.get(`/fee-documents/${proforma.id}`)).body).toMatchObject({ state: 'issued', invoice: null });
    const second = (await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id })).body as Doc;
    expect((await api.post(`/fee-documents/${invoice.id}/restore`, { version: 2 })).body.error).toBe('proforma_invoiced');
    expect((await api.del(`/fee-documents/${second.id}?version=1`)).status).toBe(200);
    expect((await api.post(`/fee-documents/${invoice.id}/restore`, { version: 2 })).status).toBe(200);
    // With no invoice left, the proforma is reopened.
    expect((await api.del(`/fee-documents/${invoice.id}?version=3`)).status).toBe(200);
    expect((await api.post(`/fee-documents/${proforma.id}/reopen`, { version: proforma.version })).body.state).toBe('draft');
    // An invoice does not come back to a proforma that is a draft again, nor to one in the trash.
    expect((await api.post(`/fee-documents/${invoice.id}/restore`, { version: 4 })).body.error).toBe('fee_document_draft');
    expect((await api.del(`/fee-documents/${proforma.id}?version=${proforma.version + 1}`)).status).toBe(200);
    expect((await api.post(`/fee-documents/${invoice.id}/restore`, { version: 4 })).status).toBe(400);
  });

  it('the drafts «Prepara il proforma» adds to are the ones that take entries: not an invoice that follows a proforma', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const proforma = await issued(api, practice, client, { take: true });
    const following = (await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id })).body as Doc;
    await time(api, practice, 30);
    expect((await api.get(`/practices/${practice}/accounts`)).body.drafts).toEqual([]);
    expect((await api.get('/views/to-bill')).body.practices).toEqual([expect.objectContaining({ minutes: 30, drafts: [] })]);
    expect((await api.post(`/fee-documents/${following.id}/take`, { version: 1 })).status).toBe(400);
    // An invoice made by itself takes entries, and is offered.
    const own = (await api.post('/fee-documents', { practice, kind: 'invoice' })).body as Doc;
    const offered = [{ id: own.id, number: `${practice}/03`, kind: 'invoice', state: 'draft' }];
    expect((await api.get(`/practices/${practice}/accounts`)).body.drafts).toEqual(offered);
    expect((await api.get('/views/to-bill')).body.practices[0].drafts).toEqual(offered);
    expect((await api.post(`/fee-documents/${own.id}/take`, { version: 1 })).body).toMatchObject({ entriesCount: 1, version: 2 });
    // The one that follows the proforma is among the practice's documents, where it is read.
    expect((await api.get(`/fee-documents?practice=${practice}&kind=invoice`)).body.documents.map((document: Doc) => document.id).sort()).toEqual([following.id, own.id].sort());
  });

  it('an invoice reopened: the proforma is what counts again, in the totals and in the months', async () => {
    const { api, practice, client } = await firm();
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date()).slice(0, 7);
    const [year, index] = month.split('-').map(Number);
    const before = index === 1 ? `${year - 1}-12` : `${year}-${String(index - 1).padStart(2, '0')}`;
    const months = async () => (await api.get('/views/fees?months=2')).body.months;
    await time(api, practice, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    const proforma = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: `${before}-15` })).body as Doc;
    expect((await api.post('/collections', { feeDocumentId: proforma.id, date: `${month}-02`, amountCents: 5000 })).status).toBe(201);
    expect(await months()).toEqual([{ month: before, issuedCents: 20000, collectedCents: 0 }, { month, issuedCents: 0, collectedCents: 5000 }]);
    // The invoice, in another month and for another amount: the request is in the invoice's month, at the invoice's amount.
    const made1 = (await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id, invoiceNumber: '3/2027', invoicedOn: `${month}-03`, amountCents: 25000 })).body as Doc;
    const invoice = (await api.post(`/fee-documents/${made1.id}/issue`, { version: 1, issuedOn: `${month}-03` })).body as Doc;
    expect(invoice).toMatchObject({ state: 'part_collected', amountCents: 25000, outstandingCents: 20000 });
    expect(await months()).toEqual([{ month: before, issuedCents: 0, collectedCents: 0 }, { month, issuedCents: 25000, collectedCents: 5000 }]);
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 25000, collectedCents: 5000, outstandingCents: 20000 });
    // Reopened (what was collected is on the proforma, not on it): a draft again, and the proforma counts.
    expect((await api.post(`/fee-documents/${invoice.id}/reopen`, { version: invoice.version })).body).toMatchObject({ state: 'draft', amountCents: 25000, collectedCents: 5000, outstandingCents: 0 });
    expect((await api.get(`/fee-documents/${proforma.id}`)).body).toMatchObject({ state: 'part_collected', outstandingCents: 15000 });
    expect(await months()).toEqual([{ month: before, issuedCents: 20000, collectedCents: 0 }, { month, issuedCents: 0, collectedCents: 5000 }]);
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 20000, collectedCents: 5000, outstandingCents: 15000 });
  });
});

describe.skipIf(!onLocalFile)('collections', () => {
  it('an advance on the practice, a collection on an issued document, and what cannot be', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    const advance = await api.post('/collections', { practice, date: '2027-03-01', amountCents: 15000, note: '  Acconto ' });
    expect(advance.status).toBe(201);
    expect(advance.body).toMatchObject({ practice: { code: practice }, feeDocument: null, date: '2027-03-01', amountCents: 15000, note: 'Acconto', version: 1 });
    expect(Object.keys(advance.body).sort()).toEqual(['amountCents', 'createdAt', 'date', 'feeDocument', 'id', 'note', 'practice', 'updatedAt', 'version']);
    expect((await api.post('/collections', { feeDocumentId: draft.id, date: '2027-03-02', amountCents: 100 })).body.error).toBe('fee_document_draft');
    for (const body of [{ date: '2027-03-02', amountCents: 100 }, { practice, feeDocumentId: draft.id, date: '2027-03-02', amountCents: 100 }, { practice, date: '2027-03-02', amountCents: 0 }, { practice, date: 'ieri', amountCents: 100 }, { practice, date: '2027-03-02', amountCents: 100, paid: true }, { feeDocumentId: '00000000-0000-4000-8000-000000000000', date: '2027-03-02', amountCents: 100 }]) {
      expect({ body, status: (await api.post('/collections', body)).status }).toEqual({ body, status: 400 });
    }
    const doc = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: '2027-03-15' })).body as Doc;
    // The advance is given the document; then a second payment, more than was asked: nothing is refused.
    const given = await api.patch(`/collections/${advance.body.id}`, { version: 1, feeDocumentId: doc.id });
    expect(given.body).toMatchObject({ feeDocument: { id: doc.id, number: doc.number, state: 'part_collected' }, version: 2 });
    expect((await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: 9000 })).status).toBe(201);
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ state: 'collected', collectedCents: 24000, outstandingCents: 0, collectedOn: '2027-03-20' });
    // A document a collection is on is not reopened.
    expect((await api.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version })).body.error).toBe('fee_document_collected');
    // The list: the newest day first, with the sum of all the filter finds.
    const list = (await api.get('/collections')).body;
    expect(list).toMatchObject({ totalCents: 24000, nextCursor: null });
    expect(Object.keys(list).sort()).toEqual(['collections', 'nextCursor', 'totalCents']);
    expect(list.collections.map((row: { date: string }) => row.date)).toEqual(['2027-03-20', '2027-03-01']);
    expect((await api.get('/collections?from=2027-03-10')).body).toMatchObject({ totalCents: 9000 });
    expect((await api.get(`/collections?practice=${practice}&to=2027-03-10`)).body.collections).toHaveLength(1);
    // Taken off the document it is an advance again; in the trash it counts no more, and comes back.
    expect((await api.patch(`/collections/${advance.body.id}`, { version: 2, feeDocumentId: null })).body.feeDocument).toBeNull();
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ state: 'part_collected', collectedCents: 9000 });
    expect((await api.del(`/collections/${advance.body.id}?version=3`)).status).toBe(200);
    expect(await accounts(api, practice)).toMatchObject({ collectedCents: 9000 });
    expect((await api.post(`/collections/${advance.body.id}/restore`, { version: 4 })).body).toMatchObject({ amountCents: 15000, feeDocument: null });
    expect(await accounts(api, practice)).toMatchObject({ collectedCents: 24000, issuedCents: 20000, outstandingCents: 11000 });
    // The log names the document by its number: given to the advance, written on the second payment, taken off the advance.
    const moved = (await changesOf('collection', practice)).filter(([field]) => field === 'feeDocument');
    expect(moved.filter(([, before, after]) => before === null && after === doc.number)).toHaveLength(2);
    expect(moved.filter(([, before, after]) => before === doc.number && after === null)).toHaveLength(1);
    expect(moved).toHaveLength(3);
  });
});

describe.skipIf(!onLocalFile)('a collection and a document that changed meanwhile', () => {
  it('comes back as an advance when its document is no longer issued, and the log says so', async () => {
    const { api, practice, client } = await firm();
    await time(api, practice, 60);
    const doc = await issued(api, practice, client, { take: true });
    const paid = (await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: 5000 })).body;
    expect((await api.del(`/collections/${paid.id}?version=1`)).status).toBe(200);
    // With no live collection on it the document is reopened; the collection then comes back on no document.
    expect((await api.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version })).body.state).toBe('draft');
    expect((await api.post(`/collections/${paid.id}/restore`, { version: 2 })).body).toMatchObject({ feeDocument: null, amountCents: 5000, version: 3 });
    expect(await changesOf('collection', practice)).toContainEqual(['feeDocument', doc.number, null]);
    expect(await accounts(api, practice)).toMatchObject({ collectedCents: 5000, issuedCents: 0, outstandingCents: 0 });
    // An advance is not given a draft, nor another practice's document.
    expect((await api.patch(`/collections/${paid.id}`, { version: 3, feeDocumentId: doc.id })).body.error).toBe('fee_document_draft');
    const other = (await api.post('/practices')).body.code as string;
    await time(api, other, 60);
    const theirs = await issued(api, other, client, { take: true });
    expect((await api.patch(`/collections/${paid.id}`, { version: 3, feeDocumentId: theirs.id })).status).toBe(400);
    // Every write names the version it read.
    for (const res of [await api.patch(`/collections/${paid.id}`, { version: 1, amountCents: 1 }), await api.del(`/collections/${paid.id}?version=1`)]) expect(res.body.error).toBe('version_conflict');
    expect((await api.del(`/collections/${paid.id}?version=3`)).status).toBe(200);
    expect((await api.post(`/collections/${paid.id}/restore`, { version: 1 })).body.error).toBe('version_conflict');
    // One that comes back to a document still issued stays on it, and the log says nothing of a move.
    const kept = (await api.post('/collections', { feeDocumentId: theirs.id, date: '2027-03-21', amountCents: 700 })).body;
    expect((await api.del(`/collections/${kept.id}?version=1`)).status).toBe(200);
    expect((await api.post(`/collections/${kept.id}/restore`, { version: 2 })).body).toMatchObject({ feeDocument: { id: theirs.id, state: 'part_collected' } });
    expect((await changesOf('collection', other)).filter(([field, , after]) => field === 'feeDocument' && after === null)).toEqual([]);
  });
});

describe.skipIf(!onLocalFile)('the totals, each defined once (spec §6)', () => {
  it('a practice\'s accounts, the practices to bill and the months, on a fixture built by hand', async () => {
    const { api, self, practice, client } = await firm();
    const trainee = await addMember(api, 'Sara Greco', { role: 'trainee' });
    const other = (await api.post('/practices', { hourlyRateCents: 15000 })).body.code as string;
    // The first practice: billed time, time to bill (one with no rate), time not to be charged, two expenses.
    await time(api, practice, 120);
    const doc = await issued(api, practice, client, { take: true, amountCents: 50000 });
    await time(api, practice, 30);
    await time(api, practice, 45, { memberId: trainee });
    await time(api, practice, 60, { billable: false });
    await expense(api, practice, 12300);
    await expense(api, practice, 700, { billable: false });
    await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-18', amountCents: 20000 });
    await api.post('/collections', { practice, date: '2027-03-01', amountCents: 5000 });
    expect(await accounts(api, practice)).toEqual({
      minutes: 255, // every time entry
      timeCents: 40000 + 10000, // the billable ones with a rate: 120 and 30 minutes at 200
      feesCents: 0, // no fixed fee
      expensesCents: 13000, // every expense
      toBillMinutes: 75, // 30 and 45
      toBillCents: 10000 + 12300, // the 30 minutes and the expense to be charged
      unratedMinutes: 45, // the trainee's, who has no rate
      issuedCents: 50000, // what the document says, not what its entries are worth
      collectedCents: 25000, // on the document and the advance
      outstandingCents: 30000,
    });
    const card = (await api.get(`/practices/${practice}/accounts`)).body;
    expect(Object.keys(card).sort()).toEqual(['accounts', 'drafts', 'practice', 'quote', 'rateCents', 'responsibleRateCents']);
    expect(card).toMatchObject({ practice: { code: practice }, quote: { status: null, amountCents: null }, rateCents: null, responsibleRateCents: null, drafts: [] });
    expect((await api.get(`/views/practice/${practice}`)).body.accounts).toEqual(card.accounts);
    // The second practice has its own rate, which comes before the member's; and a draft.
    await time(api, other, 60);
    const draft = (await api.post('/fee-documents', { practice: other, kind: 'proforma', take: true })).body as Doc;
    expect(await accounts(api, other)).toMatchObject({ minutes: 60, timeCents: 15000, toBillCents: 15000, toBillMinutes: 60, unratedMinutes: 0, issuedCents: 0 });
    expect((await api.get(`/practices/${other}/accounts`)).body).toMatchObject({ rateCents: 15000, drafts: [{ id: draft.id, number: `${other}/01`, kind: 'proforma', state: 'draft' }] });

    // «Da fatturare»: one row per practice with something to bill, with whose time it is.
    const toBill = (await api.get('/views/to-bill')).body;
    expect(toBill.totalCents).toBe(22300 + 15000);
    expect(Object.keys(toBill).sort()).toEqual(['practices', 'totalCents']);
    expect(Object.keys(toBill.practices[0]).sort()).toEqual(['drafts', 'expensesCents', 'members', 'minutes', 'practice', 'timeCents', 'totalCents', 'unratedMinutes']);
    expect(toBill.practices.map((row: { practice: { code: string } }) => row.practice.code)).toEqual([practice, other]);
    expect(toBill.practices[0]).toMatchObject({ minutes: 75, timeCents: 10000, expensesCents: 12300, totalCents: 22300, unratedMinutes: 45, drafts: [] });
    expect(toBill.practices[0].members.map((member: { id: string }) => member.id).sort()).toEqual([self, trainee].sort());
    expect(toBill.practices[1]).toMatchObject({ minutes: 60, totalCents: 15000, drafts: [{ id: draft.id }] });
    // One member's: her time only, and no expense that is not hers.
    const hers = (await api.get(`/views/to-bill?member=${trainee}`)).body;
    expect(hers.practices).toEqual([expect.objectContaining({ practice: { code: practice }, minutes: 45, totalCents: 0, unratedMinutes: 45 })]);
    // «I miei»: the practices the session's member answers for. He answers for none yet.
    expect((await api.get('/views/to-bill?scope=mine')).body).toEqual({ practices: [], totalCents: 0 });
    const mine = (await api.get(`/practices/${other}`)).body;
    await api.patch(`/practices/${other}`, { version: mine.version, responsibleMemberId: self });
    expect((await api.get('/views/to-bill?scope=mine')).body.practices.map((row: { practice: { code: string } }) => row.practice.code)).toEqual([other]);
    expect((await api.get(`/practices/${other}/accounts`)).body.responsibleRateCents).toBe(20000);

    // The Quadro: the totals of all, and the months.
    const fees = (await api.get('/views/fees?months=3')).body;
    expect(fees.accounts).toMatchObject({ minutes: 315, toBillCents: 37300, issuedCents: 50000, collectedCents: 25000, outstandingCents: 30000 });
    expect(Object.keys(fees).sort()).toEqual(['accounts', 'months']);
    expect(fees.months).toHaveLength(3);
    expect(fees.months.map((row: { month: string }) => row.month)).toEqual([...fees.months.map((row: { month: string }) => row.month)].sort());
    expect((await api.get('/views/fees?scope=mine')).body.accounts).toMatchObject({ minutes: 60, issuedCents: 0, collectedCents: 0 });
    for (const bad of ['months=0', 'months=13', 'scope=team']) expect({ bad, status: (await api.get(`/views/fees?${bad}`)).status }).toEqual({ bad, status: 400 });
    // A practice in the trash counts for nothing.
    const gone = (await api.get(`/practices/${practice}`)).body;
    expect((await api.del(`/practices/${practice}?version=${gone.version}`)).status).toBe(200);
    expect((await api.get('/views/fees')).body.accounts).toMatchObject({ minutes: 60, issuedCents: 0, collectedCents: 0, outstandingCents: 0, toBillCents: 15000 });
    expect((await api.get('/fee-documents')).body.documents.map((document: Doc) => document.id)).toEqual([draft.id]);
    expect((await api.get('/collections')).body).toMatchObject({ collections: [], totalCents: 0 });
  });

  it('more collected than was asked: nothing outstanding on that document, and no credit against another', async () => {
    const { api, practice, client } = await firm();
    const first = await issued(api, practice, client, { amountCents: 20000 });
    const second = await issued(api, practice, client, { amountCents: 10000 });
    expect((await api.post('/collections', { feeDocumentId: first.id, date: '2027-03-20', amountCents: 30000 })).status).toBe(201);
    expect((await api.get(`/fee-documents/${first.id}`)).body).toMatchObject({ state: 'collected', collectedCents: 30000, outstandingCents: 0 });
    expect((await api.get(`/fee-documents/${second.id}`)).body).toMatchObject({ state: 'issued', outstandingCents: 10000 });
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: 30000, collectedCents: 30000, outstandingCents: 10000 });
  });

  it('who the entries to bill are of counts who paid an expense', async () => {
    const { api, practice } = await firm();
    const trainee = await addMember(api, 'Sara Greco', { role: 'trainee' });
    await expense(api, practice, 5000, { memberId: trainee });
    const hers = (await api.get(`/views/to-bill?member=${trainee}`)).body;
    expect(hers.practices).toEqual([expect.objectContaining({ minutes: 0, timeCents: 0, expensesCents: 5000, totalCents: 5000, members: [expect.objectContaining({ id: trainee })] })]);
    expect((await api.get('/views/to-bill')).body.practices[0].members.map((member: { id: string }) => member.id)).toEqual([trainee]);
  });

  it('an amount is at most one billion euro, and the totals of several at the bound are exact', async () => {
    const { api, practice, client } = await firm();
    const MAX = 100_000_000_000;
    for (const res of [
      await api.post('/entries', { kind: 'expense', practice, date: '2027-03-09', amountCents: MAX + 1, description: 'Spesa' }),
      await api.post('/fee-documents', { practice, kind: 'proforma', amountCents: MAX + 1 }),
      await api.post('/collections', { practice, date: '2027-03-09', amountCents: MAX + 1 }),
    ]) expect(res.status).toBe(400);
    const doc = await issued(api, practice, client, { amountCents: MAX });
    for (let n = 0; n < 3; n += 1) expect((await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: MAX })).status).toBe(201);
    await expense(api, practice, MAX);
    await expense(api, practice, MAX);
    expect(await accounts(api, practice)).toMatchObject({ issuedCents: MAX, collectedCents: 3 * MAX, outstandingCents: 0, toBillCents: 2 * MAX, expensesCents: 2 * MAX });
    expect((await api.get('/collections')).body.totalCents).toBe(3 * MAX);
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ state: 'collected', collectedCents: 3 * MAX });
    expect((await api.get('/views/fees')).body.accounts).toMatchObject({ collectedCents: 3 * MAX, toBillCents: 2 * MAX });
  });

  it('the months: what was issued and collected in each, this month in Rome last, a pair counted once', async () => {
    const { api, practice, client } = await firm();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
    const month = today.slice(0, 7);
    await time(api, practice, 60);
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' })).body as Doc;
    const proforma = (await api.post(`/fee-documents/${draft.id}/issue`, { version: 1, issuedOn: `${month}-01` })).body as Doc;
    await api.post('/collections', { feeDocumentId: proforma.id, date: `${month}-02`, amountCents: 5000 });
    await api.post('/collections', { practice, date: '2020-01-01', amountCents: 999 });
    const last = async () => ((await api.get('/views/fees?months=2')).body.months as Array<{ month: string; issuedCents: number; collectedCents: number }>).pop();
    expect(await last()).toEqual({ month, issuedCents: 20000, collectedCents: 5000 });
    // Its invoice, issued this month too: the month still says the request once.
    const invoice = (await api.post('/fee-documents', { practice, kind: 'invoice', proformaId: proforma.id, invoiceNumber: '3/2027', invoicedOn: `${month}-03` })).body as Doc;
    expect((await api.post(`/fee-documents/${invoice.id}/issue`, { version: 1, issuedOn: `${month}-03` })).status).toBe(200);
    expect(await last()).toEqual({ month, issuedCents: 20000, collectedCents: 5000 });
  });
});

describe.skipIf(!onLocalFile)('the canary: what a document says of a person stays where the document is read', () => {
  const has = (text: string) => /canarin/i.test(text);

  it('is in no key of the change log, in no refusal, and in no total', async () => {
    const { api, practice } = await firm();
    const rossi = await addSubject(api, 'Canarino Rossi');
    await time(api, practice, 60, { description: 'Colloquio con Canarino Rossi' });
    const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: rossi, notes: 'Sentita Canarina Verdi' })).body as Doc;
    const second = (await api.post('/fee-documents', { practice, kind: 'proforma', recipientSubjectId: rossi, reason: 'Fase istruttoria, per Canarino Rossi' })).body as Doc;
    const reasoned = await api.patch(`/fee-documents/${draft.id}`, { version: 1, reason: 'Compenso per la causa di Canarino Rossi' });
    const doc = (await api.post(`/fee-documents/${draft.id}/issue`, { version: reasoned.body.version, issuedOn: '2027-03-15' })).body as Doc;
    const paid = (await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: 100, note: 'Bonifico di Canarino Rossi' })).body;
    expect((await api.patch(`/collections/${paid.id}`, { version: 1, note: 'Assegno di Canarino Rossi' })).status).toBe(200);

    // The log's keys name nobody: a document and a collection are logged under their practice's code.
    const log = await prisma.workChange.findMany({ where: { entity: { in: ['feeDocument', 'collection'] } }, select: { entity: true, field: true, code: true, source: true, author: true } });
    expect(log.length).toBeGreaterThan(8);
    for (const row of log) expect(has(`${row.entity} ${row.field} ${row.code} ${row.source} ${row.author ?? ''}`)).toBe(false);
    expect(new Set(log.map((row) => row.code))).toEqual(new Set([practice]));

    // No refusal repeats a recipient, a reason or a note.
    const refusals = [
      await api.post(`/fee-documents/${second.id}/issue`, { version: 1, issuedOn: '2027-03-15' }),
      await api.patch(`/fee-documents/${doc.id}`, { version: doc.version, reason: 'Altra causale per Canarino Rossi' }),
      await api.patch(`/fee-documents/${doc.id}`, { version: 99, notes: 'Canarino Rossi' }),
      await api.del(`/fee-documents/${doc.id}?version=${doc.version}`),
      await api.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version }),
      await api.post('/fee-documents', { practice, kind: 'proforma', reason: `Canarino Rossi ${'x'.repeat(300)}` }),
      await api.post('/fee-documents', { practice, kind: 'proforma', recipient: 'Canarino Rossi' }),
      await api.post('/collections', { feeDocumentId: second.id, date: '2027-03-20', amountCents: 100, note: 'Canarino Rossi' }),
      await api.post('/collections', { practice, date: '2027-03-20', amountCents: 100, note: `Canarino Rossi ${'x'.repeat(300)}` }),
      await api.del(`/subjects/${rossi}?version=1`),
    ];
    expect(refusals.map((res) => res.status)).toEqual([409, 409, 409, 409, 409, 400, 400, 409, 400, 409]);
    for (const res of refusals) expect(has(JSON.stringify(res.body))).toBe(false);

    // The totals name no subject, and carry no reason and no note.
    for (const route of [`/practices/${practice}/accounts`, '/views/to-bill', '/views/fees', '/views/hours?from=2027-03-08&to=2027-03-14']) {
      const res = await api.get(route);
      expect({ route, status: res.status }).toEqual({ route, status: 200 });
      expect({ route, named: has(JSON.stringify(res.body)) }).toEqual({ route, named: false });
    }
    // Where a document is read, they are there.
    expect((await api.get(`/fee-documents/${doc.id}`)).body).toMatchObject({ recipient: { name: 'Canarino Rossi' }, reason: 'Compenso per la causa di Canarino Rossi', notes: 'Sentita Canarina Verdi' });
    expect((await api.get('/collections')).body.collections[0].note).toBe('Assegno di Canarino Rossi');
  });
});

describe.skipIf(!onLocalFile)('another account, and a large register', () => {
  it('another account\'s documents and collections are not reachable, and its totals are its own', async () => {
    const { api, practice, client } = await firm();
    const other = await lawyer('un-altro');
    const theirs = await made(other);
    await time(api, practice, 60);
    const doc = await issued(api, practice, client, { take: true });
    const paid = (await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: 100 })).body;
    for (const res of [
      await other.get(`/fee-documents/${doc.id}`), await other.patch(`/fee-documents/${doc.id}`, { version: doc.version, notes: 'x' }), await other.post(`/fee-documents/${doc.id}/reopen`, { version: doc.version }),
      await other.patch(`/collections/${paid.id}`, { version: 1, amountCents: 1 }), await other.del(`/collections/${paid.id}?version=1`),
    ]) expect(res.status).toBe(404);
    expect((await other.post('/collections', { feeDocumentId: doc.id, date: '2027-03-21', amountCents: 100 })).status).toBe(400);
    expect((await other.post('/fee-documents', { practice: theirs.practice.code, kind: 'invoice', proformaId: doc.id })).status).toBe(400);
    expect((await other.get('/fee-documents')).body.documents).toEqual([]);
    expect((await other.get('/collections')).body).toMatchObject({ collections: [], totalCents: 0 });
    expect((await other.get('/views/fees')).body.accounts).toMatchObject({ issuedCents: 0, collectedCents: 0, minutes: 0 });
    expect((await other.get(`/fee-documents?cursor=${doc.id}`)).status).toBe(400);
    expect((await other.get(`/collections?cursor=${paid.id}`)).status).toBe(400);
    // The address book is the firm's: the recipient is in use for the other account too, which is not told by what.
    const refused = await other.del(`/subjects/${client}?version=1`);
    expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 409, error: 'subject_in_use' });
    expect(refused.body.detail).not.toMatch(/documento|compenso|pratic/i);
    // Its own account is told.
    expect((await api.del(`/subjects/${client}?version=1`)).body.detail).toMatch(/documento di compenso/);
  });

  it('the lists page by page: the drafts first then the newest, the newest collection first, each row once', async () => {
    const { api, self, practice } = await firm();
    const register = await prisma.workRegister.findFirstOrThrow();
    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: practice } });
    const { randomUUID } = await import('node:crypto');
    // Seven instants only, so that many rows share one: the order must still be whole.
    const at = (n: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, n % 7));
    const documents = Array.from({ length: 120 }, (_, i) => ({ id: randomUUID(), registerId: register.id, practiceId: row.id, kind: i % 3 ? 'proforma' : 'invoice', status: i % 2 ? 'issued' : 'draft', number: `${practice}/${String(i + 1).padStart(2, '0')}`, seq: i + 1, amountCents: 1000, issuedOn: i % 2 ? '2027-03-15' : null, createdAt: at(i) }));
    const collections = Array.from({ length: 230 }, (_, i) => ({ id: randomUUID(), registerId: register.id, practiceId: row.id, date: `2027-03-0${(i % 5) + 1}`, amountCents: 100, createdAt: at(i) }));
    for (let from = 0; from < documents.length; from += 80) await prisma.workFeeDocument.createMany({ data: documents.slice(from, from + 80) });
    for (let from = 0; from < collections.length; from += 80) await prisma.workCollection.createMany({ data: collections.slice(from, from + 80) });
    const walk = async (path: string, key: 'documents' | 'collections') => {
      const rows: Array<{ id: string }> = [];
      let [cursor, pages]: [string | null, number] = [null, 0];
      do {
        const page = (await api.get(`${path}${path.includes('?') ? '&' : '?'}${cursor ? `cursor=${cursor}` : ''}`)).body;
        rows.push(...page[key]);
        [cursor, pages] = [page.nextCursor, pages + 1];
      } while (cursor !== null);
      return { ids: rows.map((entry) => entry.id), pages };
    };
    const newest = (a: { createdAt: Date; id: string }, b: { createdAt: Date; id: string }) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1);
    const listed = await walk('/fee-documents', 'documents');
    expect(listed.pages).toBe(3);
    expect(listed.ids).toEqual([...documents].sort((a, b) => (a.status === b.status ? newest(a, b) : a.status < b.status ? -1 : 1)).map((document) => document.id));
    // `kind` is asked of the database; `state` is read, so a page may be short while more follow: the cursor is followed.
    expect((await walk('/fee-documents?kind=invoice', 'documents')).ids).toHaveLength(40);
    expect((await walk('/fee-documents?state=issued', 'documents')).ids).toHaveLength(60);
    expect((await walk('/fee-documents?state=collected', 'documents')).ids).toEqual([]);
    const paid = await walk('/collections', 'collections');
    expect(paid.pages).toBe(3);
    expect(paid.ids).toEqual([...collections].sort((a, b) => (a.date === b.date ? newest(a, b) : a.date < b.date ? 1 : -1)).map((collection) => collection.id));
    expect((await api.get('/collections?cursor=' + paid.ids[99])).body.totalCents).toBe(23000);
    // «I miei»: the practices the session's member answers for. None yet, then this one.
    expect((await api.get('/fee-documents?scope=mine')).body.documents).toEqual([]);
    expect((await api.get('/collections?scope=mine')).body).toMatchObject({ collections: [], totalCents: 0 });
    const card = (await api.get(`/practices/${practice}`)).body;
    expect((await api.patch(`/practices/${practice}`, { version: card.version, collaboratorMemberId: self })).status).toBe(200);
    expect((await api.get('/fee-documents?scope=mine')).body.documents).toHaveLength(50);
    expect((await api.get('/collections?scope=mine')).body.totalCents).toBe(23000);
    // The trash is a list of its own.
    const draft = documents.find((document) => document.status === 'draft') as { id: string };
    expect((await api.del(`/fee-documents/${draft.id}?version=1`)).status).toBe(200);
    expect((await api.get('/fee-documents?trashed=true')).body.documents.map((document: Doc) => document.id)).toEqual([draft.id]);
    expect((await walk('/fee-documents', 'documents')).ids).toHaveLength(119);
    expect((await api.del(`/collections/${collections[0].id}?version=1`)).status).toBe(200);
    expect((await api.get('/collections?trashed=true')).body).toMatchObject({ collections: [{ id: collections[0].id }], totalCents: 100 });
    expect((await api.get('/collections')).body.totalCents).toBe(22900);
  });

  it('more practices and entries than one statement takes values: the lists, the totals and a draft of 1,100 entries still answer', async () => {
    const { api, self, practice, client } = await firm();
    const register = await prisma.workRegister.findFirstOrThrow();
    const N = 1100;
    const { randomUUID } = await import('node:crypto');
    const many = async <T,>(rows: T[], write: (part: T[]) => Promise<unknown>) => { for (let i = 0; i < rows.length; i += 400) await write(rows.slice(i, i + 400)); };
    const dossiers = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), name: `Pratica ${i + 1}`, userId: api.user.id, kind: 'lavoro' }));
    const practices = dossiers.map((dossier, i) => ({ id: randomUUID(), registerId: register.id, dossierId: dossier.id, code: `P-${String(i + 2).padStart(3, '0')}` }));
    const entries = practices.map((row) => ({ id: randomUUID(), registerId: register.id, practiceId: row.id, kind: 'time', date: '2027-03-10', minutes: 60, memberId: self, description: 'Lavoro' }));
    const documents = practices.map((row) => ({ id: randomUUID(), registerId: register.id, practiceId: row.id, kind: 'proforma', status: 'issued', number: `${row.code}/01`, seq: 1, amountCents: 20000, issuedOn: '2027-03-15' }));
    const collections = documents.map((row) => ({ id: randomUUID(), registerId: register.id, practiceId: row.practiceId, feeDocumentId: row.id, date: '2027-03-20', amountCents: 5000 }));
    await many(dossiers, (data) => prisma.dossier.createMany({ data }));
    await many(practices, (data) => prisma.workPractice.createMany({ data }));
    await many(entries, (data) => prisma.workEntry.createMany({ data }));
    await many(documents, (data) => prisma.workFeeDocument.createMany({ data }));
    await many(collections, (data) => prisma.workCollection.createMany({ data }));
    // One practice with 1,100 entries of its own, all on one draft.
    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: practice } });
    await many(Array.from({ length: N }, () => ({ registerId: register.id, practiceId: row.id, kind: 'time', date: '2027-03-11', minutes: 6, memberId: self, description: 'Lavoro' })), (data) => prisma.workEntry.createMany({ data }));

    const fees = (await api.get('/views/fees')).body.accounts;
    expect(fees).toMatchObject({ minutes: N * 60 + N * 6, toBillCents: N * 20000 + N * 2000, issuedCents: N * 20000, collectedCents: N * 5000, outstandingCents: N * 15000 });
    expect((await api.get('/views/to-bill')).body.practices).toHaveLength(N + 1);
    expect((await api.get('/fee-documents')).body.documents).toHaveLength(50);
    expect((await api.get('/collections')).body).toMatchObject({ totalCents: N * 5000 });
    expect((await api.get('/entries')).body.entries).toHaveLength(100);
    const draft = await api.post('/fee-documents', { practice, kind: 'proforma', take: true, recipientSubjectId: client, reason: 'Compenso' });
    expect(draft.status).toBe(201);
    expect(draft.body).toMatchObject({ entriesCount: N, entriesMinutes: N * 6, amountCents: N * 2000 });
    const done = await api.post(`/fee-documents/${draft.body.id}/issue`, { version: draft.body.version, issuedOn: '2027-03-15' });
    expect(done.status).toBe(200);
    expect(await prisma.workEntry.count({ where: { feeDocumentId: draft.body.id, rateCents: 20000 } })).toBe(N);
    expect((await api.patch(`/fee-documents/${draft.body.id}`, { version: done.body.version, notes: 'Emesso' })).status).toBe(200);
  }, 240_000);
});
