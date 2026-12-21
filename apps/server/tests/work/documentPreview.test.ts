import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { textToDocx } from '../../src/pratica/docText';
import { previewOf } from '../../src/work/documents/files';
import { isWordDocument, wordPreview, WordPreviewError } from '../../src/work/documents/wordPreview';
import { app, authHeader, lawyer, made, onLocalFile, request, type Lawyer } from './support';

/**
 * The Word preview's server half (spec docs/superpowers/specs/2026-12-07-work-documents-design.md §8.2, §8.3, B2 part
 * 3): a Word file recognised by its bytes, and its text as HTML built from the converter's own tags. Invented text.
 */

/** A ZIP of deflated entries, as Word writes one. */
function zip(entries: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}
const TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const word = (body: string): Buffer => zip({ '[Content_Types].xml': TYPES, 'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>` });
const run = (text: string, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inner}</w:p>`;

/** Every tag the converter may write. */
const ALLOWED = new Set(['p', 'h1', 'h2', 'h3', 'ul', 'li', 'strong', 'em', 'u', 'br', 'table', 'tr', 'td']);
const tagsOf = (html: string) => [...html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)].map((m) => ({ tag: m[1].toLowerCase(), attrs: m[2].trim() }));

describe('a Word file, recognised by its bytes (spec §8.2)', () => {
  it('is a ZIP whose content types declare a Word document, under 20 MB; nothing else is', () => {
    expect(isWordDocument(textToDocx('Atto'))).toBe(true);
    expect(previewOf(textToDocx('Atto'))).toEqual({ preview: 'docx', pixels: null });
    expect(isWordDocument(zip({ 'mimetype': 'application/vnd.oasis.opendocument.text', 'content.xml': '<x/>' }))).toBe(false);
    expect(isWordDocument(zip({ 'a.txt': 'ciao' }))).toBe(false);
    expect(isWordDocument(Buffer.from('%PDF-1.7'))).toBe(false);
    expect(isWordDocument(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBe(false);
  });
});

describe('a Word file, as HTML built from the converter\'s own tags (spec §8.3)', () => {
  it('keeps headings, paragraphs, bold, italic, underline, lists, tables, tabs and breaks', () => {
    const html = wordPreview(word([
      para(run('Atto di citazione'), '<w:pStyle w:val="Titolo1"/>'),
      para(run('Fatto', '') , '<w:pStyle w:val="Heading2"/>'),
      para(`${run('Il signor ')}${run('Mario Bianchi', '<w:b/>')}${run(' conveniva ', '<w:i/>')}${run('in giudizio', '<w:u w:val="single"/>')}${run('non grassetto', '<w:b w:val="0"/>')}`),
      para(`<w:r><w:t>prima</w:t><w:tab/><w:t>dopo</w:t><w:br/><w:t>a capo</w:t></w:r>`),
      para(run('primo punto'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
      para(run('secondo punto'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
      '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + para(run('Intestazione')) + '</w:tc></w:tr><w:tr><w:tc>' + para(run('A')) + '</w:tc><w:tc>' + para(run('B')) + '</w:tc></w:tr></w:tbl>',
      '<w:p/>',
    ].join('')));
    expect(html).toBe([
      '<h1>Atto di citazione</h1>',
      '<h2>Fatto</h2>',
      '<p>Il signor <strong>Mario Bianchi</strong><em> conveniva </em><u>in giudizio</u>non grassetto</p>',
      '<p>prima\tdopo<br>a capo</p>',
      '<ul><li>primo punto</li><li>secondo punto</li></ul>',
      '<table><tr><td colspan="2">Intestazione</td></tr><tr><td>A</td><td>B</td></tr></table>',
      '<p></p>',
    ].join(''));
  });

  it('lets nothing of the file\'s own markup through: scripts, links, images, fields, attributes are not read', () => {
    const html = wordPreview(word([
      para(run('&lt;script&gt;alert(1)&lt;/script&gt; &amp;lt;img src=x onerror=alert(1)&amp;gt; &#0; &#xD800; &#x1F600;')),
      para('<w:hyperlink r:id="rId9" w:tooltip="javascript:alert(1)">' + run('testo del collegamento') + '</w:hyperlink>'),
      para('<w:r><w:drawing><a:blip r:embed="rId5" xmlns:a="a"/></w:drawing></w:r><w:r><w:instrText>HYPERLINK "https://esempio.invalid"</w:instrText></w:r>'),
      para(run('dopo'), '<w:pStyle w:val="&quot; onclick=&quot;alert(1)"/>'),
      '<w:sectPr><w:headerReference r:id="rId1"/></w:sectPr><script>alert(1)</script><object data="x"/>',
    ].join('')));
    for (const { tag, attrs } of tagsOf(html)) expect({ tag, attrs }).toEqual({ tag: expect.toSatisfy((t: string) => ALLOWED.has(t)), attrs: '' });
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('testo del collegamento');
    expect(html).toContain('😀');
    expect(html).not.toMatch(/esempio\.invalid|rId|onclick|<script|<img|<object|javascript:|\u0000/);
  });

  it('reads an empty paragraph written as one tag without swallowing what follows, and a toggle switched off in either quotes', () => {
    const html = wordPreview(word([
      '<w:p w:rsidR="00A1"/>',
      '<w:tbl><w:tr><w:tc>' + para(run('dentro')) + '</w:tc></w:tr></w:tbl>',
      para(run('dopo')),
      para(`${run('a', "<w:b w:val='0'/>")}${run('b', '<w:i w:val="off"/>')}${run('c', '<w:u w:val="none"/>')}${run('d', '<w:b w:val="1"/>')}`),
      // A table inside a cell: its text joins the cell that holds it.
      '<w:tbl><w:tr><w:tc>' + para(run('fuori')) + '<w:tbl><w:tr><w:tc>' + para(run('annidata')) + '</w:tc></w:tr></w:tbl></w:tc><w:tc>' + para(run('accanto')) + '</w:tc></w:tr></w:tbl>',
    ].join('')));
    expect(html).toBe('<p></p><table><tr><td>dentro</td></tr></table><p>dopo</p><p>abc<strong>d</strong></p><table><tr><td>fuori<br>annidata</td><td>accanto</td></tr></table>');
  });

  it('reads a text box once, inside the paragraph that holds it, and spans as digits only', () => {
    const box = '<w:txbxContent>' + para(run('riquadro')) + '</w:txbxContent>';
    const html = wordPreview(word(
      para(`${run('prima ')}<w:r><mc:AlternateContent><mc:Choice>${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r>${run(' dopo')}`)
      + '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="1e1"/></w:tcPr>' + para(run('x')) + '</w:tc></w:tr></w:tbl>',
    ));
    expect(html).toBe('<p>prima riquadro dopo</p><table><tr><td>x</td></tr></table>');
  });

  it('counts what it builds as it builds it: text that escaping multiplies stops at the bound', () => {
    const started = Date.now();
    expect(() => wordPreview(word(para(run('"'.repeat(8 * 1024 * 1024)))))).toThrow(WordPreviewError);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('grows with the file, never faster: thousands of tags left open take milliseconds', () => {
    for (const body of ['<w:p '.repeat(200_000), '<w:p>'.repeat(200_000), '<w:body>'.repeat(200_000), `<w:p><w:r>${'<w:t '.repeat(200_000)}`, '<w:tbl><w:tr>'.repeat(100_000), `${'<w:p>'.repeat(100_000)}${'</w:p>'.repeat(100_000)}`]) {
      const started = Date.now();
      try {
        wordPreview(word(body));
      } catch (error) {
        expect(error).toBeInstanceOf(WordPreviewError);
      }
      expect(Date.now() - started).toBeLessThan(3000);
    }
  });

  it('stops within its bounds: a file too large, a part that inflates past 50 MB, a damaged package, no time left', () => {
    const fail = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return error instanceof WordPreviewError ? error.message : `other: ${String(error)}`;
      }
      return 'no error';
    };
    expect(fail(() => wordPreview(Buffer.alloc(20 * 1024 * 1024 + 1)))).toBe('too_large');
    // 60 MB of spaces inflate from a few dozen kilobytes.
    const bomb = zip({ '[Content_Types].xml': TYPES, 'word/document.xml': Buffer.alloc(60 * 1024 * 1024, 0x20) });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(fail(() => wordPreview(bomb))).toBe('too_large');
    expect(fail(() => wordPreview(zip({ '[Content_Types].xml': TYPES })))).toBe('unreadable');
    expect(fail(() => wordPreview(zip({ '[Content_Types].xml': TYPES, 'word/document.xml': '<w:document>senza corpo</w:document>' })))).toBe('unreadable');
    expect(fail(() => wordPreview(Buffer.from('non uno zip')))).toBe('unreadable');
    expect(fail(() => wordPreview(word(para(run('x'))), -1))).toBe('too_slow');
  });
});

describe.skipIf(!onLocalFile)('the preview route', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-preview-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });
  const upload = async (api: Lawyer, practice: string, content: Buffer, name: string) => {
    await api.get('/status');
    return (await request(app).post('/api/work/documents').set(authHeader(api.user)).field('practice', practice).attach('file', content, name)).body;
  };

  it('answers a Word file as HTML, as data; a PDF is the page\'s to draw; a damaged one says so', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const docx = await upload(api, practice.code, word(para(run('Comparsa di costituzione'), '<w:pStyle w:val="Heading1"/>')), 'comparsa.docx');
    expect(docx.preview).toBe('docx');
    const res = await api.get(`/documents/${docx.id}/preview`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ html: '<h1>Comparsa di costituzione</h1>' });
    const pdf = await upload(api, practice.code, Buffer.from('%PDF-1.7\n%%EOF\n'), 'atto.pdf');
    expect((await api.get(`/documents/${pdf.id}/preview`)).body.error).toBe('document_no_preview');
    // Named .docx but not a Word file: no preview at all.
    const fake = await upload(api, practice.code, Buffer.from('<html>'), 'finto.docx');
    expect(fake.preview).toBeNull();
    // Recognised as Word, but without its body: the conversion fails cleanly.
    const broken = await upload(api, practice.code, zip({ '[Content_Types].xml': TYPES }), 'rotto.docx');
    expect(broken.preview).toBe('docx');
    const failed = await api.get(`/documents/${broken.id}/preview`);
    expect({ status: failed.status, error: failed.body.error }).toEqual({ status: 422, error: 'document_preview_failed' });
    expect((await api.get(`/documents/${docx.id}/preview?number=9`)).status).toBe(400);
    const other = await lawyer('un-altro');
    expect((await other.get(`/documents/${docx.id}/preview`)).status).toBe(404);
  });
});
