import { z } from 'zod';
import type { Prisma } from '../../generated/prisma-local/client';
import type { Accounts, FeeDocumentRef, Fees, PracticeAccounts, ToBill } from '../contract';
import { appliedRate, timeValue } from '../money';
import * as v from '../validation';
import { inWork, todayRome, type WorkTx } from './common';
import { feeDocumentRefs } from './feeDocuments';
import { loadPeople, memberRef } from './people';
import { livePractice } from './read';

/**
 * The totals of time and fees (spec docs/superpowers/specs/2026-12-07-work-time-fees-design.md §6, §8), each defined
 * once and read by every screen: a practice's «Conti», the «Compensi» page, the Quadro's «Da fatturare».
 *
 * - Every row counted is live, of a live practice of the session's register.
 * - **What the entries are worth and what the documents say are two numbers.** «Da fatturare» sums the entries that
 *   are to bill or on a draft; «Emesso» sums the amounts written on the issued documents.
 * - **A proforma and its invoice count once** (G-689): a proforma an issued invoice follows is left out of what was
 *   issued and has nothing outstanding; what was collected on it counts for the invoice.
 * - A time entry is worth its minutes by the rate that applies, rounded on the entry (`../money`): the sums here are of
 *   entries already rounded. They are read in groups (a practice, a member, a rate, a duration), never row by row.
 * - No query takes a list of ids: each asks the database for the register's live practices itself, by a relation.
 */

export const toBillQuerySchema = z.object({ scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'), member: v.uuid.optional() });
export const feesQuerySchema = z.object({
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  months: z.coerce.number().int().min(1, { message: 'Almeno un mese.' }).max(12, { message: 'Al più dodici mesi.' }).default(4),
});

const ZERO: Accounts = { minutes: 0, timeCents: 0, expensesCents: 0, toBillMinutes: 0, toBillCents: 0, unratedMinutes: 0, issuedCents: 0, collectedCents: 0, outstandingCents: 0 };

/** Which practices are summed: one, the session's member's («I miei»), or all of the register; and one member's entries only. */
type Asked = { practiceId?: string; mine?: string | null; member?: string };

function practicesAsked(asked: Asked): Prisma.WorkPracticeWhereInput {
  return {
    deletedAt: null,
    ...(asked.practiceId ? { id: asked.practiceId } : {}),
    ...(asked.mine === undefined ? {} : asked.mine === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: asked.mine }, { collaboratorMemberId: asked.mine }] }),
  };
}

/** To bill: to be charged, and on no live issued document (on none, on one in the trash, or on a draft). */
const TO_BILL: Prisma.WorkEntryWhereInput = { billable: true, OR: [{ feeDocumentId: null }, { feeDocument: { OR: [{ deletedAt: { not: null } }, { status: 'draft' }] } }] };

type Summed = {
  byPractice: Map<string, Accounts>;
  total: Accounts;
  practices: Map<string, { code: string; hourlyRateCents: number | null }>;
  /** Whose time is to bill, by practice. */
  members: Map<string, Set<string>>;
  /** Of what is to bill, the expenses, by practice: the rest is time. */
  expensesToBill: Map<string, number>;
};

/** The totals of the practices asked, by practice and in all. */
async function sum(tx: WorkTx, registerId: string, asked: Asked): Promise<Summed> {
  const practice = practicesAsked(asked);
  const practices = new Map((await tx.workPractice.findMany({ where: { registerId, ...practice }, select: { id: true, code: true, hourlyRateCents: true } })).map((row) => [row.id, { code: row.code, hourlyRateCents: row.hourlyRateCents }]));
  const rates = new Map((await tx.workMember.findMany({ select: { id: true, hourlyRateCents: true } })).map((member) => [member.id, member.hourlyRateCents]));
  const byPractice = new Map<string, Accounts>();
  const of = (practiceId: string): Accounts => {
    let accounts = byPractice.get(practiceId);
    if (!accounts) {
      accounts = { ...ZERO };
      byPractice.set(practiceId, accounts);
    }
    return accounts;
  };
  const members = new Map<string, Set<string>>();
  const entries: Prisma.WorkEntryWhereInput = { registerId, deletedAt: null, practice, ...(asked.member ? { memberId: asked.member } : {}) };
  const rate = (group: { practiceId: string; memberId: string | null; rateCents: number | null }): number | null =>
    appliedRate(group, practices.get(group.practiceId)?.hourlyRateCents ?? null, group.memberId === null ? null : (rates.get(group.memberId) ?? null));

  // Time: every entry of a group has the same minutes and the same rate, so the same value.
  const GROUP = ['practiceId', 'memberId', 'rateCents', 'minutes', 'billable'] as const;
  for (const group of await tx.workEntry.groupBy({ by: [...GROUP], where: { ...entries, kind: 'time' }, _count: { _all: true } })) {
    const accounts = of(group.practiceId);
    const applied = rate(group);
    accounts.minutes += (group.minutes ?? 0) * group._count._all;
    if (group.billable && applied !== null) accounts.timeCents += timeValue(group.minutes ?? 0, applied) * group._count._all;
  }
  for (const group of await tx.workEntry.groupBy({ by: [...GROUP], where: { ...entries, kind: 'time', ...TO_BILL }, _count: { _all: true } })) {
    const accounts = of(group.practiceId);
    const applied = rate(group);
    const minutes = (group.minutes ?? 0) * group._count._all;
    accounts.toBillMinutes += minutes;
    if (applied === null) accounts.unratedMinutes += minutes;
    else accounts.toBillCents += timeValue(group.minutes ?? 0, applied) * group._count._all;
    if (group.memberId !== null) (members.get(group.practiceId) ?? members.set(group.practiceId, new Set()).get(group.practiceId) as Set<string>).add(group.memberId);
  }
  // Expenses: every one, and the ones to bill.
  for (const group of await tx.workEntry.groupBy({ by: ['practiceId'], where: { ...entries, kind: 'expense' }, _sum: { amountCents: true } })) of(group.practiceId).expensesCents += group._sum.amountCents ?? 0;
  const expensesToBill = new Map<string, number>();
  for (const group of await tx.workEntry.groupBy({ by: ['practiceId'], where: { ...entries, kind: 'expense', ...TO_BILL }, _sum: { amountCents: true } })) {
    of(group.practiceId).toBillCents += group._sum.amountCents ?? 0;
    expensesToBill.set(group.practiceId, group._sum.amountCents ?? 0);
  }

  // Documents and collections are a practice's, whoever worked: the member asked narrows the entries only.
  const collected = new Map<string, number>();
  for (const group of await tx.workCollection.groupBy({ by: ['practiceId', 'feeDocumentId'], where: { registerId, deletedAt: null, practice }, _sum: { amountCents: true } })) {
    const cents = group._sum.amountCents ?? 0;
    of(group.practiceId).collectedCents += cents;
    if (group.feeDocumentId !== null) collected.set(group.feeDocumentId, (collected.get(group.feeDocumentId) ?? 0) + cents);
  }
  const issued = await tx.workFeeDocument.findMany({ where: { registerId, deletedAt: null, status: 'issued', practice }, select: { id: true, kind: true, practiceId: true, amountCents: true, proformaId: true } });
  const invoiced = new Set(issued.flatMap((document) => (document.proformaId === null ? [] : [document.proformaId])));
  for (const document of issued) {
    // The pair counts once: the proforma an issued invoice follows is left out, and what it collected is the invoice's.
    if (document.kind === 'proforma' && invoiced.has(document.id)) continue;
    const accounts = of(document.practiceId);
    const amount = document.amountCents ?? 0;
    const got = (collected.get(document.id) ?? 0) + (document.proformaId === null ? 0 : (collected.get(document.proformaId) ?? 0));
    accounts.issuedCents += amount;
    accounts.outstandingCents += Math.max(0, amount - got);
  }

  const total = { ...ZERO };
  for (const accounts of byPractice.values()) for (const key of Object.keys(total) as Array<keyof Accounts>) total[key] += accounts[key];
  return { byPractice, total, practices, members, expensesToBill };
}

/** The drafts of the practices asked, by practice, as a row names them. */
async function draftsOf(tx: WorkTx, registerId: string, asked: Asked): Promise<Map<string, FeeDocumentRef[]>> {
  const rows = await tx.workFeeDocument.findMany({ where: { registerId, deletedAt: null, status: 'draft', practice: practicesAsked(asked) }, select: { id: true, practiceId: true, number: true }, orderBy: [{ number: 'asc' }, { id: 'asc' }] });
  const refs = await feeDocumentRefs(tx, rows.map((row) => row.id));
  const out = new Map<string, FeeDocumentRef[]>();
  for (const row of rows) {
    const ref = refs.get(row.id);
    if (ref) out.set(row.practiceId, [...(out.get(row.practiceId) ?? []), ref]);
  }
  return out;
}

/** The totals of one practice, for its card and its «Tempi e compensi» tab. */
export async function accountsOfPractice(tx: WorkTx, registerId: string, practiceId: string): Promise<Accounts> {
  return (await sum(tx, registerId, { practiceId })).byPractice.get(practiceId) ?? { ...ZERO };
}

/** `GET /practices/:code/accounts`: the practice's totals, its quote, the rates that apply and its drafts. */
export function practiceAccounts(userId: string, code: string): Promise<PracticeAccounts> {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, code);
    const responsible = practice.responsibleMemberId === null ? null : await tx.workMember.findUnique({ where: { id: practice.responsibleMemberId }, select: { hourlyRateCents: true } });
    return {
      practice: { code: practice.code },
      accounts: await accountsOfPractice(tx, registerId, practice.id),
      quote: { status: practice.quoteStatus, amountCents: practice.quoteAmountCents },
      rateCents: practice.hourlyRateCents,
      responsibleRateCents: responsible?.hourlyRateCents ?? null,
      drafts: (await draftsOf(tx, registerId, { practiceId: practice.id })).get(practice.id) ?? [],
    };
  });
}

/** `GET /views/to-bill`: the practices with something to bill, by code, with whose time it is and their drafts. */
export function toBillView(userId: string, query: z.infer<typeof toBillQuerySchema>): Promise<ToBill> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const asked: Asked = { ...(query.scope === 'mine' ? { mine: selfMemberId } : {}), ...(query.member ? { member: query.member } : {}) };
    const summed = await sum(tx, registerId, asked);
    const drafts = await draftsOf(tx, registerId, asked);
    const people = await loadPeople(tx);
    const practices = [...summed.byPractice.entries()]
      .filter(([, accounts]) => accounts.toBillCents > 0 || accounts.toBillMinutes > 0)
      .map(([practiceId, accounts]) => ({
        practice: { code: summed.practices.get(practiceId)?.code ?? '' },
        minutes: accounts.toBillMinutes,
        // Of what is to bill: the expenses, and the rest is the time's value.
        timeCents: accounts.toBillCents - (summed.expensesToBill.get(practiceId) ?? 0),
        expensesCents: summed.expensesToBill.get(practiceId) ?? 0,
        totalCents: accounts.toBillCents,
        unratedMinutes: accounts.unratedMinutes,
        members: [...(summed.members.get(practiceId) ?? [])].flatMap((id) => memberRef(people, id) ?? []).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1)),
        drafts: drafts.get(practiceId) ?? [],
      }))
      .sort((a, b) => (a.practice.code < b.practice.code ? -1 : 1));
    return { practices, totalCents: practices.reduce((total, row) => total + row.totalCents, 0) };
  });
}

/** The months of an interval that ends with this one, the oldest first: `YYYY-MM`. */
function monthsEndingAt(month: string, count: number): string[] {
  const [year, index] = [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1];
  return Array.from({ length: count }, (_, back) => {
    const at = year * 12 + index - (count - 1 - back);
    return `${String(Math.floor(at / 12)).padStart(4, '0')}-${String((at % 12) + 1).padStart(2, '0')}`;
  });
}

/** `GET /views/fees`: the totals, and what was issued and collected in each of the last months, this one in Rome last. */
export function feesView(userId: string, query: z.infer<typeof feesQuerySchema>): Promise<Fees> {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const asked: Asked = query.scope === 'mine' ? { mine: selfMemberId } : {};
    const practice = practicesAsked(asked);
    const months = monthsEndingAt(todayRome().slice(0, 7), query.months);
    const first = `${months[0]}-01`;
    const byMonth = new Map(months.map((month) => [month, { month, issuedCents: 0, collectedCents: 0 }]));
    // What was issued in each month, a pair counted once, by the day the document that counts was issued.
    const issued = await tx.workFeeDocument.findMany({ where: { registerId, deletedAt: null, status: 'issued', practice }, select: { id: true, kind: true, amountCents: true, proformaId: true, issuedOn: true } });
    const invoiced = new Set(issued.flatMap((document) => (document.proformaId === null ? [] : [document.proformaId])));
    for (const document of issued) {
      if (document.kind === 'proforma' && invoiced.has(document.id)) continue;
      const row = document.issuedOn === null ? undefined : byMonth.get(document.issuedOn.slice(0, 7));
      if (row) row.issuedCents += document.amountCents ?? 0;
    }
    for (const group of await tx.workCollection.groupBy({ by: ['date'], where: { registerId, deletedAt: null, date: { gte: first }, practice }, _sum: { amountCents: true } })) {
      const row = byMonth.get(group.date.slice(0, 7));
      if (row) row.collectedCents += group._sum.amountCents ?? 0;
    }
    return { accounts: (await sum(tx, registerId, asked)).total, months: [...byMonth.values()] };
  });
}
