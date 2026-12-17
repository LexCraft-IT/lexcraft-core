import { z } from 'zod';
import type { Prisma, WorkQuote } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { Quote, QuotesPage } from '../contract';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { assertAssignable, loadPeople, memberRef, type People } from './people';
import { livePractice } from './read';

/**
 * Quotes («Preventivi», spec docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md, the owner's answer 2):
 * a document of the accounting, kept apart from the fee documents, whose lines, entries and totals a quote never enters.
 * A record, as the fee documents are: an amount the lawyer writes, a state, a day. Local only.
 *
 * - **The number** is the firm's code, `PP-001`, one counter per register that counts the trash too, as the firm's
 *   workbook numbers its rows. An import may give the number the file has, when it is free (409 `quote_number_taken`).
 * - **The practice follows its latest quote.** After every write, the practice's quote status and amount become those of
 *   its latest live quote (the latest day, then the highest number; a quote with no day comes before any with one). A
 *   practice with no live quote keeps what it last had: typed on it, or its last quote's. A status typed on a practice
 *   that has quotes holds until the next write of one of them. The practice gains a version and a row of the change log.
 * - A quote's proceeding is one of its practice; its responsible a live member who has not left.
 * - Free text (the description, the notes) may name anybody: no message here repeats one.
 */

const iso = (date: Date): string => date.toISOString();

const QUOTE_NUMBER = /^PP-\d{3,6}$/;

const fields = {
  proceeding: v.proceedingCode.nullable(),
  date: v.day.nullable(),
  description: v.optionalText(300),
  amountCents: v.money.nullable(),
  status: v.closed(v.QUOTE_DOCUMENT_STATUSES, 'Stato del preventivo non previsto.'),
  dueOn: v.day.nullable(),
  responsibleMemberId: v.uuid.nullable(),
  notes: v.optionalText(2000),
};
export const createQuoteSchema = z
  .object({ practice: v.practiceCode, number: z.string().regex(QUOTE_NUMBER, { message: 'Numero di preventivo non valido (esempio: PP-001).' }), ...fields })
  .partial()
  .required({ practice: true })
  .strict();
export const updateQuoteSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const quoteQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

type Around = { practices: Map<string, string>; proceedings: Map<string, string>; people: People };

async function around(tx: WorkTx, rows: readonly WorkQuote[]): Promise<Around> {
  const practices = new Map<string, string>();
  for (const part of chunks([...new Set(rows.map((row) => row.practiceId))])) {
    for (const row of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) practices.set(row.id, row.code);
  }
  const proceedings = new Map<string, string>();
  for (const part of chunks([...new Set(rows.flatMap((row) => (row.proceedingId === null ? [] : [row.proceedingId])))])) {
    for (const row of await tx.workProceeding.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) proceedings.set(row.id, row.code);
  }
  return { practices, proceedings, people: await loadPeople(tx) };
}

export function serializeQuote(row: WorkQuote, at: Around): Quote {
  return {
    id: row.id,
    version: row.version,
    number: row.number,
    practice: { code: at.practices.get(row.practiceId) ?? '' },
    proceeding: row.proceedingId === null ? null : { code: at.proceedings.get(row.proceedingId) ?? '' },
    date: row.date,
    description: row.description,
    amountCents: row.amountCents,
    status: row.status as Quote['status'],
    dueOn: row.dueOn,
    responsible: memberRef(at.people, row.responsibleMemberId),
    notes: row.notes,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

const answer = async (tx: WorkTx, row: WorkQuote): Promise<Quote> => serializeQuote(row, await around(tx, [row]));

/** The live quote of an id, in a live practice of the register (404 otherwise). */
async function liveQuote(tx: WorkTx, registerId: string, id: string): Promise<WorkQuote> {
  const row = await tx.workQuote.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } } });
  if (!row) throw new AppError(404, 'Preventivo non trovato.');
  return row;
}

/** The proceeding a write names by its code: a live one of the practice; `null` is none; `undefined`, not named. */
async function proceedingIdOf(tx: WorkTx, practiceId: string, code: string | null | undefined): Promise<string | null | undefined> {
  if (code === undefined || code === null) return code;
  const row = await tx.workProceeding.findFirst({ where: { code, practiceId, deletedAt: null }, select: { id: true } });
  if (!row) throw new AppError(400, 'Il procedimento indicato non è di questa pratica.');
  return row.id;
}

/** The order of «latest»: the day (none before any), then the number's counter. */
const later = (a: WorkQuote, b: WorkQuote): boolean => {
  if ((a.date ?? '') !== (b.date ?? '')) return (a.date ?? '') > (b.date ?? '');
  return a.seq > b.seq;
};

/**
 * The practice's quote status and amount become its latest live quote's (answer 2). Nothing is written when they are so
 * already, or when the practice has no live quote.
 */
export async function followLatestQuote(tx: WorkTx, registerId: string, practiceId: string): Promise<void> {
  const quotes = await tx.workQuote.findMany({ where: { practiceId, deletedAt: null } });
  if (quotes.length === 0) return;
  const latest = quotes.reduce((best, row) => (later(row, best) ? row : best));
  const practice = await tx.workPractice.findUniqueOrThrow({ where: { id: practiceId } });
  const diff = changedFields(practice, { quoteStatus: latest.status, quoteAmountCents: latest.amountCents });
  if (Object.keys(diff).length === 0) return;
  assertUpdated((await tx.workPractice.updateMany({ where: { id: practice.id, version: practice.version }, data: { ...diff, version: { increment: 1 } } })).count);
  await logChanges(tx, registerId, 'practice', practice.code, practice, diff);
}

/** The quotes of the register, or of one practice: by number. */
export function listQuotes(userId: string, query: z.infer<typeof quoteQuerySchema>): Promise<QuotesPage> {
  return inWork(userId, async (tx, registerId) => {
    const where: Prisma.WorkQuoteWhereInput = {
      registerId,
      deletedAt: query.trashed === 'true' ? { not: null } : null,
      practice: { deletedAt: null, ...(query.practice ? { code: query.practice } : {}) },
    };
    const rows = await tx.workQuote.findMany({ where, orderBy: [{ seq: 'asc' }, { id: 'asc' }] });
    const at = await around(tx, rows);
    return { quotes: rows.map((row) => serializeQuote(row, at)) };
  });
}

export function getQuote(userId: string, id: string): Promise<Quote> {
  return inWork(userId, async (tx, registerId) => answer(tx, await liveQuote(tx, registerId, id)));
}

export function createQuote(userId: string, input: z.infer<typeof createQuoteSchema>): Promise<Quote> {
  return inWork(userId, async (tx, registerId) => answer(tx, await createQuoteIn(tx, registerId, input)));
}

/** A quote made inside the caller's transaction (the import makes them too): the row. */
export async function createQuoteIn(tx: WorkTx, registerId: string, input: z.infer<typeof createQuoteSchema>): Promise<WorkQuote> {
  {
    const practice = await livePractice(tx, registerId, input.practice);
    const data = {
      proceedingId: (await proceedingIdOf(tx, practice.id, input.proceeding)) ?? null,
      date: input.date ?? null,
      description: input.description ?? null,
      amountCents: input.amountCents ?? null,
      status: input.status ?? 'to_do',
      dueOn: input.dueOn ?? null,
      responsibleMemberId: input.responsibleMemberId ?? null,
      notes: input.notes ?? null,
    };
    await assertAssignable(tx, data.responsibleMemberId, null);
    // The number: the one asked, when it is free, or the register's next. The counter counts the trash too.
    const last = (await tx.workQuote.aggregate({ where: { registerId }, _max: { seq: true } }))._max.seq ?? 0;
    let seq = last + 1;
    let number = `PP-${String(seq).padStart(3, '0')}`;
    // A number given by an import may sit above the counter's next: the next free one is taken. A fee note the firm's workbook brought
    // carries a PP- code of its own, from the same numbering: a quote never takes one of those either.
    while (input.number === undefined && ((await tx.workQuote.findFirst({ where: { registerId, number }, select: { id: true } })) || (await tx.workFeeDocument.findFirst({ where: { registerId, number }, select: { id: true } })))) {
      seq += 1;
      number = `PP-${String(seq).padStart(3, '0')}`;
    }
    if (input.number !== undefined) {
      if ((await tx.workQuote.findFirst({ where: { registerId, number: input.number }, select: { id: true } })) || (await tx.workFeeDocument.findFirst({ where: { registerId, number: input.number }, select: { id: true } }))) throw new AppError(409, 'Il numero di preventivo è già usato.', 'quote_number_taken');
      number = input.number;
      seq = Math.max(Number(input.number.slice(3)), 1);
    }
    const row = await tx.workQuote.create({ data: { ...data, registerId, practiceId: practice.id, number, seq } });
    await logChanges(tx, registerId, 'quote', practice.code, null, { ...data, number });
    await followLatestQuote(tx, registerId, practice.id);
    return row;
  }
}

export function updateQuote(userId: string, id: string, input: z.infer<typeof updateQuoteSchema>): Promise<Quote> {
  return inWork(userId, async (tx, registerId) => answer(tx, await updateQuoteIn(tx, registerId, id, input)));
}

/** `updateQuote` inside the caller's transaction: the row as it is after the write. */
export async function updateQuoteIn(tx: WorkTx, registerId: string, id: string, input: z.infer<typeof updateQuoteSchema>): Promise<WorkQuote> {
  {
    const row = await liveQuote(tx, registerId, id);
    assertVersion(row.version, input.version);
    const { version: _version, proceeding, ...rest } = input;
    const patch = { ...rest, ...(proceeding !== undefined ? { proceedingId: await proceedingIdOf(tx, row.practiceId, proceeding) } : {}) };
    const diff = changedFields(row, patch);
    if (Object.keys(diff).length === 0) return row;
    await assertAssignable(tx, patch.responsibleMemberId, row.responsibleMemberId);
    assertUpdated((await tx.workQuote.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    const code = (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code;
    await logChanges(tx, registerId, 'quote', code, row, diff);
    await followLatestQuote(tx, registerId, row.practiceId);
    return tx.workQuote.findUniqueOrThrow({ where: { id: row.id } });
  }
}

export function trashQuote(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveQuote(tx, registerId, id);
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workQuote.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'quote', (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code, row, { deletedAt });
    await followLatestQuote(tx, registerId, row.practiceId);
    return { id: row.id, version: row.version + 1 };
  });
}

export function restoreQuote(userId: string, id: string, version: number): Promise<Quote> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workQuote.findFirst({ where: { id, registerId, deletedAt: { not: null }, practice: { deletedAt: null } } });
    if (!row) throw new AppError(404, 'Preventivo non trovato.');
    assertVersion(row.version, version);
    assertUpdated((await tx.workQuote.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'quote', (await tx.workPractice.findUniqueOrThrow({ where: { id: row.practiceId }, select: { code: true } })).code, row, { deletedAt: null });
    await followLatestQuote(tx, registerId, row.practiceId);
    return answer(tx, await tx.workQuote.findUniqueOrThrow({ where: { id: row.id } }));
  });
}
