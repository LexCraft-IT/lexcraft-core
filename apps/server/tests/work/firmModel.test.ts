import { describe, expect, it } from 'vitest';
import { raisedKinds, type EventFacts } from '../../src/work/alerts';
import { isWorkingDay } from '../../src/work/terms/calendar';
import { addMember, addParty, addSubject, changesOf, handEvent, lawyer, made, onLocalFile, prisma, selfMember, type Lawyer } from './support';

/**
 * What the app gains for the firm's own workbook (spec 2026-12-17-work-firm-workbook-format-design §5, plan PR A): the
 * channels «Notifica UNEP» and «Altro», the receipts' anomaly, a fee document's proceeding, due day, responsible and
 * cancellation, the quotes, the role «Curatore», an insolvency proceeding's data. Invented «[PROVA]» names only.
 */

const working = (day: string) => isWorkingDay(day, { saturdayIsHoliday: true, extraHolidays: [] });
const facts = (overrides: Partial<EventFacts> = {}): EventFacts => ({
  type: 'deadline', status: 'filed', date: '2027-03-01', time: null, manualOverride: null, computedDate: null, hearingOutcome: null,
  peremptory: false, noticeDays: null, recheckOn: null, doneDate: '2027-03-01', channel: 'telematic', receiptsComplete: true, receiptsArchived: true, receiptsAnomaly: false,
  ...overrides,
});
const kinds = (event: EventFacts) => raisedKinds(event, { status: 'active' }, '2027-03-10', working).map((raised) => raised.kind);

describe('the receipts of a filing', () => {
  it('an anomaly rings at once on a telematic filing or a PEC, and never on «Notifica UNEP» or «Altro»', () => {
    expect(kinds(facts())).toEqual([]);
    expect(kinds(facts({ receiptsAnomaly: true }))).toEqual(['receipt_anomaly']);
    expect(kinds(facts({ receiptsAnomaly: true, channel: 'pec' }))).toEqual(['receipt_anomaly']);
    expect(kinds(facts({ receiptsAnomaly: true, channel: 'unep' }))).toEqual([]);
    expect(kinds(facts({ receiptsAnomaly: true, channel: 'other' }))).toEqual([]);
    // «Notifica UNEP» asks for no receipts: none is missing, none is to archive.
    expect(kinds(facts({ channel: 'unep', receiptsComplete: false, receiptsArchived: false }))).toEqual([]);
  });
});

/** A document ready to issue, and issued. */
async function issuedDoc(api: Lawyer, practice: string, client: string, body: Record<string, unknown> = {}) {
  const draft = (await api.post('/fee-documents', { practice, kind: 'proforma', recipientSubjectId: client, reason: '[PROVA] Compenso', amountCents: 50000, ...body })).body;
  const res = await api.post(`/fee-documents/${draft.id}/issue`, { version: draft.version, issuedOn: '2027-03-15' });
  expect(res.status).toBe(200);
  return res.body;
}

describe.skipIf(!onLocalFile)('an event of the firm\'s workbook', () => {
  it('takes the channels «Notifica UNEP» and «Altro» and the receipts\' anomaly, and the log has them', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-01', { channel: 'unep' });
    expect(event).toMatchObject({ channel: 'unep', receiptsAnomaly: false });
    const res = await api.patch(`/events/${event.code}`, { version: event.version, channel: 'pec', receiptsAnomaly: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ channel: 'pec', receiptsAnomaly: true });
    expect((await api.patch(`/events/${event.code}`, { version: res.body.version, channel: 'fax' })).status).toBe(400);
    expect(await changesOf('event', event.code)).toEqual(expect.arrayContaining([['receiptsAnomaly', 'false', 'true']]));
  });
});

describe.skipIf(!onLocalFile)('a party of the firm\'s workbook', () => {
  it('the curator is a role of its own, neutral by default', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const curator = await addSubject(api, '[PROVA] Curatore Bianchi', { pec: 'curatore@prova.invalid' });
    const party = await addParty(api, practice.code, curator, 'trustee');
    expect(party).toMatchObject({ role: 'trustee', side: 'neutral' });
  });
});

describe.skipIf(!onLocalFile)('a fee document of the firm\'s workbook', () => {
  it('names its proceeding, its due day and who follows it, before and after it is issued', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const client = await addSubject(api, '[PROVA] Cliente Rossi');
    const self = await selfMember(api);
    const doc = await issuedDoc(api, practice.code, client, { proceeding: proceeding.code, dueOn: '2027-04-15', responsibleMemberId: self });
    expect(doc).toMatchObject({ status: 'issued', proceeding: { code: proceeding.code }, dueOn: '2027-04-15', responsible: { id: self } });
    // Issued, the three still change, and nothing else of the document's.
    const later = await api.patch(`/fee-documents/${doc.id}`, { version: doc.version, dueOn: '2027-05-15', proceeding: null, responsibleMemberId: null });
    expect(later.status).toBe(200);
    expect(later.body).toMatchObject({ dueOn: '2027-05-15', proceeding: null, responsible: null });
    // A proceeding of another practice, or a member who left, is refused.
    const other = await made(api);
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: later.body.version, proceeding: other.proceeding.code })).status).toBe(400);
    const gone = await addMember(api, '[PROVA] Ex collaboratore', { state: 'left' });
    expect((await api.patch(`/fee-documents/${doc.id}`, { version: later.body.version, responsibleMemberId: gone })).status).toBe(400);
  });

  it('cancelled, it keeps its number and total, counts nowhere, gives its entries back, and reopens as a draft', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const client = await addSubject(api, '[PROVA] Cliente Rossi');
    const entry = (await api.post('/entries', { kind: 'fee', practice: practice.code, date: '2027-03-10', amountCents: 30000, description: '[PROVA] Atto' })).body;
    const draft = (await api.post('/fee-documents', { practice: practice.code, kind: 'proforma', take: true, recipientSubjectId: client, reason: '[PROVA] Compenso' })).body;
    // A draft is trashed, not cancelled.
    expect((await api.post(`/fee-documents/${draft.id}/cancel`, { version: draft.version })).status).toBe(409);
    const issued = (await api.post(`/fee-documents/${draft.id}/issue`, { version: draft.version, issuedOn: '2027-03-15' })).body;
    const before = (await api.get(`/practices/${practice.code}/accounts`)).body.accounts;
    expect(before.issuedCents).toBeGreaterThan(0);
    const cancelled = await api.post(`/fee-documents/${issued.id}/cancel`, { version: issued.version });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', state: 'cancelled', number: issued.number, totalCents: issued.totalCents, outstandingCents: 0, entriesCount: 0 });
    // The entry is to bill again, and the totals no longer count the document.
    expect((await api.get(`/entries?practice=${practice.code}`)).body.entries.find((e: { id: string }) => e.id === entry.id)).toMatchObject({ billing: 'to_bill', feeDocument: null });
    expect((await api.get(`/practices/${practice.code}/accounts`)).body.accounts.issuedCents).toBe(0);
    // The list shows it only when asked; a cancelled document takes no change but a reopen.
    expect((await api.get('/fee-documents')).body.documents).toEqual([]);
    expect((await api.get('/fee-documents?state=cancelled')).body.documents.map((d: { id: string }) => d.id)).toEqual([issued.id]);
    expect((await api.patch(`/fee-documents/${issued.id}`, { version: cancelled.body.version, notes: 'x' })).status).toBe(409);
    // Neither issued again nor given entries: issued again it would deduct its advances twice, and entries on it would count nowhere.
    expect((await api.post(`/fee-documents/${issued.id}/issue`, { version: cancelled.body.version, issuedOn: '2027-03-20' })).body.error).toBe('fee_document_cancelled');
    expect((await api.post(`/fee-documents/${issued.id}/take`, { version: cancelled.body.version })).body.error).toBe('fee_document_cancelled');
    expect((await api.get(`/practices/${practice.code}/accounts`)).body.accounts.toBillCents).toBe(30000);
    const reopened = await api.post(`/fee-documents/${issued.id}/reopen`, { version: cancelled.body.version });
    expect(reopened.body).toMatchObject({ status: 'draft', state: 'draft' });
    expect((await changesOf('feeDocument', practice.code)).filter(([field]) => field === 'status').map(([, , after]) => after)).toEqual(['issued', 'cancelled', 'draft']);
  });

  it('with a collection on it, or an invoice following it, it is not cancelled', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const client = await addSubject(api, '[PROVA] Cliente Rossi');
    const doc = await issuedDoc(api, practice.code, client);
    await api.post('/collections', { feeDocumentId: doc.id, date: '2027-03-20', amountCents: 1000 });
    const res = await api.post(`/fee-documents/${doc.id}/cancel`, { version: doc.version });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('fee_document_collected');
    const other = await issuedDoc(api, practice.code, client);
    await api.post('/fee-documents', { practice: practice.code, kind: 'invoice', proformaId: other.id });
    expect((await api.post(`/fee-documents/${other.id}/cancel`, { version: other.version })).body.error).toBe('proforma_invoiced');
  });

  it('a cancelled invoice frees its proforma for another; in the trash, it is listed with the trash', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const client = await addSubject(api, '[PROVA] Cliente Rossi');
    const proforma = await issuedDoc(api, practice.code, client);
    const draft = (await api.post('/fee-documents', { practice: practice.code, kind: 'invoice', proformaId: proforma.id, invoiceNumber: '1/2027', invoicedOn: '2027-03-16' })).body;
    const invoice = (await api.post(`/fee-documents/${draft.id}/issue`, { version: draft.version, issuedOn: '2027-03-16' })).body;
    const cancelled = (await api.post(`/fee-documents/${invoice.id}/cancel`, { version: invoice.version })).body;
    expect(cancelled.status).toBe('cancelled');
    expect((await api.get(`/fee-documents/${proforma.id}`)).body.state).toBe('issued');
    const second = await api.post('/fee-documents', { practice: practice.code, kind: 'invoice', proformaId: proforma.id });
    expect(second.status).toBe(201);
    // The proforma names the invoice that follows it now, not the cancelled one.
    expect((await api.get(`/fee-documents/${proforma.id}`)).body.invoice).toMatchObject({ id: second.body.id, state: 'draft' });
    expect((await api.del(`/fee-documents/${invoice.id}?version=${cancelled.version}`)).status).toBe(200);
    expect((await api.get('/fee-documents?trashed=true')).body.documents.map((d: { id: string }) => d.id)).toEqual([invoice.id]);
  });

  it('a member who follows a document or a quote is in use', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const member = await addMember(api, '[PROVA] Collaboratore');
    const quote = (await api.post('/quotes', { practice: practice.code, responsibleMemberId: member })).body;
    expect(quote.responsible).toMatchObject({ id: member });
    const version = (await api.get('/members')).body.members.find((m: { id: string }) => m.id === member).version;
    expect((await api.del(`/members/${member}?version=${version}`)).body.error).toBe('member_in_use');
  });
});

describe.skipIf(!onLocalFile)('quotes', () => {
  it('are numbered PP-001 in the register, and the practice follows the latest', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const first = await api.post('/quotes', { practice: practice.code, date: '2027-01-10', amountCents: 100000, status: 'sent', proceeding: proceeding.code });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ number: 'PP-001', status: 'sent', amountCents: 100000, proceeding: { code: proceeding.code }, practice: { code: practice.code } });
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ quoteStatus: 'sent', quoteAmountCents: 100000 });
    const second = (await api.post('/quotes', { practice: practice.code, date: '2027-02-10', amountCents: 80000, status: 'rejected' })).body;
    expect(second.number).toBe('PP-002');
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ quoteStatus: 'rejected', quoteAmountCents: 80000 });
    // The latest goes to the trash: the practice follows the one before.
    expect((await api.del(`/quotes/${second.id}?version=${second.version}`)).status).toBe(200);
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ quoteStatus: 'sent', quoteAmountCents: 100000 });
    // A number given (an import's) is kept when free, refused when taken; the counter goes past it.
    expect((await api.post('/quotes', { practice: practice.code, number: 'PP-010' })).body.number).toBe('PP-010');
    expect((await api.post('/quotes', { practice: practice.code, number: 'PP-010' })).status).toBe(409);
    expect((await api.post('/quotes', { practice: practice.code })).body.number).toBe('PP-011');
    expect((await api.get(`/quotes?practice=${practice.code}`)).body.quotes.map((q: { number: string }) => q.number)).toEqual(['PP-001', 'PP-010', 'PP-011']);
    expect(await changesOf('quote', practice.code)).toEqual(expect.arrayContaining([['number', null, 'PP-001']]));
  });

  it('refuse a state that is not a quote\'s, a proceeding of another practice, and another account\'s quote', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const other = await made(api);
    expect((await api.post('/quotes', { practice: practice.code, status: 'not_needed' })).status).toBe(400);
    expect((await api.post('/quotes', { practice: practice.code, proceeding: other.proceeding.code })).status).toBe(400);
    const quote = (await api.post('/quotes', { practice: practice.code })).body;
    const stranger = await lawyer('altro');
    expect((await stranger.get(`/quotes/${quote.id}`)).status).toBe(404);
  });
});

describe.skipIf(!onLocalFile)('an insolvency proceeding\'s data', () => {
  it('is written whole, one per proceeding, emptied and brought back, and the log has it', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, {}, { type: 'Concorsuale' });
    expect((await api.get(`/proceedings/${proceeding.code}/insolvency`)).body).toEqual({ insolvency: null });
    const made1 = await api.put(`/proceedings/${proceeding.code}/insolvency`, { version: 0, procedureType: 'Liquidazione giudiziale', rank: 'Privilegiato', claimStatus: 'filed' });
    expect(made1.status).toBe(200);
    expect(made1.body).toMatchObject({ proceeding: { code: proceeding.code }, version: 1, procedureType: 'Liquidazione giudiziale', claimStatus: 'filed' });
    expect((await api.put(`/proceedings/${proceeding.code}/insolvency`, { version: 0, rank: 'x' })).status).toBe(409);
    expect((await api.put(`/proceedings/${proceeding.code}/insolvency`, { version: 1, claimStatus: 'won' })).status).toBe(400);
    const changed = (await api.put(`/proceedings/${proceeding.code}/insolvency`, { version: 1, procedureType: 'Liquidazione giudiziale', rank: 'Privilegiato', claimStatus: 'admitted' })).body;
    expect(changed).toMatchObject({ version: 2, claimStatus: 'admitted', rank: 'Privilegiato' });
    expect((await api.del(`/proceedings/${proceeding.code}/insolvency?version=2`)).status).toBe(200);
    expect((await api.get(`/proceedings/${proceeding.code}/insolvency`)).body).toEqual({ insolvency: null });
    // Brought back, it is written whole: what the body leaves out is empty.
    const back = (await api.put(`/proceedings/${proceeding.code}/insolvency`, { version: 0, notes: '[PROVA] nota' })).body;
    expect(back).toMatchObject({ claimStatus: null, rank: null, procedureType: null, notes: '[PROVA] nota' });
    expect(await prisma.workInsolvency.count()).toBeGreaterThanOrEqual(1);
    const practiceCode = proceeding.practice as string;
    expect((await changesOf('insolvency', practiceCode)).map(([field]) => field)).toEqual(expect.arrayContaining(['procedureType', 'claimStatus', 'deletedAt']));
  });
});
