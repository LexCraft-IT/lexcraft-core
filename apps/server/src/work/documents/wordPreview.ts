import { zipEntry } from '../../pratica/docText';

/**
 * A Word file's preview (spec 2026-12-07-work-documents-design §8.2, §8.3), on the local server: its text as HTML that
 * is **built, not filtered**. Nothing of the file's own markup reaches the output: the converter reads the parts of
 * `word/document.xml` it knows (paragraphs, headings, runs with bold, italic and underline, tabs and breaks, list items,
 * tables with their cells' spans) and writes its own tags around the text, escaped. Everything else (images, links,
 * fields, styles, scripts, embedded objects, external references) is not read, so it cannot come out.
 *
 * Bounds: the file at most 20 MB; the document part at most 50 MB once inflated (the ZIP's central directory and
 * zlib's own ceiling, `zipEntry`); the HTML at most 5 MB; the work at most `ms` milliseconds, checked as it goes. Past
 * one, a `WordPreviewError`, and nothing is kept. The regular expressions are linear: no nested quantifiers.
 */

export const MAX_WORD_PREVIEW_BYTES = 20 * 1024 * 1024;
const MAX_PART_BYTES = 50 * 1024 * 1024;
const MAX_HTML_BYTES = 5 * 1024 * 1024;

export class WordPreviewError extends Error {
  constructor(reason: 'too_large' | 'unreadable' | 'too_slow') {
    super(reason);
    this.name = 'WordPreviewError';
  }
}

/** Whether a file is a Word document: a ZIP whose `[Content_Types].xml` declares the main part of one. */
export function isWordDocument(buf: Buffer): boolean {
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) return false;
  try {
    const types = zipEntry(buf, '[Content_Types].xml', 1024 * 1024);
    return types !== null && types.toString('utf8').includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml');
  } catch {
    return false;
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()];
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    // A control character, a surrogate or a code point past Unicode is dropped.
    if (!(code > 0 && code <= 0x10ffff) || (code < 0x20 && code !== 9 && code !== 10) || (code >= 0xd800 && code <= 0xdfff)) return '';
    return String.fromCodePoint(code);
  });
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A run's formatting: on when the property is there and not switched off (`w:val="0"` or `"false"`). */
const on = (props: string, tag: string): boolean => {
  const m = new RegExp(`<w:${tag}(?:\\s[^>]*)?/?>`).exec(props);
  return m !== null && !/w:val="(?:0|false|none)"/.test(m[0]);
};

/** The text of a run, with its tabs and breaks. */
function runHtml(run: string): string {
  const props = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? '';
  let text = '';
  for (const m of run.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\b[^>]*\/>/g)) {
    if (m[1] !== undefined) text += escape(decode(m[1]));
    else text += m[0] === '<w:tab/>' ? '\t' : '<br>';
  }
  if (text === '') return '';
  if (on(props, 'u')) text = `<u>${text}</u>`;
  if (on(props, 'i')) text = `<em>${text}</em>`;
  if (on(props, 'b')) text = `<strong>${text}</strong>`;
  return text;
}

type Block = { kind: 'p' | 'h1' | 'h2' | 'h3' | 'li'; html: string } | { kind: 'table'; html: string };

/** A paragraph: a heading by its style's name (English or Italian), a list item when it is numbered. */
function paragraph(xml: string): Block {
  const props = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(xml)?.[1] ?? '';
  const style = /<w:pStyle\s+w:val="([^"]*)"/.exec(props)?.[1] ?? '';
  const level = /^(?:heading|titolo|title)\s*([1-9])?$/i.exec(style.replace(/[\s_-]/g, ''));
  const html = [...xml.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)].map((m) => runHtml(m[1])).join('');
  if (level) return { kind: (['h1', 'h2', 'h3'][Math.min(Number(level[1] ?? 1), 3) - 1] as 'h1' | 'h2' | 'h3'), html };
  if (/<w:numPr>/.test(props)) return { kind: 'li', html };
  return { kind: 'p', html };
}

/** A table: rows of cells, each with its paragraphs and its column span. Nested tables are read as text. */
function table(xml: string): Block {
  const rows = [...xml.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)].map((row) => {
    const cells = [...row[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].map((cell) => {
      const span = Number(/<w:gridSpan\s+w:val="(\d{1,2})"/.exec(cell[1])?.[1] ?? '1');
      const inner = [...cell[1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g)].map((p) => (p[1] === undefined ? '' : paragraph(p[1]).html)).filter((html) => html !== '').join('<br>');
      return `<td${span > 1 && span <= 63 ? ` colspan="${span}"` : ''}>${inner}</td>`;
    });
    return `<tr>${cells.join('')}</tr>`;
  });
  return { kind: 'table', html: `<table>${rows.join('')}</table>` };
}

/** The preview of a Word file: its body as HTML from the converter's own tags. */
export function wordPreview(buf: Buffer, ms = 10_000): string {
  if (buf.length > MAX_WORD_PREVIEW_BYTES) throw new WordPreviewError('too_large');
  const deadline = Date.now() + ms;
  let xml: string;
  try {
    const part = zipEntry(buf, 'word/document.xml', MAX_PART_BYTES);
    if (!part) throw new WordPreviewError('unreadable');
    xml = part.toString('utf8');
  } catch (error) {
    if (error instanceof WordPreviewError) throw error;
    // zlib past its ceiling: a part that inflates beyond the bound.
    throw new WordPreviewError(error instanceof RangeError || (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'unreadable');
  }
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1];
  if (body === undefined) throw new WordPreviewError('unreadable');
  const blocks: Block[] = [];
  // The body's top level: tables and paragraphs, in order. A table's own paragraphs stay inside it.
  for (const m of body.matchAll(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g)) {
    if (Date.now() > deadline) throw new WordPreviewError('too_slow');
    if (m[0].startsWith('<w:tbl')) blocks.push(table(m[0]));
    else blocks.push(m[1] === undefined ? { kind: 'p', html: '' } : paragraph(m[1]));
  }
  let html = '';
  let inList = false;
  for (const block of blocks) {
    if (block.kind === 'li' && !inList) {
      html += '<ul>';
      inList = true;
    } else if (block.kind !== 'li' && inList) {
      html += '</ul>';
      inList = false;
    }
    html += block.kind === 'table' ? block.html : `<${block.kind}>${block.html}</${block.kind}>`;
    if (html.length > MAX_HTML_BYTES) throw new WordPreviewError('too_large');
  }
  if (inList) html += '</ul>';
  return html;
}
