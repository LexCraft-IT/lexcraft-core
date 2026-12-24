import { z } from 'zod';
import { issueMessage } from '../utils/validationMessage';
import { resolveAnchors, type AnchorOutcome } from './anchors';
import { citeStoredDecision } from '../norms/decisionCitation';
import { resolveDecisionReferences } from '../norms/resolveDecisions';
import { lingoCardBaseSchema, lingoCardCreateSchema, MAX_ANCHORS_PER_CARD, MAX_DECISIONS_PER_CARD, type LingoCardAncoraInput } from '../schemas/lingo/card';

/**
 * Decides cards before anything is written: the anchors and the decisions, given as references,
 * are resolved and checked against the sources, and each card is either ready
 * for `createLingoCard` or refused with the reason. Shared by the creation of
 * cards and the edit of a draft, so both anchor in the same way. A card may have
 * neither (T209): its institute is then all it is about.
 */

const anchorReferenceSchema = z
  .object({ riferimento: z.string().trim().min(1).max(200), principale: z.boolean().optional() })
  .strict();
const decisionReferenceSchema = z.object({ riferimento: z.string().trim().min(1).max(200) }).strict();
// The format's rules are not checked here but when the plan validates the card (`lingoCardCreateSchema`), so that
// a course's schema can extend this object; a card that breaks them is refused with the reason.
export const cardInputSchema = lingoCardBaseSchema
  .omit({ ancore: true, sentenze: true })
  .extend({
    ancore: z
      .array(anchorReferenceSchema)
      .max(MAX_ANCHORS_PER_CARD)
      .default([])
      .refine((ancore) => ancore.filter((a) => a.principale).length <= 1, { message: 'Al massimo un’ancora principale per scheda.' }),
    sentenze: z.array(decisionReferenceSchema).max(MAX_DECISIONS_PER_CARD).default([]),
  })
  .strict();
export type CardInput = z.infer<typeof cardInputSchema>;

export type Planned = { index: number; input: unknown } | { index: number; refused: { detail: string; anchors?: AnchorOutcome[] } };

export interface CardsPlan {
  planned: Planned[];
  /** Every reference that did not anchor or resolve, across the cards. */
  failures: { reference: string; detail: string; transient?: boolean; refused?: true }[];
  /** Sources down for every reference: nothing could be checked. */
  allTransient: boolean;
}

/** A decision reference: resolved to a court's decision (never an authority's measure), or refused with the reason. */
type DecisionPlan = { resolved: { decisionKey: string; etichetta: string } } | { reference: string; detail: string; transient: boolean; refused?: true };

async function resolveDecisions(references: string[]): Promise<Map<string, DecisionPlan>> {
  if (references.length === 0) return new Map();
  const resolutions = await resolveDecisionReferences(references);
  return new Map(
    resolutions.map((r, i): [string, DecisionPlan] => {
      const reference = references[i];
      const etichetta = r.outcome === 'resolved' && r.decision && r.key ? citeStoredDecision('sentenza', r.decision) : null;
      if (etichetta && r.key) return [reference, { resolved: { decisionKey: r.key, etichetta } }];
      const detail = r.outcome === 'resolved' ? 'Non è una sentenza: una scheda si lega a sentenze, non a provvedimenti.' : r.detail ?? 'Sentenza non trovata.';
      return [reference, { reference, detail, transient: r.outcome === 'unavailable', ...(r.refused ? { refused: true } : {}) }];
    }),
  );
}

export async function planCards(cards: CardInput[]): Promise<CardsPlan> {
  const references = [...new Set(cards.flatMap((card) => card.ancore.map((a) => a.riferimento)))];
  const decisionRefs = [...new Set(cards.flatMap((card) => card.sentenze.map((d) => d.riferimento)))];
  const [anchorOutcomes, decisions] = await Promise.all([
    references.length === 0 ? Promise.resolve([]) : resolveAnchors(references),
    resolveDecisions(decisionRefs),
  ]);
  const outcomes = new Map<string, AnchorOutcome>(anchorOutcomes.map((o) => [o.reference, o]));
  const failures: CardsPlan['failures'] = [
    ...[...outcomes.values()].filter((o): o is Exclude<AnchorOutcome, { outcome: 'anchored' }> => o.outcome !== 'anchored'),
    ...[...decisions.values()].filter((d): d is Exclude<DecisionPlan, { resolved: unknown }> => !('resolved' in d)),
  ];
  // Sources down for every reference there was: nothing could be checked. A call with no reference at all is not that.
  const checked = outcomes.size + decisions.size;
  const allTransient = checked > 0 && failures.length === checked && failures.every((o) => o.transient);
  if (allTransient) return { planned: [], failures, allTransient };

  // Every card is decided before the first is written, so a call never stops halfway (code review of PR 5).
  const planned: Planned[] = cards.map((card, index) => {
    const anchors = card.ancore.map((a) => outcomes.get(a.riferimento)!);
    const failed = anchors.filter((a) => a.outcome !== 'anchored');
    if (failed.length > 0) return { index, refused: { detail: 'Un’ancora non è verificabile: la scheda non è stata creata.', anchors: failed } };
    const decided = card.sentenze.map((d) => decisions.get(d.riferimento)!);
    const unresolved = decided.find((d): d is Exclude<DecisionPlan, { resolved: unknown }> => !('resolved' in d));
    if (unresolved) return { index, refused: { detail: `Sentenza «${unresolved.reference}»: ${unresolved.detail}` } };
    // The URN is the identity (S6): two references to the same article are one anchor, primary if either was.
    const byUrn = new Map<string, LingoCardAncoraInput>();
    card.ancore.forEach((a, i) => {
      const { anchor } = anchors[i] as Extract<AnchorOutcome, { outcome: 'anchored' }>;
      const seen = byUrn.get(anchor.urn);
      byUrn.set(anchor.urn, { ...anchor, isPrimary: Boolean(seen?.isPrimary || a.principale) });
    });
    const { ancore: _references, sentenze: _decisions, ...fields } = card;
    // The key is the identity: two references to the same decision are one.
    const byKey = new Map(decided.map((d) => [(d as { resolved: { decisionKey: string } }).resolved.decisionKey, (d as { resolved: { decisionKey: string; etichetta: string } }).resolved]));
    const input = { ...fields, ancore: [...byUrn.values()], sentenze: [...byKey.values()] };
    const valid = lingoCardCreateSchema.safeParse(input);
    if (!valid.success) {
      const first = valid.error.issues[0];
      return { index, refused: { detail: `La scheda non rispetta il formato: ${first ? issueMessage(first) : 'dati non validi'}.` } };
    }
    return { index, input };
  });
  return { planned, failures, allTransient };
}
