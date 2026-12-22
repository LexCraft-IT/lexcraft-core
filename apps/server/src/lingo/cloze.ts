/**
 * Fill-in-the-blank cards (T209, spec 2026-12-19-learn-community-cards-design §3.1, §5). A card's question is a text
 * with one to five gaps written `[[word]]`, alternatives as `[[word|other]]`. One parser for validation, review and
 * serialisation. A plain scanner, no regular expression: the text is the user's, and a backtracking pattern on it is a
 * denial of service waiting to happen (see the ReDoS of `/api/lingo/articolo`).
 */

export const CLOZE_LIMITS = { gaps: { min: 1, max: 5 }, alternatives: 4, gapLength: 80 } as const;

export type ClozePart = { text: string } | { gap: string[] };
export type Cloze = { parts: ClozePart[]; gaps: string[][] };
export type ClozeResult = { ok: true; cloze: Cloze } | { ok: false; error: string };

const OPEN = '[[';
const CLOSE = ']]';

/** Reads the gaps of `text`, or says in Italian why it is not a fill-in-the-blank text. */
export function parseCloze(text: string): ClozeResult {
  const parts: ClozePart[] = [];
  const gaps: string[][] = [];
  let i = 0;
  let plain = '';
  while (i < text.length) {
    if (text.startsWith(CLOSE, i)) return { ok: false, error: 'C’è una «]]» senza la sua «[[».' };
    if (!text.startsWith(OPEN, i)) {
      plain += text[i];
      i += 1;
      continue;
    }
    const end = text.indexOf(CLOSE, i + OPEN.length);
    if (end === -1) return { ok: false, error: 'C’è una «[[» senza la sua «]]».' };
    const inner = text.slice(i + OPEN.length, end);
    if (inner.includes(OPEN)) return { ok: false, error: 'Una lacuna non può contenerne un’altra.' };
    const alternatives = inner.split('|').map((a) => a.trim());
    if (alternatives.some((a) => a.length === 0)) return { ok: false, error: 'Ogni lacuna ha almeno una parola, e nessuna alternativa è vuota.' };
    if (alternatives.length > CLOZE_LIMITS.alternatives) {
      return { ok: false, error: `Una lacuna ha al massimo ${CLOZE_LIMITS.alternatives} alternative.` };
    }
    if (alternatives.some((a) => a.length > CLOZE_LIMITS.gapLength)) {
      return { ok: false, error: `Una lacuna ha al massimo ${CLOZE_LIMITS.gapLength} caratteri.` };
    }
    if (plain) parts.push({ text: plain });
    plain = '';
    parts.push({ gap: alternatives });
    gaps.push(alternatives);
    i = end + CLOSE.length;
  }
  if (plain) parts.push({ text: plain });
  if (gaps.length < CLOZE_LIMITS.gaps.min) return { ok: false, error: 'Segna almeno una lacuna con [[parola]].' };
  if (gaps.length > CLOZE_LIMITS.gaps.max) return { ok: false, error: `Al massimo ${CLOZE_LIMITS.gaps.max} lacune per scheda.` };
  return { ok: true, cloze: { parts, gaps } };
}

/** The text with each gap filled by its first alternative: the answer a card shows when its author gives none. */
export function fillCloze(cloze: Cloze): string {
  return cloze.parts.map((part) => ('text' in part ? part.text : part.gap[0])).join('');
}

const FINAL_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?']);

/**
 * How two answers are compared (§5): Unicode NFC, lower case, spaces collapsed and trimmed, final punctuation dropped.
 * Accents count: «e» is not «è».
 */
export function normaliseAnswer(answer: string): string {
  let s = answer.normalize('NFC').toLocaleLowerCase('it').split(/\s+/).filter(Boolean).join(' ');
  while (s.length > 0 && FINAL_PUNCTUATION.has(s[s.length - 1])) s = s.slice(0, -1).trimEnd();
  return s;
}

/** Whether each answer matches its gap, and whether all do. Null when the number of answers is not the gaps'. */
export function checkCloze(cloze: Cloze, answers: readonly string[]): { esatta: boolean; lacune: boolean[] } | null {
  if (answers.length !== cloze.gaps.length) return null;
  const lacune = cloze.gaps.map((alternatives, k) => {
    const given = normaliseAnswer(answers[k]);
    return given.length > 0 && alternatives.some((a) => normaliseAnswer(a) === given);
  });
  return { esatta: lacune.every(Boolean), lacune };
}
