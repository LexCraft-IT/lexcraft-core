import { z } from 'zod';
import type { WorkGroup, WorkMember, WorkOrganisation } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { writeFromNowAs } from '../author';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';

/**
 * The firm (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §3, §6): the organisation, its
 * members and its groups. Data only (G-667): nothing here grants or refuses anything to a member, and the visibility
 * of a practice is stored, not enforced.
 *
 * - The organisation is one row per file, made by the members step. A file the step has not been through has none,
 *   and these routes answer 409 `members_pending`.
 * - The self member holds the session's account. It is the owner, and it is never trashed nor set to `left` (409
 *   `self_member`).
 * - A member a row names is never trashed (409 `member_in_use`): it leaves with the state `left`, which keeps the
 *   history's author.
 * - A row without a code logs an empty code (`logChanges`): a member's change is `member`, ``.
 */

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);

/** A member as other rows carry it (spec §7). */
export type MemberRef = { id: string; name: string; shortName: string | null; state: string };
export type GroupRef = { id: string; name: string };
/** The firm's people and groups, by id: what the serializers of practices, events and the diary read. */
export type People = { members: ReadonlyMap<string, MemberRef>; groups: ReadonlyMap<string, GroupRef> };

/**
 * Every member and group of the file, by id, trashed ones included: a row may still name one. One small read each:
 * a firm has tens of members, not thousands.
 */
export async function loadPeople(tx: WorkTx): Promise<People> {
  const members = await tx.workMember.findMany({ select: { id: true, name: true, shortName: true, state: true } });
  const groups = await tx.workGroup.findMany({ select: { id: true, name: true } });
  return { members: new Map(members.map((member) => [member.id, member])), groups: new Map(groups.map((group) => [group.id, group])) };
}

export const memberRef = (people: People, id: string | null): MemberRef | null => (id === null ? null : (people.members.get(id) ?? null));

export const MEMBERS_PENDING = 'Lo studio non è ancora impostato in questo archivio: chiudere e riaprire LexCraft.';

/** The file's organisation (409 `members_pending` when the members step has not made it). */
export async function organisationOf(tx: WorkTx): Promise<WorkOrganisation> {
  const row = await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!row) throw new AppError(409, MEMBERS_PENDING, 'members_pending');
  return row;
}

function selfOf(selfMemberId: string | null): string {
  if (selfMemberId === null) throw new AppError(409, MEMBERS_PENDING, 'members_pending');
  return selfMemberId;
}

/** The member of an id, live, in the file's organisation (404 otherwise). */
export async function liveMember(tx: WorkTx, id: string): Promise<WorkMember> {
  const row = await tx.workMember.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw new AppError(404, 'Membro non trovato.');
  return row;
}

/** The member a write names: live and not gone (400 otherwise: the page offered a member that is no longer one). */
export async function assignableMember(tx: WorkTx, id: string): Promise<WorkMember> {
  const row = await tx.workMember.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw new AppError(400, 'Il membro indicato non esiste.');
  return row;
}

// --- The organisation --------------------------------------------------------------------------------------------

export const updateOrganisationSchema = z.object({ name: v.personName, version: v.version }).strict();

const serializeOrganisation = (row: WorkOrganisation, self: WorkMember) => ({ id: row.id, name: row.name, version: row.version, self: self.id, selfUnclaimed: self.claimPending });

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
    const diff = changedFields(row, { name: input.name });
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
  shortName: v.text(100).nullable(),
  email: v.text(320).nullable(),
  role: v.closed(v.MEMBER_ROLES, 'Ruolo non previsto.'),
  state: v.closed(v.MEMBER_STATES, 'Stato non previsto.'),
};
export const createMemberSchema = z.object(memberFields).partial({ shortName: true, email: true, state: true }).strict();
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

const serializeMember = (row: WorkMember, selfMemberId: string, groups: ReadonlyMap<string, string[]>) => ({
  id: row.id,
  name: row.name,
  shortName: row.shortName,
  email: row.email,
  role: row.role,
  state: row.state,
  position: row.position,
  isSelf: row.id === selfMemberId,
  groups: groups.get(row.id) ?? [],
  version: row.version,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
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

export function createMember(userId: string, input: z.infer<typeof createMemberSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const organisation = await organisationOf(tx);
    const last = await tx.workMember.findFirst({ where: { organisationId: organisation.id }, orderBy: { position: 'desc' }, select: { position: true } });
    const data = { name: input.name, shortName: input.shortName ?? null, email: input.email ?? null, role: input.role, state: input.state ?? 'active' };
    const row = await tx.workMember.create({ data: { ...data, organisationId: organisation.id, position: (last?.position ?? -1) + 1 } });
    await logChanges(tx, registerId, 'member', '', null, data);
    return serializeMember(row, selfOf(selfMemberId), new Map());
  });
}

const SELF_MEMBER = 'È il membro che usa questo archivio: resta titolare, non lascia lo studio e non si elimina.';

export function updateMember(userId: string, id: string, input: z.infer<typeof updateMemberSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const self = selfOf(selfMemberId);
    const row = await liveMember(tx, id);
    assertVersion(row.version, input.version);
    const { version: _version, ...patch } = input;
    const diff = changedFields(row, patch);
    if (row.id === self && (diff.state === 'left' || (diff.role !== undefined && diff.role !== 'owner'))) throw new AppError(409, SELF_MEMBER, 'self_member');
    // The self member the step made up, named by the lawyer: there is nothing left to claim.
    const settled = row.id === self && row.claimPending && diff.name !== undefined ? { claimPending: false } : {};
    if (Object.keys(diff).length > 0) {
      assertUpdated((await tx.workMember.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, ...settled, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'member', '', row, { ...diff, ...settled });
    }
    return serializeMember(await tx.workMember.findUniqueOrThrow({ where: { id: row.id } }), self, await groupsOfMembers(tx));
  });
}

/** Whether a row names the member: a practice, an event, a task, a diary entry, a rule or a change, in the trash or not. */
async function memberIsNamed(tx: WorkTx, id: string): Promise<boolean> {
  const counts = await Promise.all([
    tx.workPractice.count({ where: { OR: [{ responsibleMemberId: id }, { collaboratorMemberId: id }] } }),
    tx.workEvent.count({ where: { responsibleMemberId: id } }),
    tx.task.count({ where: { workAssigneeMemberId: id } }),
    tx.workDiaryEntry.count({ where: { authorMemberId: id } }),
    tx.workRule.count({ where: { validatedByMemberId: id } }),
    tx.workChange.count({ where: { authorMemberId: id } }),
  ]);
  return counts.some((count) => count > 0);
}

export function trashMember(userId: string, id: string, version: number) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const row = await liveMember(tx, id);
    assertVersion(row.version, version);
    if (row.id === selfOf(selfMemberId)) throw new AppError(409, SELF_MEMBER, 'self_member');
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
 * «Quale di questi nomi sei tu?» (spec §4): the lawyer says that this member is him. The member takes the account and
 * becomes the owner; the self member the step had made up is merged into it (what named it names this one) and goes
 * to the trash. Only while the self member is still to be claimed: a second claim is refused (409 `self_member`).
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
    if (row.userId !== null) throw new AppError(409, 'Questo membro usa già un altro archivio.', 'self_member');
    // What named the made-up member names the claimed one. The planner's `assigneeId` is the account's and stays.
    const moved = { from: self.id, to: row.id };
    await tx.workPractice.updateMany({ where: { responsibleMemberId: moved.from }, data: { responsibleMemberId: moved.to, version: { increment: 1 } } });
    await tx.workPractice.updateMany({ where: { collaboratorMemberId: moved.from }, data: { collaboratorMemberId: moved.to, version: { increment: 1 } } });
    await tx.workEvent.updateMany({ where: { responsibleMemberId: moved.from }, data: { responsibleMemberId: moved.to, version: { increment: 1 } } });
    await tx.workDiaryEntry.updateMany({ where: { authorMemberId: moved.from }, data: { authorMemberId: moved.to, version: { increment: 1 } } });
    await tx.workRule.updateMany({ where: { validatedByMemberId: moved.from }, data: { validatedByMemberId: moved.to, version: { increment: 1 } } });
    await tx.workChange.updateMany({ where: { authorMemberId: moved.from }, data: { authorMemberId: moved.to } });
    await tx.task.updateMany({ where: { workAssigneeMemberId: moved.from }, data: { workAssigneeMemberId: moved.to } });
    // Its groups: the ones the claimed member is not in already.
    const inGroups = new Set((await tx.workGroupMember.findMany({ where: { memberId: moved.to, deletedAt: null }, select: { groupId: true } })).map((link) => link.groupId));
    const deletedAt = new Date();
    for (const link of await tx.workGroupMember.findMany({ where: { memberId: moved.from, deletedAt: null }, select: { id: true, groupId: true } })) {
      if (inGroups.has(link.groupId)) await tx.workGroupMember.update({ where: { id: link.id }, data: { deletedAt, version: { increment: 1 } } });
      else await tx.workGroupMember.update({ where: { id: link.id }, data: { memberId: moved.to, version: { increment: 1 } } });
    }
    // The account is one member's (a unique index): it leaves the made-up one first.
    assertUpdated((await tx.workMember.updateMany({ where: { id: self.id, version: self.version }, data: { userId: null, claimPending: false, deletedAt, version: { increment: 1 } } })).count);
    assertUpdated((await tx.workMember.updateMany({ where: { id: row.id, version: row.version }, data: { userId, role: 'owner', version: { increment: 1 } } })).count);
    // The claim itself is the claimed member's doing, like everything the lawyer writes from here on.
    writeFromNowAs(row.id);
    await logChanges(tx, registerId, 'member', '', self, { userId: null, claimPending: false, deletedAt });
    await logChanges(tx, registerId, 'member', '', row, { userId, role: 'owner' });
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
async function serializeGroups(tx: WorkTx, organisationId: string) {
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
 * left out (409 `group_in_use`).
 */
export function putGroups(userId: string, input: z.infer<typeof putGroupsSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const organisation = await organisationOf(tx);
    const live = await tx.workGroup.findMany({ where: { organisationId: organisation.id, deletedAt: null } });
    const byId = new Map(live.map((row) => [row.id, row]));
    const memberIds = new Set((await tx.workMember.findMany({ where: { organisationId: organisation.id, deletedAt: null }, select: { id: true } })).map((member) => member.id));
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
