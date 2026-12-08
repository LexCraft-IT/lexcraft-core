import { zipEntry } from '../../pratica/docText';

/**
 * A Word file's preview (spec 2026-12-07-work-documents-design §8.2, §8.3), on the local server: its text as HTML that
 * is **built, not filtered**. Nothing of the file's own markup reaches the output: the converter reads the parts of
 * `word/document.xml` it knows (paragraphs, headings, runs with bold, italic and underline, tabs and breaks, list items,
 * tables with their cells' spans) and writes its own tags around the text, escaped. Everything else (images, links,
 * fields, styles, scripts, embedded objects, external references) is not read, so it cannot come out.
 *
 * **One pass, linear.** The part is read tag by tag with `indexOf`, never with a regular expression over the body: a
 * crafted file (thousands of unclosed tags) cannot make the work grow faster than the file, and the deadline is
 * checked as the scan goes. A nested table's text joins the cell of the table that holds it.
 *
 * Bounds: the file at most 20 MB; the document part at most 50 MB once inflated (the ZIP's central directory and
 * zlib's own ceiling, `zipEntry`); the HTML at most 5 MB; the work at most `ms` milliseconds. Past one, a
 * `WordPreviewError`, and nothing is kept.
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
  text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,10}|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()];
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    // A control character, a surrogate or a code point past Unicode is dropped.
    if (!(code > 0 && code <= 0x10ffff) || (code < 0x20 && code !== 9 && code !== 10) || (code >= 0xd800 && code <= 0xdfff)) return '';
    return String.fromCodePoint(code);
  });
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The `w:val` of a tag's attributes, in either quotes; null without one. The attributes are one tag's: short work. */
function valOf(attrs: string): string | null {
  const at = attrs.indexOf('w:val');
  if (at < 0) return null;
  const m = /^w:val\s*=\s*(["'])([^"']*)\1/.exec(attrs.slice(at, at + 200));
  return m ? m[2] : null;
}
/** A toggle (bold, italic, underline): on unless its value says off. */
const isOn = (attrs: string): boolean => !['0', 'false', 'off', 'none'].includes((valOf(attrs) ?? '').toLowerCase());

type Run = { text: string; b: boolean; i: boolean; u: boolean };
type Paragraph = { style: string; list: boolean; html: string };
type Cell = { span: number; paragraphs: string[] };

const runHtml = (run: Run): string => {
  let text = run.text;
  if (text === '') return '';
  if (run.u) text = `<u>${text}</u>`;
  if (run.i) text = `<em>${text}</em>`;
  if (run.b) text = `<strong>${text}</strong>`;
  return text;
};

/** A paragraph as a block: a heading by its style's name (English or Italian), a list item when it is numbered. */
function paragraphBlock(p: Paragraph): { kind: 'p' | 'h1' | 'h2' | 'h3' | 'li'; html: string } {
  const level = /^(?:heading|titolo|title)([1-9])?$/i.exec(p.style.replace(/[\s_-]/g, '').slice(0, 40));
  if (level) return { kind: (['h1', 'h2', 'h3'][Math.min(Number(level[1] ?? 1), 3) - 1] as 'h1' | 'h2' | 'h3'), html: p.html };
  return { kind: p.list ? 'li' : 'p', html: p.html };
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
    // zlib past its ceiling: a part that inflates beyond the bound. Anything else: a damaged package.
    throw new WordPreviewError((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'unreadable');
  }

  let out = '';
  let inList = false;
  const emit = (kind: string, html: string) => {
    if (kind === 'li' && !inList) {
      out += '<ul>';
      inList = true;
    } else if (kind !== 'li' && inList) {
      out += '</ul>';
      inList = false;
    }
    out += kind === 'table' ? html : `<${kind}>${html}</${kind}>`;
    if (out.length > MAX_HTML_BYTES) throw new WordPreviewError('too_large');
  };

  let inBody = false;
  let sawBody = false;
  let paragraph: Paragraph | null = null;
  let inPPr = false;
  let run: Run | null = null;
  let inRPr = false;
  let inText = false;
  let tableDepth = 0;
  let rows: string[] = [];
  let row: string[] | null = null;
  let cell: Cell | null = null;
  let inTcPr = false;
  // A text box's alternative content is written twice (`mc:Choice`, `mc:Fallback`): the fallback is skipped, and the
  // box's own paragraphs join the paragraph that holds it.
  let fallbackDepth = 0;
  let boxDepth = 0;
  // Every character the converter builds counts against the bound as it is built, not once a block is done: one text
  // run of 48 MB of `"` would otherwise grow six times over before the check.
  let built = 0;
  const grow = (text: string): string => {
    built += text.length;
    if (built > MAX_HTML_BYTES) throw new WordPreviewError('too_large');
    return text;
  };

  const endParagraph = () => {
    if (!paragraph) return;
    const p = paragraph;
    paragraph = null;
    if (tableDepth > 0) {
      if (cell && p.html !== '') cell.paragraphs.push(p.html);
      return;
    }
    const block = paragraphBlock(p);
    emit(block.kind, block.html);
  };

  let at = 0;
  let steps = 0;
  while (at < xml.length) {
    if ((++steps & 4095) === 1 && Date.now() > deadline) throw new WordPreviewError('too_slow');
    const lt = xml.indexOf('<', at);
    if (lt < 0) break;
    if (inText && run && lt > at) run.text += grow(escape(decode(xml.slice(at, lt))));
    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) break;
    at = gt + 1;
    const raw = xml.slice(lt + 1, gt);
    if (raw[0] === '?' || raw[0] === '!') continue;
    const close = raw[0] === '/';
    const self = raw.endsWith('/');
    const body = raw.slice(close ? 1 : 0, self ? -1 : undefined);
    const space = body.search(/[\s]/);
    const name = space < 0 ? body : body.slice(0, space);
    const attrs = space < 0 ? '' : body.slice(space + 1);

    if (name === 'w:body') {
      if (!close) {
        inBody = true;
        sawBody = true;
      } else break;
      continue;
    }
    if (!inBody) continue;
    if (name === 'mc:Fallback') {
      if (!self) fallbackDepth += close ? -1 : 1;
      continue;
    }
    if (fallbackDepth > 0) continue;
    if (name === 'w:txbxContent') {
      if (!self) boxDepth = Math.max(0, boxDepth + (close ? -1 : 1));
      continue;
    }

    switch (name) {
      case 'w:p':
        if (boxDepth > 0) break;
        if (close) endParagraph();
        else {
          endParagraph();
          paragraph = { style: '', list: false, html: '' };
          if (self) endParagraph();
        }
        break;
      case 'w:pPr':
        inPPr = !close && !self;
        break;
      case 'w:pStyle':
        if (paragraph && inPPr && !close) paragraph.style = (valOf(attrs) ?? '').slice(0, 60);
        break;
      case 'w:numPr':
        if (paragraph && inPPr && !close) paragraph.list = true;
        break;
      case 'w:r':
        if (close || self) {
          if (run && paragraph) paragraph.html += grow(runHtml(run));
          run = null;
          inRPr = false;
          inText = false;
        } else run = { text: '', b: false, i: false, u: false };
        break;
      case 'w:rPr':
        inRPr = !close && !self;
        break;
      case 'w:b':
      case 'w:i':
      case 'w:u':
        if (run && inRPr && !close) run[name.slice(2) as 'b' | 'i' | 'u'] = isOn(attrs);
        break;
      case 'w:t':
        inText = !close && !self && run !== null;
        break;
      case 'w:tab':
        if (run && !close && !inRPr && !inPPr) run.text += grow('\t');
        break;
      case 'w:br':
      case 'w:cr':
        if (run && !close) run.text += grow('<br>');
        break;
      case 'w:tbl':
        if (self) break;
        if (!close) {
          endParagraph();
          tableDepth += 1;
          if (tableDepth === 1) rows = [];
        } else if (tableDepth > 0) {
          tableDepth -= 1;
          if (tableDepth === 0) emit('table', `<table>${rows.join('')}</table>`);
        }
        break;
      case 'w:tr':
        if (tableDepth !== 1 || self) break;
        if (!close) row = [];
        else if (row) {
          rows.push(`<tr>${row.join('')}</tr>`);
          row = null;
        }
        break;
      case 'w:tc':
        if (tableDepth !== 1 || self) break;
        if (!close) cell = { span: 1, paragraphs: [] };
        else if (cell) {
          endParagraph();
          row?.push(`<td${cell.span > 1 ? ` colspan="${cell.span}"` : ''}>${cell.paragraphs.join('<br>')}</td>`);
          cell = null;
        }
        break;
      case 'w:tcPr':
        inTcPr = !close && !self && tableDepth === 1;
        break;
      case 'w:gridSpan':
        if (cell && inTcPr && !close) {
          const value = valOf(attrs) ?? '';
          if (/^\d{1,2}$/.test(value) && Number(value) > 1 && Number(value) <= 63) cell.span = Number(value);
        }
        break;
      default:
        break;
    }
  }
  if (!sawBody) throw new WordPreviewError('unreadable');
  endParagraph();
  if (inList) out += '</ul>';
  return out;
}
