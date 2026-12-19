import type { LingoCardStato, LingoMateria, Prisma } from '../lib/db';
import { PUBLIC_STATES } from '../lingo/community';
import { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { parseItalian } from '../forum/parseItalian';
import { maybeSweepCommunity } from '../forum/sweep';
import { logModeration } from '../forum/moderationLog';
import { moderatesSubject, requireModerator, requireModeratorOf } from '../forum/roles';
import { REPORT_REASONS } from '../forum/reportReasons';
import { parsePaging } from './articleDiscussionController';
import { CARD_INCLUDE, serialize } from '../lingo/serializeCard';

// The moderation of Learn's community cards (T209, spec 2026-12-19-learn-community-cards-design §4.7): the Forum's
// moderators, the Forum's reasons and log, one decision per reported card. Kept beside the glosse's routes, not in
// their queue, so that the glosse's moderation screen reads what it always read. A subject's moderators moderate its
// cards; a card gone for good belongs to the whole Community's moderators. Reporters are never named.

const reasonSchema = z.string({ message: 'Il motivo è obbligatorio' }).trim().min(3, 'Il motivo deve avere almeno 3 caratteri')
  .max(1000, 'Il motivo può avere al massimo 1000 caratteri');
const categorySchema = z.enum(REPORT_REASONS, { message: 'La categoria non è valida' });
const queueSchema = z.object({
  status: z.enum(['pending', 'resolved', 'dismissed'], { message: 'Lo stato deve essere «pending», «resolved» o «dismissed»' }).default('pending'),
});
const resolveSchema = z.object({
  action: z.enum(['hide', 'dismiss'], { message: 'L’azione deve essere «hide» o «dismiss»' }),
  category: categorySchema.optional(),
  reason: reasonSchema,
}, { message: 'La richiesta non è valida' }).superRefine((b, ctx) => {
  if (b.action === 'hide' && !b.category) ctx.addIssue({ code: 'custom', message: 'Per nascondere serve una categoria' });
});
const moderateSchema = z.object({
  hidden: z.boolean({ message: 'Indica se la scheda va nascosta' }),
  category: categorySchema.optional(),
  reason: reasonSchema,
}, { message: 'La richiesta non è valida' }).superRefine((b, ctx) => {
  if (b.hidden && !b.category) ctx.addIssue({ code: 'custom', message: 'Per nascondere serve una categoria' });
});

/** Locks the card and checks the moderator's subject; null when the card is gone for good (then the whole Community's). */
async function lockCardFor(tx: Prisma.TransactionClient, cardId: string, roles: Awaited<ReturnType<typeof requireModerator>>) {
  const locked = await tx.$queryRaw<{ materia: LingoMateria; stato: LingoCardStato; nascosta_il: Date | null }[]>`
    SELECT materia, stato, nascosta_il FROM lingo_cards WHERE id = ${cardId} FOR UPDATE`;
  requireModeratorOf(roles, locked[0]?.materia ?? null);
  return locked[0] ?? null;
}

/** The reports of a status, one group per card, oldest first, with the card whole (hidden or not) and each copy. */
export const listCardReports = async (req: Request, res: Response) => {
  const roles = await requireModerator(prisma, req.user!.id);
  const { status } = parseItalian(queueSchema, req.query);
  const { page, limit } = parsePaging(req.query);
  await maybeSweepCommunity();
  const reports = await prisma.lingoSegnalazioneCard.findMany({
    where: { stato: status },
    select: { cardId: true, motivo: true, dettagli: true, stato: true, createdAt: true, testoSegnalato: true, risoltaIl: true, notaRisoluzione: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const cardIds = [...new Set(reports.map((r) => r.cardId))];
  const cards = await prisma.lingoCard.findMany({ where: { id: { in: cardIds } }, include: CARD_INCLUDE });
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const visible = cardIds.filter((id) => {
    const card = cardOf.get(id);
    return card ? moderatesSubject(roles, card.materia) : roles.isModerator;
  });
  const slice = visible.slice((page - 1) * limit, page * limit);
  res.json({
    data: slice.map((cardId) => {
      const card = cardOf.get(cardId);
      return {
        cardId,
        deleted: !card,
        materia: card?.materia ?? null,
        card: card ? { ...serialize(card), punteggio: card.punteggio } : null,
        reports: reports.filter((r) => r.cardId === cardId).map(({ cardId: _id, ...r }) => r),
      };
    }),
    pagination: { page, limit, total: visible.length, pages: Math.ceil(visible.length / limit) },
  });
};

/**
 * One decision per reported card: closes its pending reports, hides it or not, and logs it. On a card gone for good
 * only dismissing is possible. A card already hidden keeps its first category.
 */
export const resolveCardReports = async (req: Request, res: Response) => {
  const body = parseItalian(resolveSchema, req.body);
  const actorId = req.user!.id;
  const cardId = req.params.cardId;
  await maybeSweepCommunity();
  const outcome = await prisma.$transaction(async (tx) => {
    const roles = await requireModerator(tx, actorId);
    const card = await lockCardFor(tx, cardId, roles);
    const pending = { cardId, stato: 'pending' };
    if (!(await tx.lingoSegnalazioneCard.findFirst({ where: pending, select: { id: true } }))) {
      throw new AppError(404, 'Nessuna segnalazione aperta su questa scheda');
    }
    if (body.action === 'hide') {
      if (!card) throw new AppError(409, 'La scheda non c’è più: si può solo archiviare la segnalazione');
      if (!card.nascosta_il) {
        await tx.lingoCard.update({ where: { id: cardId }, data: { nascostaIl: new Date(), nascostaMotivo: body.category! } });
      }
    }
    const stato = body.action === 'hide' ? 'resolved' : 'dismissed';
    const { count } = await tx.lingoSegnalazioneCard.updateMany({
      where: pending, data: { stato, risoltaIl: new Date(), risoltaDaId: actorId, notaRisoluzione: body.reason },
    });
    if (count === 0) throw new AppError(404, 'Nessuna segnalazione aperta su questa scheda');
    await logModeration(tx, body.action === 'hide'
      ? { actorId, action: 'hide', targetKind: 'card', targetId: cardId, reason: body.reason }
      : { actorId, action: 'dismiss', targetKind: 'report', targetId: `card:${cardId}`, reason: body.reason });
    return { closed: count, status: stato };
  });
  res.json(outcome);
};

/**
 * Hides a card or shows it again («mostra di nuovo», §4.7), with a reason in the log. Hiding reaches a public card or
 * one that was reported, never someone's private draft; showing again works on any hidden card (one hidden, then
 * withdrawn by its author, too). The answer carries the card's text only when it is public: a moderator learns
 * nothing of a private card from here.
 */
export const moderateCard = async (req: Request, res: Response) => {
  const body = parseItalian(moderateSchema, req.body);
  const actorId = req.user!.id;
  const cardId = req.params.cardId;
  const card = await prisma.$transaction(async (tx) => {
    const roles = await requireModerator(tx, actorId);
    const locked = await lockCardFor(tx, cardId, roles);
    if (!locked) throw new AppError(404, 'Scheda non trovata');
    if (body.hidden && !PUBLIC_STATES.includes(locked.stato)
      && !(await tx.lingoSegnalazioneCard.findFirst({ where: { cardId }, select: { id: true } }))) {
      throw new AppError(404, 'Scheda non trovata');
    }
    if (body.hidden === (locked.nascosta_il !== null)) {
      throw new AppError(409, body.hidden ? 'La scheda è già nascosta' : 'La scheda è già visibile');
    }
    const updated = await tx.lingoCard.update({
      where: { id: cardId },
      data: body.hidden ? { nascostaIl: new Date(), nascostaMotivo: body.category! } : { nascostaIl: null, nascostaMotivo: null },
      include: CARD_INCLUDE,
    });
    await logModeration(tx, { actorId, action: body.hidden ? 'hide' : 'unhide', targetKind: 'card', targetId: cardId, reason: body.reason });
    return updated;
  });
  res.json(PUBLIC_STATES.includes(card.stato) ? { ...serialize(card), punteggio: card.punteggio } : { id: card.id, nascosta: serialize(card).nascosta });
};
