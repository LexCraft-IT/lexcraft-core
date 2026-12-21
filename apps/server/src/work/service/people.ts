import { AppError } from '../../middleware/errorHandler';
import type { MemberRef, MemberState } from '../contract';
import type { WorkTx } from './common';

/**
 * The firm's people as the other rows carry them (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md
 * §3.3, §7): a practice's responsible, an event's, a diary entry's author are members, and an answer names each as a
 * `MemberRef`. One small read per request gives the serializers every member and group by id.
 */

export type { MemberRef } from '../contract';
export type GroupRef = { id: string; name: string };
/** The firm's members and groups, by id. */
export type People = { members: ReadonlyMap<string, MemberRef>; groups: ReadonlyMap<string, GroupRef> };

/**
 * Every member and group of the file, by id, trashed ones included: a row may still name one. A firm has tens of
 * members, not thousands.
 */
export async function loadPeople(tx: WorkTx): Promise<People> {
  const members = await tx.workMember.findMany({ select: { id: true, name: true, shortName: true, state: true } });
  const groups = await tx.workGroup.findMany({ select: { id: true, name: true } });
  // The state is one of the three the table's CHECK allows.
  return { members: new Map(members.map((member) => [member.id, { ...member, state: member.state as MemberState }])), groups: new Map(groups.map((group) => [group.id, group])) };
}

export const memberRef = (people: People, id: string | null): MemberRef | null => (id === null ? null : (people.members.get(id) ?? null));
export const groupRef = (people: People, id: string | null): GroupRef | null => (id === null ? null : (people.groups.get(id) ?? null));

/**
 * A member a write gives a row: it exists, and it has not left the firm. A row that already names the member keeps
 * it, whatever became of it: the history is not rewritten by saving a card.
 */
export async function assertAssignable(tx: WorkTx, id: string | null | undefined, current: string | null): Promise<void> {
  if (id === undefined || id === null || id === current) return;
  const row = await tx.workMember.findFirst({ where: { id, deletedAt: null }, select: { state: true } });
  if (!row) throw new AppError(400, 'Il membro indicato non esiste.');
  if (row.state === 'left') throw new AppError(400, 'Il membro indicato ha lasciato lo studio.');
}

export const MEMBERS_PENDING = 'Lo studio non è ancora impostato in questo archivio: chiudere e riaprire LexCraft.';

/** The session's member, where a write needs one (409 `members_pending` on a file the members step has not been through). */
export function selfOf(selfMemberId: string | null): string {
  if (selfMemberId === null) throw new AppError(409, MEMBERS_PENDING, 'members_pending');
  return selfMemberId;
}
