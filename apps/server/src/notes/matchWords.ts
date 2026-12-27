/**
 * Finding a person's words in their own notes: no case, no accents, no meaning. Each word typed must begin a word of
 * the text, as the search menu filters its lists. A text is read once, word by word, so the time grows with its length
 * and with the number of words asked (at most `MAX_WORDS`), whatever the text holds.
 */

/** More words than these are not read: a pasted page is not a search. */
export const MAX_WORDS = 12;
/** How much of a text a row shows, around the first words found. */
const SNIPPET = 220;
/** How much of it stands before them. */
const LEAD = 60;

/** A piece of a text, with the words found in it as `[start, end)` in UTF-16 units of `text`. */
export interface Snippet {
  text: string;
  ranges: Array<[number, number]>;
  /** Something of the text stands before, or after, what is shown. */
  cutStart: boolean;
  cutEnd: boolean;
}

interface Word { start: number; end: number; folded: string }

const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    out.push({ start: match.index, end: match.index + match[0].length, folded: fold(match[0]) });
  }
  return out;
}

/** The words asked, folded, in their order. Empty when what was typed holds no letter and no number. */
export function readQuery(typed: string): string[] {
  return wordsOf(typed).map((word) => word.folded).filter(Boolean).slice(0, MAX_WORDS);
}

/** What a text holds of the words asked. */
export class ReadText {
  private readonly words: Word[];

  constructor(private readonly text: string) {
    this.words = wordsOf(text);
  }

  /** Which of the words asked begin a word of this text. */
  holds(query: readonly string[]): Set<string> {
    const found = new Set<string>();
    const asked = new Set(query);
    for (const word of this.words) {
      for (const one of asked) if (!found.has(one) && word.folded.startsWith(one)) found.add(one);
      if (found.size === asked.size) break;
    }
    return found;
  }

  /** The words side by side as they were typed, when the text has them so; else each one, leaving out «di», «a», «il». */
  private ranges(query: readonly string[]): Array<[number, number]> {
    if (query.length === 0) return [];
    const phrases: Array<[number, number]> = [];
    for (let i = 0; i + query.length <= this.words.length; i += 1) {
      if (query.every((one, k) => this.words[i + k].folded.startsWith(one))) {
        phrases.push([this.words[i].start, this.words[i + query.length - 1].end]);
        i += query.length - 1;
      }
    }
    if (phrases.length > 0) return phrases;
    const telling = query.filter((one) => one.length > 2);
    const marked = telling.length > 0 ? telling : query;
    return this.words
      .filter((word) => marked.some((one) => word.folded.startsWith(one)))
      .map((word): [number, number] => [word.start, word.end]);
  }

  /** The piece a row shows. A blank of any kind is one space, so the offsets hold. */
  snippet(query: readonly string[]): Snippet {
    const ranges = this.ranges(query);
    const first = ranges[0]?.[0] ?? 0;
    let start = 0;
    if (first > LEAD) {
      // From the beginning of a word, unless one word is longer than all that stands before.
      start = this.words.find((word) => word.start >= first - LEAD)?.start ?? first;
    }
    let end = Math.min(this.text.length, start + SNIPPET);
    if (end < this.text.length) {
      let blank = end;
      while (blank > start && !/\s/.test(this.text[blank])) blank -= 1;
      if (blank > start + SNIPPET / 2) end = blank;
      // Never half of a character of two units.
      else if (/[\uD800-\uDBFF]/.test(this.text[end - 1])) end -= 1;
    }
    return {
      text: this.text.slice(start, end).replace(/\s/g, ' '),
      ranges: ranges
        .filter(([from, to]) => from < end && to > start)
        .map(([from, to]): [number, number] => [Math.max(from, start) - start, Math.min(to, end) - start]),
      cutStart: this.text.slice(0, start).trim() !== '',
      cutEnd: this.text.slice(end).trim() !== '',
    };
  }
}
