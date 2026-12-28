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

export const NO_MARKS_ON_MEASURES = 'Sui provvedimenti delle autorità non si possono ancora salvare note, evidenziazioni e glosse.';

/**
 * No mark is stored on a measure yet, whether written, taken from the Forum or brought by a study import (the app's
 * «Importa tutto» alone gives a person's rows back as they were): it needs its context and its text's fingerprint beside it, which
 * have no columns until the migration, and one stored without them could not be found again once the page changes.
 */
export function refuseMeasureMark(key: string): void {
  if (inMeasureKeySpace(key)) throw new AppError(400, NO_MARKS_ON_MEASURES);
}
