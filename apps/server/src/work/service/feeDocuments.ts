import { z } from 'zod';
import type { Prisma, WorkEntry, WorkFeeDocument } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { DocumentLines, DocumentRates, FeeDocument, FeeDocumentDetail, FeeDocumentKind, FeeDocumentMissing, FeeDocumentRef, FeeDocumentState, FeeDocumentsPage, TaxRegime } from '../contract';
import { appliedRate, timeValue } from '../money';
import { taxLines } from '../taxLines';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, logChangesOf, type WorkTx } from './common';
import { serializeCollection } from './collections';
import { entriesOf, serializeEntries } from './entries';
import { organisationOf } from './members';
import { assertAssignable, loadPeople, memberRef } from './people';
import { livePractice } from './read';

/**
 * Fee documents (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §4, §8): a request for money, as a
 * record. A proforma or an invoice, with its recipient, its reason, one amount, the day it was issued and the entries
 * it covers. Records only (G-687): no tax, no page, no fiscal number (an invoice's is typed by the lawyer), no payment
 * deadline. Local only, as all of Work.
 *
 * - **A draft follows its entries**: its amount is their sum until the lawyer writes his own. **Issued**, the amount is
 *   written on it and the rate that applied on each of its time entries: neither moves again. Reopened, it is a draft
 *   with what it was issued with.
 * - **A proforma and its invoice are two records of one request** (G-689). An invoice made from a proforma starts as
 *   its copy and has no entries of its own; once it is issued the proforma is `invoiced` and counts no more; what was
 *   collected on the proforma is collected on the invoice.
 * - What was collected is never stored on a document: it is read from the collections (`collections.ts`).
 * - The number is the practice's code and a counter never given twice, the trash included: a label, not a fiscal number.
 * - A reason and a note are free text and may name anybody: no message here repeats one. The change log names a
 *   document by its practice's code, and an entry that joins or leaves one, or that the issue writes a rate on, as
 *   the entries' own routes do: `entry`, under the practice's code, the document by its number.
 * - No query takes a list of ids that grows with the register without going through `chunks`.
 */

const iso = (date: Date): string => date.toISOString();

const kind = v.closed(v.FEE_DOCUMENT_KINDS, 'Tipo di documento non previsto.');
const fields = {
  entryIds: z.array(v.uuid).max(5000, { message: 'Troppe voci.' }),
  recipientSubjectId: v.uuid.nullable(),
  reason: v.optionalText(300),
  amountCents: v.money.nullable(),
  invoiceNumber: v.optionalText(50),
  invoicedOn: v.day.nullable(),
  notes: v.optionalText(2000),
  // A document's lines (spec 2026-12-13 §3): the withholding chosen on each document (C3), the stamp, its own percentages.
  withholding: z.boolean(),
  stamp: z.boolean(),
  generalExpensesBp: v.basisPoints.nullable(),
  cpaBp: v.basisPoints.nullable(),
  vatBp: v.basisPoints.nullable(),
  withholdingBp: v.basisPoints.nullable(),
  // The firm's workbook (spec 2026-12-17-work-firm-workbook-format-design §2.5): the proceeding a document is for, the day
  // it is due by («Entro il»), the member who follows it. Each may change after the document is issued.
  proceeding: v.proceedingCode.nullable(),
  dueOn: v.day.nullable(),
  responsibleMemberId: v.uuid.nullable(),
};
export const createFeeDocumentSchema = z
  .object({ practice: v.practiceCode, kind, proformaId: v.uuid, take: z.boolean(), advance: z.boolean(), advanceNetCents: v.money.min(1, { message: "L'importo deve essere maggiore di zero." }), ...fields })
  .partial()
  .required({ practice: true, kind: true })
  .strict();
export const updateFeeDocumentSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const issueFeeDocumentSchema = z
  .object({
    version: v.version,
    issuedOn: v.day,
    // What the page showed (spec 2026-12-13 §3.5): the firm's settings or the advances may change a draft's lines
    // without changing its version, so an issue that names them is refused if they are no longer so.
    totalCents: v.money.optional(),
    netCents: v.money.optional(),
  })
  .strict();
export const feeDocumentVersionSchema = z.object({ version: v.version }).strict();
export const feeDocumentQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  kind: kind.optional(),
  state: v.closed(v.FEE_DOCUMENT_STATES, 'Stato non previsto.').optional(),
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  cursor: v.uuid.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

/** The documents' page. */
const PAGE = 50;

// --- What a document is, read from the rows around it ------------------------------------------------------------

type Collected = { cents: number; on: string | null };

/**
 * Where a document stands (spec §4.2): what was collected is read, never stored. Collected in whole once what came in
 * reaches what the client pays, its net (spec 2026-12-13 §3.6); one issued before the lines, its amount.
 */
export function stateOf(document: Pick<WorkFeeDocument, 'status' | 'kind' | 'amountCents' | 'netCents'>, collected: number, invoiceIssued: boolean): FeeDocumentState {
  if (document.status === 'cancelled') return 'cancelled';
  if (document.status !== 'issued') return 'draft';
  if (document.kind === 'proforma' && invoiceIssued) return 'invoiced';
  if (collected <= 0) return 'issued';
  return collected >= (document.netCents ?? document.amountCents ?? 0) ? 'collected' : 'part_collected';
}

/** The firm's settings a draft's lines start from. */
type Firm = { taxRegime: string; generalExpensesBp: number; cpaBp: number; vatBp: number; withholdingBp: number };

/** The percentages a document follows: its own where it has one, the firm's elsewhere. */
export function ratesOf(row: Pick<WorkFeeDocument, 'generalExpensesBp' | 'cpaBp' | 'vatBp' | 'withholdingBp'>, firm: Firm): DocumentRates {
  return {
    generalExpensesBp: row.generalExpensesBp ?? firm.generalExpensesBp,
    cpaBp: row.cpaBp ?? firm.cpaBp,
    vatBp: row.vatBp ?? firm.vatBp,
    withholdingBp: row.withholdingBp ?? firm.withholdingBp,
  };
}

/** A document's lines from its fee, its expenses, the advances it deducts and its percentages (spec 2026-12-13 §3.3). */
export function linesOf(input: { grossFeeCents: number; advancesCents: number; taxableCents: number; exemptCents: number; regime: TaxRegime; rates: DocumentRates; withholding: boolean; stamp: boolean }): DocumentLines {
  const advancesCents = Math.min(input.advancesCents, input.grossFeeCents);
  const lines = taxLines({
    regime: input.regime,
    feeCents: input.grossFeeCents - advancesCents,
    taxableExpensesCents: input.taxableCents,
    exemptExpensesCents: input.exemptCents,
    ...input.rates,
    withholding: input.withholding,
    stamp: input.stamp,
  });
  return { grossFeeCents: input.grossFeeCents, advancesCents, ...lines };
}

/**
 * A document issued before the lines (`linesJson` null) held the whole request, expenses included, in `amountCents`,
 * which is now the fee alone (K6, review of #927). Its fee is that amount less the expenses of its entries (an invoice's
 * entries sit on its proforma): never below nought, and a reduction the lawyer wrote stays. Null for any other document.
 */
async function legacyFee(tx: Prisma.TransactionClient, doc: WorkFeeDocument): Promise<number | null> {
  if (doc.status !== 'issued' || doc.linesJson !== null || doc.amountCents === null) return null;
  const expenses = await tx.workEntry.aggregate({ where: { feeDocumentId: doc.proformaId ?? doc.id, kind: 'expense', deletedAt: null }, _sum: { amountCents: true } });
  return Math.max(0, doc.amountCents - (expenses._sum.amountCents ?? 0));
}

/** The fee an invoice takes from its proforma: its amount, or its fee as `legacyFee` reads it. */
async function feeCarriedFrom(tx: Prisma.TransactionClient, proforma: WorkFeeDocument): Promise<number | null> {
  return (await legacyFee(tx, proforma)) ?? proforma.amountCents ?? null;
}

/** The lines of a document issued before them: one amount, which is its fee, its total and its net. */
function legacyLines(amount: number): DocumentLines {
  return {
    grossFeeCents: amount, advancesCents: 0, feeCents: amount, generalExpensesCents: 0, taxableExpensesCents: 0, cpaCents: 0, vatBaseCents: 0,
    vatCents: 0, exemptExpensesCents: 0, stampCents: 0, totalCents: amount, withholdingCents: 0, netCents: amount,
  };
}

/**
 * The fee whose lines make this net (spec §4: an advance is asked as what the client pays). The net grows with the
 * fee, so the least fee that reaches it is found by halves; when rounding skips the exact cent, the net is a few cents over.
 * Null when no fee gives it: the stamp duty makes the net jump by 2 € past its threshold.
 */
export function feeForNet(net: number, params: Omit<Parameters<typeof linesOf>[0], 'grossFeeCents'>): number | null {
  const netOf = (fee: number) => linesOf({ ...params, grossFeeCents: fee }).netCents;
  // An upper bound first: with low percentages and a high withholding the fee may pass the net.
  let high = Math.max(1, net);
  for (let n = 0; n < 40 && netOf(high) < net; n += 1) high *= 2;
  let low = 0;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (netOf(mid) >= net) high = mid;
    else low = mid + 1;
  }
  // A few cents over is rounding (a cent of fee moves the net by up to three); only the stamp duty, which the least fee
  // reaching the net switches on, makes it jump: then no fee gives that net.
  const at = (fee: number) => linesOf({ ...params, grossFeeCents: fee });
  const jumped = low > 0 && at(low).stampCents > at(low - 1).stampCents && at(low).netCents > net;
  return jumped || at(low).netCents < net ? null : low;
}

/**
 * What an entry is worth with the rates around it: time by the rate that applies, an expense by its amount. `billed`:
 * its document is issued, and it follows no rate but its own (`../money`).
 */
function worth(entry: WorkEntry, practiceRate: number | null, memberRates: ReadonlyMap<string, number | null>, billed: boolean): number {
  if (entry.kind !== 'time') return entry.amountCents ?? 0;
  const rate = appliedRate(entry, practiceRate, entry.memberId === null ? null : (memberRates.get(entry.memberId) ?? null), billed);
  return rate === null ? 0 : timeValue(entry.minutes ?? 0, rate);
}

/** What a document deducts from each advance, by the advance's key: the proforma of an advance's pair, or the advance. */
type Deduction = { key: string; cents: number };
type Described = { document: FeeDocument; entries: WorkEntry[]; deductions: Deduction[] };

/** The fee of an advance's document: the one its lines were issued with, or its amount. */
const feeOfAdvance = (doc: WorkFeeDocument): number => (doc.linesJson === null ? (doc.amountCents ?? 0) : (JSON.parse(doc.linesJson) as DocumentLines).feeCents);
/** An advance's key: a proforma and the invoice that follows it are one advance, kept on the proforma. */
const advanceKey = (doc: Pick<WorkFeeDocument, 'id' | 'proformaId'>): string => doc.proformaId ?? doc.id;
const parseDeductions = (json: string | null): Deduction[] => (json === null ? [] : (JSON.parse(json) as Array<{ advanceId: string; cents: number }>).map((d) => ({ key: d.advanceId, cents: d.cents })));

/** Where these documents stand, each with the other half of its pair. */
type Standing = {
  /** The documents asked, the proformas they follow and the live invoices that follow them, by id. */
  all: Map<string, WorkFeeDocument>;
  /** The live invoice that follows a proforma, by the proforma's id. */
  invoiceOf: Map<string, WorkFeeDocument>;
  /** What was collected on a document and, for an invoice, on its proforma. */
  collectedOn: (row: WorkFeeDocument) => Collected;
  state: (row: WorkFeeDocument) => FeeDocumentState;
  refOf: (row: WorkFeeDocument | undefined) => FeeDocumentRef | null;
};

/**
 * Where these documents stand: read from the documents and the collections alone, never from an entry. A proforma and
 * its invoice are read together. It is all an entry or a collection needs to name its document (`feeDocumentRefs`),
 * so a page of entries costs nothing of the entries their documents cover.
 */
async function standingOf(tx: WorkTx, rows: readonly WorkFeeDocument[]): Promise<Standing> {
  // The other half of each pair: the proforma of an invoice, the live invoice of a proforma.
  const all = new Map(rows.map((row) => [row.id, row]));
  const proformaIds = [...new Set(rows.flatMap((row) => (row.proformaId === null || all.has(row.proformaId) ? [] : [row.proformaId])))];
  for (const part of chunks(proformaIds)) for (const row of await tx.workFeeDocument.findMany({ where: { id: { in: part } } })) all.set(row.id, row);
  const invoiceOf = new Map<string, WorkFeeDocument>();
  for (const part of chunks([...all.keys()])) {
    for (const row of await tx.workFeeDocument.findMany({ where: { proformaId: { in: part }, deletedAt: null } })) {
      // A cancelled invoice (T199) stands for its proforma only while no other does: the one that is not cancelled wins.
      const held = invoiceOf.get(row.proformaId as string);
      if (!held || held.status === 'cancelled') invoiceOf.set(row.proformaId as string, row);
      if (!all.has(row.id)) all.set(row.id, row);
    }
  }
  const ids = [...all.keys()];
  // What was collected on each, and the day of its latest collection.
  const collected = new Map<string, Collected>();
  for (const part of chunks(ids)) {
    for (const row of await tx.workCollection.groupBy({ by: ['feeDocumentId'], where: { feeDocumentId: { in: part }, deletedAt: null }, _sum: { amountCents: true }, _max: { date: true } })) {
      collected.set(row.feeDocumentId as string, { cents: row._sum.amountCents ?? 0, on: row._max.date ?? null });
    }
  }
  /** On the document itself and, for an invoice, on its proforma. */
  const collectedOn = (row: WorkFeeDocument): Collected => {
    const own = collected.get(row.id) ?? { cents: 0, on: null };
    const before = row.proformaId === null ? { cents: 0, on: null } : (collected.get(row.proformaId) ?? { cents: 0, on: null });
    return { cents: own.cents + before.cents, on: [own.on, before.on].filter((day): day is string => day !== null).sort().pop() ?? null };
  };
  const state = (row: WorkFeeDocument): FeeDocumentState => stateOf(row, collectedOn(row).cents, invoiceOf.get(row.id)?.status === 'issued');
  const refOf = (row: WorkFeeDocument | undefined): FeeDocumentRef | null => (row ? { id: row.id, number: row.number, kind: row.kind as FeeDocumentKind, state: state(row) } : null);
  return { all, invoiceOf, collectedOn, state, refOf };
}

/**
 * These documents as they are answered, with the entries each covers. An invoice that follows a proforma covers the
 * proforma's entries and counts what was collected on it.
 */
async function describe(tx: WorkTx, rows: readonly WorkFeeDocument[]): Promise<Map<string, Described>> {
  const out = new Map<string, Described>();
  if (rows.length === 0) return out;
  // The advances of these documents' practices, live, read with the rest so that a deduction names its advance with
  // where it stands (spec 2026-12-13 §4).
  const advanceDocs: WorkFeeDocument[] = [];
  for (const part of chunks([...new Set(rows.map((row) => row.practiceId))])) {
    advanceDocs.push(...(await tx.workFeeDocument.findMany({ where: { practiceId: { in: part }, advance: true, deletedAt: null }, orderBy: [{ seq: 'asc' }, { id: 'asc' }] })));
  }
  const known = new Set(rows.map((row) => row.id));
  const { all, invoiceOf, collectedOn, state, refOf } = await standingOf(tx, [...rows, ...advanceDocs.filter((doc) => !known.has(doc.id))]);
  // Each advance once, by its key: the doc that counts (its issued invoice, else the issued proforma or advance), its fee,
  // and how much of it the issued documents deducted so far (kept on the key's document).
  type Advance = { key: string; counts: WorkFeeDocument; fee: number; settled: number };
  const byKey = new Map<string, Advance>();
  for (const doc of advanceDocs) {
    if (doc.status !== 'issued') continue;
    const key = advanceKey(doc);
    const keyDoc = all.get(key) ?? doc;
    const current = byKey.get(key);
    // The invoice of a pair counts over its proforma: what the client was billed.
    if (!current || doc.proformaId !== null) byKey.set(key, { key, counts: doc, fee: feeOfAdvance(doc), settled: keyDoc.settledCents });
  }
  const advancesOf = (practiceId: string): Advance[] => [...byKey.values()].filter((advance) => advance.counts.practiceId === practiceId);
  const refOfKey = (key: string): FeeDocumentRef | null => refOf(byKey.get(key)?.counts ?? all.get(key));

  // The entries each covers: its own, or its proforma's.
  const sourceOf = (row: WorkFeeDocument): string => row.proformaId ?? row.id;
  const entries = new Map<string, WorkEntry[]>();
  for (const part of chunks([...new Set(rows.map(sourceOf))])) {
    for (const entry of await entriesOf(tx, part)) {
      const list = entries.get(entry.feeDocumentId as string) ?? [];
      list.push(entry);
      entries.set(entry.feeDocumentId as string, list);
    }
  }
  const practices = new Map<string, { code: string; hourlyRateCents: number | null }>();
  for (const part of chunks([...new Set(rows.map((row) => row.practiceId))])) {
    for (const practice of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true, hourlyRateCents: true } })) practices.set(practice.id, practice);
  }
  const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
  // A draft's lines follow the firm's settings (spec 2026-12-13 §3.1).
  const firm = await organisationOf(tx);
  const people = await loadPeople(tx);
  const proceedings = new Map<string, string>();
  for (const part of chunks([...new Set(rows.flatMap((row) => (row.proceedingId === null ? [] : [row.proceedingId])))])) {
    for (const proceeding of await tx.workProceeding.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) proceedings.set(proceeding.id, proceeding.code);
  }
  const recipients = new Map<string, { id: string; name: string; deletedAt: Date | null }>();
  for (const part of chunks([...new Set(rows.flatMap((row) => (row.recipientSubjectId === null ? [] : [row.recipientSubjectId])))])) {
    for (const subject of await tx.workSubject.findMany({ where: { id: { in: part } }, select: { id: true, name: true, deletedAt: true } })) recipients.set(subject.id, subject);
  }

  for (const row of rows) {
    const practice = practices.get(row.practiceId);
    const covered = entries.get(sourceOf(row)) ?? [];
    // The entries are billed once the document they are on is issued: its own, or the proforma it follows.
    const billed = (all.get(sourceOf(row)) ?? row).status === 'issued';
    const value = (entry: WorkEntry) => worth(entry, practice?.hourlyRateCents ?? null, rates, billed);
    const entriesCents = covered.reduce((sum, entry) => sum + value(entry), 0);
    // The fee is the work's (time and fixed fees); an expense is a line of its own, taxable or advanced (spec §2.2).
    const workCents = covered.filter((entry) => entry.kind !== 'expense').reduce((sum, entry) => sum + value(entry), 0);
    const taxableCents = covered.filter((entry) => entry.kind === 'expense' && entry.expenseKind === 'taxable').reduce((sum, entry) => sum + value(entry), 0);
    const exemptCents = covered.filter((entry) => entry.kind === 'expense' && entry.expenseKind !== 'taxable').reduce((sum, entry) => sum + value(entry), 0);
    // A cancelled document keeps what it was issued with: its lines and totals are read as an issued one's.
    const issued = row.status === 'issued' || row.status === 'cancelled';
    const amount = issued ? (row.amountCents ?? 0) : (row.amountCents ?? workCents);
    const regime = (row.taxRegime ?? (issued ? null : firm.taxRegime)) as TaxRegime | null;
    const docRates = ratesOf(row, firm);
    // What it deducts (§4): issued, what it wrote; an invoice that follows a proforma, what the proforma deducted; a
    // draft, what is left of each issued advance of the practice, the oldest first, up to its fee. An advance deducts none.
    let deductions: Deduction[] = [];
    if (issued) deductions = parseDeductions(row.deductionsJson);
    else if (row.proformaId !== null) deductions = parseDeductions(all.get(row.proformaId)?.deductionsJson ?? null);
    else if (!row.advance) {
      let room = amount;
      for (const advance of advancesOf(row.practiceId)) {
        const cents = Math.min(Math.max(0, advance.fee - advance.settled), room);
        if (cents <= 0) continue;
        deductions.push({ key: advance.key, cents });
        room -= cents;
      }
    }
    const lines: DocumentLines = issued
      ? (row.linesJson === null ? legacyLines(amount) : (JSON.parse(row.linesJson) as DocumentLines))
      : linesOf({
        grossFeeCents: amount,
        advancesCents: deductions.reduce((sum, d) => sum + d.cents, 0),
        taxableCents,
        exemptCents,
        regime: regime ?? 'ordinary',
        rates: docRates,
        withholding: row.withholding,
        stamp: row.stamp,
      });
    const got = collectedOn(row);
    const where = state(row);
    const recipient = row.recipientSubjectId === null ? undefined : recipients.get(row.recipientSubjectId);
    const missing: FeeDocumentMissing[] = [];
    if (!issued) {
      if (!recipient || recipient.deletedAt !== null) missing.push('recipient');
      if (row.reason === null) missing.push('reason');
      // Nothing to ask is something missing, unless the advances it deducts cover it all (spec §4).
      if (lines.totalCents <= 0 && lines.advancesCents === 0) missing.push('amount');
      if (row.kind === 'invoice' && (row.invoiceNumber === null || row.invoicedOn === null)) missing.push('invoiceNumber');
    }
    const myAdvance = row.advance ? byKey.get(advanceKey(row)) : undefined;
    const advanceSettled = row.advance ? (all.get(advanceKey(row)) ?? row).settledCents : 0;
    out.set(row.id, {
      entries: covered,
      deductions,
      document: {
        id: row.id,
        version: row.version,
        kind: row.kind as FeeDocumentKind,
        status: row.status === 'cancelled' ? 'cancelled' : issued ? 'issued' : 'draft',
        state: where,
        number: row.number,
        practice: { code: practice?.code ?? '' },
        proceeding: row.proceedingId === null ? null : { code: proceedings.get(row.proceedingId) ?? '' },
        dueOn: row.dueOn,
        responsible: memberRef(people, row.responsibleMemberId),
        proforma: row.proformaId === null ? null : refOf(all.get(row.proformaId)),
        invoice: refOf(invoiceOf.get(row.id)),
        invoiceNumber: row.invoiceNumber,
        invoicedOn: row.invoicedOn,
        recipient: recipient ? { id: recipient.id, name: recipient.name } : null,
        reason: row.reason,
        amountCents: amount,
        amountSet: issued || row.amountCents !== null,
        entriesCents,
        regime,
        rates: docRates,
        ownRates: { generalExpensesBp: row.generalExpensesBp, cpaBp: row.cpaBp, vatBp: row.vatBp, withholdingBp: row.withholdingBp },
        withholding: row.withholding,
        stamp: row.stamp,
        lines,
        totalCents: lines.totalCents,
        netCents: lines.netCents,
        advance: row.advance,
        advanceSettledCents: advanceSettled,
        advanceLeftCents: row.advance ? Math.max(0, (myAdvance?.fee ?? lines.feeCents) - advanceSettled) : 0,
        deductions: deductions.flatMap((d) => { const ref = refOfKey(d.key); return ref ? [{ advance: ref, cents: d.cents }] : []; }),
        entriesMinutes: covered.reduce((sum, entry) => sum + (entry.kind === 'time' ? (entry.minutes ?? 0) : 0), 0),
        entriesCount: covered.length,
        issuedOn: row.issuedOn,
        collectedCents: got.cents,
        collectedOn: got.on,
        outstandingCents: where === 'draft' || where === 'invoiced' || where === 'cancelled' ? 0 : Math.max(0, lines.netCents - got.cents),
        missing,
        notes: row.notes,
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
      },
    });
  }
  return out;
}

/** The documents of these ids as other rows name them (an entry, a collection), by id; one in the trash is left out. */
export async function feeDocumentRefs(tx: WorkTx, ids: readonly string[]): Promise<Map<string, FeeDocumentRef>> {
  const rows = [];
  for (const part of chunks([...new Set(ids)])) rows.push(...(await tx.workFeeDocument.findMany({ where: { id: { in: part }, deletedAt: null } })));
  if (rows.length === 0) return new Map();
  const { refOf } = await standingOf(tx, rows);
  return new Map(rows.map((row) => [row.id, refOf(row) as FeeDocumentRef]));
}

/** A document with its entries and its collections, an invoice's read through its proforma. */
async function detail(tx: WorkTx, row: WorkFeeDocument): Promise<FeeDocumentDetail> {
  const { document, entries } = (await describe(tx, [row])).get(row.id) as Described;
  const collections = await tx.workCollection.findMany({ where: { feeDocumentId: { in: row.proformaId === null ? [row.id] : [row.id, row.proformaId] }, deletedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });
  // The entries and the collections of the card are on this document or on its proforma: both are known already.
  const refs = new Map<string, FeeDocumentRef>([[document.id, { id: document.id, number: document.number, kind: document.kind, state: document.state }]]);
  if (document.proforma) refs.set(document.proforma.id, document.proforma);
  return { ...document, entries: await serializeEntries(tx, entries, refs), collections: collections.map((collection) => serializeCollection(collection, document.practice.code, refs)) };
}

/** The live document of an id, in a live practice of the register (404 otherwise). */
export async function liveFeeDocument(tx: WorkTx, registerId: string, id: string): Promise<WorkFeeDocument> {
  const row = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Documento non trovato.');
  return row;
}

const practiceCodeOf = async (tx: WorkTx, practiceId: string): Promise<string> => (await tx.workPractice.findUniqueOrThrow({ where: { id: practiceId }, select: { code: true } })).code;

// --- The list and the card ---------------------------------------------------------------------------------------

/**
 * A page of documents: the drafts first, then the newest issued. `scope=mine` is the practices the session's member
 * is responsible or collaborator of. `state` is read, not stored: it filters the page's own rows, so a page may hold
 * fewer than 50 while more follow.
 */
export function listFeeDocuments(userId: string, query: z.infer<typeof feeDocumentQuerySchema>): Promise<FeeDocumentsPage> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const mine = query.scope === 'mine';
    const practice: Prisma.WorkPracticeWhereInput = {
      deletedAt: null,
      ...(query.practice ? { code: query.practice } : {}),
      ...(mine ? (selfMemberId === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: selfMemberId }, { collaboratorMemberId: selfMemberId }] }) : {}),
    };
    const where: Prisma.WorkFeeDocumentWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null, practice };
    if (query.kind) where.kind = query.kind;
    // A cancelled document (T199) is listed only when asked for: the list is what is open and what was issued.
    if (query.state === 'draft') where.status = 'draft';
    else if (query.state === 'cancelled') where.status = 'cancelled';
    else if (query.state) where.status = 'issued';
    else if (query.trashed !== 'true') where.status = { in: ['draft', 'issued'] };
    if (query.cursor) {
      // The cursor is a row of this register: another account's id is no page of this list.
      const last = await tx.workFeeDocument.findFirst({ where: { id: query.cursor, registerId }, select: { id: true, status: true, createdAt: true } });
      if (!last) throw new AppError(400, "Pagina non trovata: ricaricare l'elenco.");
      // «draft» sorts before «issued»; then the newest first.
      where.AND = [{ OR: [{ status: { gt: last.status } }, { status: last.status, createdAt: { lt: last.createdAt } }, { status: last.status, createdAt: last.createdAt, id: { lt: last.id } }] }];
    }
    const rows = await tx.workFeeDocument.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const described = await describe(tx, page);
    const documents = page.map((row) => (described.get(row.id) as Described).document).filter((document) => query.state === undefined || document.state === query.state);
    return { documents, nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

export function getFeeDocument(userId: string, id: string): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => detail(tx, await liveFeeDocument(tx, registerId, id)));
}

// --- Writes ------------------------------------------------------------------------------------------------------

/** The proceeding a write names by its code: a live one of the practice; `null` is none; `undefined`, not named. */
async function proceedingIdOf(tx: WorkTx, practiceId: string, code: string | null | undefined): Promise<string | null | undefined> {
  if (code === undefined || code === null) return code;
  const row = await tx.workProceeding.findFirst({ where: { code, practiceId, deletedAt: null }, select: { id: true } });
  if (!row) throw new AppError(400, 'Il procedimento indicato non è di questa pratica.');
  return row.id;
}

/** A recipient a write gives a document: a live subject of the address book. */
async function assertRecipient(tx: WorkTx, id: string | null | undefined, current: string | null): Promise<void> {
  if (id === undefined || id === null || id === current) return;
  if (!(await tx.workSubject.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))) throw new AppError(400, 'Il soggetto indicato non esiste.');
}

/** The entries of a practice that are to bill: to be charged, live, on no live document. */
function toBillWhere(practiceId: string): Prisma.WorkEntryWhereInput {
  return { practiceId, deletedAt: null, billable: true, OR: [{ feeDocumentId: null }, { feeDocument: { deletedAt: { not: null } } }] };
}

/** The numbers of these documents, the ones in the trash included: what the log calls a document. */
async function numbersOf(tx: WorkTx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunks([...new Set(ids.filter((id): id is string => id !== null))])) {
    for (const row of await tx.workFeeDocument.findMany({ where: { id: { in: part } }, select: { id: true, number: true } })) out.set(row.id, row.number);
  }
  return out;
}

/**
 * Every entry of the practice that is to bill joins the draft: how many did. Each is logged as the entries' own routes
 * log it, the document it was on (one in the trash) by its number.
 */
async function takeAll(tx: WorkTx, registerId: string, document: WorkFeeDocument, practiceCode: string): Promise<number> {
  const coming = await tx.workEntry.findMany({ where: toBillWhere(document.practiceId), select: { feeDocumentId: true } });
  if (coming.length === 0) return 0;
  await tx.workEntry.updateMany({ where: toBillWhere(document.practiceId), data: { feeDocumentId: document.id, version: { increment: 1 } } });
  const numbers = await numbersOf(tx, coming.map((entry) => entry.feeDocumentId));
  await logChangesOf(tx, registerId, 'entry', practiceCode, coming.map((entry) => [{ feeDocument: entry.feeDocumentId === null ? null : (numbers.get(entry.feeDocumentId) ?? null) }, { feeDocument: document.number }] as const));
  return coming.length;
}

/**
 * Puts these entries on a draft, and no other: each is live, of the document's practice, to be charged, and on no other
 * live document. The ones the draft had and the set leaves out are to bill again. Whether the set changed.
 */
async function setEntries(tx: WorkTx, registerId: string, document: WorkFeeDocument, practiceCode: string, entryIds: readonly string[]): Promise<boolean> {
  const wanted = [...new Set(entryIds)];
  const found = [];
  for (const part of chunks(wanted)) found.push(...(await tx.workEntry.findMany({ where: { id: { in: part }, practiceId: document.practiceId, deletedAt: null, billable: true }, select: { id: true, feeDocumentId: true } })));
  if (found.length !== wanted.length) throw new AppError(400, 'Una voce indicata non è di questa pratica, o non è da addebitare.');
  const elsewhere = found.flatMap((entry) => (entry.feeDocumentId !== null && entry.feeDocumentId !== document.id ? [entry.feeDocumentId] : []));
  for (const part of chunks([...new Set(elsewhere)])) {
    if ((await tx.workFeeDocument.findMany({ where: { id: { in: part }, deletedAt: null }, select: { id: true } })).length > 0) throw new AppError(400, 'Una voce indicata è già in un altro documento.');
  }
  const keep = new Set(wanted);
  const had = (await tx.workEntry.findMany({ where: { feeDocumentId: document.id }, select: { id: true } })).map((entry) => entry.id);
  const leaving = had.filter((id) => !keep.has(id));
  for (const part of chunks(leaving)) await tx.workEntry.updateMany({ where: { id: { in: part } }, data: { feeDocumentId: null, version: { increment: 1 } } });
  const hadSet = new Set(had);
  const joining = found.filter((entry) => !hadSet.has(entry.id));
  for (const part of chunks(joining.map((entry) => entry.id))) await tx.workEntry.updateMany({ where: { id: { in: part } }, data: { feeDocumentId: document.id, version: { increment: 1 } } });
  // Each entry that moved is logged as the entries' own routes log it; one that joins may come from a document in the trash.
  const numbers = await numbersOf(tx, joining.map((entry) => entry.feeDocumentId));
  await logChangesOf(tx, registerId, 'entry', practiceCode, [
    ...leaving.map(() => [{ feeDocument: document.number }, { feeDocument: null }] as const),
    ...joining.map((entry) => [{ feeDocument: entry.feeDocumentId === null ? null : (numbers.get(entry.feeDocumentId) ?? null) }, { feeDocument: document.number }] as const),
  ]);
  return leaving.length + joining.length > 0;
}

/** A proforma an invoice is made from: live, of the practice, issued, and with no other live invoice following it. */
async function proformaFor(tx: WorkTx, practiceId: string, id: string, exceptInvoiceId?: string): Promise<WorkFeeDocument> {
  const proforma = await tx.workFeeDocument.findFirst({ where: { id, practiceId, kind: 'proforma', deletedAt: null } });
  if (!proforma) throw new AppError(400, 'Il proforma indicato non è di questa pratica.');
  if (proforma.status !== 'issued') throw new AppError(409, 'Il proforma è ancora una bozza: emetterlo prima di registrarne la parcella.', 'fee_document_draft');
  // A cancelled invoice no longer stands for the proforma: another may follow it.
  const other = await tx.workFeeDocument.findFirst({ where: { proformaId: proforma.id, deletedAt: null, status: { not: 'cancelled' }, ...(exceptInvoiceId ? { id: { not: exceptInvoiceId } } : {}) }, select: { id: true } });
  if (other) throw new AppError(409, 'Questo proforma ha già la sua parcella.', 'proforma_invoiced');
  return proforma;
}

export function createFeeDocument(userId: string, input: z.infer<typeof createFeeDocumentSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, input.practice);
    if (input.take && input.entryIds !== undefined) throw new AppError(400, 'Le voci si indicano una per una, oppure si prendono tutte quelle da fatturare.');
    let proforma: WorkFeeDocument | null = null;
    if (input.proformaId !== undefined) {
      if (input.kind !== 'invoice') throw new AppError(400, 'Solo una parcella segue un proforma.');
      if (input.take || input.entryIds !== undefined) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
      proforma = await proformaFor(tx, practice.id, input.proformaId);
    }
    if (input.advance && (input.take || input.entryIds !== undefined || input.proformaId !== undefined)) {
      throw new AppError(400, "Il documento di un acconto non ha voci: vale l'importo dell'acconto.");
    }
    if (input.advanceNetCents !== undefined && !input.advance) throw new AppError(400, "L'importo dell'acconto si indica solo sul documento di un acconto.");
    if (input.advanceNetCents !== undefined && input.amountCents !== undefined) throw new AppError(400, "Si indica l'importo dell'acconto oppure il compenso, non tutti e due.");
    // An invoice from a proforma takes its lines' settings too; an advance's document is an advance's.
    const lineSettings = {
      withholding: input.withholding ?? proforma?.withholding ?? false,
      stamp: input.stamp ?? proforma?.stamp ?? true,
      generalExpensesBp: input.generalExpensesBp !== undefined ? input.generalExpensesBp : (proforma?.generalExpensesBp ?? null),
      cpaBp: input.cpaBp !== undefined ? input.cpaBp : (proforma?.cpaBp ?? null),
      vatBp: input.vatBp !== undefined ? input.vatBp : (proforma?.vatBp ?? null),
      withholdingBp: input.withholdingBp !== undefined ? input.withholdingBp : (proforma?.withholdingBp ?? null),
      // An invoice that follows a proforma is what the proforma is: an advance's, or not.
      advance: proforma ? proforma.advance : (input.advance ?? false),
      // An invoice that follows an issued proforma bills what it asked, with its regime.
      taxRegime: proforma?.taxRegime ?? null,
    };
    // An advance asked as what the client pays: the fee whose lines make that net, with the firm's regime (spec §4).
    let advanceFee: number | undefined;
    if (input.advanceNetCents !== undefined) {
      const firm = await organisationOf(tx);
      const fee = feeForNet(input.advanceNetCents, {
        advancesCents: 0, taxableCents: 0, exemptCents: 0, regime: firm.taxRegime as TaxRegime, rates: ratesOf(lineSettings, firm), withholding: lineSettings.withholding, stamp: lineSettings.stamp,
      });
      if (fee === null) throw new AppError(400, "Con il bollo nessun compenso dà esattamente questo importo: indicare il compenso dell'acconto, o togliere il bollo.");
      advanceFee = fee;
    }
    // An invoice from a proforma starts as its copy: each field is the lawyer's to change.
    const data = {
      kind: input.kind,
      proformaId: proforma?.id ?? null,
      recipientSubjectId: input.recipientSubjectId !== undefined ? input.recipientSubjectId : (proforma?.recipientSubjectId ?? null),
      reason: input.reason !== undefined ? input.reason : (proforma?.reason ?? null),
      amountCents: advanceFee ?? (input.amountCents !== undefined ? input.amountCents : (proforma ? await feeCarriedFrom(tx, proforma) : null)),
      invoiceNumber: input.invoiceNumber ?? null,
      invoicedOn: input.invoicedOn ?? null,
      notes: input.notes ?? null,
      proceedingId: input.proceeding !== undefined ? ((await proceedingIdOf(tx, practice.id, input.proceeding)) as string | null) : (proforma?.proceedingId ?? null),
      dueOn: input.dueOn ?? null,
      responsibleMemberId: input.responsibleMemberId !== undefined ? input.responsibleMemberId : (proforma?.responsibleMemberId ?? null),
      ...lineSettings,
    };
    await assertRecipient(tx, data.recipientSubjectId, proforma?.recipientSubjectId ?? null);
    await assertAssignable(tx, data.responsibleMemberId, proforma?.responsibleMemberId ?? null);
    // The number: the practice's code and its counter, which counts every document ever made for it, the trash included.
    const last = await tx.workFeeDocument.aggregate({ where: { practiceId: practice.id }, _max: { seq: true } });
    const seq = (last._max.seq ?? 0) + 1;
    const number = `${practice.code}/${String(seq).padStart(2, '0')}`;
    const row = await tx.workFeeDocument.create({ data: { ...data, registerId, practiceId: practice.id, seq, number } });
    await logChanges(tx, registerId, 'feeDocument', practice.code, null, { ...data, number, proforma: proforma?.number ?? null, proformaId: undefined });
    if (input.take) await takeAll(tx, registerId, row, practice.code);
    else if (input.entryIds !== undefined) await setEntries(tx, registerId, row, practice.code, input.entryIds);
    return detail(tx, row);
  });
}

const ISSUED = 'Il documento è emesso: riaprirlo prima di cambiarlo.';
const CANCELLED = 'Il documento è annullato: riaprirlo prima di cambiarlo.';
const INCOMPLETE = 'Al documento manca qualcosa per essere emesso.';

/** What an issued document still takes: its notes and, for an invoice, the number and the date its program gave it. */
const AFTER_ISSUE = ['notes', 'invoiceNumber', 'invoicedOn', 'proceedingId', 'dueOn', 'responsibleMemberId'] as const;

export function updateFeeDocument(userId: string, id: string, input: z.infer<typeof updateFeeDocumentSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    const { version: _version, entryIds, proceeding, ...rest } = input;
    const patch = { ...rest, ...(proceeding !== undefined ? { proceedingId: await proceedingIdOf(tx, row.practiceId, proceeding) } : {}) };
    const diff = changedFields(row, patch);
    if (row.status === 'cancelled') throw new AppError(409, CANCELLED, 'fee_document_cancelled');
    const issued = row.status === 'issued';
    if (issued && (entryIds !== undefined || Object.keys(diff).some((field) => !(AFTER_ISSUE as readonly string[]).includes(field)))) throw new AppError(409, ISSUED, 'fee_document_issued');
    if (issued && row.kind === 'invoice' && (('invoiceNumber' in diff && diff.invoiceNumber === null) || ('invoicedOn' in diff && diff.invoicedOn === null))) {
      throw new AppError(409, 'Una parcella emessa ha il suo numero e la sua data.', 'fee_document_incomplete');
    }
    if (entryIds !== undefined && row.proformaId !== null) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
    if (entryIds !== undefined && row.advance) throw new AppError(400, "Il documento di un acconto non ha voci: vale l'importo dell'acconto.");
    await assertRecipient(tx, patch.recipientSubjectId, row.recipientSubjectId);
    await assertAssignable(tx, patch.responsibleMemberId, row.responsibleMemberId);
    const code = await practiceCodeOf(tx, row.practiceId);
    const moved = entryIds !== undefined && (await setEntries(tx, registerId, row, code, entryIds));
    if (Object.keys(diff).length > 0 || moved) {
      // The set of its entries is another version of it too: a page that read the old one is told.
      assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'feeDocument', code, row, diff);
    }
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/** «Prepara il proforma dai tempi», on a draft that is there: every entry of its practice that is to bill joins it. */
export function takeEntries(userId: string, id: string, input: z.infer<typeof feeDocumentVersionSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'issued') throw new AppError(409, ISSUED, 'fee_document_issued');
    if (row.status === 'cancelled') throw new AppError(409, CANCELLED, 'fee_document_cancelled');
    if (row.proformaId !== null) throw new AppError(400, 'Una parcella che segue un proforma copre le voci del proforma.');
    if (row.advance) throw new AppError(400, "Il documento di un acconto non ha voci: vale l'importo dell'acconto.");
    const count = await takeAll(tx, registerId, row, await practiceCodeOf(tx, row.practiceId));
    if (count > 0) assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { version: { increment: 1 } } })).count);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * Issues a draft: the amount is written on it, and on each of its time entries the rate that applied, so that neither
 * moves again. An entry with no rate stays without one: on an issued document it is worth nothing, whatever rate comes
 * later (`../money`, `appliedRate`), and reopened it follows the rates again; a zero is written only by the lawyer.
 * With something missing nothing is written, and the answer says what.
 */
export function issueFeeDocument(userId: string, id: string, input: z.infer<typeof issueFeeDocumentSchema>): Promise<FeeDocumentDetail | { missing: FeeDocumentMissing[] }> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'issued') throw new AppError(409, ISSUED, 'fee_document_issued');
    // A cancelled document is reopened first: issued again, it would deduct its advances a second time.
    if (row.status === 'cancelled') throw new AppError(409, CANCELLED, 'fee_document_cancelled');
    if (row.proformaId !== null) await proformaFor(tx, row.practiceId, row.proformaId, row.id);
    const { document, entries, deductions } = (await describe(tx, [row])).get(row.id) as Described;
    if (document.missing.length > 0) return { missing: document.missing };
    // An advance's invoice bills no less fee than its proforma already gave the documents that deducted it.
    if (row.advance && row.proformaId !== null) {
      const key = await tx.workFeeDocument.findUnique({ where: { id: row.proformaId }, select: { settledCents: true } });
      if (key && document.lines.feeCents < key.settledCents) {
        throw new AppError(409, "Il compenso della parcella d'acconto è minore di quanto del suo proforma è già stato dedotto: riaprire prima i documenti che lo deducono.", 'advance_settled');
      }
    }
    if ((input.totalCents !== undefined && input.totalCents !== document.totalCents) || (input.netCents !== undefined && input.netCents !== document.netCents)) {
      throw new AppError(409, 'Le cifre del documento sono cambiate da quando la pagina le ha lette: rileggerle prima di emetterlo.', 'fee_document_changed');
    }
    if (row.proformaId === null) {
      // The rate that applied to each time entry that had none of its own, written once, member by member.
      const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { hourlyRateCents: true } });
      const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
      const members = new Set(entries.filter((entry) => entry.kind === 'time' && entry.rateCents === null).map((entry) => entry.memberId));
      const written: Array<readonly [Record<string, unknown>, Record<string, unknown>]> = [];
      for (const memberId of members) {
        const rate = appliedRate({ rateCents: null }, practice.hourlyRateCents, memberId === null ? null : (rates.get(memberId) ?? null));
        if (rate === null) continue;
        const { count } = await tx.workEntry.updateMany({ where: { feeDocumentId: row.id, deletedAt: null, kind: 'time', rateCents: null, memberId }, data: { rateCents: rate, version: { increment: 1 } } });
        for (let n = 0; n < count; n += 1) written.push([{ rateCents: null }, { rateCents: rate }]);
      }
      await logChangesOf(tx, registerId, 'entry', document.practice.code, written);
    }
    // The lines are written as the lawyer saw them, with the regime and the percentages they followed (spec §3.5), and
    // never recomputed; the advances it deducted are settled by it (§4).
    const data = {
      status: 'issued',
      issuedOn: input.issuedOn,
      amountCents: document.amountCents,
      taxRegime: document.regime ?? 'ordinary',
      ...document.rates,
      linesJson: JSON.stringify(document.lines),
      totalCents: document.totalCents,
      netCents: document.netCents,
      deductionsJson: deductions.length === 0 ? null : JSON.stringify(deductions.map((d) => ({ advanceId: d.key, cents: d.cents }))),
    };
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    const { linesJson: _lines, deductionsJson: _deductions, ...logged } = data;
    await logChanges(tx, registerId, 'feeDocument', document.practice.code, row, logged);
    // What it deducted is taken from each advance, exactly; an invoice that follows a proforma took nothing more than
    // its proforma did, which deducted it already.
    if (row.proformaId === null) {
      for (const d of deductions) await tx.workFeeDocument.updateMany({ where: { id: d.key }, data: { settledCents: { increment: d.cents }, version: { increment: 1 } } });
    }
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

export const FEE_DOCUMENT_INCOMPLETE = { detail: INCOMPLETE, error: 'fee_document_incomplete' } as const;

/**
 * An issued document is a draft again, with the amount and the rates it was issued with, for the lawyer to correct. So is
 * a cancelled one: its cancellation already gave back what it deducted and its entries, so nothing is checked or undone.
 */
export function reopenFeeDocument(userId: string, id: string, input: z.infer<typeof feeDocumentVersionSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'cancelled') {
      const fee = await legacyFee(tx, row);
      const data = { status: 'draft', issuedOn: null, linesJson: null, totalCents: null, netCents: null, deductionsJson: null, ...(fee !== null ? { amountCents: fee } : {}) };
      assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, data);
      return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
    }
    if (row.status !== 'issued') return detail(tx, row);
    // The pair first: a proforma is not reopened from under its invoice, whatever was collected on it.
    if (await tx.workFeeDocument.findFirst({ where: { proformaId: row.id, deletedAt: null, status: { not: 'cancelled' } }, select: { id: true } })) {
      throw new AppError(409, 'Questo proforma ha la sua parcella: eliminare prima la parcella.', 'proforma_invoiced');
    }
    // The final document that deducted an advance goes first, as an invoice goes before its proforma.
    const keyDoc = row.advance ? await tx.workFeeDocument.findUnique({ where: { id: advanceKey(row) }, select: { settledCents: true } }) : null;
    if (keyDoc && keyDoc.settledCents > 0) {
      throw new AppError(409, "L'acconto è già dedotto da un documento emesso: riaprire prima quel documento.", 'advance_settled');
    }
    if ((await tx.workCollection.count({ where: { feeDocumentId: row.id, deletedAt: null } })) > 0) {
      throw new AppError(409, 'Sul documento è registrato un incasso: toglierlo prima di riaprire il documento.', 'fee_document_collected');
    }
    // A draft again: its lines follow its entries and its percentages, which keep what it was issued with. One issued
    // before the lines keeps its fee without its expenses (`legacyFee`), which are lines of their own now.
    const fee = await legacyFee(tx, row);
    const data = {
      status: 'draft', issuedOn: null, linesJson: null, totalCents: null, netCents: null, deductionsJson: null,
      ...(fee !== null ? { amountCents: fee } : {}),
    };
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    // What it deducted goes back to each advance, exactly (an invoice that follows a proforma deducted nothing itself).
    if (row.proformaId === null) {
      for (const d of parseDeductions(row.deductionsJson)) await tx.workFeeDocument.updateMany({ where: { id: d.key }, data: { settledCents: { decrement: d.cents }, version: { increment: 1 } } });
    }
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, data);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * An issued document is cancelled («Annullata», the firm's workbook, spec 2026-12-17 §5): it stays, with its number, lines
 * and totals, and counts nowhere. As for a reopen, a proforma with its invoice, an advance already deducted or a document
 * with a collection is refused; what it deducted goes back to each advance; its entries leave it and are to bill again.
 */
export function cancelFeeDocument(userId: string, id: string, input: z.infer<typeof feeDocumentVersionSchema>): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, input.version);
    if (row.status === 'cancelled') return detail(tx, row);
    if (row.status !== 'issued') throw new AppError(409, 'Si annulla un documento emesso: una bozza si elimina.', 'fee_document_draft');
    if (await tx.workFeeDocument.findFirst({ where: { proformaId: row.id, deletedAt: null, status: { not: 'cancelled' } }, select: { id: true } })) {
      throw new AppError(409, 'Questo proforma ha la sua parcella: eliminare prima la parcella.', 'proforma_invoiced');
    }
    const keyDoc = row.advance ? await tx.workFeeDocument.findUnique({ where: { id: advanceKey(row) }, select: { settledCents: true } }) : null;
    if (keyDoc && keyDoc.settledCents > 0) {
      throw new AppError(409, "L'acconto è già dedotto da un documento emesso: riaprire prima quel documento.", 'advance_settled');
    }
    if ((await tx.workCollection.count({ where: { feeDocumentId: row.id, deletedAt: null } })) > 0) {
      throw new AppError(409, 'Sul documento è registrato un incasso: toglierlo prima di annullare il documento.', 'fee_document_collected');
    }
    const code = await practiceCodeOf(tx, row.practiceId);
    const leaving = await tx.workEntry.findMany({ where: { feeDocumentId: row.id }, select: { id: true } });
    for (const part of chunks(leaving.map((entry) => entry.id))) await tx.workEntry.updateMany({ where: { id: { in: part } }, data: { feeDocumentId: null, version: { increment: 1 } } });
    await logChangesOf(tx, registerId, 'entry', code, leaving.map(() => [{ feeDocument: row.number }, { feeDocument: null }] as const));
    const data = { status: 'cancelled' };
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    if (row.proformaId === null) {
      for (const d of parseDeductions(row.deductionsJson)) await tx.workFeeDocument.updateMany({ where: { id: d.key }, data: { settledCents: { decrement: d.cents }, version: { increment: 1 } } });
    }
    await logChanges(tx, registerId, 'feeDocument', code, row, data);
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/** A draft goes to the trash. Its entries are to bill again while it is there (a document in the trash holds nothing). */
export function trashFeeDocument(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveFeeDocument(tx, registerId, id);
    assertVersion(row.version, version);
    if (row.status === 'issued') throw new AppError(409, 'Il documento è emesso: riaprirlo prima di eliminarlo.', 'fee_document_issued');
    const deletedAt = new Date();
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/** A draft comes back with the entries no other document took meanwhile; an invoice only if its proforma has no other. */
export function restoreFeeDocument(userId: string, id: string, version: number): Promise<FeeDocumentDetail> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workFeeDocument.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, 'Documento non trovato.');
    assertVersion(row.version, version);
    if (row.proformaId !== null) await proformaFor(tx, row.practiceId, row.proformaId, row.id);
    assertUpdated((await tx.workFeeDocument.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'feeDocument', await practiceCodeOf(tx, row.practiceId), row, { deletedAt: null });
    return detail(tx, await tx.workFeeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  });
}
