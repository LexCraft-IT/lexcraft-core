import YAML from 'yaml';

/**
 * A file of the practice folder as text (spec §8.1): flat YAML front matter between two `---` lines, then the body.
 * Flat on purpose: Obsidian's properties do not nest. A value is a string, a number, a boolean, nothing (written as an
 * empty value, which Obsidian shows as empty) or a list of strings. Civil days (`2027-03-10`) and times (`09:30`) stay
 * plain scalars, which the YAML core schema reads as text and Obsidian reads as a date or a time; a wikilink is always
 * quoted (`"[[P-001-A]]"`), or YAML would read it as a list.
 */

export type FrontValue = string | number | boolean | null | readonly string[];
export type FrontMatter = Record<string, FrontValue>;

const FENCE = '---';

/** The most a front matter block may be when it is read back (a size limit before any parsing, spec §8.2). */
export const MAX_FRONT_MATTER_BYTES = 256 * 1024;

// Words a YAML 1.1 reader (Obsidian's may be one) takes for a boolean or a null, which the core schema leaves as text.
const YAML_1_1_WORDS = /^(?:y|yes|n|no|on|off|true|false|null|~)$/i;

function stringify(values: Record<string, FrontValue>): string {
  const doc = new YAML.Document(values);
  YAML.visit(doc, {
    Scalar(_key, node) {
      if (typeof node.value === 'string' && YAML_1_1_WORDS.test(node.value)) node.type = 'QUOTE_DOUBLE';
    },
  });
  return doc.toString({ lineWidth: 0, nullStr: '', singleQuote: false, indent: 2 });
}

/**
 * The text of a document: the front matter, one blank line, the body, a final newline. Always `\n` line ends. A key whose
 * value is `undefined` is left out; a `null` is kept, empty, so that an agent sees the keys it may set.
 */
export function renderDocument(front: FrontMatter, body = ''): string {
  const entries = Object.entries(front).filter(([, value]) => value !== undefined);
  const yaml = entries.length === 0 ? '' : stringify(Object.fromEntries(entries));
  const text = body.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return `${FENCE}\n${yaml}${FENCE}\n${text === '' ? '' : `\n${text}\n`}`;
}

export type ParsedDocument = { front: Record<string, unknown>; body: string };

/**
 * A document read back: the first block between `---` lines through the YAML core schema (no custom tags, no merge
 * keys), and the rest as the body. Throws on a block that is not YAML, is not a plain mapping, or is over the limit.
 * The writing side uses it in tests to prove a round trip; the read-back of a later pull request builds on it.
 */
export function parseDocument(text: string): ParsedDocument {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] !== FENCE) throw new Error('no front matter');
  const end = lines.indexOf(FENCE, 1);
  if (end < 0) throw new Error('front matter not closed');
  const block = lines.slice(1, end).join('\n');
  if (Buffer.byteLength(block, 'utf8') > MAX_FRONT_MATTER_BYTES) throw new Error('front matter too large');
  const parsed: unknown = block.trim() === '' ? {} : YAML.parse(block, { schema: 'core', merge: false, maxAliasCount: 0, strict: true, uniqueKeys: true });
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('front matter is not a mapping');
  return { front: parsed as Record<string, unknown>, body: lines.slice(end + 1).join('\n').replace(/^\n/, '') };
}

/** Whether a value is flat: no mapping, no list of anything but strings. */
export function isFlat(front: Record<string, unknown>): boolean {
  return Object.values(front).every((value) => value === null || ['string', 'number', 'boolean'].includes(typeof value) || (Array.isArray(value) && value.every((item) => typeof item === 'string')));
}

/** A `[[wikilink]]` to a file by its name without extension. */
export const wikilink = (name: string): string => `[[${name}]]`;
