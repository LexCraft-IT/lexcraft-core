import type { Prisma } from '../lib/db';

// The author's appeal to the owners against a hiding (spec 2026-11-14-forum-community-server-design §C,
// D-267): what the moderation routes and a glossa's page need of it.

/** What the author reads of an appeal closed because a moderator showed the item again. */
export const SHOWN_AGAIN = 'Il contributo è stato ripristinato';

/**
 * Showing an item again, by any route, closes its pending appeal as upheld, in the act's transaction. The
 * moderator's free reason stays in the log, which only moderators and owners read (it may name who
 * reported): the author reads a fixed note.
 */
export async function closeAppealsShown(tx: Pick<Prisma.TransactionClient, 'forumAppeal'>, kind: 'thread' | 'comment', itemId: string, actorId: string) {
  await tx.forumAppeal.updateMany({
    where: { targetKind: kind, targetId: itemId, status: 'pending' },
    data: { status: 'upheld', decidedAt: new Date(), decidedById: actorId, decisionNote: SHOWN_AGAIN },
  });
}

/** What a page reads of an appeal. */
export type AppealRow = { targetKind: string; targetId: string; status: string; createdAt: Date; decisionNote: string | null };

/**
 * What a hidden item's notice says of the author's appeal, the latest since it was last hidden: its state and, to
 * the author alone (`own`), the reason the owners gave for rejecting it.
 */
export function appealStateOf(
  appeals: AppealRow[],
  kind: 'thread' | 'comment',
  item: { id: string; isHidden: boolean; hiddenAt: Date | null },
  own: boolean,
): { appeal: 'pending' | 'rejected' | null; appealReason?: string | null } {
  if (!item.isHidden) return { appeal: null };
  const latest = appeals
    .filter(appeal => appeal.targetKind === kind && appeal.targetId === item.id && (!item.hiddenAt || appeal.createdAt >= item.hiddenAt))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (latest?.status === 'rejected') return { appeal: 'rejected', ...(own ? { appealReason: latest.decisionNote } : {}) };
  return { appeal: latest?.status === 'pending' ? 'pending' : null };
}

type Decided = { targetKind: string; targetId: string; status: string; decidedAt: Date | null; decisionNote: string | null };

/**
 * The decision an `appeal` notification tells of: of the person's decided appeals on that item, the one decided
 * nearest to it (the two are written in one transaction, and an item may be hidden and appealed again).
 */
export function decisionToldBy(decided: Decided[], notification: { threadId: string; commentId: string | null; createdAt: Date }) {
  const kind = notification.commentId === null ? 'thread' : 'comment';
  const targetId = notification.commentId ?? notification.threadId;
  const distance = (appeal: Decided) => Math.abs(appeal.decidedAt!.getTime() - notification.createdAt.getTime());
  const nearest = decided
    .filter(appeal => appeal.targetKind === kind && appeal.targetId === targetId && appeal.decidedAt !== null)
    .sort((a, b) => distance(a) - distance(b))[0];
  return nearest ? { status: nearest.status, reason: nearest.decisionNote } : null;
}
