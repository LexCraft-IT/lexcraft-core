/**
 * The case's name of a judgment of the European Court of Human Rights, read from the source (design
 * docs/superpowers/specs/2026-12-12-ecthr-reader-design.md §3.2, G-745). A citation carries the name, and a
 * citation reaches an MCP client's confirmation dialog: so the name is what the reader found at HUDOC, never
 * what a browser or a client sent. The routes that write a decision from a request drop whatever `parti` came
 * with it (`withoutClientName`) and call this for the name; the route that resolves words (`resolveDecisions`)
 * already holds the source's answer. A source that does not answer leaves the name out: the label is then the
 * one with no name, and a later write of the same item takes it again.
 */
import { postLegalApi, SourceUnavailable } from './resolveReference';
import { decisionKeyOf } from './resolveDecisions';
import { eduLabelName, isEduCourt } from './eduCourt';
import { decisionItemContentSchema, withDecisionLabel, type DecisionItemContent } from '../schemas/decisionItem';

/**
 * How long a write waits for the name: the name is optional and a later write of the item takes it again, so a
 * source slow to answer does not hold the user's add (the reader's own lookups allow 30 seconds).
 */
export const NAME_TIMEOUT_MS = 8_000;

/** The name the reader gives for exactly this judgment, passed through the gate; null when it gives none. */
export async function eduNameFromSource(decision: Pick<DecisionItemContent, 'corte' | 'numero' | 'anno' | 'data'>): Promise<string | null> {
  if (!isEduCourt(decision.corte) || !decision.data) return null;
  try {
    const { status, data } = await postLegalApi('/fetch_decision', {
      corte: decision.corte, numero: decision.numero, anno: decision.anno, data: decision.data,
    }, { signal: AbortSignal.timeout(NAME_TIMEOUT_MS) });
    if (status !== 200 || data.esito !== 'trovata') return null;
    const identity = data.identita as Record<string, unknown> | undefined;
    const attributes = data.attributi as Record<string, unknown> | undefined;
    // the answer must be for this judgment and no other
    if (!identity || !attributes || identity.corte !== decision.corte || identity.numero !== decision.numero
      || identity.anno !== decision.anno || identity.data !== decision.data) return null;
    return eduLabelName(attributes.parti);
  } catch (error) {
    if (error instanceof SourceUnavailable) return null;
    throw error;
  }
}

/**
 * The decision with the source's name in it and its label recomputed. `stored` is what the item already holds, if
 * it is being rewritten: the name it holds stays when it is still the same judgment (the source is asked only for
 * what has no name yet). Anything but a judgment of the Court goes back as it came.
 */
export async function withSourceName(decision: DecisionItemContent, stored?: unknown): Promise<DecisionItemContent> {
  if (!isEduCourt(decision.corte)) return decision;
  const { parti: _client, ...bare } = decision;
  const before = decisionItemContentSchema.safeParse(stored);
  const kept = before.success && decisionKeyOf(before.data) === decisionKeyOf(decision) ? before.data.parti : undefined;
  const name = kept ?? (await eduNameFromSource(decision));
  return withDecisionLabel(name ? { ...bare, parti: name } : bare);
}
