import { describe, expect, it } from 'vitest';
import { addSubject, lawyer, made, onLocalFile, selfMember, type Lawyer } from './support';
import { taxLines } from '../../src/work/taxLines';

/**
 * A document's lines, its withholding switch, advances and balances (spec 2026-12-13-work-contabilita-design §3, §4;
 * `src/work/service/feeDocuments.ts`, `accounts.ts`). The firm keeps its default settings: 15% general expenses, 4% CPA,
 * 22% VAT, 20% withholding, the ordinary regime. Invented names and figures only.
 */
type Doc = Record<string, unknown> & {
  id: string; version: number; amountCents: number; totalCents: number; netCents: number; withholding: boolean;
  lines: Record<string, number>; settledBy: { id: string } | null; regime: string | null; missing: string[];
};

/** A firm whose member is charged 150 euro an hour, a practice and its client. */
async function firm() {
  const api = await lawyer();
  const self = await selfMember(api);
  const member = (await api.get('/members')).body.members[0];
  await api.patch(`/members/${self}`, { version: member.version, hourlyRateCents: 15000 });
  const { practice } = await made(api);
  const client = await addSubject(api, 'Mario Rossi');
  return { api, practice: practice.code as string, client };
}
const create = async (api: Lawyer, body: Record<string, unknown>) => {
  const res = await api.post('/fee-documents', { kind: 'proforma', reason: 'Compenso', ...body });
  expect(res.status).toBe(201);
  return res.body as Doc;
};
const issue = async (api: Lawyer, doc: Doc) => {
  const res = await api.post(`/fee-documents/${doc.id}/issue`, { version: doc.version, issuedOn: '2027-03-15' });
  expect(res.status).toBe(200);
  return res.body as Doc;
};

describe.skipIf(!onLocalFile)('a document\'s lines (T169)', () => {
  it('the test case of 13 December: 2 h 30 at 150 €, a contributo unificato of 545 €, the client withholding', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes: 150, description: 'Studio' });
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-10', amountCents: 54500, description: 'Contributo unificato' });
    const draft = await create(api, { practice, take: true, recipientSubjectId: client });
    // Without the switch, no withholding: chosen on each document (C3).
    expect(draft).toMatchObject({ amountCents: 37500, withholding: false, regime: 'ordinary', rates: { generalExpensesBp: 1500, cpaBp: 400, vatBp: 2200, withholdingBp: 2000 } });
    expect(draft.lines).toMatchObject({ withholdingCents: 0, totalCents: 109417, netCents: 109417 });
    const withheld = (await api.patch(`/fee-documents/${draft.id}`, { version: draft.version, withholding: true })).body as Doc;
    expect(withheld.lines).toEqual({
      grossFeeCents: 37500, advancesCents: 0, feeCents: 37500, generalExpensesCents: 5625, taxableExpensesCents: 0, cpaCents: 1725, vatBaseCents: 44850, vatCents: 9867,
      exemptExpensesCents: 54500, stampCents: 200, totalCents: 109417, withholdingCents: 8625, netCents: 100792,
    });
    expect({ total: withheld.totalCents, net: withheld.netCents }).toEqual({ total: 109417, net: 100792 });
    // Issued, the lines are written: a change of the firm's percentages no longer moves them.
    const done = await issue(api, withheld);
    const org = (await api.get('/org')).body;
    await api.patch('/org', { version: org.version, vatBp: 2500 });
    const read = (await api.get(`/fee-documents/${done.id}`)).body as Doc;
    expect(read).toMatchObject({ totalCents: 109417, netCents: 100792, outstandingCents: 100792, rates: { vatBp: 2200 } });
    const accounts = (await api.get(`/practices/${practice}/accounts`)).body.accounts;
    expect(accounts).toMatchObject({ issuedCents: 109417, outstandingCents: 100792 });
    // Paid its net, it is collected: the withholding is paid to the State by the client.
    await api.post('/collections', { feeDocumentId: done.id, date: '2027-03-20', amountCents: 100792 });
    expect((await api.get(`/fee-documents/${done.id}`)).body).toMatchObject({ state: 'collected', outstandingCents: 0 });
  });

  it('a draft follows the firm\'s settings and its own percentages; the flat-rate regime has neither VAT nor withholding', async () => {
    const { api, practice, client } = await firm();
    const draft = await create(api, { practice, recipientSubjectId: client, amountCents: 100000, withholding: true, generalExpensesBp: 1000 });
    expect(draft.lines).toEqual({ grossFeeCents: 100000, advancesCents: 0, ...taxLines({ regime: 'ordinary', feeCents: 100000, taxableExpensesCents: 0, exemptExpensesCents: 0, generalExpensesBp: 1000, cpaBp: 400, vatBp: 2200, withholdingBp: 2000, withholding: true, stamp: true }) });
    const org = (await api.get('/org')).body;
    await api.patch('/org', { version: org.version, taxRegime: 'flat_rate' });
    const flat = (await api.get(`/fee-documents/${draft.id}`)).body as Doc;
    expect(flat).toMatchObject({ regime: 'flat_rate' });
    expect(flat.lines).toMatchObject({ vatCents: 0, withholdingCents: 0, cpaCents: 4400, stampCents: 200, totalCents: 100000 + 10000 + 4400 + 200 });
    // Back to the firm's percentage, and refused beyond 100%.
    expect(((await api.patch(`/fee-documents/${draft.id}`, { version: draft.version, generalExpensesBp: null })).body as Doc).lines.generalExpensesCents).toBe(15000);
    expect((await api.patch(`/fee-documents/${draft.id}`, { version: draft.version + 1, cpaBp: 10001 })).status).toBe(400);
  });

  it('a document issued before the lines keeps its one amount as total and net', async () => {
    const { api, practice, client } = await firm();
    const done = await issue(api, await create(api, { practice, recipientSubjectId: client, amountCents: 50000 }));
    // As the migration leaves one: no regime, no lines written.
    const { prisma } = await import('./support');
    await prisma.workFeeDocument.update({ where: { id: done.id }, data: { taxRegime: null, linesJson: null, totalCents: 50000, netCents: 50000 } });
    const read = (await api.get(`/fee-documents/${done.id}`)).body as Doc;
    expect(read).toMatchObject({ regime: null, amountCents: 50000, totalCents: 50000, netCents: 50000 });
    expect(read.lines).toMatchObject({ feeCents: 50000, vatCents: 0, totalCents: 50000, netCents: 50000 });
  });
});

describe.skipIf(!onLocalFile)('advances and balances (T169, C5)', () => {
  it('an advance is asked as what the client pays; the final document deducts it, and settles it once issued', async () => {
    const { api, practice, client } = await firm();
    const advance = await create(api, { practice, kind: 'invoice', advance: true, advanceNetCents: 50000, withholding: true, recipientSubjectId: client, invoiceNumber: '1/2027', invoicedOn: '2027-03-01' });
    expect(advance).toMatchObject({ advance: true, missing: [] });
    // The least fee whose net reaches what is paid: the net is that, or a cent over when rounding skips it.
    expect(advance.netCents - 50000).toBeGreaterThanOrEqual(0);
    expect(advance.netCents - 50000).toBeLessThanOrEqual(1);
    const issuedAdvance = await issue(api, advance);
    await api.post('/collections', { feeDocumentId: issuedAdvance.id, date: '2027-03-02', amountCents: issuedAdvance.netCents });
    // The final document: its fee less the advance's, so that general expenses, CPA and VAT are not asked twice.
    const final = await create(api, { practice, recipientSubjectId: client, amountCents: 100000, withholding: true });
    expect(final.lines).toMatchObject({ grossFeeCents: 100000, advancesCents: issuedAdvance.lines.feeCents, feeCents: 100000 - issuedAdvance.lines.feeCents });
    const done = await issue(api, final);
    expect(((await api.get(`/fee-documents/${issuedAdvance.id}`)).body as Doc).settledBy).toMatchObject({ id: done.id });
    // Another final document deducts nothing more; the advance is not reopened while it is deducted.
    const another = await create(api, { practice, recipientSubjectId: client, amountCents: 10000 });
    expect(another.lines.advancesCents).toBe(0);
    const refused = await api.post(`/fee-documents/${issuedAdvance.id}/reopen`, { version: (await api.get(`/fee-documents/${issuedAdvance.id}`)).body.version });
    expect(refused.body.error).toBe('advance_settled');
    // The final reopened: the advance is free again, and its draft deducts it once more.
    const reopened = (await api.post(`/fee-documents/${done.id}/reopen`, { version: done.version })).body as Doc;
    expect(reopened.lines.advancesCents).toBe(issuedAdvance.lines.feeCents);
    expect(((await api.get(`/fee-documents/${issuedAdvance.id}`)).body as Doc).settledBy).toBeNull();
    // What cannot be.
    for (const body of [
      { practice, advance: true, take: true },
      { practice, advance: true, entryIds: [] },
      { practice, advanceNetCents: 100 },
      { practice, advance: true, advanceNetCents: 100, amountCents: 100 },
      { practice, advance: true, advanceNetCents: 0 },
    ]) expect({ body, status: (await api.post('/fee-documents', { kind: 'proforma', ...body })).status }).toEqual({ body, status: 400 });
  });

  it('the balances: what each recipient was asked and paid, and the advances not yet billed', async () => {
    const { api, practice, client } = await firm();
    const other = await addSubject(api, 'Beta S.r.l.', { kind: 'organisation' });
    const mine = await issue(api, await create(api, { practice, recipientSubjectId: client, amountCents: 10000, stamp: false }));
    const theirs = await issue(api, await create(api, { practice, recipientSubjectId: other, amountCents: 20000, withholding: true }));
    await api.post('/collections', { feeDocumentId: mine.id, date: '2027-03-20', amountCents: 5000 });
    await api.post('/collections', { practice, date: '2027-03-21', amountCents: 7000, note: 'Acconto' });
    const balances = (await api.get('/views/balances')).body;
    expect(balances.unbilledAdvancesCents).toBe(7000);
    expect(balances.rows).toEqual([
      { subject: { id: other, name: 'Beta S.r.l.' }, practices: [{ code: practice }], netCents: theirs.netCents, collectedCents: 0, balanceCents: theirs.netCents },
      { subject: { id: client, name: 'Mario Rossi' }, practices: [{ code: practice }], netCents: mine.netCents, collectedCents: 5000, balanceCents: mine.netCents - 5000 },
    ]);
  });
});
