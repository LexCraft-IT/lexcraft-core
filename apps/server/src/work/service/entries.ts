import { z } from 'zod';
import type { Prisma, WorkEntry } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { addDays } from '../../lingo/studyDay';
import { chunks } from '../chunks';
import type { Entry, EntryBilling, EntryKind, EntriesPage, ExpenseKind, FeeDocumentRef, Hours } from '../contract';
import { appliedRate, timeValue } from '../money';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { feeDocumentRefs } from './feeDocuments';
import { assertAssignable, loadPeople, memberRef, selfOf, type People } from './people';
import { livePractice } from './read';

/**
 * Time and expense entries (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §2, §8): «voci». A piece of
 * work or a cost on a practice, with who, when, how long or how much, and whether it is to be charged. Local only, as
 * all of Work: what a firm did for a client, and for how much, is client data.
 *
 * - **What a time entry is worth** is `minutes × applied rate ÷ 60`, rounded half up to the cent, once, on the entry:
 *   a total is a sum of entries already rounded. The applied rate is the first that is written of the entry's own, the
 *   practice's and the member's (G-690): what the lawyer said of that piece of work, then what was agreed for the
 *   matter, then the firm's own. With none the entry has no value, and counts its minutes only.
 * - **Where it stands** (`billing`) is read from its document, never stored. An entry on an issued document is neither
 *   changed nor trashed (409 `entry_billed`): the document is reopened first.
 * - An entry of a practice in the trash is neither listed nor counted, and is there again when the practice comes back.
 * - A description is free text and may name anybody: no message here repeats one, and the change log, which keeps it
 *   as it keeps every field, is never mirrored.
 * - No query takes a list of ids that grows with the register: the list is paged, 100 at a time.
 */

const iso = (date: Date): string => date.toISOString();

const minutes = z
  .number()
  .int({ message: 'I minuti sono un numero intero.' })
  .min(1, { message: 'Una durata è di almeno un minuto.' })
  .max(1440, { message: 'Una voce non supera le 24 ore: registrare più voci.' });
const description = z.string().trim().min(1, { message: 'La descrizione è obbligatoria.' }).pipe(v.text(500));

const fields = {
  proceeding: v.proceedingCode.nullable(),
  event: v.eventCode.nullable(),
  date: v.day,
  minutes,
  amountCents: v.money.min(1, { message: "L'importo deve essere maggiore di zero." }),
  rateCents: v.hourlyRate.nullable(),
  expenseKind: v.closed(v.EXPENSE_KINDS, 'Tipo di spesa non previsto.'),
  memberId: v.uuid.nullable(),
  description,
  billable: z.boolean(),
};
export const createEntrySchema = z
  .object({ kind: v.closed(v.ENTRY_KINDS, 'Tipo di voce non previsto.'), practice: v.practiceCode, ...fields })
  .partial({ proceeding: true, event: true, minutes: true, amountCents: true, rateCents: true, expenseKind: true, memberId: true, billable: true })
  .strict();
export const updateEntrySchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const entryQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  member: v.uuid.optional(),
  kind: v.closed(v.ENTRY_KINDS, 'Tipo di voce non previsto.').optional(),
  billing: v.closed(v.ENTRY_BILLINGS, 'Stato non previsto.').optional(),
  from: v.day.optional(),
  to: v.day.optional(),
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  cursor: v.uuid.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});
export const hoursQuerySchema = z
  .object({ from: v.day, to: v.day, scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm') })
  // (A refinement runs on days that are not days too: it says nothing of them, their own rule already did.)
  .refine((query) => !v.isDay(query.from) || !v.isDay(query.to) || query.from <= query.to, { message: 'La prima data non può seguire la seconda.' })
  .refine((query) => !v.isDay(query.from) || !v.isDay(query.to) || query.to <= addDays(query.from, 61), { message: 'Un intervallo è al più di 62 giorni.' });

/** The entries' page. */
const PAGE = 100;

/** What the rows around an entry say of it. */
type Around = {
  practices: ReadonlyMap<string, { code: string; hourlyRateCents: number | null }>;
  proceedings: ReadonlyMap<string, string>;
  events: ReadonlyMap<string, string>;
  rates: ReadonlyMap<string, number | null>;
  /** The live documents these entries are on, as an entry names them; one in the trash is not among them. */
  documents: ReadonlyMap<string, FeeDocumentRef>;
  people: People;
};

/** Where an entry stands: not to be charged, to bill, on a draft, on an issued document. One in the trash holds nothing. */
function billingOf(row: WorkEntry, document: FeeDocumentRef | undefined): EntryBilling {
  if (!row.billable) return 'not_billable';
  if (!document) return 'to_bill';
  return document.state === 'draft' ? 'drafted' : 'billed';
}

function serializeEntry(row: WorkEntry, around: Around): Entry {
  const practice = around.practices.get(row.practiceId);
  const document = row.feeDocumentId === null ? undefined : around.documents.get(row.feeDocumentId);
  const isTime = row.kind === 'time';
  // On an issued document it follows no rate but its own: the one the issue wrote on it, or none.
  const billed = document !== undefined && document.state !== 'draft';
  const applied = isTime ? appliedRate(row, practice?.hourlyRateCents ?? null, row.memberId === null ? null : (around.rates.get(row.memberId) ?? null), billed) : null;
  return {
    id: row.id,
    version: row.version,
    // One of the three the table's CHECK allows.
    kind: row.kind as EntryKind,
    // An expense written before the kinds read as one advanced in the client's name, what a lawsuit's costs are.
    expenseKind: row.kind === 'expense' ? ((row.expenseKind ?? 'exempt') as ExpenseKind) : null,
    practice: { code: practice?.code ?? '' },
    proceeding: row.proceedingId === null ? null : { code: around.proceedings.get(row.proceedingId) ?? '' },
    event: row.eventId === null ? null : { code: around.events.get(row.eventId) ?? '' },
    date: row.date,
    minutes: row.minutes,
    amountCents: row.amountCents,
    rateCents: row.rateCents,
    appliedRateCents: applied,
    valueCents: isTime ? (applied === null ? null : timeValue(row.minutes ?? 0, applied)) : row.amountCents,
    member: memberRef(around.people, row.memberId),
    description: row.description,
    billable: row.billable,
    billing: billingOf(row, document),
    feeDocument: document ?? null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** What these entries need of the rows around them, read in pieces (a page is 100 entries; a document's set may be more). */
async function around(tx: WorkTx, rows: readonly WorkEntry[], known?: ReadonlyMap<string, FeeDocumentRef>): Promise<Around> {
  const ids = (pick: (row: WorkEntry) => string | null): string[] => [...new Set(rows.flatMap((row) => (pick(row) === null ? [] : [pick(row) as string])))];
  const practices = new Map<string, { code: string; hourlyRateCents: number | null }>();
  for (const part of chunks(ids((row) => row.practiceId))) {
    for (const practice of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true, hourlyRateCents: true } })) practices.set(practice.id, practice);
  }
  const proceedings = new Map<string, string>();
  for (const part of chunks(ids((row) => row.proceedingId))) {
    for (const proceeding of await tx.workProceeding.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) proceedings.set(proceeding.id, proceeding.code);
  }
  const events = new Map<string, string>();
  for (const part of chunks(ids((row) => row.eventId))) {
    for (const event of await tx.workEvent.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) events.set(event.id, event.code);
  }
  // Each live document as its own routes say it: a draft, issued, collected in part or in whole, invoiced. A document's
  // card already knows its own, and gives them: its entries are not read a second time to say where it stands.
  const documents = known ?? (await feeDocumentRefs(tx, ids((row) => row.feeDocumentId)));
  // A firm has tens of members, not thousands.
  const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
  return { practices, proceedings, events, rates, documents, people: await loadPeople(tx) };
}

/** An entry as it is answered. */
async function answer(tx: WorkTx, row: WorkEntry): Promise<Entry> {
  return serializeEntry(row, await around(tx, [row]));
}

/**
 * These entries as they are answered, in the order given: a document's card lists the ones it covers. `documents` are
 * the live documents the entries are on, when the caller has read them already.
 */
export async function serializeEntries(tx: WorkTx, rows: readonly WorkEntry[], documents?: ReadonlyMap<string, FeeDocumentRef>): Promise<Entry[]> {
  const context = await around(tx, rows, documents);
  return rows.map((row) => serializeEntry(row, context));
}

/** The live entries on these documents (at most a chunk of them), the oldest day first, as a document lists them. */
export function entriesOf(tx: WorkTx, documentIds: readonly string[]): Promise<WorkEntry[]> {
  return tx.workEntry.findMany({ where: { feeDocumentId: { in: [...documentIds] }, deletedAt: null }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
}

/** The live entry of an id, in a live practice of the register (404 otherwise). */
async function liveEntry(tx: WorkTx, registerId: string, id: string): Promise<WorkEntry> {
  const row = await tx.workEntry.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Voce non trovata.');
  return row;
}

const BILLED = 'La voce è in un documento emesso: riaprire il documento prima di cambiarla.';

/** The document an entry is on, as a write needs it: its number for the log, and whether it is a live draft. */
type OnDocument = { id: string; number: string; liveDraft: boolean };

/** An entry on an issued document does not move: the document is reopened first (409 `entry_billed`). Answers its document, a draft or one in the trash. */
async function assertNotBilled(tx: WorkTx, row: WorkEntry): Promise<OnDocument | null> {
  if (row.feeDocumentId === null) return null;
  const document = await tx.workFeeDocument.findUnique({ where: { id: row.feeDocumentId }, select: { id: true, number: true, status: true, deletedAt: true } });
  if (!document) return null;
  if (document.deletedAt === null && document.status === 'issued') throw new AppError(409, BILLED, 'entry_billed');
  return { id: document.id, number: document.number, liveDraft: document.deletedAt === null };
}

/**
 * A write on an entry of a live draft is a write on the draft: what the draft covers, or what it is worth, is no
 * longer what a page read, and the draft is another version of itself. So an issue that names the version read never
 * writes an amount the lawyer did not see.
 */
async function touchDraft(tx: WorkTx, document: OnDocument | null): Promise<void> {
  if (document?.liveDraft) await tx.workFeeDocument.updateMany({ where: { id: document.id }, data: { version: { increment: 1 } } });
}

/**
 * The proceeding and the event an entry names: live, and of the entry's practice. An event brings its proceeding; a
 * proceeding named beside an event is that one, or the two disagree (400).
 */
export async function placeOf(tx: WorkTx, practiceId: string, proceeding: string | null | undefined, event: string | null | undefined) {
  let proceedingId: string | null | undefined = proceeding === null ? null : undefined;
  let proceedingCode: string | null | undefined = proceeding === null ? null : undefined;
  if (proceeding) {
    const row = await tx.workProceeding.findFirst({ where: { practiceId, code: proceeding, deletedAt: null }, select: { id: true, code: true } });
    if (!row) throw new AppError(400, 'Il procedimento indicato non è di questa pratica.');
    [proceedingId, proceedingCode] = [row.id, row.code];
  }
  if (event === undefined) return { proceedingId, proceedingCode, eventId: undefined, eventCode: undefined };
  if (event === null) return { proceedingId, proceedingCode, eventId: null, eventCode: null };
  const row = await tx.workEvent.findFirst({ where: { code: event, deletedAt: null, proceeding: { practiceId, deletedAt: null } }, select: { id: true, code: true, proceeding: { select: { id: true, code: true } } } });
  if (!row) throw new AppError(400, "L'evento indicato non è di questa pratica.");
  if (proceedingId !== undefined && proceedingId !== null && proceedingId !== row.proceeding.id) throw new AppError(400, "Il procedimento indicato non è quello dell'evento.");
  return { proceedingId: row.proceeding.id, proceedingCode: row.proceeding.code, eventId: row.id, eventCode: row.code };
}

/**
 * Time has its minutes and no amount; an expense has its amount, and neither minutes nor a rate; a fixed fee (spec
 * 2026-12-13 §2.1) has its amount, and neither minutes nor a rate. Only an expense has a kind of expense.
 */
function assertShape(kind: string, shape: { minutes: number | null; amountCents: number | null; rateCents: number | null; memberId: string | null; expenseKind: string | null }): void {
  if (kind !== 'expense' && shape.expenseKind !== null) throw new AppError(400, 'Il tipo di spesa si indica solo su una spesa.');
  if (kind === 'time') {
    if (shape.minutes === null) throw new AppError(400, 'Un tempo ha la sua durata in minuti.');
    if (shape.amountCents !== null) throw new AppError(400, 'Un tempo non ha un importo: vale la sua durata per la tariffa.');
    if (shape.memberId === null) throw new AppError(400, 'Un tempo è di un membro dello studio.');
    return;
  }
  if (kind === 'fee') {
    if (shape.amountCents === null) throw new AppError(400, 'Un compenso ha il suo importo.');
    if (shape.minutes !== null || shape.rateCents !== null) throw new AppError(400, 'Un compenso non ha durata né tariffa: vale il suo importo.');
    return;
  }
  if (shape.amountCents === null) throw new AppError(400, 'Una spesa ha il suo importo.');
  if (shape.minutes !== null || shape.rateCents !== null) throw new AppError(400, 'Una spesa non ha durata né tariffa.');
}

// --- The list ----------------------------------------------------------------------------------------------------

/** What the `billing` filter asks of the database: the same reading `billingOf` gives a row. */
function billingWhere(billing: EntryBilling): Prisma.WorkEntryWhereInput {
  if (billing === 'not_billable') return { billable: false };
  if (billing === 'to_bill') return { billable: true, OR: [{ feeDocumentId: null }, { feeDocument: { deletedAt: { not: null } } }] };
  return { billable: true, feeDocument: { deletedAt: null, status: billing === 'drafted' ? 'draft' : 'issued' } };
}

/**
 * A page of entries, the newest day first. `scope=mine` is the entries whose member is the session's; `member`, one
 * member's. The cursor is the last row's id.
 */
export function listEntries(userId: string, query: z.infer<typeof entryQuerySchema>): Promise<EntriesPage> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const where: Prisma.WorkEntryWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null, practice: { deletedAt: null, ...(query.practice ? { code: query.practice } : {}) } };
    const and: Prisma.WorkEntryWhereInput[] = [];
    if (query.kind) where.kind = query.kind;
    if (query.member) and.push({ memberId: query.member });
    if (query.scope === 'mine') and.push(selfMemberId === null ? { id: { in: [] } } : { memberId: selfMemberId });
    if (query.from || query.to) where.date = { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) };
    if (query.billing) and.push(billingWhere(query.billing));
    if (query.cursor) {
      // An entry of the session's register: another account's names no page here.
      const last = await tx.workEntry.findFirst({ where: { id: query.cursor, registerId }, select: { id: true, date: true, createdAt: true } });
      if (!last) throw new AppError(400, "Pagina non trovata: ricaricare l'elenco.");
      and.push({ OR: [{ date: { lt: last.date } }, { date: last.date, createdAt: { lt: last.createdAt } }, { date: last.date, createdAt: last.createdAt, id: { lt: last.id } }] });
    }
    if (and.length) where.AND = and;
    const rows = await tx.workEntry.findMany({ where, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const context = await around(tx, page);
    return { entries: page.map((row) => serializeEntry(row, context)), nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

// --- Writes ------------------------------------------------------------------------------------------------------

export function createEntry(userId: string, input: z.infer<typeof createEntrySchema>): Promise<Entry> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const practice = await livePractice(tx, registerId, input.practice);
    const place = await placeOf(tx, practice.id, input.proceeding, input.event);
    // Who worked, or who paid the cost: the session's member when the request names nobody.
    const memberId = input.memberId === undefined ? selfOf(selfMemberId) : input.memberId;
    await assertAssignable(tx, memberId, null);
    const shape = {
      minutes: input.minutes ?? null,
      amountCents: input.amountCents ?? null,
      rateCents: input.rateCents ?? null,
      memberId,
      // An expense says whether it was advanced in the client's name (the default) or is taxable.
      expenseKind: input.expenseKind ?? (input.kind === 'expense' ? 'exempt' : null),
    };
    assertShape(input.kind, shape);
    const data = { kind: input.kind, date: input.date, ...shape, description: input.description, billable: input.billable ?? true };
    const row = await tx.workEntry.create({ data: { ...data, registerId, practiceId: practice.id, proceedingId: place.proceedingId ?? null, eventId: place.eventId ?? null } });
    await logChanges(tx, registerId, 'entry', practice.code, null, { ...data, proceeding: place.proceedingCode ?? null, event: place.eventCode ?? null });
    return answer(tx, row);
  });
}

export function updateEntry(userId: string, id: string, input: z.infer<typeof updateEntrySchema>): Promise<Entry> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveEntry(tx, registerId, id);
    assertVersion(row.version, input.version);
    const document = await assertNotBilled(tx, row);
    const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } });
    const place = await placeOf(tx, row.practiceId, input.proceeding, input.event);
    // A proceeding given by itself, while the entry keeps its event: it is the event's, or the two would disagree.
    if (input.proceeding !== undefined && input.event === undefined && row.eventId !== null) {
      const event = await tx.workEvent.findUniqueOrThrow({ where: { id: row.eventId }, select: { proceedingId: true } });
      if (place.proceedingId !== event.proceedingId) throw new AppError(400, "Il procedimento indicato non è quello dell'evento: togliere anche l'evento.");
    }
    await assertAssignable(tx, input.memberId, row.memberId);
    const patch = {
      date: input.date,
      minutes: input.minutes,
      amountCents: input.amountCents,
      rateCents: input.rateCents,
      expenseKind: input.expenseKind,
      memberId: input.memberId,
      description: input.description,
      billable: input.billable,
      proceedingId: place.proceedingId,
      eventId: place.eventId,
    };
    const diff = changedFields(row, patch);
    if (Object.keys(diff).length === 0) return answer(tx, row);
    assertShape(row.kind, { minutes: row.minutes, amountCents: row.amountCents, rateCents: row.rateCents, memberId: row.memberId, expenseKind: row.expenseKind, ...(diff as Partial<Pick<WorkEntry, 'minutes' | 'amountCents' | 'rateCents' | 'memberId' | 'expenseKind'>>) });
    // Only what is to be charged is on a document: no longer billable, it leaves the one it was on, a draft or one in
    // the trash (which would come back with it).
    const leaves = diff.billable === false && row.feeDocumentId !== null;
    assertUpdated((await tx.workEntry.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, ...(leaves ? { feeDocumentId: null } : {}), version: { increment: 1 } } })).count);
    await touchDraft(tx, document);
    // The log says the proceeding and the event by their codes, as it does when the entry is made, and the document by
    // its number, as the documents' own writes do.
    const { proceedingId: _proceedingId, eventId: _eventId, ...logged } = diff;
    const before = { ...row, proceeding: null as string | null, event: null as string | null, feeDocument: document?.number ?? null };
    if ('proceedingId' in diff || 'eventId' in diff) {
      const was = await around(tx, [row]);
      before.proceeding = row.proceedingId === null ? null : (was.proceedings.get(row.proceedingId) ?? null);
      before.event = row.eventId === null ? null : (was.events.get(row.eventId) ?? null);
    }
    await logChanges(tx, registerId, 'entry', practice.code, before, {
      ...logged,
      ...(leaves ? { feeDocument: null } : {}),
      ...('proceedingId' in diff ? { proceeding: place.proceedingCode ?? null } : {}),
      ...('eventId' in diff ? { event: place.eventCode ?? null } : {}),
    });
    return answer(tx, await tx.workEntry.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

export function trashEntry(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveEntry(tx, registerId, id);
    assertVersion(row.version, version);
    const document = await assertNotBilled(tx, row);
    const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } });
    const deletedAt = new Date();
    assertUpdated((await tx.workEntry.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, feeDocumentId: null, version: { increment: 1 } } })).count);
    await touchDraft(tx, document);
    await logChanges(tx, registerId, 'entry', practice.code, { ...row, feeDocument: document?.number ?? null }, { deletedAt, feeDocument: null });
    return { id: row.id, version: row.version + 1 };
  });
}

/** An entry comes back from the trash, on no document: it is to bill again, if it is to be charged. */
export function restoreEntry(userId: string, id: string, version: number): Promise<Entry> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workEntry.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, 'Voce non trovata.');
    assertVersion(row.version, version);
    const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } });
    assertUpdated((await tx.workEntry.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'entry', practice.code, row, { deletedAt: null });
    return answer(tx, await tx.workEntry.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

// --- The hours ---------------------------------------------------------------------------------------------------

/** The minutes worked on each day of an interval, the empty days included: the Quadro's «Ore». `scope=mine`: the session's member's. */
export function hoursView(userId: string, query: z.infer<typeof hoursQuerySchema>): Promise<Hours> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const mine = query.scope === 'mine';
    const rows = mine && selfMemberId === null ? [] : await tx.workEntry.groupBy({
      by: ['date'],
      where: { registerId, kind: 'time', deletedAt: null, date: { gte: query.from, lte: query.to }, practice: { deletedAt: null }, ...(mine ? { memberId: selfMemberId } : {}) },
      _sum: { minutes: true },
    });
    const worked = new Map(rows.map((row) => [row.date, row._sum.minutes ?? 0]));
    const days: Hours['days'] = [];
    for (let date = query.from; date <= query.to; date = addDays(date, 1)) days.push({ date, minutes: worked.get(date) ?? 0 });
    return { from: query.from, to: query.to, days, totalMinutes: days.reduce((sum, day) => sum + day.minutes, 0) };
  });
}
