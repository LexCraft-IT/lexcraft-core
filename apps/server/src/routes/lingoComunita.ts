import { LingoCardFormato, LingoCardTipo, LingoMateria, type Prisma } from '../lib/db';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { readAuthors } from '../forum/profiles';
import { withDailyLimit } from '../forum/limits';
import { REPORT_REASONS } from '../forum/reportReasons';
import { moderatesSubject, readRoles } from '../forum/roles';
import { hasNoNul } from '../lingo/noNul';
import { readValidationCounts } from '../lingo/validationCounts';
import { PUBLIC_INCLUDE, PUBLIC_STATES, publicView, publicWhere, type PublicCardRow } from '../lingo/community';

/**
 * The community's cards (T209, spec 2026-12-19-learn-community-cards-design §4.2–§4.3): the public list and page,
 * and what everyone signed in does with a card — vote it useful or not, report it, add it to their review.
 *
 * The user's own session only: none of these routes is in the delegated table, so a connected application reads
 * nothing here (a reader's votes and additions are theirs, and the authors' names are the Forum's). Every write
 * locks the card first and reads its state after the lock: a card hidden, withdrawn or deleted meanwhile is refused.
 */
const router = Router();
router.use(authenticate);
router.param('id', (_req, _res, next, id: string) => next(hasNoNul(id) ? undefined : new AppError(404, 'Scheda non trovata.')));

const text = z.string().trim().min(1).max(100).refine(hasNoNul, { message: 'Il testo contiene un carattere non valido.' });
const listSchema = z.object({
  materia: z.nativeEnum(LingoMateria).optional(),
  formato: z.nativeEnum(LingoCardFormato).optional(),
  tipo: z.nativeEnum(LingoCardTipo).optional(),
  stato: z.enum(['proposta', 'validata']).optional(),
  normaKey: z.string().max(100).regex(/^[a-z0-9]+(_[a-z0-9]+)*$/).optional(),
  decisionKey: z.string().min(1).max(300).refine(hasNoNul).optional(),
  q: text.optional(),
  ordine: z.enum(['recenti', 'votate']).default('recenti'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const voteSchema = z.object({ valore: z.union([z.literal(1), z.literal(-1), z.literal(0)]) }).strict();
const reportSchema = z
  .object({ motivo: z.enum(REPORT_REASONS), dettagli: z.string().trim().max(1000).refine(hasNoNul, { message: 'Il testo contiene un carattere non valido.' }).optional() })
  .strict();

const NOT_FOUND = () => new AppError(404, 'Scheda non trovata.');

/** What the reader did with these cards: their votes and the ones they added to their review. */
async function readerState(userId: string, cardIds: string[]) {
  const [votes, added] = await Promise.all([
    prisma.lingoVotoComunita.findMany({ where: { utenteId: userId, cardId: { in: cardIds } }, select: { cardId: true, valore: true } }),
    prisma.lingoSchedaAggiunta.findMany({ where: { utenteId: userId, cardId: { in: cardIds } }, select: { cardId: true } }),
  ]);
  return { userId, votes: new Map(votes.map((v) => [v.cardId, v.valore])), added: new Set(added.map((a) => a.cardId)) };
}

async function views(userId: string, cards: PublicCardRow[]) {
  const ids = cards.map((c) => c.id);
  const [authors, me, countsOf] = await Promise.all([readAuthors(prisma, cards.map((c) => c.autoreId)), readerState(userId, ids), readValidationCounts(prisma, ids)]);
  return cards.map((card) => publicView(card, authors, me, countsOf(card.id)));
}

router.get('/', async (req, res) => {
  const { materia, formato, tipo, stato, normaKey, decisionKey, q, ordine, limit, offset } = listSchema.parse(req.query);
  const where: Prisma.LingoCardWhereInput = {
    AND: [
      publicWhere(),
      ...(stato ? [{ stato: stato === 'proposta' ? ('PROPOSTA_COMMUNITY' as const) : ('VALIDATA' as const) }] : []),
      ...(materia ? [{ materia }] : []),
      ...(formato ? [{ formato }] : []),
      ...(tipo ? [{ tipo }] : []),
      ...(normaKey ? [{ ancore: { some: { normaKey } } }] : []),
      ...(decisionKey ? [{ sentenze: { some: { decisionKey } } }] : []),
      ...(q ? [{ OR: [{ istituto: { contains: q, mode: 'insensitive' as const } }, { domanda: { contains: q, mode: 'insensitive' as const } }] }] : []),
    ],
  };
  const orderBy: Prisma.LingoCardOrderByWithRelationInput[] =
    ordine === 'votate' ? [{ punteggio: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] : [{ createdAt: 'desc' }, { id: 'desc' }];
  const cards = await prisma.lingoCard.findMany({ where, include: PUBLIC_INCLUDE, orderBy, take: limit + 1, skip: offset });
  res.json({ cards: await views(req.user!.id, cards.slice(0, limit)), nextOffset: cards.length > limit ? offset + limit : null });
});

router.get('/:id', async (req, res) => {
  const me = req.user!.id;
  const card = await prisma.lingoCard.findUnique({ where: { id: req.params.id }, include: PUBLIC_INCLUDE });
  if (!card) throw NOT_FOUND();
  const isPublic = PUBLIC_STATES.includes(card.stato) && card.nascostaIl === null;
  // A hidden or private card: its author reads it, and a moderator of its subject reads a hidden one (§4.2, §4.7).
  if (!isPublic && card.autoreId !== me) {
    const moderator = card.nascostaIl !== null && PUBLIC_STATES.includes(card.stato) && moderatesSubject(await readRoles(prisma, me), card.materia);
    if (!moderator) throw NOT_FOUND();
  }
  const [view] = await views(me, [card]);
  res.json(view);
});

/**
 * Locks the card and checks it is public and not the caller's: what a vote, a report and an addition need. A card
 * the caller wrote answers 409 with `own`, so that each route says it in its own words.
 */
async function lockPublic(tx: Prisma.TransactionClient, cardId: string, userId: string, own: string) {
  const locked = await tx.$queryRaw<{ autore_id: string | null; stato: string; nascosta_il: Date | null }[]>`
    SELECT autore_id, stato, nascosta_il FROM lingo_cards WHERE id = ${cardId} FOR UPDATE`;
  if (locked.length !== 1 || !(PUBLIC_STATES as string[]).includes(locked[0].stato) || locked[0].nascosta_il !== null) throw NOT_FOUND();
  if (locked[0].autore_id === userId) throw new AppError(409, own);
}

router.put('/:id/voto', async (req, res) => {
  const { valore } = voteSchema.parse(req.body);
  const me = req.user!.id;
  const out = await withDailyLimit('vote', me, () =>
    prisma.$transaction(async (tx) => {
      await lockPublic(tx, req.params.id, me, 'Non si vota una scheda propria.');
      const key = { cardId_utenteId: { cardId: req.params.id, utenteId: me } };
      if (valore === 0) await tx.lingoVotoComunita.deleteMany({ where: { cardId: req.params.id, utenteId: me } });
      else await tx.lingoVotoComunita.upsert({ where: key, create: { cardId: req.params.id, utenteId: me, valore }, update: { valore } });
      // The trigger moved the score in this transaction: read it after the vote.
      const { punteggio } = await tx.lingoCard.findUniqueOrThrow({ where: { id: req.params.id }, select: { punteggio: true } });
      return { punteggio, mioVoto: valore };
    }),
  );
  res.json(out);
});

router.post('/:id/segnala', async (req, res) => {
  const { motivo, dettagli } = reportSchema.parse(req.body);
  const me = req.user!.id;
  await withDailyLimit('report', me, () =>
    prisma.$transaction(async (tx) => {
      await lockPublic(tx, req.params.id, me, 'Non si segnala una scheda propria: puoi ritirarla o toglierla.');
      if (await tx.lingoSegnalazioneCard.findFirst({ where: { cardId: req.params.id, utenteId: me }, select: { id: true } })) {
        throw new AppError(409, 'Hai già segnalato questa scheda: i moderatori la stanno esaminando.');
      }
      const card = await tx.lingoCard.findUniqueOrThrow({ where: { id: req.params.id }, select: { istituto: true, domanda: true, risposta: true, spiegazione: true } });
      // The text as it was when reported (the Forum's rule): the moderator reads what was reported, not a later edit.
      const testoSegnalato = [card.istituto, card.domanda, card.risposta, card.spiegazione].filter(Boolean).join('\n\n');
      await tx.lingoSegnalazioneCard.create({ data: { cardId: req.params.id, utenteId: me, motivo, dettagli: dettagli || null, testoSegnalato } });
    }),
  );
  res.status(201).json({ segnalata: true });
});

router.post('/:id/aggiungi', async (req, res) => {
  const me = req.user!.id;
  await prisma.$transaction(async (tx) => {
    await lockPublic(tx, req.params.id, me, 'Le tue schede sono già nel tuo ripasso.');
    await tx.lingoSchedaAggiunta.createMany({ data: [{ utenteId: me, cardId: req.params.id }], skipDuplicates: true });
  });
  res.json({ aggiunta: true });
});

// Taking a card out of one's review: always allowed, whatever the card's state (a hidden card leaves by itself).
router.delete('/:id/aggiungi', async (req, res) => {
  await prisma.lingoSchedaAggiunta.deleteMany({ where: { utenteId: req.user!.id, cardId: req.params.id } });
  res.json({ aggiunta: false });
});

export default router;
