import { parseDocument, renderDocument, type FrontMatter, type FrontValue } from './frontMatter';
import { OBSIDIAN_KEYS } from './keys';

/**
 * The pure half of the read-back (spec §8.2, §8.4): documents compared as data, never as text, so no database and no disk
 * is needed to test it.
 *
 * - **Three sides.** `base` is the last text the app wrote (`WorkFolderFile`), `file` is what is on disk now, `ours` is
 *   what the app would write now from the database. A field the file did not change is not the file's business; one only
 *   the file changed is applied; one both changed to the same value has converged; one both changed differently is a
 *   conflict (§8.4).
 * - **A key that is missing from the file is not a change.** Only an empty value (`cliente:`) clears a field: deleting a
 *   line may be an editor's doing, and losing a value for it would be losing data.
 * - **Computed and read-only keys are never applied.** An edit to one is reported and the file rewritten.
 */

export type Doc = { front: Record<string, unknown>; body: string };

/** Line ends as `\n`, nothing blank at the top, nothing trailing: the form `renderDocument` writes a body in. */
export const normBody = (body: string): string => body.replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();

/** An empty string and a missing value both mean «none». */
const norm = (value: unknown): unknown => (value === '' || value === undefined ? null : value);
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

export type MergeSpec = {
  /** The keys of the file's kind that a person may change and the app applies. */
  editable: ReadonlySet<string>;
  /** Keys the app owns: an edit is ignored (computed ones, links, identity are among them). */
  readOnly: (key: string) => boolean;
  /** The keys the identity is read from: checked by the caller, never merged. */
  identity: readonly string[];
};

export type Merged = {
  /** The fields only the file changed: apply them. */
  apply: Array<{ key: string; value: unknown }>;
  /** The fields both sides changed, differently. */
  conflicts: Array<{ key: string; file: unknown; database: unknown }>;
  /** Read-only or computed keys the file changed. */
  ignored: string[];
  /** The body, when only the file changed it. */
  body: { apply: string } | null;
  bodyConflict: { file: string; database: string } | null;
  /** Whether the file differs from the base in any way a person can see (a field or the body). */
  changed: boolean;
};

export function mergeDocs(base: Doc, file: Doc, ours: Doc, spec: MergeSpec, preferFile = false): Merged {
  const merged: Merged = { apply: [], conflicts: [], ignored: [], body: null, bodyConflict: null, changed: false };
  for (const key of Object.keys(file.front)) {
    if (spec.identity.includes(key) || (OBSIDIAN_KEYS as readonly string[]).includes(key)) continue;
    if (sameValue(file.front[key], base.front[key])) continue;
    if (spec.readOnly(key)) {
      merged.ignored.push(key);
      continue;
    }
    if (!spec.editable.has(key)) continue;
    merged.changed = true;
    const dbChanged = !sameValue(ours.front[key], base.front[key]);
    if (!dbChanged || preferFile) merged.apply.push({ key, value: file.front[key] });
    else if (!sameValue(file.front[key], ours.front[key])) merged.conflicts.push({ key, file: file.front[key], database: ours.front[key] });
  }
  const [fileBody, baseBody, oursBody] = [normBody(file.body), normBody(base.body), normBody(ours.body)];
  if (fileBody !== baseBody) {
    merged.changed = true;
    if (oursBody === baseBody || preferFile) merged.body = { apply: fileBody };
    else if (fileBody !== oursBody) merged.bodyConflict = { file: fileBody, database: oursBody };
  }
  return merged;
}

// --- Practice: the app's blocks inside the body ---------------------------------------------------------------------

const BEGIN = /^<!-- lexcraft:begin [a-z0-9-]+ -->/;
const BEGIN_MARK = '<!-- lexcraft:begin ';
const END_MARK = '<!-- lexcraft:end -->';
const SEPARATOR = '\u0000';

/**
 * The body with each app block (a begin mark, anything, the next end mark) replaced by the separator. By `indexOf`, in
 * linear time: a lazy regular expression over many begin marks without an end is quadratic, and a file is anyone's.
 */
function cutBlocks(text: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const begin = text.indexOf(BEGIN_MARK, at);
    if (begin < 0) break;
    if (!BEGIN.test(text.slice(begin, begin + 80))) {
      out += text.slice(at, begin + BEGIN_MARK.length);
      at = begin + BEGIN_MARK.length;
      continue;
    }
    const end = text.indexOf(END_MARK, begin);
    if (end < 0) break;
    out += text.slice(at, begin) + SEPARATOR;
    at = end + END_MARK.length;
  }
  return out + text.slice(at);
}

/**
 * The practice's own notes: the body without the blocks the app writes between marks. Null when a mark is left
 * without its pair (an edit that cut a block in half): the file is not read until it is mended.
 */
export function practiceNotes(body: string): string | null {
  const rest = cutBlocks(body.replace(/\r\n?/g, '\n'));
  if (rest.includes('lexcraft:begin') || rest.includes('lexcraft:end')) return null;
  return rest.split(SEPARATOR).map((part) => part.trim()).filter((part) => part !== '').join('\n\n');
}

// --- The diary: entries by heading ----------------------------------------------------------------------------------

export type DiaryEntry = { id: string | null; date: string; kind: 'note' | 'outcome'; author: string | null; text: string };

const HEADING = /^## (\d{4}-\d{2}-\d{2})(?: · (nota|esito))?[ \t]*$/;
// A line of an entry's text that looks like a heading would start another entry. The writer puts a backslash before it (which
// Markdown shows as the plain line), and the reader takes one off: a line with n backslashes before the heading is written with
// n + 1, so what is written and what is read are the same text, whatever the text holds.
const HEADING_LIKE = /^(\\*)(## \d{4}-\d{2}-\d{2}(?: · (?:nota|esito))?[ \t]*)$/gm;
const ESCAPED_HEADING = /^\\(\\*## \d{4}-\d{2}-\d{2}(?: · (?:nota|esito))?[ \t]*)$/gm;

/** An entry's text as the diary file holds it: a line that looks like an entry's heading is escaped. */
export const escapeDiaryText = (text: string): string => text.replace(HEADING_LIKE, '\\$1$2');
const unescapeDiaryText = (text: string): string => text.replace(ESCAPED_HEADING, '$1');
const ID_LINE = /^<!-- id:([^\s>]+) -->$/;
const AUTHOR_LINE = /^\*(.+)\*$/;

/**
 * The diary's entries, in file order. An entry starts at a heading `## AAAA-MM-GG` with `· nota` or `· esito` (the app
 * writes the second); its id is the comment under the heading, absent on a new one. Whatever comes before the first
 * heading (the title) is not an entry. A line of an entry's text that is not such a heading belongs to the text.
 */
export function parseDiary(body: string): DiaryEntry[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const entries: DiaryEntry[] = [];
  let current: { head: RegExpExecArray; lines: string[] } | null = null;
  const close = () => {
    if (!current) return;
    const [date, label] = [current.head[1], current.head[2]];
    let rest = current.lines;
    let id: string | null = null;
    const idMatch = rest.length > 0 ? ID_LINE.exec(rest[0]) : null;
    if (idMatch) {
      id = idMatch[1];
      rest = rest.slice(1);
    }
    let author: string | null = null;
    if (rest.length > 1 && AUTHOR_LINE.test(rest[0]) && rest[1].trim() === '') {
      author = (AUTHOR_LINE.exec(rest[0]) as RegExpExecArray)[1];
      rest = rest.slice(1);
    }
    entries.push({ id, date, kind: label === 'esito' ? 'outcome' : 'note', author, text: unescapeDiaryText(rest.join('\n')).trim() });
    current = null;
  };
  for (const line of lines) {
    const head = HEADING.exec(line);
    if (head) {
      close();
      current = { head, lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  close();
  return entries;
}

/** What makes two diary entries the same entry for the check that history was not changed. */
export const entryKey = (entry: DiaryEntry): string => JSON.stringify([entry.date, entry.kind, entry.author ?? null, entry.text.replace(/\r\n?/g, '\n').trim()]);

// --- Whether a rewrite would only reformat -------------------------------------------------------------------------

function canon(front: Record<string, unknown>): string {
  const keys = Object.keys(front).filter((key) => !(OBSIDIAN_KEYS as readonly string[]).includes(key)).sort();
  return JSON.stringify(keys.map((key) => [key, norm(front[key])]));
}

/**
 * Whether two texts are the same document: the same fields (Obsidian's own keys left out) and the same body, whatever the
 * quoting, the order of the keys or the line ends. The writer does not rewrite a file only to reformat it (spec §8.2).
 */
export function sameDocument(a: string, b: string): boolean {
  try {
    const [x, y] = [parseDocument(a.replace(/^﻿/, '')), parseDocument(b.replace(/^﻿/, ''))];
    return canon(x.front) === canon(y.front) && normBody(x.body) === normBody(y.body);
  } catch {
    return false;
  }
}

/**
 * `planned` with the keys Obsidian added to `onDisk` (`tags`, `aliases`, `cssclasses`) carried over, so rewriting a file
 * never takes a person's tags away. `planned` as it is when there are none or `onDisk` cannot be read.
 */
export function carryObsidianKeys(planned: string, onDisk: string): string {
  try {
    const mine = parseDocument(onDisk.replace(/^﻿/, '')).front;
    const extra = (OBSIDIAN_KEYS as readonly string[]).filter((key) => key in mine && mine[key] !== null);
    if (extra.length === 0) return planned;
    const { front, body } = parseDocument(planned);
    const carried: FrontMatter = { ...(front as FrontMatter) };
    for (const key of extra) carried[key] = mine[key] as FrontValue;
    return renderDocument(carried, body);
  } catch {
    return planned;
  }
}
