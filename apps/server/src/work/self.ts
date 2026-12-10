import type { WorkTx } from './service/common';
import { LOCAL_ACCOUNT_NAME, UNNAMED_SELF, cleanName, nameKey } from './names';

/**
 * The self member (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §3.2): the member that holds
 * the session's account. It exists for every account once the members step has run on the file: the step makes it for
 * the profile it runs for, and this makes it for any other account that opens Work afterwards (the desktop app has
 * one profile; a file with several is a test's).
 *
 * Null before the step has run: the file has no organisation yet, and no change is anybody's.
 */
export async function ensureSelfMember(tx: WorkTx, userId: string): Promise<string | null> {
  const member = await tx.workMember.findUnique({ where: { userId }, select: { id: true, deletedAt: true, state: true } });
  if (member) {
    // The account's member is live and in the firm, whatever happened to its row: no route trashes it or makes it
    // leave, and if anything else did, the account is not left writing as a member that is gone.
    if (member.deletedAt !== null || member.state !== 'active') {
      await tx.workMember.update({ where: { id: member.id }, data: { deletedAt: null, state: 'active', version: { increment: 1 } } });
    }
    return member.id;
  }
  if (!(await tx.workUpgrade.findUnique({ where: { name: 'members_from_names' }, select: { id: true } }))) return null;
  const organisation = await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  if (!organisation) return null;
  const account = await tx.user.findUnique({ where: { id: userId }, select: { username: true } });
  const written = cleanName(account?.username);
  const name = written !== null && nameKey(written) !== nameKey(LOCAL_ACCOUNT_NAME) ? written : UNNAMED_SELF;
  const position = await tx.workMember.count({ where: { organisationId: organisation.id } });
  return (await tx.workMember.create({ data: { organisationId: organisation.id, name, role: 'owner', state: 'active', userId, position }, select: { id: true } })).id;
}
