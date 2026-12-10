import { z } from 'zod';
import type { Prisma, WorkSubject } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { Conflict, DuplicatePair, MergeResult, PartyRole, PartySide, Subject, SubjectCard, SubjectInput, SubjectKind, SubjectList, SubjectRole, SubjectRow } from '../contract';
import { nameKey, searchNameOf } from '../names';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';

/**
 * The firm's address book («Rubrica», spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §2, §6):
 * clients, counterparties, lawyers, judges. One table for the firm, whatever the register; what a subject does in a
 * practice is a party (`parties.ts`), which is of a register.
 *
 * - **Everything of a subject is personal and never mirrored.** A subject has no code: it is addressed by its id, in a
 *   path, and a name never travels in a URL (the search's `q` is the one exception, typed by the lawyer). Its changes
 *   are logged as `subject`, with an empty code: the log's keys name nobody.
 * - Nothing is unique: two subjects may share a name or a tax code. `GET /subjects/duplicates` proposes the pairs, and
 *   only the lawyer merges them.
 * - A subject is **in use** while a live party of a live practice names it, or a live fee document of one names it as
 *   its recipient, in any register: it is not trashed then (409 `subject_in_use`). The refusal says what names it only
 *   when that is in the session's register.
 * - The roles and the conflicts an answer carries are the ones of the session's register.
 * - A subject renamed keeps no alias (an alias is a merged subject's name): the name it had is in the change log,
 *   `subject`, field `name`, as a member's is.
 * - No query takes a list of ids that grows with the register without going through `chunks` (`../chunks`).
 */

const iso = (date: Date): string => date.toISOString();

/** The live subject of an id (404 otherwise). */
export async function liveSubject(tx: WorkTx, id: string): Promise<WorkSubject> {
  const row = await tx.workSubject.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw new AppError(404, 'Soggetto non trovato.');
  return row;
}

// --- What a request may say --------------------------------------------------------------------------------------

/** A box sent back empty clears its field: nothing but spaces is no value. */
const blankIsNull = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? null : value), schema.nullable());

/** A codice fiscale: 16 letters and digits (a person's, a sole trader's) or 11 digits (a company's). Its shape only. */
const taxCode = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine((value) => /^(?:[A-Z0-9]{16}|[0-9]{11})$/.test(value), { message: 'Un codice fiscale ha 16 lettere e cifre, oppure 11 cifre.' });
const vatNumber = z.string().trim().regex(/^[0-9]{11}$/, { message: 'Una partita IVA ha 11 cifre.' });

const fields = {
  kind: v.closed(v.SUBJECT_KINDS, 'Tipo di soggetto non previsto.'),
  name: v.personName,
  taxCode: blankIsNull(taxCode),
  vatNumber: blankIsNull(vatNumber),
  address: v.optionalText(300),
  phone: v.optionalText(100),
  email: v.optionalText(320),
  pec: v.optionalText(320),
  notes: v.optionalText(4000),
};
export const createSubjectSchema = z.object(fields).partial({ taxCode: true, vatNumber: true, address: true, phone: true, email: true, pec: true, notes: true }).strict();
export const updateSubjectSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const subjectQuerySchema = z.object({
  q: v.name.optional(),
  kind: v.closed(v.SUBJECT_KINDS, 'Tipo di soggetto non previsto.').optional(),
  role: v.closed(v.PARTY_ROLES, 'Ruolo non previsto.').optional(),
  practice: v.practiceCode.optional(),
  cursor: v.uuid.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});
export const mergeSubjectSchema = z.object({ into: v.uuid, version: v.version, intoVersion: v.version }).strict();

/** The address book's page. */
const PAGE = 50;
/** The most conflicts an answer lists: past it the page says there are many, which is all it needs. */
const MAX_CONFLICTS = 500;

// --- Codes, roles, conflicts -------------------------------------------------------------------------------------

/** The codes of these practices, by id. */
export async function practiceCodes(tx: WorkTx, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunks([...new Set(ids)])) {
    for (const row of await tx.workPractice.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) out.set(row.id, row.code);
  }
  return out;
}

/** The codes of these proceedings, by id. */
export async function proceedingCodes(tx: WorkTx, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunks([...new Set(ids)])) {
    for (const row of await tx.workProceeding.findMany({ where: { id: { in: part } }, select: { id: true, code: true } })) out.set(row.id, row.code);
  }
  return out;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The list a map keeps under a key, made when it is not there: rows are appended to it, never copied. */
function listOf<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (list === undefined) {
    list = [];
    map.set(key, list);
  }
  return list;
}

/** What these subjects do in the live practices of the register, by subject: by practice, then by place. */
export async function rolesOf(tx: WorkTx, registerId: string, subjectIds: readonly string[]): Promise<Map<string, SubjectRole[]>> {
  const parties = [];
  for (const part of chunks([...new Set(subjectIds)])) {
    parties.push(...(await tx.workParty.findMany({
      where: { registerId, subjectId: { in: part }, deletedAt: null, practice: { deletedAt: null } },
      select: { subjectId: true, practiceId: true, proceedingId: true, role: true, side: true, position: true },
    })));
  }
  const practices = await practiceCodes(tx, parties.map((party) => party.practiceId));
  const proceedings = await proceedingCodes(tx, parties.flatMap((party) => (party.proceedingId === null ? [] : [party.proceedingId])));
  const rows = parties.map((party) => ({
    subjectId: party.subjectId,
    position: party.position,
    role: {
      practice: practices.get(party.practiceId) ?? '',
      proceeding: party.proceedingId === null ? null : (proceedings.get(party.proceedingId) ?? null),
      // One of the values the table's CHECKs allow.
      role: party.role as PartyRole,
      side: party.side as PartySide,
    },
  }));
  rows.sort((a, b) => byText(a.role.practice, b.role.practice) || a.position - b.position || byText(a.role.role, b.role.role));
  const out = new Map<string, SubjectRole[]>();
  for (const row of rows) listOf(out, row.subjectId).push(row.role);
  return out;
}

/**
 * The conflicts of these subjects (spec §2.4): a live practice of the register where the subject stands on one side
 * (`ours` or `theirs`) while it, or a live subject with the same tax code, stands on the other one in a practice,
 * that one included. With `inPracticeId`, only what the subjects do in that practice is looked at (a practice's
 * parties); without, everything they do (a subject's card).
 *
 * A warning for the lawyer to judge (art. 24 of the Codice deontologico forense), never a refusal. One conflict per
 * place and per practice on the other side, the same subject before a namesake by tax code; at most `MAX_CONFLICTS`.
 */
export async function conflictsOf(tx: WorkTx, registerId: string, subjectIds: readonly string[], inPracticeId?: string): Promise<Conflict[]> {
  const ids = [...new Set(subjectIds)];
  if (ids.length === 0) return [];
  const found = [];
  for (const part of chunks(ids)) found.push(...(await tx.workSubject.findMany({ where: { id: { in: part } }, select: { id: true, taxCode: true } })));
  // In the order they were asked for (a practice's parties, in theirs), so that the answer's order is always the same.
  const taxCodeOf = new Map(found.map((subject) => [subject.id, subject.taxCode]));
  const own = ids.filter((id) => taxCodeOf.has(id)).map((id) => ({ id, taxCode: taxCodeOf.get(id) ?? null }));
  // The live subjects that share a tax code with one of them.
  const codes = [...new Set(own.flatMap((subject) => (subject.taxCode === null ? [] : [subject.taxCode])))];
  const sharing = [];
  for (const part of chunks(codes)) sharing.push(...(await tx.workSubject.findMany({ where: { taxCode: { in: part }, deletedAt: null }, select: { id: true, taxCode: true } })));
  const byTaxCode = new Map<string, string[]>();
  for (const subject of sharing) listOf(byTaxCode, subject.taxCode as string).push(subject.id);

  const everyone = [...new Set([...ids, ...sharing.map((subject) => subject.id)])];
  const parties = [];
  for (const part of chunks(everyone)) {
    parties.push(...(await tx.workParty.findMany({
      where: { registerId, subjectId: { in: part }, deletedAt: null, side: { in: ['ours', 'theirs'] }, practice: { deletedAt: null } },
      select: { subjectId: true, practiceId: true, role: true, side: true, position: true },
    })));
  }
  const practices = await practiceCodes(tx, parties.map((party) => party.practiceId));
  type Standing = { subjectId: string; practiceId: string; practice: string; role: PartyRole; side: PartySide; position: number };
  const standings: Standing[] = parties.map((party) => ({ ...party, practice: practices.get(party.practiceId) ?? '', role: party.role as PartyRole, side: party.side as PartySide }));
  standings.sort((a, b) => byText(a.practice, b.practice) || a.position - b.position || byText(a.role, b.role));
  const of = new Map<string, Standing[]>();
  for (const standing of standings) listOf(of, standing.subjectId).push(standing);

  const out: Conflict[] = [];
  for (const subject of own) {
    const namesakes = subject.taxCode === null ? [] : (byTaxCode.get(subject.taxCode) ?? []).filter((id) => id !== subject.id);
    // The same subject first, so that a practice both name is said once, by the stronger reason.
    const shared = namesakes.flatMap((id) => of.get(id) ?? []).sort((a, b) => byText(a.practice, b.practice) || a.position - b.position || byText(a.subjectId, b.subjectId));
    const others: Array<{ standing: Standing; by: Conflict['by'] }> = [
      ...(of.get(subject.id) ?? []).map((standing) => ({ standing, by: 'same_subject' as const })),
      ...shared.map((standing) => ({ standing, by: 'same_tax_code' as const })),
    ];
    // Who stands on each side, once per practice: a place is set against the other side only, so a subject that is
    // always on the same side (a bank, the counterparty of a thousand practices) costs one pass and says nothing.
    const onSide = (side: PartySide) => {
      const said = new Set<string>();
      return others.filter(({ standing }) => standing.side === side && !said.has(standing.practiceId) && Boolean(said.add(standing.practiceId)));
    };
    const across: Record<string, ReturnType<typeof onSide>> = { ours: onSide('theirs'), theirs: onSide('ours') };
    for (const here of of.get(subject.id) ?? []) {
      if (inPracticeId !== undefined && here.practiceId !== inPracticeId) continue;
      for (const { standing: there, by } of across[here.side] ?? []) {
        out.push({ subjectId: subject.id, practice: here.practice, role: here.role, side: here.side, against: { practice: there.practice, role: there.role, side: there.side }, by });
        if (out.length >= MAX_CONFLICTS) return out;
      }
    }
  }
  return out;
}

// --- Answers -----------------------------------------------------------------------------------------------------

const serializeSubject = (row: WorkSubject, aliases: string[]): Subject => ({
  id: row.id,
  // One of the two the table's CHECK allows.
  kind: row.kind as SubjectKind,
  name: row.name,
  aliases,
  taxCode: row.taxCode,
  vatNumber: row.vatNumber,
  address: row.address,
  phone: row.phone,
  email: row.email,
  pec: row.pec,
  notes: row.notes,
  mergedIntoId: row.mergedIntoId,
  version: row.version,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  deletedAt: row.deletedAt === null ? null : iso(row.deletedAt),
});

type RowFields = Pick<WorkSubject, 'id' | 'kind' | 'name' | 'taxCode' | 'version'>;
const serializeRow = (row: RowFields, roles: ReadonlyMap<string, SubjectRole[]>): SubjectRow => ({
  id: row.id,
  kind: row.kind as SubjectKind,
  name: row.name,
  taxCode: row.taxCode,
  roles: roles.get(row.id) ?? [],
  version: row.version,
});

/** The names a subject kept from the ones merged into it, by name. */
async function aliasesOf(tx: WorkTx, subjectId: string): Promise<string[]> {
  const rows = await tx.workSubjectAlias.findMany({ where: { subjectId, deletedAt: null }, select: { name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return rows.map((row) => row.name);
}

/** A subject's card: its fields, what it does in the register's practices, and what to look at. */
async function card(tx: WorkTx, registerId: string, row: WorkSubject): Promise<SubjectCard> {
  return {
    ...serializeSubject(row, await aliasesOf(tx, row.id)),
    roles: (await rolesOf(tx, registerId, [row.id])).get(row.id) ?? [],
    conflicts: row.deletedAt === null ? await conflictsOf(tx, registerId, [row.id]) : [],
  };
}

// --- The address book --------------------------------------------------------------------------------------------

/**
 * A page of the address book, by name. `q` looks in the names and in the aliases as the search reads them (lower case,
 * no accents, titles set aside); `role` and `practice` keep the subjects with such a party in the register. The cursor
 * is the last row's id: a name never travels in a URL.
 */
export function listSubjects(userId: string, query: z.infer<typeof subjectQuerySchema>): Promise<SubjectList> {
  return inWork(userId, async (tx, registerId) => {
    const where: Prisma.WorkSubjectWhereInput = { deletedAt: query.trashed === 'true' ? { not: null } : null };
    const and: Prisma.WorkSubjectWhereInput[] = [];
    if (query.kind) where.kind = query.kind;
    if (query.q) {
      const q = searchNameOf(query.q);
      // Nothing left to look for (a lone «%», an accent): no name contains it.
      if (q === '') return { items: [], nextCursor: null };
      and.push({ OR: [{ searchName: { contains: q } }, { aliases: { some: { deletedAt: null, searchName: { contains: q } } } }] });
    }
    if (query.role || query.practice) {
      and.push({ parties: { some: { registerId, deletedAt: null, ...(query.role ? { role: query.role } : {}), practice: { deletedAt: null, ...(query.practice ? { code: query.practice } : {}) } } } });
    }
    if (query.cursor) {
      const last = await tx.workSubject.findUnique({ where: { id: query.cursor }, select: { id: true, searchName: true } });
      if (!last) throw new AppError(400, 'Pagina non trovata: ricaricare la rubrica.');
      and.push({ OR: [{ searchName: { gt: last.searchName } }, { searchName: last.searchName, id: { gt: last.id } }] });
    }
    if (and.length) where.AND = and;
    const rows = await tx.workSubject.findMany({ where, orderBy: [{ searchName: 'asc' }, { id: 'asc' }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const roles = await rolesOf(tx, registerId, page.map((row) => row.id));
    return { items: page.map((row) => serializeRow(row, roles)), nextCursor: rows.length > PAGE ? page[PAGE - 1].id : null };
  });
}

export function getSubject(userId: string, id: string): Promise<SubjectCard> {
  return inWork(userId, async (tx, registerId) => card(tx, registerId, await liveSubject(tx, id)));
}

export function createSubject(userId: string, input: z.infer<typeof createSubjectSchema>): Promise<SubjectCard> {
  return inWork(userId, async (tx, registerId) => {
    const data = {
      kind: input.kind,
      name: input.name,
      taxCode: input.taxCode ?? null,
      vatNumber: input.vatNumber ?? null,
      address: input.address ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      pec: input.pec ?? null,
      notes: input.notes ?? null,
    };
    const row = await tx.workSubject.create({ data: { ...data, searchName: searchNameOf(data.name) } });
    await logChanges(tx, registerId, 'subject', '', null, data);
    return card(tx, registerId, row);
  });
}

export function updateSubject(userId: string, id: string, input: z.infer<typeof updateSubjectSchema>): Promise<SubjectCard> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveSubject(tx, id);
    assertVersion(row.version, input.version);
    const { version: _version, ...patch } = input;
    const diff = changedFields(row, patch);
    if (Object.keys(diff).length === 0) return card(tx, registerId, row);
    // The search's name follows the name.
    const written = typeof diff.name === 'string' ? { ...diff, searchName: searchNameOf(diff.name) } : diff;
    assertUpdated((await tx.workSubject.updateMany({ where: { id: row.id, version: row.version }, data: { ...written, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'subject', '', row, diff);
    return card(tx, registerId, await tx.workSubject.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

export function trashSubject(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveSubject(tx, id);
    assertVersion(row.version, version);
    // What names it in the session's register is said; what names it in another account's is not this one's to
    // learn: the refusal says only that it is in use.
    const live = { deletedAt: null, practice: { deletedAt: null } };
    if ((await tx.workParty.count({ where: { subjectId: row.id, registerId, ...live } })) > 0) {
      throw new AppError(409, 'Il soggetto compare in una o più pratiche: toglierlo dalle pratiche prima di eliminarlo.', 'subject_in_use');
    }
    if ((await tx.workFeeDocument.count({ where: { recipientSubjectId: row.id, registerId, ...live } })) > 0) {
      throw new AppError(409, 'Il soggetto è il destinatario di un documento di compenso: cambiarlo nel documento prima di eliminarlo.', 'subject_in_use');
    }
    if ((await tx.workParty.count({ where: { subjectId: row.id, ...live } })) + (await tx.workFeeDocument.count({ where: { recipientSubjectId: row.id, ...live } })) > 0) {
      throw new AppError(409, 'Il soggetto è in uso in un altro archivio dello studio: non si può eliminare.', 'subject_in_use');
    }
    const deletedAt = new Date();
    assertUpdated((await tx.workSubject.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'subject', '', row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/**
 * A subject comes back from the trash, a merged one too: it is a subject of its own again. Nothing of a merge is
 * undone: its parties stay with the subject it was merged into, which keeps its name as an alias (spec §2.5).
 */
export function restoreSubject(userId: string, id: string, version: number): Promise<SubjectCard> {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workSubject.findFirst({ where: { id, deletedAt: { not: null } } });
    if (!row) throw new AppError(404, 'Soggetto non trovato.');
    assertVersion(row.version, version);
    const back = { deletedAt: null, mergedIntoId: null };
    assertUpdated((await tx.workSubject.updateMany({ where: { id: row.id, version: row.version }, data: { ...back, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'subject', '', row, back);
    return card(tx, registerId, await tx.workSubject.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * Subjects brought back with the parties that name them: a practice or a proceeding that returns from the trash never
 * leaves a party on a subject that went there meanwhile (it was free then, so it could). Each is logged in `registerId`.
 */
export async function restoreSubjectsOf(tx: WorkTx, registerId: string, subjectIds: readonly string[]): Promise<void> {
  for (const part of chunks([...new Set(subjectIds)])) {
    for (const row of await tx.workSubject.findMany({ where: { id: { in: part }, deletedAt: { not: null } } })) {
      const back = { deletedAt: null, mergedIntoId: null };
      await tx.workSubject.update({ where: { id: row.id }, data: { ...back, version: { increment: 1 } } });
      await logChanges(tx, registerId, 'subject', '', row, back);
    }
  }
}

// --- Duplicates and merge ----------------------------------------------------------------------------------------

/**
 * The pairs to look at (spec §2.5): two live subjects with the same tax code, or with the same name as the search reads
 * it. In a group of several, each is paired with the group's first, so the list grows with the subjects and not with
 * their square. A proposal: nothing is merged here.
 */
export function listDuplicates(userId: string): Promise<DuplicatePair[]> {
  return inWork(userId, async (tx, registerId) => {
    const rows = await tx.workSubject.findMany({ where: { deletedAt: null }, select: { id: true, kind: true, name: true, taxCode: true, searchName: true, version: true }, orderBy: [{ searchName: 'asc' }, { id: 'asc' }] });
    type Row = (typeof rows)[number];
    const group = (key: (row: Row) => string | null): Row[][] => {
      const groups = new Map<string, Row[]>();
      for (const row of rows) {
        const value = key(row);
        if (value !== null) listOf(groups, value).push(row);
      }
      return [...groups.values()].filter((members) => members.length > 1);
    };
    const found: Array<{ a: Row; b: Row; by: DuplicatePair['by'] }> = [];
    const said = new Set<string>();
    const pair = (members: Row[], by: DuplicatePair['by']): void => {
      for (const other of members.slice(1)) {
        const key = [members[0].id, other.id].sort().join(' ');
        if (said.has(key)) continue;
        said.add(key);
        found.push({ a: members[0], b: other, by });
      }
    };
    // The tax code first: it is the stronger sign, and a pair that has both is said once, by it.
    for (const members of group((row) => row.taxCode)) pair(members, 'same_tax_code');
    for (const members of group((row) => row.searchName)) pair(members, 'same_name');
    const roles = await rolesOf(tx, registerId, found.flatMap((entry) => [entry.a.id, entry.b.id]));
    return found.map((entry) => ({ a: serializeRow(entry.a, roles), b: serializeRow(entry.b, roles), by: entry.by }));
  });
}

const FILLED = ['taxCode', 'vatNumber', 'address', 'phone', 'email', 'pec', 'notes'] as const;

/**
 * `:id` is merged into `into` (spec §2.5), in one transaction:
 * - every party of `:id` names `into` instead, in whatever register and whether live or in the trash with its
 *   practice. One that `into` already has (the same practice, proceeding and role) does not move: live, it goes to the
 *   trash; in the trash, it is kept from coming back with its practice;
 * - every fee document `:id` is the recipient of names `into` instead, a draft and an issued one alike;
 * - the fields `into` has empty take `:id`'s; where both have a value `into` keeps its own, and the answer says what was
 *   left aside;
 * - `:id`'s name and its aliases become aliases of `into`, or a text that still says the old name would pass in clear;
 * - `:id` goes to the trash, pointing at `into`.
 *
 * Both versions are checked. Every row written is logged where its owner reads it: a party in its own register. The
 * answer counts the live parties of the session's register, the ones the lawyer sees move: how many practices of
 * another account's register named the subject is not his to learn.
 */
export function mergeSubject(userId: string, id: string, input: z.infer<typeof mergeSubjectSchema>): Promise<MergeResult> {
  return inWork(userId, async (tx, registerId) => {
    if (input.into === id) throw new AppError(400, 'Un soggetto non si unisce a sé stesso.');
    const from = await liveSubject(tx, id);
    const into = await liveSubject(tx, input.into);
    assertVersion(from.version, input.version);
    assertVersion(into.version, input.intoVersion);
    const now = new Date();

    // 1. The parties.
    type Place = { practiceId: string; proceedingId: string | null; role: string; deletedAt: Date | null };
    const place = (party: Place): string => `${party.practiceId} ${party.proceedingId ?? ''} ${party.role} ${party.deletedAt === null ? 'live' : party.deletedAt.getTime()}`;
    const held = new Set((await tx.workParty.findMany({ where: { subjectId: into.id }, select: { practiceId: true, proceedingId: true, role: true, deletedAt: true } })).map(place));
    const moving = await tx.workParty.findMany({ where: { subjectId: from.id }, orderBy: [{ practiceId: 'asc' }, { position: 'asc' }, { id: 'asc' }] });
    const codes = await practiceCodes(tx, moving.map((party) => party.practiceId));
    let movedParties = 0;
    let trashedParties = 0;
    for (const party of moving) {
      const code = codes.get(party.practiceId) ?? '';
      if (held.has(place(party))) {
        await tx.workParty.update({ where: { id: party.id }, data: { deletedAt: now, version: { increment: 1 } } });
        await logChanges(tx, party.registerId, 'party', code, party, { deletedAt: now }, now);
        if (party.deletedAt === null && party.registerId === registerId) trashedParties += 1;
        continue;
      }
      held.add(place(party));
      await tx.workParty.update({ where: { id: party.id }, data: { subjectId: into.id, version: { increment: 1 } } });
      await logChanges(tx, party.registerId, 'party', code, party, { subjectId: into.id }, now);
      if (party.deletedAt === null && party.registerId === registerId) movedParties += 1;
    }

    // 1b. The fee documents `:id` is the recipient of name `into` instead, whatever their register and their state: an
    // issued one too, which says who was asked and not how the address book spelled him that day.
    const documents = await tx.workFeeDocument.findMany({ where: { recipientSubjectId: from.id }, orderBy: [{ practiceId: 'asc' }, { seq: 'asc' }] });
    const documentCodes = await practiceCodes(tx, documents.map((document) => document.practiceId));
    for (const document of documents) {
      await tx.workFeeDocument.update({ where: { id: document.id }, data: { recipientSubjectId: into.id, version: { increment: 1 } } });
      await logChanges(tx, document.registerId, 'feeDocument', documentCodes.get(document.practiceId) ?? '', document, { recipientSubjectId: into.id }, now);
    }

    // 2. The fields.
    const filled: Record<string, string> = {};
    const leftAside: Partial<SubjectInput> = {};
    for (const field of FILLED) {
      const [kept, coming] = [into[field], from[field]];
      if (coming === null) continue;
      if (kept === null) filled[field] = coming;
      else if (kept !== coming) leftAside[field] = coming;
    }
    if (from.kind !== into.kind) leftAside.kind = from.kind as SubjectKind;

    // 3. The names.
    const aliases = await tx.workSubjectAlias.findMany({ where: { subjectId: { in: [from.id, into.id] }, deletedAt: null }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    const known = new Set([nameKey(into.name), ...aliases.filter((alias) => alias.subjectId === into.id).map((alias) => nameKey(alias.name))]);
    for (const alias of aliases.filter((entry) => entry.subjectId === from.id)) {
      if (known.has(nameKey(alias.name))) {
        // A name the other already has: this copy of it goes, and the log says so as it says the ones that stay.
        await tx.workSubjectAlias.update({ where: { id: alias.id }, data: { deletedAt: now, version: { increment: 1 } } });
        await logChanges(tx, registerId, 'subject', '', { alias: alias.name }, { alias: null }, now);
      } else {
        known.add(nameKey(alias.name));
        await tx.workSubjectAlias.update({ where: { id: alias.id }, data: { subjectId: into.id, version: { increment: 1 } } });
        await logChanges(tx, registerId, 'subject', '', null, { alias: alias.name }, now);
      }
    }
    if (!known.has(nameKey(from.name))) {
      await tx.workSubjectAlias.create({ data: { subjectId: into.id, name: from.name, searchName: searchNameOf(from.name) } });
      await logChanges(tx, registerId, 'subject', '', null, { alias: from.name }, now);
    }

    // 4. The two subjects. `into` is another version of itself even with nothing filled: its parties and names changed.
    const gone = { mergedIntoId: into.id, deletedAt: now };
    assertUpdated((await tx.workSubject.updateMany({ where: { id: from.id, version: from.version }, data: { ...gone, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'subject', '', from, gone, now);
    assertUpdated((await tx.workSubject.updateMany({ where: { id: into.id, version: into.version }, data: { ...filled, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'subject', '', into, filled, now);
    const merged = await tx.workSubject.findUniqueOrThrow({ where: { id: into.id } });
    return { into: serializeSubject(merged, await aliasesOf(tx, into.id)), movedParties, trashedParties, leftAside };
  });
}
