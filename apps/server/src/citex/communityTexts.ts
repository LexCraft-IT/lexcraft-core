/**
 * Which texts of a glossa and its replies are public, read inside the transaction that changes it, for
 * `CitationEffects` (community.ts). A glossa hidden by moderation takes its replies out of sight with it, so hiding
 * one forgets all the texts under it and showing it again registers the visible ones; a reply is public while it
 * is visible and its glossa is not hidden. An emptied text is '' and is nothing.
 */
import type { Prisma } from '../lib/db';
import type { CitationEffects } from './community';

type Tx = Prisma.TransactionClient;

/**
 * The same rule as the three functions below, as a database filter, for the code that reads every public text at once
 * (the one-off command and the nightly comparison): a glossa that is not hidden nor emptied, and a reply or a comment
 * that is neither, under a glossa that is not hidden. An emptied glossa's replies stay public, its own text is ''.
 */
export const PUBLIC_THREAD = { isHidden: false, deletedAt: null, body: { not: '' } } satisfies Prisma.ArticleThreadWhereInput;
export const PUBLIC_REPLY = {
  isHidden: false, deletedAt: null, body: { not: '' }, thread: { isHidden: false },
} satisfies Prisma.ArticleCommentWhereInput;

const isVisible = (item: { isHidden: boolean; deletedAt: Date | null }): boolean => !item.isHidden && item.deletedAt === null;

async function readThread(tx: Tx, threadId: string) {
  return tx.articleThread.findUnique({
    where: { id: threadId },
    select: { body: true, isHidden: true, deletedAt: true, comments: { select: { body: true, isHidden: true, deletedAt: true } } },
  });
}

/** Every text of a glossa and its replies leaves (the glossa is hidden, or gone). */
export async function forgetThreadTexts(tx: Tx, effects: CitationEffects, threadId: string): Promise<void> {
  const thread = await readThread(tx, threadId);
  if (!thread) return;
  effects.forget(thread.body);
  for (const comment of thread.comments) effects.forget(comment.body);
}

/** The glossa is shown again: its own text and its visible replies' are public. */
export async function registerThreadTexts(tx: Tx, effects: CitationEffects, threadId: string): Promise<void> {
  const thread = await readThread(tx, threadId);
  if (!thread || thread.isHidden) return;
  if (isVisible(thread)) effects.register(thread.body);
  for (const comment of thread.comments) if (isVisible(comment)) effects.register(comment.body);
}

/** A reply or a comment is shown again: public only if its glossa is. */
export async function registerCommentText(tx: Tx, effects: CitationEffects, commentId: string): Promise<void> {
  const comment = await tx.articleComment.findUnique({
    where: { id: commentId },
    select: { body: true, isHidden: true, deletedAt: true, thread: { select: { isHidden: true } } },
  });
  if (comment && isVisible(comment) && !comment.thread.isHidden) effects.register(comment.body);
}
