import type { Prisma } from '../lib/db';
import { leggiSoglie } from './validationSettings';

/**
 * What the validators said about a card, in numbers (spec 2026-12-23-ai-generated-label-design §2): how many approve it,
 * how many approvals validate it (the stored threshold), how many ask to improve it or judge it wrong. Never who voted.
 * Not answered by the validators' queue, where it would lead the vote.
 */
export interface ValidationCounts {
  favorevoli: number;
  soglia: number;
  migliorabili: number;
  errate: number;
}

/** The counts of these cards, read together with the threshold in force; a card with no vote has zeros. */
export async function readValidationCounts(db: Prisma.TransactionClient, cardIds: string[]): Promise<(cardId: string) => ValidationCounts> {
  if (cardIds.length === 0) return () => ({ favorevoli: 0, soglia: 0, migliorabili: 0, errate: 0 });
  const [soglie, rows] = await Promise.all([
    leggiSoglie(db),
    db.lingoValidazioneCard.groupBy({ by: ['cardId', 'giudizio'], where: { cardId: { in: cardIds } }, _count: { _all: true } }),
  ]);
  const count = new Map(rows.map((row) => [`${row.cardId}|${row.giudizio}`, row._count._all]));
  const of = (cardId: string, giudizio: string) => count.get(`${cardId}|${giudizio}`) ?? 0;
  return (cardId) => ({
    favorevoli: of(cardId, 'APPROVATA'),
    soglia: soglie.approvazioni,
    migliorabili: of(cardId, 'MIGLIORABILE'),
    errate: of(cardId, 'ERRATA'),
  });
}
