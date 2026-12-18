import { z } from 'zod';
import type { WorkGroup, WorkMember, WorkOrganisation } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { writeFromNowAs } from '../author';
import { nameKey } from '../names';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import type { BillingMode, Group, Member, MemberRole, MemberState, Organisation, TaxRegime } from '../contract';
import { MEMBERS_PENDING, selfOf } from './people';

/**
 * The firm (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §3, §6): the organisation, its
 * members and its groups. Data only (G-667): nothing here grants or refuses anything to a member, and the visibility
 * of a practice is stored, not enforced.
 *
 * - The organisation is one row per file, made by the members step. A file the step has not been through has none,
 *   and these routes answer 409 `members_pending`.
 * - The self member holds the session's account. It is the owner, and it is never trashed nor set to `left` (409
 *   `self_member`). The same holds for a member that holds any account of this file: no account trashes another's
 *   member, makes it leave or changes its role.
 * - A member a row names is never trashed (409 `member_in_use`): it leaves with the state `left`, which keeps the
 *   history's author.
 * - A row without a code logs an empty code (`logChanges`): a member's change is `member`, ``.
 */

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);

export { MEMBERS_PENDING } from './people';

/** The file's organisation (409 `members_pending` when the members step has not made it). */
export async function organisationOf(tx: WorkTx): Promise<WorkOrganisation> {
  const row = await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!row) throw new AppError(409, MEMBERS_PENDING, 'members_pending');
  return row;
}

/** The member of an id, live, in the file's organisation (404 otherwise). */
export async function liveMember(tx: WorkTx, id: string): Promise<WorkMember> {
  const row = await tx.workMember.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw new AppError(404, 'Membro non trovato.');
  return row;
}

// --- The organisation --------------------------------------------------------------------------------------------

export const updateOrganisationSchema = z
  .object({
    name: v.personName,
    // The firm's accounting (spec 2026-12-13-work-contabilita-design §2.4, §3.1).
    taxRegime: v.closed(v.TAX_REGIMES, 'Regime fiscale non previsto.'),
    generalExpensesBp: v.basisPoints,
    cpaBp: v.basisPoints,
    vatBp: v.basisPoints,
    withholdingBp: v.basisPoints,
    billingMode: v.closed(v.BILLING_MODES, 'Modo di fatturazione non previsto.'),
    timeTracking: z.boolean(),
    version: v.version,
  })
  .partial()
  .required({ version: true })
  .strict();

const serializeOrganisation = (row: WorkOrganisation, self: WorkMember): Organisation => ({
  id: row.id,
  name: row.name,
  taxRegime: row.taxRegime as TaxRegime,
  generalExpensesBp: row.generalExpensesBp,
  cpaBp: row.cpaBp,
  vatBp: row.vatBp,
  withholdingBp: row.withholdingBp,
  billingMode: row.billingMode as BillingMode,
  timeTracking: row.timeTracking,
  version: row.version,
  self: self.id,
  selfUnclaimed: self.claimPending,
});

export function getOrganisation(userId: string) {
  return inWork(userId, async (tx, _registerId, selfMemberId) => {
    const row = await organisationOf(tx);
    return serializeOrganisation(row, await liveMember(tx, selfOf(selfMemberId)));
  });
}

export function updateOrganisation(userId: string, input: z.infer<typeof updateOrganisationSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const row = await organisationOf(tx);
    assertVersion(row.version, input.version);
    const { version: _version, ...sent } = input;
    const diff = changedFields(row, sent);
    if (Object.keys(diff).length > 0) {
      assertUpdated((await tx.workOrganisation.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'organisation', '', row, diff);
    }
    return serializeOrganisation(await tx.workOrganisation.findUniqueOrThrow({ where: { id: row.id } }), await liveMember(tx, selfOf(selfMemberId)));
  });
}

// --- Members -----------------------------------------------------------------------------------------------------

const memberFields = {
  name: v.personName,
  shortName: v.shortPersonName.nullable(),
  email: v.text(320).nullable(),
  role: v.closed(v.MEMBER_ROLES, 'Ruolo non previsto.'),
  state: v.closed(v.MEMBER_STATES, 'Stato non previsto.'),
  // What an hour of this member is charged where nothing else was agreed (spec 2026-12-07 §3); null: no rate.
  hourlyRateCents: v.hourlyRate.nullable(),
  // What a lawyer signs with (G-725): read by a document's template, with the checks of the address book.
  title: v.optionalText(40),
  taxCode: v.blankIsNull(v.taxCode),
  vatNumber: v.blankIsNull(v.vatNumber),
  bar: v.optionalText(100),
  address: v.optionalText(300),
  phone: v.optionalText(100),
  pec: v.optionalText(320),
};
/** The card's fields that go in an act: each may be left out, and an empty one is no value. */
const SIGNING = ['title', 'taxCode', 'vatNumber', 'bar', 'address', 'phone', 'pec'] as const;
export const createMemberSchema = z.object(memberFields).partial({ shortName: true, email: true, state: true, hourlyRateCents: true, title: true, taxCode: true, vatNumber: true, bar: true, address: true, phone: true, pec: true }).strict();
export const updateMemberSchema = z.object({ ...memberFields, version: v.version }).partial().required({ version: true }).strict();
export const memberQuerySchema = z.object({ state: v.closed(v.MEMBER_STATES, 'Stato non previsto.').optional() });
export const claimSchema = z.object({ version: v.version }).strict();

/** The groups in the order they are shown: by name (a group has no place of its own), then by id. */
const GROUP_ORDER = [{ name: 'asc' }, { id: 'asc' }] as const;

/** Each member's live groups, in the groups' order. */
async function groupsOfMembers(tx: WorkTx): Promise<Map<string, string[]>> {
  const rows = await tx.workGroupMember.findMany({ where: { deletedAt: null, group: { deletedAt: null } }, select: { memberId: true, group: { select: { id: true, name: true } } } });
  rows.sort((a, b) => (a.group.name === b.group.name ? (a.group.id < b.group.id ? -1 : 1) : a.group.name < b.group.name ? -1 : 1));
  const out = new Map<string, string[]>();
  for (const row of rows) out.set(row.memberId, [...(out.get(row.memberId) ?? []), row.group.id]);
  return out;
}

const serializeMember = (row: WorkMember, selfMemberId: string, groups: ReadonlyMap<string, string[]>): Member => ({
  id: row.id,
  name: row.name,
  shortName: row.shortName,
  email: row.email,
  // One of the values the table's CHECKs allow.
  role: row.role as MemberRole,
  state: row.state as MemberState,
  hourlyRateCents: row.hourlyRateCents,
  title: row.title,
  taxCode: row.taxCode,
  vatNumber: row.vatNumber,
  bar: row.bar,
  address: row.address,
  phone: row.phone,
  pec: row.pec,
  position: row.position,
  isSelf: row.id === selfMemberId,
  groups: groups.get(row.id) ?? [],
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  deletedAt: iso(row.deletedAt),
});

const MEMBER_ORDER = [{ position: 'asc' }, { name: 'asc' }, { id: 'asc' }] as const;

export function listMembers(userId: string, query: z.infer<typeof memberQuerySchema>) {
  return inWork(userId, async (tx, _registerId, selfMemberId) => {
    const organisation = await organisationOf(tx);
    const rows = await tx.workMember.findMany({ where: { organisationId: organisation.id, deletedAt: null, ...(query.state ? { state: query.state } : {}) }, orderBy: [...MEMBER_ORDER] });
    const groups = await groupsOfMembers(tx);
    return rows.map((row) => serializeMember(row, selfOf(selfMemberId), groups));
  });
}

/** A member made inside the caller's transaction (the import makes the ones the lawyer chose): the row. */
export async function createMemberIn(tx: WorkTx, registerId: string, input: z.infer<typeof createMemberSchema>): Promise<WorkMember> {
  const organisation = await organisationOf(tx);
  const last = await tx.workMember.findFirst({ where: { organisationId: organisation.id }, orderBy: { position: 'desc' }, select: { position: true } });
  const data = { name: input.name, shortName: input.shortName ?? null, email: input.email ?? null, role: input.role, state: input.state ?? 'active', hourlyRateCents: input.hourlyRateCents ?? null, ...Object.fromEntries(SIGNING.map((field) => [field, input[field] ?? null])) };
  const row = await tx.workMember.create({ data: { ...data, organisationId: organisation.id, position: (last?.position ?? -1) + 1 } });
  await logChanges(tx, registerId, 'member', '', null, data);
  return row;
}

export function createMember(userId: string, input: z.infer<typeof createMemberSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => serializeMember(await createMemberIn(tx, registerId, input), selfOf(selfMemberId), new Map()));
}

const SELF_MEMBER = 'Chi usa LexCraft su questo computer resta titolare e attivo nello studio, e non si elimina.';

export function updateMember(userId: string, id: string, input: z.infer<typeof updateMemberSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const self = selfOf(selfMemberId);
    const row = await liveMember(tx, id);
    assertVersion(row.version, input.version);
    const { version: _version, ...patch } = input;
    const diff = changedFields(row, patch);
    // A member that holds an account, the session's or another's, stays in the firm with its role.
    if (row.userId !== null && ((diff.state !== undefined && diff.state !== 'active') || diff.role !== undefined)) throw new AppError(409, SELF_MEMBER, 'self_member');
    // The self member the step made up, named by the lawyer: there is nothing left to claim.
    const settled = row.id === self && row.claimPending && diff.name !== undefined ? { claimPending: false } : {};
    if (Object.keys(diff).length > 0) {
      assertUpdated((await tx.workMember.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, ...settled, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'member', '', row, { ...diff, ...settled });
    }
    return serializeMember(await tx.workMember.findUniqueOrThrow({ where: { id: row.id } }), self, await groupsOfMembers(tx));
  });
}

/** Whether a row names the member: a practice, an event, a task, a diary entry, a rule, a change or a time entry, in the trash or not. */
async function memberIsNamed(tx: WorkTx, id: string): Promise<boolean> {
  const counts = await Promise.all([
    tx.workPractice.count({ where: { OR: [{ responsibleMemberId: id }, { collaboratorMemberId: id }] } }),
    tx.workEvent.count({ where: { responsibleMemberId: id } }),
    tx.task.count({ where: { workAssigneeMemberId: id } }),
    tx.workDiaryEntry.count({ where: { authorMemberId: id } }),
    tx.workRule.count({ where: { validatedByMemberId: id } }),
    tx.workChange.count({ where: { authorMemberId: id } }),
    tx.workEntry.count({ where: { memberId: id } }),
    tx.workFeeDocument.count({ where: { responsibleMemberId: id } }),
    tx.workQuote.count({ where: { responsibleMemberId: id } }),
  ]);
  return counts.some((count) => count > 0);
}

export function trashMember(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const row = await liveMember(tx, id);
    assertVersion(row.version, version);
    selfOf(selfMemberId);
    if (row.userId !== null) throw new AppError(409, SELF_MEMBER, 'self_member');
    if (await memberIsNamed(tx, row.id)) {
      throw new AppError(409, 'Pratiche, eventi o la cronologia nominano questo membro: non si elimina. Se ha lasciato lo studio, indicarlo come uscito.', 'member_in_use');
    }
    const deletedAt = new Date();
    assertUpdated((await tx.workMember.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await tx.workGroupMember.updateMany({ where: { memberId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    await logChanges(tx, registerId, 'member', '', row, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
}

/**
 * Everything that names one member names another instead: the claim, where the member the step made up was this person
 * all along. Each practice, event, diary entry and rule gains a version and a change-log row for the field **in its own
 * register**, whoever's it is: a member is the firm's, and a row another account's register holds is told of the change
 * where its owner reads it. The planner's tasks follow without a row (the log does not keep tasks).
 *
 * Read plainly and joined here, never through a relation (Prisma gives SQLite 999 bound values a statement).
 */
async function moveReferences(tx: WorkTx, mainRegisterId: string, from: string, to: string): Promise<void> {
  const practices = await tx.workPractice.findMany({
    where: { OR: [{ responsibleMemberId: from }, { collaboratorMemberId: from }] },
    select: { id: true, registerId: true, code: true, responsibleMemberId: true, collaboratorMemberId: true },
  });
  for (const practice of practices) {
    const data = { ...(practice.responsibleMemberId === from ? { responsibleMemberId: to } : {}), ...(practice.collaboratorMemberId === from ? { collaboratorMemberId: to } : {}) };
    await tx.workPractice.update({ where: { id: practice.id }, data: { ...data, version: { increment: 1 } } });
    await logChanges(tx, practice.registerId, 'practice', practice.code, practice, data);
  }
  for (const event of await tx.workEvent.findMany({ where: { responsibleMemberId: from }, select: { id: true, registerId: true, code: true, responsibleMemberId: true } })) {
    await tx.workEvent.update({ where: { id: event.id }, data: { responsibleMemberId: to, version: { increment: 1 } } });
    await logChanges(tx, event.registerId, 'event', event.code, event, { responsibleMemberId: to });
  }
  const entries = await tx.workDiaryEntry.findMany({ where: { authorMemberId: from }, select: { id: true, registerId: true, practiceId: true, authorMemberId: true } });
  if (entries.length > 0) {
    const codes = new Map((await tx.workPractice.findMany({ select: { id: true, code: true } })).map((practice) => [practice.id, practice.code] as const));
    for (const entry of entries) {
      await tx.workDiaryEntry.update({ where: { id: entry.id }, data: { authorMemberId: to, version: { increment: 1 } } });
      await logChanges(tx, entry.registerId, 'diary', codes.get(entry.practiceId) ?? '', entry, { authorMemberId: to });
    }
  }
  // A rule is the firm's, whatever the register: its change is logged in the session's main one, as the routes do.
  for (const rule of await tx.workRule.findMany({ where: { validatedByMemberId: from }, select: { id: true, code: true, validatedByMemberId: true } })) {
    await tx.workRule.update({ where: { id: rule.id }, data: { validatedByMemberId: to, version: { increment: 1 } } });
    await logChanges(tx, mainRegisterId, 'rule', rule.code, rule, { validatedByMemberId: to });
  }
  await tx.task.updateMany({ where: { workAssigneeMemberId: from }, data: { workAssigneeMemberId: to } });
  // The time and the expenses written under the made-up member are this person's: each in its own register's log.
  const worked = await tx.workEntry.findMany({ where: { memberId: from }, select: { id: true, registerId: true, practiceId: true, memberId: true } });
  if (worked.length > 0) {
    const codes = new Map((await tx.workPractice.findMany({ select: { id: true, code: true } })).map((practice) => [practice.id, practice.code] as const));
    await tx.workEntry.updateMany({ where: { memberId: from }, data: { memberId: to, version: { increment: 1 } } });
    for (const entry of worked) await logChanges(tx, entry.registerId, 'entry', codes.get(entry.practiceId) ?? '', entry, { memberId: to });
  }
  // The fee documents and the quotes it follows (T199): each in its own register's log, under its practice's code.
  const followed = [
    ...(await tx.workFeeDocument.findMany({ where: { responsibleMemberId: from }, select: { id: true, registerId: true, practiceId: true, responsibleMemberId: true } })).map((row) => ({ ...row, entity: 'feeDocument' as const })),
    ...(await tx.workQuote.findMany({ where: { responsibleMemberId: from }, select: { id: true, registerId: true, practiceId: true, responsibleMemberId: true } })).map((row) => ({ ...row, entity: 'quote' as const })),
  ];
  if (followed.length > 0) {
    const codes = new Map((await tx.workPractice.findMany({ select: { id: true, code: true } })).map((practice) => [practice.id, practice.code] as const));
    await tx.workFeeDocument.updateMany({ where: { responsibleMemberId: from }, data: { responsibleMemberId: to, version: { increment: 1 } } });
    await tx.workQuote.updateMany({ where: { responsibleMemberId: from }, data: { responsibleMemberId: to, version: { increment: 1 } } });
    for (const row of followed) await logChanges(tx, row.registerId, row.entity, codes.get(row.practiceId) ?? '', { responsibleMemberId: row.responsibleMemberId }, { responsibleMemberId: to });
  }
}

/**
 * «Quale di questi nomi sei tu?» (spec §4): the lawyer says that this member is him. The member takes the account,
 * becomes the owner and is in the firm (a member written as «left» or «invited» who is at the keyboard is neither);
 * the self member the step had made up is merged into it (what named it names this one) and goes to the trash. Only
 * while the self member is still to be claimed: a second claim is refused (409 `self_member`).
 *
 * The change log keeps what happened: a row for every reference moved, and how many of its own rows changed author.
 * Those rows were written by the account before it had a name; they are the claimed member's, and the count says so
 * for whoever reads the log later.
 */
export function claimMember(userId: string, id: string, input: z.infer<typeof claimSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const self = await liveMember(tx, selfOf(selfMemberId));
    const row = await liveMember(tx, id);
    assertVersion(row.version, input.version);
    if (!self.claimPending) throw new AppError(409, 'Il titolare di questo archivio è già stato indicato.', 'self_member');
    if (row.id === self.id) {
      // «Sono io» on the member that already holds the account: it stays, and the question is answered.
      assertUpdated((await tx.workMember.updateMany({ where: { id: self.id, version: self.version }, data: { claimPending: false, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'member', '', self, { claimPending: false });
      return serializeMember(await tx.workMember.findUniqueOrThrow({ where: { id: self.id } }), self.id, await groupsOfMembers(tx));
    }
    if (row.userId !== null) throw new AppError(409, 'Questo membro usa già LexCraft con un proprio accesso.', 'self_member');
    // The claim is the claimed member's doing, like everything the lawyer writes from here on.
    writeFromNowAs(row.id);
    await moveReferences(tx, registerId, self.id, row.id);
    // The changes the account wrote before it had a name are this member's: their author moves, and the log says how many.
    const reattributed = (await tx.workChange.updateMany({ where: { authorMemberId: self.id }, data: { authorMemberId: row.id } })).count;
    // Its groups: the ones the claimed member is not in already.
    const inGroups = new Set((await tx.workGroupMember.findMany({ where: { memberId: row.id, deletedAt: null }, select: { groupId: true } })).map((link) => link.groupId));
    const deletedAt = new Date();
    for (const link of await tx.workGroupMember.findMany({ where: { memberId: self.id, deletedAt: null }, select: { id: true, groupId: true } })) {
      if (inGroups.has(link.groupId)) await tx.workGroupMember.update({ where: { id: link.id }, data: { deletedAt, version: { increment: 1 } } });
      else await tx.workGroupMember.update({ where: { id: link.id }, data: { memberId: row.id, version: { increment: 1 } } });
    }
    // The account is one member's (a unique index): it leaves the made-up one first.
    const taken = { userId, role: 'owner', state: 'active' };
    assertUpdated((await tx.workMember.updateMany({ where: { id: self.id, version: self.version }, data: { userId: null, claimPending: false, deletedAt, version: { increment: 1 } } })).count);
    assertUpdated((await tx.workMember.updateMany({ where: { id: row.id, version: row.version }, data: { ...taken, version: { increment: 1 } } })).count);
    // The planner's own column is the account's: every task of the member, the ones it had before too, is now this account's.
    await tx.task.updateMany({ where: { workAssigneeMemberId: row.id }, data: { assigneeId: userId } });
    await logChanges(tx, registerId, 'member', '', self, { userId: null, claimPending: false, deletedAt });
    await logChanges(tx, registerId, 'member', '', row, taken);
    if (reattributed > 0) await logChanges(tx, registerId, 'member', '', { changesTakenOver: 0 }, { changesTakenOver: reattributed });
    return serializeMember(await tx.workMember.findUniqueOrThrow({ where: { id: row.id } }), row.id, await groupsOfMembers(tx));
  });
}

// --- Groups ------------------------------------------------------------------------------------------------------

const group = z
  .object({ id: v.uuid.optional(), version: v.version.optional(), name: v.personName, members: z.array(v.uuid).max(500, { message: 'Troppi membri.' }) })
  .strict()
  .refine((entry) => (entry.id === undefined) === (entry.version === undefined), { message: 'Un gruppo già salvato indica id e versione.' });
export const putGroupsSchema = z.object({ groups: z.array(group).max(200, { message: 'Troppi gruppi.' }) }).strict();

/** The live groups, by name, each with its live members in the firm's order of members. */
async function serializeGroups(tx: WorkTx, organisationId: string): Promise<Group[]> {
  const rows = await tx.workGroup.findMany({ where: { organisationId, deletedAt: null }, orderBy: [...GROUP_ORDER] });
  const links = await tx.workGroupMember.findMany({ where: { deletedAt: null, member: { deletedAt: null } }, select: { groupId: true, memberId: true, member: { select: { position: true, name: true } } } });
  links.sort((a, b) => a.member.position - b.member.position || (a.member.name < b.member.name ? -1 : a.member.name > b.member.name ? 1 : a.memberId < b.memberId ? -1 : 1));
  return rows.map((row: WorkGroup) => ({ id: row.id, name: row.name, members: links.filter((link) => link.groupId === row.id).map((link) => link.memberId), version: row.version }));
}

export function listGroups(userId: string) {
  return inWork(userId, async (tx) => serializeGroups(tx, (await organisationOf(tx)).id));
}

/**
 * The whole set of groups with their members, written as the lists are (spec §6): a group with an `id` names the
 * version it read, one without is new, one left out goes to the trash. A group a live practice is visible to is not
 * left out (409 `group_in_use`). A practice in the trash does not hold its group: if it comes back after the group went,
 * it comes back to its own people (`restorePractice`), so no live practice names a group that is no longer one.
 */
export function putGroups(userId: string, input: z.infer<typeof putGroupsSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const organisation = await organisationOf(tx);
    const live = await tx.workGroup.findMany({ where: { organisationId: organisation.id, deletedAt: null } });
    const byId = new Map(live.map((row) => [row.id, row]));
    const memberIds = new Set((await tx.workMember.findMany({ where: { organisationId: organisation.id, deletedAt: null }, select: { id: true } })).map((member) => member.id));
    // As the lists: a group is in the set once, and no two groups share a name.
    const ids = input.groups.flatMap((entry) => (entry.id === undefined ? [] : [entry.id]));
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'Un gruppo è indicato due volte.');
    const names = input.groups.map((entry) => nameKey(entry.name));
    if (new Set(names).size !== names.length) throw new AppError(400, 'Due gruppi hanno lo stesso nome.');
    const kept = new Set<string>();
    const now = new Date();
    for (const entry of input.groups) {
      const wanted = [...new Set(entry.members)];
      if (wanted.some((memberId) => !memberIds.has(memberId))) throw new AppError(400, 'Un membro indicato non esiste.');
      let row: WorkGroup;
      let touched = false;
      if (entry.id === undefined) {
        row = await tx.workGroup.create({ data: { organisationId: organisation.id, name: entry.name } });
        await logChanges(tx, registerId, 'group', '', null, { name: entry.name });
      } else {
        const found = byId.get(entry.id);
        if (!found) throw new AppError(404, 'Gruppo non trovato.');
        assertVersion(found.version, entry.version as number);
        row = found;
        kept.add(row.id);
        if (row.name !== entry.name) {
          await logChanges(tx, registerId, 'group', '', row, { name: entry.name });
          touched = true;
        }
      }
      const links = await tx.workGroupMember.findMany({ where: { groupId: row.id, deletedAt: null }, select: { id: true, memberId: true } });
      const present = new Set(links.map((link) => link.memberId));
      const gone = links.filter((link) => !wanted.includes(link.memberId));
      const added = wanted.filter((memberId) => !present.has(memberId));
      if (gone.length > 0) await tx.workGroupMember.updateMany({ where: { id: { in: gone.map((link) => link.id) } }, data: { deletedAt: now, version: { increment: 1 } } });
      if (added.length > 0) await tx.workGroupMember.createMany({ data: added.map((memberId) => ({ groupId: row.id, memberId })) });
      // Who is in a group is logged as the group's change, by how many: a member's id is not a field's value to mirror.
      if (gone.length + added.length > 0) await logChanges(tx, registerId, 'group', '', { members: present.size }, { members: wanted.length });
      // A group whose name or members changed is another version of it, so a page that read the old one is told.
      if (entry.id !== undefined && (touched || gone.length + added.length > 0)) {
        assertUpdated((await tx.workGroup.updateMany({ where: { id: row.id, version: row.version }, data: { name: entry.name, version: { increment: 1 } } })).count);
      }
    }
    for (const row of live) {
      if (kept.has(row.id)) continue;
      if ((await tx.workPractice.count({ where: { groupId: row.id, deletedAt: null } })) > 0) {
        throw new AppError(409, 'Alcune pratiche sono visibili a questo gruppo: cambiarne la visibilità prima di eliminarlo.', 'group_in_use');
      }
      assertUpdated((await tx.workGroup.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: now, version: { increment: 1 } } })).count);
      await tx.workGroupMember.updateMany({ where: { groupId: row.id, deletedAt: null }, data: { deletedAt: now, version: { increment: 1 } } });
      await logChanges(tx, registerId, 'group', '', row, { deletedAt: now });
    }
    return serializeGroups(tx, organisation.id);
  });
}
