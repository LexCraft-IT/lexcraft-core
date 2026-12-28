/**
 * The key of a mark (a note, a highlight, a gloss) on a measure of an authority: the page its text was read from,
 * never the measure's identity, since two pages of the Garante's can bear one register number and one day (design
 * docs/superpowers/specs/2026-12-28-marks-on-every-act-design.md §3). Pinned to `conventions/sources/mark-keys.json`,
 * which `tests/markKeys.test.ts` asserts.
 */
import { AppError } from '../middleware/errorHandler';
import { AUTHORITIES, MAX_DOCWEB } from './measures';

export interface MeasurePage {
  autorita: 'garante_privacy';
  docweb: number;
}

/** True for a key, bare or as stored (`<key>::art::`), in the measures' space, valid or not: an article's holds no «:». */
export const inMeasureKeySpace = (key: string): boolean => AUTHORITIES.some((authority) => key.startsWith(`${authority}:`));

const GARANTE_PAGE = /^garante_privacy:docweb:([1-9]\d{0,7})$/;

/** The page a key names, or null. CONSOB's are refused until its marks have a step of their own. */
export function readMeasureMarkKey(key: string): MeasurePage | null {
  const docweb = Number(GARANTE_PAGE.exec(key)?.[1]);
  return docweb >= 1 && docweb <= MAX_DOCWEB ? { autorita: 'garante_privacy', docweb } : null;
}

export const NO_MARKS_ON_CONSOB = 'Sui provvedimenti della Consob non si possono ancora salvare note, evidenziazioni e glosse.';
export const NO_GLOSSES_ON_MEASURES = 'Sui provvedimenti delle autorità non si possono ancora aprire glosse.';
const WRONG_KEY = 'La chiave del provvedimento non è valida.';
const NO_CONTEXT = 'Manca il contesto del passo: aggiorna LexCraft e riprova.';

/** Up to this many UTF-16 units of the text are kept on each side of a mark's words. */
export const MARK_CONTEXT = 32;
const FINGERPRINT = /^[0-9a-f]{64}$/;
const WIRE_END = '::art::';

/** What holds a mark on a measure's text when the authority changes the page; all three empty on every other act. */
export interface MarkContext {
  contextBefore: string | null;
  contextAfter: string | null;
  textHash: string | null;
}
export const NO_MARK_CONTEXT: MarkContext = { contextBefore: null, contextAfter: null, textHash: null };

/** Half of a surrogate pair is no character: it would be stored as another one, and the context never found again. */
const isContext = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MARK_CONTEXT && !value.includes('\u0000') && !/[\ud800-\udfff]/u.test(value);

type Given = { contextBefore?: unknown; contextAfter?: unknown; textHash?: unknown };

/**
 * What is stored beside a mark under `wireKey` (`<key>::art::<article>`), or the sentence that refuses it. On an article
 * or a decision nothing is, whatever was sent. On a Garante page an anchored mark needs all three (spec §4: without
 * them only its offset holds it), and a free note, on the whole measure, none. CONSOB takes no mark yet.
 */
export function markContext(wireKey: string, anchored: boolean, given: Given): { ok: true; context: MarkContext } | { ok: false; reason: string } {
  if (!inMeasureKeySpace(wireKey)) return { ok: true, context: NO_MARK_CONTEXT };
  if (wireKey.startsWith('consob:')) return { ok: false, reason: NO_MARKS_ON_CONSOB };
  if (!wireKey.endsWith(WIRE_END) || !readMeasureMarkKey(wireKey.slice(0, -WIRE_END.length))) return { ok: false, reason: WRONG_KEY };
  if (!anchored) return { ok: true, context: NO_MARK_CONTEXT };
  const { contextBefore, contextAfter, textHash } = given;
  if (!isContext(contextBefore) || !isContext(contextAfter) || typeof textHash !== 'string' || !FINGERPRINT.test(textHash)) {
    return { ok: false, reason: NO_CONTEXT };
  }
  return { ok: true, context: { contextBefore, contextAfter, textHash } };
}

/**
 * Whether a note is on words: it has them and their place, or neither (null). One given without the other is refused,
 * and so is one left out (undefined) beside the other: what the row would then hold is not what was sent.
 */
export function isAnchored(words: unknown, place: unknown): boolean {
  const [onWords, placed] = [typeof words === 'string' && words !== '', typeof place === 'number'];
  if (onWords !== placed || (words === undefined) !== (place === undefined)) {
    throw new AppError(400, 'Il passo e la sua posizione vanno insieme.');
  }
  return onWords;
}

/** `markContext` for a route: the refusal is a 400 with its sentence. */
export function requireMarkContext(wireKey: string, anchored: boolean, given: Given): MarkContext {
  const read = markContext(wireKey, anchored, given);
  if (!read.ok) throw new AppError(400, read.reason);
  return read.context;
}

/** A gloss's target is an article or a decision until glosses on measures have a step of their own (plan, step 9). */
export function refuseMeasureGloss(key: string): void {
  if (inMeasureKeySpace(key)) throw new AppError(400, NO_GLOSSES_ON_MEASURES);
}
