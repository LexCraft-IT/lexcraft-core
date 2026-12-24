import type { Prisma } from '../lib/db';

/** What a card is read with wherever a route answers it: its norm anchors and its decisions (T209). */
export const CARD_INCLUDE = { ancore: true, sentenze: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } satisfies Prisma.LingoCardInclude;

export type CardRow = Prisma.LingoCardGetPayload<{ include: typeof CARD_INCLUDE }>;

/** A card as the routes answer it; the connected application's id never leaves the server. */
export const serialize = (card: CardRow) => ({
  id: card.id,
  materia: card.materia,
  istituto: card.istituto,
  tipo: card.tipo,
  // How it is asked (T209): `vero` is set exactly for a true/false card.
  formato: card.formato,
  vero: card.vero,
  domanda: card.domanda,
  risposta: card.risposta,
  spiegazione: card.spiegazione,
  stato: card.stato,
  // Hidden by a moderator (T209): its author sees why; the card is out of the public list and of others' review.
  nascosta: card.nascostaIl ? { il: card.nascostaIl, motivo: card.nascostaMotivo } : null,
  createdAt: card.createdAt,
  updatedAt: card.updatedAt,
  // Which connected application wrote the card; the client's id stays on the server.
  origine: card.createdByClientId ? { clientName: card.createdByClientName } : null,
  // Written with AI (spec 2026-12-23): on every read of a card, validated or not.
  generataConIa: card.generataConIa,
  ancore: card.ancore.map((a) => ({ normaKey: a.normaKey, articleId: a.articleId, urn: a.urn, isPrimary: a.isPrimary })),
  sentenze: card.sentenze.map((s) => ({ decisionKey: s.decisionKey, etichetta: s.etichetta })),
});
