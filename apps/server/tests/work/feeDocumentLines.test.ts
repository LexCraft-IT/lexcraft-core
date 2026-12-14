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
  lines: Record<string, number>; regime: string | null; missing: string[];
  advanceSettledCents: number; advanceLeftCents: number; deductions: Array<{ advance: { id: string }; cents: number }>;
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

  it('a document issued before the lines, reopened or followed by its invoice, counts its expenses once (K6)', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes: 180, description: 'Studio' });
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-10', amountCents: 12300, description: 'Notifica' });
    const { prisma } = await import('./support');
    // Two proformas as the migration leaves them: the old amount was the whole request, 450 € of work and 123 € of expenses.
    const legacy = async (amountCents = 57300) => {
      const done = await issue(api, await create(api, { practice, take: true, recipientSubjectId: client }));
      await prisma.workFeeDocument.update({ where: { id: done.id }, data: { taxRegime: null, linesJson: null, amountCents, totalCents: amountCents, netCents: amountCents } });
      return (await api.get(`/fee-documents/${done.id}`)).body as Doc;
    };
    const expected = taxLines({
      regime: 'ordinary', feeCents: 45000, taxableExpensesCents: 0, exemptExpensesCents: 12300,
      generalExpensesBp: 1500, cpaBp: 400, vatBp: 2200, withholdingBp: 2000, withholding: false, stamp: true,
    });
    const first = await legacy();
    const invoice = await create(api, { practice, kind: 'invoice', proformaId: first.id });
    expect(invoice.amountCents).toBe(45000);
    expect(invoice.lines).toMatchObject({ feeCents: 45000, exemptExpensesCents: 12300, totalCents: expected.totalCents });
    expect((await api.del(`/fee-documents/${invoice.id}?version=${invoice.version}`)).status).toBe(200);
    const reopened = await api.post(`/fee-documents/${first.id}/reopen`, { version: first.version });
    expect(reopened.status).toBe(200);
    expect(reopened.body.amountCents).toBe(45000);
    expect(reopened.body.lines).toMatchObject({ feeCents: 45000, exemptExpensesCents: 12300, totalCents: expected.totalCents });
    // A reduction the lawyer wrote on it stays: 523 € asked for 450 € of work and 123 € of expenses is a fee of 400 €.
    const reopenedAgain = (await api.get(`/fee-documents/${first.id}`)).body as Doc;
    await api.del(`/fee-documents/${first.id}?version=${reopenedAgain.version}`);
    const reduced = await legacy(52300);
    expect((await create(api, { practice, kind: 'invoice', proformaId: reduced.id })).amountCents).toBe(40000);
  });

  it('an invoice issued before the lines that follows its proforma, reopened, counts the proforma\'s expenses once (K6)', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes: 180, description: 'Studio' });
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-10', amountCents: 12300, description: 'Notifica' });
    const { prisma } = await import('./support');
    const old = { taxRegime: null, linesJson: null, amountCents: 57300, totalCents: 57300, netCents: 57300 };
    const proforma = await issue(api, await create(api, { practice, take: true, recipientSubjectId: client }));
    await prisma.workFeeDocument.update({ where: { id: proforma.id }, data: old });
    const invoice = await issue(api, await create(api, { practice, kind: 'invoice', proformaId: proforma.id, invoiceNumber: '9/2027', invoicedOn: '2027-03-08' }));
    // Both as the migration leaves them: the entries are the proforma's, the invoice's old amount the whole request.
    await prisma.workFeeDocument.update({ where: { id: invoice.id }, data: old });
    const read = (await api.get(`/fee-documents/${invoice.id}`)).body as Doc;
    const reopened = await api.post(`/fee-documents/${invoice.id}/reopen`, { version: read.version });
    expect(reopened.status).toBe(200);
    expect(reopened.body.amountCents).toBe(45000);
    expect(reopened.body.lines).toMatchObject({ feeCents: 45000, exemptExpensesCents: 12300 });
  });
});

describe.skipIf(!onLocalFile)('the drafts written before the lines, once (K6, the step draft_fees_without_expenses)', () => {
  const step = async () => {
    const { prisma } = await import('./support');
    const { draftFeesWithoutExpenses } = await import('../../src/work/upgrade/draftFeesWithoutExpenses');
    const register = await prisma.workRegister.findFirstOrThrow();
    return prisma.$transaction((tx: unknown) => draftFeesWithoutExpenses(tx as never, { userId: register.userId, registerId: register.id, at: new Date() }));
  };
  const before = new Date('2026-12-01T10:00:00.000Z');

  it('a draft whose amount was written before: the expenses come off it once, a second run changes nothing', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes: 180, description: 'Studio' });
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-10', amountCents: 12300, description: 'Notifica' });
    // 523 € written for 450 € of work and 123 € of expenses: a reduction of 50 €, as the lawyer wrote it before the lines.
    const draft = await create(api, { practice, take: true, recipientSubjectId: client, amountCents: 52300 });
    const { prisma } = await import('./support');
    await prisma.workFeeDocument.update({ where: { id: draft.id }, data: { updatedAt: before } });
    expect(await step()).toEqual({ drafts: 1 });
    const read = (await api.get(`/fee-documents/${draft.id}`)).body as Doc;
    expect(read.amountCents).toBe(40000);
    expect(read.lines).toMatchObject({ feeCents: 40000, exemptExpensesCents: 12300 });
    expect(await step()).toEqual({ drafts: 0 });
    expect(((await api.get(`/fee-documents/${draft.id}`)).body as Doc).amountCents).toBe(40000);
  });

  it('a draft written after the lines, and one that follows its entries, are left as they are', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-10', amountCents: 12300, description: 'Notifica' });
    const written = await create(api, { practice, take: true, recipientSubjectId: client, amountCents: 52300 });
    const following = await create(api, { practice, recipientSubjectId: client });
    const { prisma } = await import('./support');
    await prisma.workFeeDocument.update({ where: { id: following.id }, data: { updatedAt: before } });
    expect(await step()).toEqual({ drafts: 0 });
    expect(((await api.get(`/fee-documents/${written.id}`)).body as Doc).amountCents).toBe(52300);
    expect((await prisma.workFeeDocument.findUniqueOrThrow({ where: { id: following.id } })).amountCents).toBeNull();
  });
});

describe.skipIf(!onLocalFile)('advances and balances (T169, C5)', () => {
  it('an advance deducted in part keeps the rest for the next document; reopening gives back exactly what was taken', async () => {
    const { api, practice, client } = await firm();
    const advance = await issue(api, await create(api, { practice, kind: 'invoice', advance: true, advanceNetCents: 100000, withholding: true, recipientSubjectId: client, invoiceNumber: '1/2027', invoicedOn: '2027-03-01' }));
    // The least fee whose net reaches what is paid: the net is that, or a cent over.
    expect(advance.netCents - 100000).toBeGreaterThanOrEqual(0);
    expect(advance.netCents - 100000).toBeLessThanOrEqual(1);
    const fee = advance.lines.feeCents;
    expect(advance).toMatchObject({ advance: true, advanceSettledCents: 0, advanceLeftCents: fee });
    // A phase billed for 300 € with a contributo unificato of 545 €: it deducts 300 € of the advance, and no more.
    await api.post('/entries', { kind: 'expense', practice, date: '2027-03-02', amountCents: 54500, description: 'Contributo unificato' });
    const phase = await issue(api, await create(api, { practice, recipientSubjectId: client, take: true, amountCents: 30000 }));
    expect(phase.lines).toMatchObject({ grossFeeCents: 30000, advancesCents: 30000, feeCents: 0, exemptExpensesCents: 54500 });
    expect(phase.deductions).toEqual([{ advance: expect.objectContaining({ id: advance.id }), cents: 30000 }]);
    expect((await api.get(`/fee-documents/${advance.id}`)).body).toMatchObject({ advanceSettledCents: 30000, advanceLeftCents: fee - 30000 });
    // The final document deducts what is left of it.
    const final = await create(api, { practice, recipientSubjectId: client, amountCents: 200000 });
    expect(final.lines).toMatchObject({ grossFeeCents: 200000, advancesCents: fee - 30000, feeCents: 200000 - (fee - 30000) });
    const done = await issue(api, final);
    expect((await api.get(`/fee-documents/${advance.id}`)).body).toMatchObject({ advanceSettledCents: fee, advanceLeftCents: 0 });
    expect((await create(api, { practice, recipientSubjectId: client, amountCents: 10000 })).lines.advancesCents).toBe(0);
    // The advance is not reopened while any of it is deducted; the phase reopened gives back its 300 € only.
    const refused = await api.post(`/fee-documents/${advance.id}/reopen`, { version: (await api.get(`/fee-documents/${advance.id}`)).body.version });
    expect(refused.body.error).toBe('advance_settled');
    await api.post(`/fee-documents/${phase.id}/reopen`, { version: phase.version });
    expect((await api.get(`/fee-documents/${advance.id}`)).body).toMatchObject({ advanceSettledCents: fee - 30000, advanceLeftCents: 30000 });
    await api.post(`/fee-documents/${done.id}/reopen`, { version: done.version });
    expect((await api.get(`/fee-documents/${advance.id}`)).body).toMatchObject({ advanceSettledCents: 0, advanceLeftCents: fee });
  });

  it('an advance billed as a proforma and then its invoice is one advance, deducted once', async () => {
    const { api, practice, client } = await firm();
    const proforma = await issue(api, await create(api, { practice, advance: true, advanceNetCents: 50000, recipientSubjectId: client }));
    const fee = proforma.lines.feeCents;
    // The final proforma deducts it, and is issued; then the advance's invoice follows its proforma.
    const final = await issue(api, await create(api, { practice, recipientSubjectId: client, amountCents: 100000 }));
    expect(final.lines.advancesCents).toBe(fee);
    const invoice = await issue(api, await create(api, { practice, kind: 'invoice', proformaId: proforma.id, invoiceNumber: '2/2027', invoicedOn: '2027-03-05' }));
    expect(invoice).toMatchObject({ advance: true, advanceSettledCents: fee, advanceLeftCents: 0 });
    // Nothing of it is deducted again.
    expect((await create(api, { practice, recipientSubjectId: client, amountCents: 100000 })).lines.advancesCents).toBe(0);
    // The final's invoice bills what its proforma deducted, and takes nothing more.
    const finalInvoice = await issue(api, await create(api, { practice, kind: 'invoice', proformaId: final.id, invoiceNumber: '3/2027', invoicedOn: '2027-03-06' }));
    expect(finalInvoice.lines).toMatchObject({ advancesCents: fee });
    expect((await api.get(`/fee-documents/${proforma.id}`)).body.advanceSettledCents).toBe(fee);
    await api.post(`/fee-documents/${finalInvoice.id}/reopen`, { version: finalInvoice.version });
    expect((await api.get(`/fee-documents/${proforma.id}`)).body.advanceSettledCents).toBe(fee);
  });

  it('an issue that names other figures than the draft has now is refused: the page reads them again', async () => {
    const { api, practice, client } = await firm();
    const draft = await create(api, { practice, recipientSubjectId: client, amountCents: 100000 });
    const org = (await api.get('/org')).body;
    await api.patch('/org', { version: org.version, taxRegime: 'flat_rate' });
    const refused = await api.post(`/fee-documents/${draft.id}/issue`, { version: draft.version, issuedOn: '2027-03-15', totalCents: draft.totalCents, netCents: draft.netCents });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('fee_document_changed');
    const now = (await api.get(`/fee-documents/${draft.id}`)).body as Doc;
    expect((await api.post(`/fee-documents/${draft.id}/issue`, { version: now.version, issuedOn: '2027-03-15', totalCents: now.totalCents, netCents: now.netCents })).status).toBe(200);
  });

  it('an advance has no entries, is not offered to «Prepara il proforma», and an advance no fee can give is refused', async () => {
    const { api, practice, client } = await firm();
    await api.post('/entries', { kind: 'time', practice, date: '2027-03-10', minutes: 60, description: 'Studio' });
    const advance = await create(api, { practice, advance: true, advanceNetCents: 50000, recipientSubjectId: client });
    expect((await api.post(`/fee-documents/${advance.id}/take`, { version: advance.version })).status).toBe(400);
    expect((await api.patch(`/fee-documents/${advance.id}`, { version: advance.version, entryIds: [] })).status).toBe(400);
    expect((await api.get(`/practices/${practice}/accounts`)).body.drafts).toEqual([]);
    // In the flat-rate regime the stamp duty makes the net jump past 77,47 €: 78 € is no advance's net.
    const org = (await api.get('/org')).body;
    await api.patch('/org', { version: org.version, taxRegime: 'flat_rate' });
    expect((await api.post('/fee-documents', { practice, kind: 'proforma', advance: true, advanceNetCents: 7800 })).status).toBe(400);
    expect((await api.post('/fee-documents', { practice, kind: 'proforma', advance: true, advanceNetCents: 7800, stamp: false })).status).toBe(201);
    for (const body of [
      { practice, advance: true, take: true },
      { practice, advance: true, entryIds: [] },
      { practice, advanceNetCents: 100 },
      { practice, advance: true, advanceNetCents: 100, amountCents: 100 },
      { practice, advance: true, advanceNetCents: 0 },
    ]) expect({ body, status: (await api.post('/fee-documents', { kind: 'proforma', ...body })).status }).toEqual({ body, status: 400 });
  });

  it('an advance of a round net is given whatever cents rounding adds: 2.000 € in the ordinary regime', async () => {
    const { api, practice, client } = await firm();
    // 1.370,69 € of fee makes 1.999,99 €, 1.370,70 € makes 2.000,02 €: the least fee that reaches it, a few cents over.
    const advance = await create(api, { practice, advance: true, advanceNetCents: 200000, recipientSubjectId: client });
    expect(advance.amountCents).toBe(137070);
    expect(advance.netCents).toBe(200002);
  });

  it('two drafts that both show the same advance: the second issued deducts only what is left', async () => {
    const { api, practice, client } = await firm();
    const advance = await issue(api, await create(api, { practice, advance: true, amountCents: 40000, recipientSubjectId: client }));
    const one = await create(api, { practice, recipientSubjectId: client, amountCents: 100000 });
    const two = await create(api, { practice, recipientSubjectId: client, amountCents: 100000 });
    expect([one.lines.advancesCents, two.lines.advancesCents]).toEqual([40000, 40000]);
    await issue(api, one);
    // The page still shows the old figures: the issue says they moved.
    const stale = await api.post(`/fee-documents/${two.id}/issue`, { version: two.version, issuedOn: '2027-03-15', totalCents: two.totalCents, netCents: two.netCents });
    expect(stale.body.error).toBe('fee_document_changed');
    const done = await issue(api, (await api.get(`/fee-documents/${two.id}`)).body as Doc);
    expect(done.lines.advancesCents).toBe(0);
    expect((await api.get(`/fee-documents/${advance.id}`)).body).toMatchObject({ advanceSettledCents: 40000, advanceLeftCents: 0 });
  });

  it('a document the advances cover whole is issued at nought; an advance invoice may not bill less than was deducted', async () => {
    const { api, practice, client } = await firm();
    const proforma = await issue(api, await create(api, { practice, advance: true, amountCents: 100000, recipientSubjectId: client }));
    const covered = await create(api, { practice, recipientSubjectId: client, amountCents: 40000 });
    expect(covered).toMatchObject({ totalCents: 0, missing: [] });
    await issue(api, covered);
    // The advance's invoice, corrected below the 400 € already deducted: refused.
    const invoice = await create(api, { practice, kind: 'invoice', proformaId: proforma.id, advance: false, invoiceNumber: '4/2027', invoicedOn: '2027-03-07' });
    expect(invoice.advance).toBe(true);
    const lowered = (await api.patch(`/fee-documents/${invoice.id}`, { version: invoice.version, amountCents: 30000 })).body as Doc;
    const refused = await api.post(`/fee-documents/${invoice.id}/issue`, { version: lowered.version, issuedOn: '2027-03-15' });
    expect(refused.body.error).toBe('advance_settled');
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
