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
const MAX_FRONT_MATTER_LINES = 1000;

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
  const text = body.replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();
  return `${FENCE}\n${yaml}${FENCE}\n${text === '' ? '' : `\n${text}\n`}`;
}

export type ParsedDocument = { front: Record<string, unknown>; body: string };

/**
 * The YAML core schema, nothing custom: no aliases (`maxAliasCount: 0`), no merge keys, no duplicate keys, and no unknown tag.
 * YAML only warns about an unknown tag (`!!js/function`) and reads its scalar as text; here that is a refusal. The library still
 * resolves the explicit tags of the YAML 1.1 types (`!!binary`, `!!timestamp`, `!!set`, `!!omap`) and hands back a Buffer, a
 * Date, a Set or a Map: the parser lets them through, and `isFlat` is what stops them, so whoever reads a front matter checks it
 * (`readback.ts` does, in `shapeProblem`).
 */
function load(block: string): unknown {
  const document = YAML.parseDocument(block, { schema: 'core', merge: false, strict: true, uniqueKeys: true, logLevel: 'error' });
  if (document.errors.length > 0) throw document.errors[0];
  if (document.warnings.some((warning) => warning.code === 'TAG_RESOLVE_FAILED')) throw new Error('front matter has a custom tag');
  return document.toJS({ maxAliasCount: 0 });
}

/**
 * A document read back: the first block between `---` lines through the YAML core schema (no unknown tags, no aliases, no merge
 * keys), and the rest as the body. Throws on a block that is not YAML, is not a plain mapping, or is over the limit.
 * The read-back (`readback.ts`) reads every file of the folder with it, and the writer compares documents with it.
 */
export function parseDocument(text: string): ParsedDocument {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] !== FENCE) throw new Error('no front matter');
  const end = lines.indexOf(FENCE, 1);
  if (end < 0) throw new Error('front matter not closed');
  const block = lines.slice(1, end).join('\n');
  if (Buffer.byteLength(block, 'utf8') > MAX_FRONT_MATTER_BYTES) throw new Error('front matter too large');
  // The parser's check of repeated keys grows with the square of their number: a front matter has tens of keys.
  if (end > MAX_FRONT_MATTER_LINES) throw new Error('front matter too large');
  const parsed: unknown = block.trim() === '' ? {} : load(block);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('front matter is not a mapping');
  return { front: parsed as Record<string, unknown>, body: lines.slice(end + 1).join('\n').replace(/^\n/, '') };
}

/** Whether a value is flat: no mapping, no list of anything but strings. */
export function isFlat(front: Record<string, unknown>): boolean {
  return Object.values(front).every((value) => value === null || ['string', 'number', 'boolean'].includes(typeof value) || (Array.isArray(value) && value.every((item) => typeof item === 'string')));
}

/** A `[[wikilink]]` to a file by its name without extension. */
export const wikilink = (name: string): string => `[[${name}]]`;
