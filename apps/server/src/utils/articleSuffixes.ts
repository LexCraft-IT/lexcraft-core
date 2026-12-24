/**
 * Ordinal suffixes of Italian article numbering — a mirror.
 *
 * The source is the Python API's
 * `services/visualex/visualex_api/tools/article_suffixes.py`; the web app keeps
 * the other mirror (`apps/web/app/src/utils/articleSuffixes.ts`). Change all three
 * together: `tests/unit/articleSuffixes.test.ts` fails when this list drifts
 * from the source. A copy that stops at "decies" reads "art. 25-terdecies" as
 * art. 25-ter, an article that exists, so nothing looks broken.
 */
export const ARTICLE_ORDINAL_SUFFIXES = [
  // 2-10
  'bis', 'ter', 'quater', 'quinquies', 'sexies', 'septies', 'octies', 'novies', 'decies',
  // 11-20
  'undecies', 'duodecies', 'terdecies', 'quaterdecies', 'quinquiesdecies',
  'sexiesdecies', 'septiesdecies', 'octiesdecies', 'noviesdecies', 'vicies',
  // variant spellings of 9, 15, 16, 18, 19, 20 (nonies: art. 21-nonies l. 241/1990,
  // art. 25-nonies d.lgs. 231/2001, as Normattiva prints them)
  'nonies', 'quindecies', 'sexdecies', 'duodevicies', 'undevicies', 'vices',
  // second word of the compound forms ("vicies semel", 21)
  'semel',
  // 21-29 as Normattiva also writes them: art. 70-unvicies d.P.R. 633/1972, art. 126-viciesbis TUB
  'unvicies', 'duovicies', 'viciessemel', 'viciesbis', 'viciester', 'viciesquater',
  'viciesquinquies', 'viciessexies', 'viciessepties', 'viciesocties', 'viciesnovies',
  // 21-50, written in one word as estrai_numero_da_estensione (text_op) reads them (T203)
  'vicessemel', 'vicesbis', 'vicester', 'vicesquater', 'vicesquinquies', 'vicessexies',
  'vicessepties', 'duodetricies', 'undetricies', 'tricies',
  'triciessemel', 'triciesbis', 'triciester', 'triciesquater', 'triciesquinquies',
  'triciessexies', 'triciessepties', 'duodequadragies', 'undequadragies', 'quadragies',
  'quadragiessemel', 'quadragiesbis', 'quadragiester', 'quadragiesquater',
  'quadragiesquinquies', 'quadragiessexies', 'quadragiessepties', 'duodequinquagies',
  'undequinquagies', 'quinquagies',
] as const;

/**
 * The alternation, longest first: in a regex alternation the first branch that
 * matches wins, so "ter" before "terdecies" would claim the head of the longer
 * word. Every pattern that embeds it must close the group with `\b`.
 */
export const ARTICLE_SUFFIX_ALTERNATION = [...ARTICLE_ORDINAL_SUFFIXES]
  .sort((a, b) => b.length - a.length)
  .join('|');
