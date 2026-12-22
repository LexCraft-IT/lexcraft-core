import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { Party, PartyList, PartyRole, PartySide, SubjectKind } from '../contract';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { livePractice } from './read';
import { conflictsOf, restoreSubjectsOf } from './subjects';

/**
 * The parties of a practice (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §2.2–2.4, §6): a
 * subject of the address book with a role and a side, in the whole practice or in one of its proceedings (a judge, a
 * CTU). Per register, like the practice.
 *
 * - **One subject, one role, once.** A live party with the same practice, proceeding, subject and role is refused (409
 *   `party_exists`). The check is here, inside the transaction: SQLite takes two empty proceedings as distinct, so no
 *   index can say it.
 * - **Parties follow their practice and their proceeding** into the trash and back, with the same instant
 *   (`trashPartiesWith`, `restorePartiesWith`), as events and the diary do. A party trashed by itself does not come
 *   back: the lawyer adds it again.
 * - The change log names a party by its practice's code, never by its id or its subject's name. The subject's id is a
 *   value there, as a member's is, and the log is never mirrored.
 * - The conflicts an answer carries are a warning (`conflictsOf`), never a refusal.
 */

const iso = (date: Date): string => date.toISOString();

const role = v.closed(v.PARTY_ROLES, 'Ruolo non previsto.');
const side = v.closed(v.PARTY_SIDES, 'Parte non prevista.');
/** Free words for the role «Altro»: «custode», «delegato alla vendita». */
const label = v.optionalText(200);

export const createPartySchema = z.object({ subjectId: v.uuid, proceeding: v.proceedingCode.nullable(), role, side, label }).partial({ proceeding: true, side: true, label: true }).strict();
export const updatePartySchema = z.object({ proceeding: v.proceedingCode.nullable(), role, side, label, version: v.version }).partial().required({ version: true }).strict();
export const orderPartiesSchema = z.object({ ids: z.array(v.uuid).max(1000, { message: 'Troppe parti.' }) }).strict();

const PARTY_INCLUDE = { subject: { select: { id: true, kind: true, name: true } }, proceeding: { select: { code: true } } } as const;
const PARTY_ORDER = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const;

type LoadedParty = Awaited<ReturnType<typeof loadParty>>;
const loadParty = (tx: WorkTx, id: string) => tx.workParty.findUniqueOrThrow({ where: { id }, include: PARTY_INCLUDE });

const serializeParty = (row: LoadedParty, practiceCode: string): Party => ({
  id: row.id,
  practice: practiceCode,
  proceeding: row.proceeding?.code ?? null,
  // One of the values the tables' CHECKs allow.
  subject: { id: row.subject.id, kind: row.subject.kind as SubjectKind, name: row.subject.name },
  role: row.role as PartyRole,
  side: row.side as PartySide,
  label: row.label,
  position: row.position,
  version: row.version,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  deletedAt: row.deletedAt === null ? null : iso(row.deletedAt),
});

/** The live party of an id in a live practice of the register (404 otherwise). */
async function liveParty(tx: WorkTx, registerId: string, id: string) {
  const row = await tx.workParty.findFirst({ where: { id, registerId, deletedAt: null, practice: { deletedAt: null } }, include: { practice: { select: { id: true, code: true } }, proceeding: { select: { code: true } } } });
  if (!row) throw new AppError(404, 'Parte non trovata.');
  return row;
}

/** A proceeding a party is given: live, and of the party's practice. */
async function proceedingIn(tx: WorkTx, practiceId: string, code: string) {
  const row = await tx.workProceeding.findFirst({ where: { practiceId, code, deletedAt: null }, select: { id: true, code: true } });
  if (!row) throw new AppError(400, 'Il procedimento indicato non è di questa pratica.');
  return row;
}

/** One subject, one role, once in a practice or in a proceeding. */
async function assertNoTwin(tx: WorkTx, party: { practiceId: string; proceedingId: string | null; subjectId: string; role: string }, exceptId?: string): Promise<void> {
  const twin = await tx.workParty.findFirst({
    where: { practiceId: party.practiceId, proceedingId: party.proceedingId, subjectId: party.subjectId, role: party.role, deletedAt: null, ...(exceptId === undefined ? {} : { id: { not: exceptId } }) },
    select: { id: true },
  });
  if (twin) throw new AppError(409, 'Questo soggetto ha già questo ruolo qui.', 'party_exists');
}

/** A practice's live parties in their order, and what to look at among them. */
async function partyList(tx: WorkTx, registerId: string, practice: { id: string; code: string }): Promise<PartyList> {
  const rows = await tx.workParty.findMany({ where: { practiceId: practice.id, deletedAt: null }, include: PARTY_INCLUDE, orderBy: [...PARTY_ORDER] });
  return { items: rows.map((row) => serializeParty(row, practice.code)), conflicts: await conflictsOf(tx, registerId, rows.map((row) => row.subjectId), practice.id) };
}

export function listParties(userId: string, code: string): Promise<PartyList> {
  return inWork(userId, async (tx, registerId) => partyList(tx, registerId, await livePractice(tx, registerId, code)));
}

/** A party given to a practice inside the caller's transaction (the import gives them too): the party's id. */
export async function createPartyIn(tx: WorkTx, registerId: string, code: string, input: z.infer<typeof createPartySchema>): Promise<string> {
  const practice = await livePractice(tx, registerId, code);
  if (!(await tx.workSubject.findFirst({ where: { id: input.subjectId, deletedAt: null }, select: { id: true } }))) throw new AppError(400, 'Il soggetto indicato non esiste.');
  const proceeding = input.proceeding ? await proceedingIn(tx, practice.id, input.proceeding) : null;
  const data = { subjectId: input.subjectId, proceedingId: proceeding?.id ?? null, role: input.role, side: input.side ?? v.DEFAULT_SIDE[input.role], label: input.label ?? null };
  await assertNoTwin(tx, { ...data, practiceId: practice.id });
  const last = await tx.workParty.findFirst({ where: { practiceId: practice.id }, orderBy: { position: 'desc' }, select: { position: true } });
  const row = await tx.workParty.create({ data: { ...data, registerId, practiceId: practice.id, position: (last?.position ?? -1) + 1 } });
  await logChanges(tx, registerId, 'party', practice.code, null, { subjectId: data.subjectId, role: data.role, side: data.side, proceeding: proceeding?.code ?? null, label: data.label });
  return row.id;
}

export function createParty(userId: string, code: string, input: z.infer<typeof createPartySchema>): Promise<Party> {
  return inWork(userId, async (tx, registerId) => {
    const id = await createPartyIn(tx, registerId, code, input);
    return serializeParty(await loadParty(tx, id), code);
  });
}

/** The role, the side, the label and the proceeding of a party. Its subject does not change: another subject is another party. */
export function updateParty(userId: string, id: string, input: z.infer<typeof updatePartySchema>): Promise<Party> {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveParty(tx, registerId, id);
    assertVersion(row.version, input.version);
    const proceeding = input.proceeding === undefined ? undefined : input.proceeding === null ? null : await proceedingIn(tx, row.practiceId, input.proceeding);
    const diff = changedFields(row, { role: input.role, side: input.side, label: input.label, proceedingId: proceeding === undefined ? undefined : (proceeding?.id ?? null) });
    if (Object.keys(diff).length === 0) return serializeParty(await loadParty(tx, row.id), row.practice.code);
    if ('role' in diff || 'proceedingId' in diff) await assertNoTwin(tx, { ...row, ...(diff as { role?: string; proceedingId?: string | null }) }, row.id);
    assertUpdated((await tx.workParty.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    // The log says the proceeding by its code, as it does when the party is made.
    const { proceedingId: _proceedingId, ...logged } = diff;
    const after = 'proceedingId' in diff ? { ...logged, proceeding: proceeding?.code ?? null } : logged;
    await logChanges(tx, registerId, 'party', row.practice.code, { ...row, proceeding: row.proceeding?.code ?? null }, after);
    return serializeParty(await loadParty(tx, row.id), row.practice.code);
  });
}

export function trashParty(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveParty(tx, registerId, id);
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workParty.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'party', row.practice.code, row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/**
 * The order of a practice's parties: the ids of all its live parties, each once, in the order wanted. A set that is
 * not the practice's (another window added or removed one meanwhile) is refused, and the page reads the list again:
 * that is what a version would say here.
 */
export function orderParties(userId: string, code: string, input: z.infer<typeof orderPartiesSchema>): Promise<PartyList> {
  return inWork(userId, async (tx, registerId) => {
    const practice = await livePractice(tx, registerId, code);
    const rows = await tx.workParty.findMany({ where: { practiceId: practice.id, deletedAt: null }, select: { id: true, position: true } });
    const live = new Map(rows.map((row) => [row.id, row]));
    if (input.ids.length !== rows.length || new Set(input.ids).size !== rows.length || input.ids.some((id) => !live.has(id))) {
      throw new AppError(400, 'Le parti indicate non sono quelle della pratica: ricaricare la scheda.');
    }
    for (const [position, id] of input.ids.entries()) {
      const row = live.get(id) as { id: string; position: number };
      if (row.position === position) continue;
      await tx.workParty.update({ where: { id }, data: { position, version: { increment: 1 } } });
      await logChanges(tx, registerId, 'party', practice.code, row, { position });
    }
    return partyList(tx, registerId, practice);
  });
}

// --- With the practice and the proceeding, into the trash and back ------------------------------------------------

type Owner = { practiceId: string } | { proceedingId: string };

/** The live parties of a practice, or of a proceeding, go to the trash with it, at its instant. */
export async function trashPartiesWith(tx: WorkTx, registerId: string, owner: Owner, practiceCode: string, deletedAt: Date): Promise<void> {
  const { count } = await tx.workParty.updateMany({ where: { ...owner, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
  for (let n = 0; n < count; n += 1) await logChanges(tx, registerId, 'party', practiceCode, { deletedAt: null }, { deletedAt }, deletedAt);
}

/**
 * The parties that went to the trash with a practice, or with a proceeding, at the instant `at` come back with it. A
 * subject that went to the trash meanwhile (nothing live named it, so it could) comes back with its party.
 */
export async function restorePartiesWith(tx: WorkTx, registerId: string, owner: Owner, practiceCode: string, at: Date): Promise<void> {
  const rows = await tx.workParty.findMany({ where: { ...owner, deletedAt: at }, select: { subjectId: true } });
  if (rows.length === 0) return;
  await restoreSubjectsOf(tx, registerId, rows.map((row) => row.subjectId));
  await tx.workParty.updateMany({ where: { ...owner, deletedAt: at }, data: { deletedAt: null, version: { increment: 1 } } });
  for (let n = 0; n < rows.length; n += 1) await logChanges(tx, registerId, 'party', practiceCode, { deletedAt: at }, { deletedAt: null });
}

// --- A practice's client and counterparty, by name ------------------------------------------------------------------

/** The names a practice's answer carries: its first client's and its first counterparty's (spec §7). */
export type PartyNames = { client: string | null; counterparty: string | null };
export const NO_PARTY_NAMES: PartyNames = { client: null, counterparty: null };

/**
 * The first client and the first counterparty of each of these practices, by the parties' order: of a live practice
 * its live parties, of one in the trash the ones that went there with it. For the app's own lists; personal, and never
 * in the mirror.
 */
export async function partyNames(tx: WorkTx, practices: ReadonlyArray<{ id: string; deletedAt: Date | null }>): Promise<Map<string, PartyNames>> {
  const out = new Map<string, PartyNames>();
  if (practices.length === 0) return out;
  const instant = new Map(practices.map((practice) => [practice.id, practice.deletedAt?.getTime() ?? null]));
  const rows = [];
  for (const part of chunks([...instant.keys()])) {
    rows.push(...(await tx.workParty.findMany({
      where: { practiceId: { in: part }, role: { in: ['client', 'counterparty'] } },
      select: { id: true, practiceId: true, subjectId: true, role: true, position: true, createdAt: true, deletedAt: true },
    })));
  }
  const first = new Map<string, (typeof rows)[number]>();
  rows.sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  for (const row of rows) {
    if ((row.deletedAt?.getTime() ?? null) !== instant.get(row.practiceId)) continue;
    const key = `${row.practiceId} ${row.role}`;
    if (!first.has(key)) first.set(key, row);
  }
  const names = new Map<string, string>();
  for (const part of chunks([...new Set([...first.values()].map((row) => row.subjectId))])) {
    for (const subject of await tx.workSubject.findMany({ where: { id: { in: part } }, select: { id: true, name: true } })) names.set(subject.id, subject.name);
  }
  for (const row of first.values()) {
    const entry = out.get(row.practiceId) ?? { ...NO_PARTY_NAMES };
    entry[row.role as 'client' | 'counterparty'] = names.get(row.subjectId) ?? null;
    out.set(row.practiceId, entry);
  }
  return out;
}
