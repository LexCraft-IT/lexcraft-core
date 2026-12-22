import { LingoCardFormato, LingoCardTipo, LingoMateria } from '../../lib/db';
import { z } from 'zod';
import { fillCloze, parseCloze } from '../../lingo/cloze';

/**
 * What a caller may send to create a study card. Every object is `.strict()`:
 * the state, the authority score, the controversy flag, the author and the id
 * are decided by the server (a draft starts as a draft, whoever asks), so a
 * body that tries to set them is refused rather than quietly ignored.
 *
 * A card is about a norm (an anchor), a court decision, or an institute alone
 * (T209, the owner's answer 3: «c»): none of the three is required. The
 * fingerprint is the SHA-256 (lower-case hexadecimal) that the Python API
 * computes over the article text.
 *
 * How a card is asked is its `formato` (spec 2026-12-19-learn-community-cards-design §3.1): a true/false card
 * carries `vero`, a fill-in-the-blank card writes its gaps `[[word|other]]` in the question and may leave the
 * answer to the server, which fills the gaps. Those rules are in `lingoCardCreateSchema`; `lingoCardBaseSchema`
 * is the plain object the reference-taking schemas extend.
 */

const SHA256_HEX = /^[0-9a-f]{64}$/;
/** snake_case, e.g. "codice_civile". */
const NORMA_KEY = /^[a-z0-9]+(_[a-z0-9]+)*$/;

export const MAX_ANCHORS_PER_CARD = 10;
export const MAX_DECISIONS_PER_CARD = 5;

export const lingoCardAncoraInputSchema = z
  .object({
    normaKey: z.string().max(100).regex(NORMA_KEY),
    articleId: z.string().trim().min(1).max(50),
    urn: z.string().max(500).startsWith('urn:'),
    aknFingerprint: z.string().regex(SHA256_HEX),
    isPrimary: z.boolean().default(false),
  })
  .strict();
export type LingoCardAncoraInput = z.infer<typeof lingoCardAncoraInputSchema>;

/** A decision as the server resolved it: its key (`decisionKeyOf`) and its citation. Never sent by a caller. */
export const lingoCardSentenzaInputSchema = z
  .object({ decisionKey: z.string().min(1).max(300), etichetta: z.string().trim().min(1).max(600) })
  .strict();

export const lingoCardBaseSchema = z
  .object({
    materia: z.nativeEnum(LingoMateria),
    istituto: z.string().trim().min(1).max(200),
    tipo: z.nativeEnum(LingoCardTipo).default('ISTITUTO_DEFINIZIONE'),
    formato: z.nativeEnum(LingoCardFormato).default('DOMANDA_RISPOSTA'),
    vero: z.boolean().optional(),
    domanda: z.string().trim().min(1).max(2_000),
    // Optional only for a fill-in-the-blank card; the rules below say so.
    risposta: z.string().trim().min(1).max(4_000).optional(),
    spiegazione: z.string().trim().max(8_000).optional(),
    ancore: z
      .array(lingoCardAncoraInputSchema)
      .max(MAX_ANCHORS_PER_CARD)
      .refine((ancore) => ancore.filter((a) => a.isPrimary).length <= 1, {
        message: 'at most one anchor can be the primary one',
      }),
    sentenze: z.array(lingoCardSentenzaInputSchema).max(MAX_DECISIONS_PER_CARD).default([]),
  })
  .strict();

type Base = z.infer<typeof lingoCardBaseSchema>;

/** The format's rules, in Italian: each card carries what its format needs and nothing it does not. */
export function checkFormat(card: Pick<Base, 'formato' | 'vero' | 'domanda' | 'risposta'>, ctx: z.RefinementCtx) {
  if (card.formato === 'VERO_FALSO' && card.vero === undefined) {
    ctx.addIssue({ code: 'custom', path: ['vero'], message: 'Una scheda vero/falso dice se l’affermazione è vera.' });
  }
  if (card.formato !== 'VERO_FALSO' && card.vero !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['vero'], message: 'Solo una scheda vero/falso dice se è vera.' });
  }
  if (card.formato === 'COMPLETAMENTO') {
    const cloze = parseCloze(card.domanda);
    if (!cloze.ok) ctx.addIssue({ code: 'custom', path: ['domanda'], message: cloze.error });
  } else if (card.risposta === undefined) {
    ctx.addIssue({ code: 'custom', path: ['risposta'], message: 'La risposta è obbligatoria.' });
  }
}

export const lingoCardCreateSchema = lingoCardBaseSchema.superRefine(checkFormat).transform((card) => {
  if (card.formato !== 'COMPLETAMENTO' || card.risposta !== undefined) return { ...card, risposta: card.risposta! };
  const cloze = parseCloze(card.domanda);
  // checkFormat ran first: the gaps parse.
  return { ...card, risposta: cloze.ok ? fillCloze(cloze.cloze) : card.domanda };
});
export type LingoCardCreateInput = z.infer<typeof lingoCardCreateSchema>;
