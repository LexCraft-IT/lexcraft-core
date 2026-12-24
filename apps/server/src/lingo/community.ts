import type { LingoCardStato, Prisma } from '../lib/db';
import { userView, type Authors } from '../forum/views';
import { serialize, type CardRow } from './serializeCard';
import type { ValidationCounts } from './validationCounts';

/**
 * The community's cards (T209, spec 2026-12-19-learn-community-cards-design §4.2): what everyone signed in may read.
 * A proposal is public at once (the owner's answer 1), a validated card stays public; a card a moderator hid is not.
 */
export const PUBLIC_STATES: LingoCardStato[] = ['PROPOSTA_COMMUNITY', 'VALIDATA'];

export const publicWhere = (): Prisma.LingoCardWhereInput => ({ stato: { in: PUBLIC_STATES }, nascostaIl: null });

/** What a public card is read with: its sources, and the version of the notice it was proposed under. */
export const PUBLIC_INCLUDE = {
  ancore: true,
  sentenze: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  propostaTesto: { select: { versione: true, corpo: true } },
  autore: { select: { id: true, username: true } },
} satisfies Prisma.LingoCardInclude;

export type PublicCardRow = Prisma.LingoCardGetPayload<{ include: typeof PUBLIC_INCLUDE }>;

/** What the reader is told in place of a name the v1 notice did not announce (§4.4c). */
export const NAME_NOT_SHOWN = 'autore non indicato';

/**
 * The licence a card was proposed under, read from the notice's own words: the version the author accepted binds the
 * card, whatever came after (§3.4). Null when the notice names neither.
 */
export function licenceOf(corpo: string | null | undefined): 'CC BY 4.0' | 'CC BY-SA 4.0' | null {
  if (!corpo) return null;
  if (corpo.includes('CC BY-SA 4.0')) return 'CC BY-SA 4.0';
  if (corpo.includes('CC BY 4.0')) return 'CC BY 4.0';
  return null;
}

/**
 * The author as a public card shows them (§4.2, §4.4c): the Forum's view of the person, or nobody's name when the
 * card was proposed under the first notice, which did not say the name would be shown.
 */
export function authorOf(card: PublicCardRow, authors: Authors) {
  if (card.autore && (card.propostaTesto?.versione ?? 1) < 2) {
    return { id: null, name: NAME_NOT_SHOWN, identity: 'hidden', qualification: null, score: null, username: NAME_NOT_SHOWN };
  }
  return userView(card.autore, authors);
}

/** A public card for a reader: the card, its author and licence, its score, and what the reader did with it. */
export function publicView(
  card: PublicCardRow,
  authors: Authors,
  me: { userId: string; votes: ReadonlyMap<string, number>; added: ReadonlySet<string> },
  validazione: ValidationCounts,
) {
  const { propostaTesto, autore: _autore, ...row } = card;
  return {
    ...serialize(row as CardRow),
    autore: authorOf(card, authors),
    licenza: licenceOf(propostaTesto?.corpo),
    // The validators' votes, counted: apart from the community's score.
    validazione,
    punteggio: card.punteggio,
    mioVoto: me.votes.get(card.id) ?? 0,
    aggiunta: me.added.has(card.id),
    mia: card.autoreId === me.userId,
  };
}
