import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { isTemplateField } from './fields';

/**
 * The text of a template (spec 2026-12-10-work-document-templates-design §4.5): a tree of our own, the same for the editor
 * and for the Word writer, and the only form a template is stored in. What the editor sends is checked again here, node by
 * node, and a node, a mark or a key that is not in the schema is refused: no HTML, no style, no address is ever stored.
 *
 * No message repeats what was sent: a template's text may be an old act's.
 */

export const MAX_BODY_BYTES = 300 * 1024;
export const MAX_BLOCKS = 3_000;
export const MAX_FIELDS = 500;
export const MAX_ASKS = 50;
export const MAX_COLUMNS = 20;
export const MAX_ROWS = 500;

const UNKNOWN = 'Il testo del modello contiene qualcosa che non si può salvare.';
/** Characters no document carries: the controls (a line break is its own node) and the ones that turn a text around. */
// eslint-disable-next-line no-control-regex
const NOT_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
/** Half of a pair, which no file can carry. */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const clean = (value: string): string => value.normalize('NFC').replace(/[\t\n\r]/g, ' ').replace(NOT_TEXT, '').replace(LONE, '\ufffd');

const marks = z.array(z.enum(['bold', 'italic', 'underline'], { error: UNKNOWN })).max(3).transform((list) => [...new Set(list)]).optional();
const inline = z.discriminatedUnion(
  'type',
  [
    z.object({ type: z.literal('text'), text: z.string().max(20_000, { message: 'Un paragrafo del modello è troppo lungo.' }).transform(clean), marks }).strict(),
    z.object({ type: z.literal('field'), name: z.string().max(60).refine(isTemplateField, { message: "Il modello usa un campo che non è nell'elenco." }), marks }).strict(),
    z
      .object({
        type: z.literal('ask'),
        label: z
          .string()
          .max(200, { message: 'Una domanda ha da 1 a 80 caratteri.' })
          .transform((value) => clean(value).replace(/\s+/g, ' ').trim())
          .refine((value) => value.length >= 1 && value.length <= 80, { message: 'Una domanda ha da 1 a 80 caratteri.' }),
        long: z.boolean().optional(),
        marks,
      })
      .strict(),
    z.object({ type: z.literal('break') }).strict(),
  ],
  { error: UNKNOWN },
);
export const PARAGRAPH_STYLES = ['text', 'title', 'subtitle', 'heading', 'quote', 'signature'] as const;
export const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;
const paragraph = z
  .object({
    type: z.literal('paragraph'),
    style: z.enum(PARAGRAPH_STYLES, { error: UNKNOWN }),
    align: z.enum(ALIGNMENTS, { error: UNKNOWN }).optional(),
    content: z.array(inline).max(2_000),
  })
  .strict();

/** A list written out to its three levels: a schema that called itself would go as deep as what is sent. */
const listOf = <T extends z.ZodType>(inside: T) => z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(z.object({ content: z.array(inside).min(1).max(100) }).strict()).min(1).max(MAX_BLOCKS) }).strict();
const list = listOf(z.union([paragraph, listOf(z.union([paragraph, listOf(paragraph)], { error: UNKNOWN }))], { error: UNKNOWN }));

const table = z
  .object({ type: z.literal('table'), headerRow: z.boolean(), rows: z.array(z.array(z.array(paragraph).min(1).max(50)).min(1).max(MAX_COLUMNS)).min(1).max(MAX_ROWS) })
  .strict()
  .refine((value) => value.rows.every((row) => row.length === value.rows[0].length), { message: 'Le righe di una tabella hanno lo stesso numero di colonne.' });

const body = z.object({ schemaVersion: z.literal(1, { error: UNKNOWN }), content: z.array(z.union([paragraph, list, table, z.object({ type: z.literal('pageBreak') }).strict()], { error: UNKNOWN })).min(1).max(MAX_BLOCKS) }).strict();

export type TemplateBody = z.infer<typeof body>;
export type TemplateBlock = TemplateBody['content'][number];
export type TemplateParagraph = z.infer<typeof paragraph>;
export type TemplateInline = z.infer<typeof inline>;
type Block = TemplateBlock | { type: 'list'; ordered: boolean; items: Array<{ content: Block[] }> };

/** Every paragraph of a text, in reading order, inside lists and tables too. */
export function* paragraphsOf(blocks: readonly Block[]): Generator<TemplateParagraph> {
  for (const block of blocks) {
    if (block.type === 'paragraph') yield block;
    else if (block.type === 'list') for (const item of block.items) yield* paragraphsOf(item.content);
    else if (block.type === 'table') for (const row of block.rows) for (const cell of row) yield* cell;
  }
}

/** What a template uses: the fields, each once, in reading order; its questions, each once, long if any of them is. */
export function usesOf(text: TemplateBody): { fields: string[]; asks: Array<{ label: string; long: boolean }> } {
  const fields = new Set<string>();
  const asks = new Map<string, boolean>();
  for (const { content } of paragraphsOf(text.content)) {
    for (const node of content) {
      if (node.type === 'field') fields.add(node.name);
      if (node.type === 'ask') asks.set(node.label, (asks.get(node.label) ?? false) || node.long === true);
    }
  }
  return { fields: [...fields], asks: [...asks].map(([label, long]) => ({ label, long })) };
}

/** How large a text is, for its event: counts only. */
export function sizeOf(text: TemplateBody): { blocks: number; tables: number; lists: number } {
  return { blocks: text.content.length, tables: text.content.filter((block) => block.type === 'table').length, lists: text.content.filter((block) => block.type === 'list').length };
}

/** Levels of objects and arrays in the deepest text the schema has: a paragraph's mark, in a third list, is under this. */
const MAX_DEPTH = 40;
/** Whether what was sent is nested past any text: walked without recursion, which nothing after this could say of itself. */
function tooDeep(sent: unknown): boolean {
  let level: unknown[] = [sent];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_DEPTH) return true;
    const next: unknown[] = [];
    for (const value of level) if (typeof value === 'object' && value !== null) for (const inside of Object.values(value)) next.push(inside);
    level = next;
  }
  return false;
}

/** The bounds a schema would answer as a malformed text: measured first, so that what is too long is told as too long. */
function pastBounds(sent: unknown): boolean {
  const content = (sent as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return false;
  if (content.length > MAX_BLOCKS) return true;
  return content.some((block: { type?: unknown; rows?: unknown } | null) => block?.type === 'table' && Array.isArray(block.rows) && (block.rows.length > MAX_ROWS || block.rows.some((row) => Array.isArray(row) && row.length > MAX_COLUMNS)));
}

const tooLarge = () => new AppError(422, 'Il modello è troppo lungo o troppo complesso.', 'template_too_large');

/** A text as a request sends it: checked, cleaned, within the bounds (422 past one, 400 outside the schema). */
export function readBody(sent: unknown): TemplateBody {
  if (tooDeep(sent)) throw new AppError(400, UNKNOWN);
  // Measured before it is walked: the request's own limit is larger.
  if (Buffer.byteLength(JSON.stringify(sent) ?? '', 'utf8') > MAX_BODY_BYTES) throw tooLarge();
  if (pastBounds(sent)) throw tooLarge();
  const text = body.parse(sent);
  let paragraphs = 0;
  let fields = 0;
  for (const { content } of paragraphsOf(text.content)) {
    paragraphs += 1;
    fields += content.filter((node) => node.type === 'field' || node.type === 'ask').length;
  }
  if (paragraphs > MAX_BLOCKS || fields > MAX_FIELDS || usesOf(text).asks.length > MAX_ASKS) throw tooLarge();
  return text;
}
