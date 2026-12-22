import { zipSync } from 'fflate';
import type { Letterhead } from '../contract';
import { imageMime, imageSize } from '../documents/files';
import type { TemplateBlock, TemplateBody, TemplateInline, TemplateParagraph } from './body';
import { gapText } from './fill';

/**
 * A Word file written from a template's text (spec 2026-12-10-work-document-templates-design §6.4): WordprocessingML by
 * hand, zipped with `fflate`, as the workbook's writer does. Pure.
 *
 * - **A text is only ever text**: escaped, in a `w:t`. No value can open an element, and there is no link, no macro, no
 *   remote part: the package's relations are the six parts written here and the logo.
 * - **A gap is seen**: a field or a question still there is written «[manca: …]», highlighted in yellow.
 * - The styles are real Word styles, so a lawyer changes them all at once. The same input gives the same bytes, and the file
 *   says nothing of who made it: no author, no date, no program.
 */

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const xml = (text: string): string => text.replace(INVALID_XML, '�').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const twips = (mm: number): number => Math.round((mm / 25.4) * 1440);
const PAGE = { width: 11906, height: 16838 };

const run = (text: string, props = ''): string => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
const marksOf = (marks: readonly string[] = []): string => `${marks.includes('bold') ? '<w:b/>' : ''}${marks.includes('italic') ? '<w:i/>' : ''}${marks.includes('underline') ? '<w:u w:val="single"/>' : ''}`;
const GAP = '<w:highlight w:val="yellow"/>';
/** `w:rPr` wants its children in the schema's order: highlight comes before the underline. */
const gapProps = (marks: readonly string[] = []): string => `${marks.includes('bold') ? '<w:b/>' : ''}${marks.includes('italic') ? '<w:i/>' : ''}${GAP}${marks.includes('underline') ? '<w:u w:val="single"/>' : ''}`;

function inlineXml(node: TemplateInline): string {
  if (node.type === 'break') return '<w:r><w:br/></w:r>';
  if (node.type === 'text') return node.text === '' ? '' : run(node.text, marksOf(node.marks));
  return run(gapText(node), gapProps(node.marks));
}

const STYLE: Record<TemplateParagraph['style'], string> = { text: 'Normal', title: 'Title', subtitle: 'Subtitle', heading: 'ActHeading', quote: 'Quote', signature: 'Signature' };
const ALIGN = { left: 'left', center: 'center', right: 'right', justify: 'both' } as const;

/** A paragraph; `list`: its level and its list, `null` for a later paragraph of the same item, which is only indented. */
function paragraphXml(paragraph: TemplateParagraph, list?: { level: number; num: number | null }, before = ''): string {
  const props = [
    paragraph.style === 'text' ? '' : `<w:pStyle w:val="${STYLE[paragraph.style]}"/>`,
    list && list.num !== null ? `<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.num}"/></w:numPr>` : '',
    list && list.num === null ? `<w:ind w:left="${720 * (list.level + 1)}"/>` : '',
    paragraph.align ? `<w:jc w:val="${ALIGN[paragraph.align]}"/>` : '',
  ].join('');
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${before}${paragraph.content.map(inlineXml).join('')}</w:p>`;
}

type ListBlock = Extract<TemplateBlock, { type: 'list' }>;
type AnyList = { type: 'list'; ordered: boolean; items: ReadonlyArray<{ content: ReadonlyArray<TemplateParagraph | AnyList> }> };

/** The document's body, and how each of its lists counts: one `w:num` per list, so that every list starts from one. */
function bodyXml(body: TemplateBody, width: number): { content: string; lists: boolean[] } {
  const lists: boolean[] = [];
  const listXml = (list: AnyList, level: number): string => {
    lists.push(list.ordered);
    const num = lists.length;
    return list.items
      .map((item) => {
        let first = true;
        return item.content
          .map((block) => {
            if (block.type === 'list') return listXml(block, Math.min(level + 1, 2));
            const out = paragraphXml(block, { level, num: first ? num : null });
            first = false;
            return out;
          })
          .join('');
      })
      .join('');
  };
  const tableXml = (table: Extract<TemplateBlock, { type: 'table' }>): string => {
    const columns = table.rows[0].length;
    const cell = Math.floor(width / columns);
    const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('');
    const rows = table.rows
      .map((row, at) => `<w:tr>${at === 0 && table.headerRow ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${row.map((paragraphs) => `<w:tc><w:tcPr><w:tcW w:w="${cell}" w:type="dxa"/></w:tcPr>${paragraphs.map((paragraph) => paragraphXml(paragraph)).join('')}</w:tc>`).join('')}</w:tr>`)
      .join('');
    // A paragraph after it: two tables in a row would be one, and a file may not end with one.
    return `<w:tbl><w:tblPr><w:tblW w:w="${cell * columns}" w:type="dxa"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${cell}"/>`.repeat(columns)}</w:tblGrid>${rows}</w:tbl><w:p/>`;
  };
  const content = body.content
    .map((block) => {
      if (block.type === 'paragraph') return paragraphXml(block);
      if (block.type === 'list') return listXml(block as ListBlock, 0);
      if (block.type === 'table') return tableXml(block);
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    })
    .join('');
  return { content, lists };
}

function numberingXml(lists: readonly boolean[]): string {
  const level = (ordered: boolean, at: number) => {
    const format = ordered ? ['decimal', 'lowerLetter', 'lowerRoman'][at] : 'bullet';
    const text = ordered ? `%${at + 1}${at === 0 ? '.' : ')'}` : ['•', '–', '·'][at];
    return `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (at + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  };
  const abstract = [true, false].map((ordered, id) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>${[0, 1, 2].map((at) => level(ordered, at)).join('')}</w:abstractNum>`).join('');
  const nums = lists.map((ordered, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${ordered ? 0 : 1}"/>${[0, 1, 2].map((at) => `<w:lvlOverride w:ilvl="${at}"><w:startOverride w:val="1"/></w:lvlOverride>`).join('')}</w:num>`).join('');
  return `${HEAD}<w:numbering ${W}>${abstract}${nums}</w:numbering>`;
}

const LINE = { single: 240, oneAndHalf: 360, double: 480 } as const;

function stylesXml(look: Letterhead): string {
  const style = (id: string, name: string, paragraph: string, character = '') =>
    `<w:style w:type="paragraph" ${['ActHeading'].includes(id) ? 'w:customStyle="1" ' : ''}w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${paragraph}</w:pPr>${character ? `<w:rPr>${character}</w:rPr>` : ''}</w:style>`;
  const size = look.size * 2;
  return (
    `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${xml(look.font)}" w:hAnsi="${xml(look.font)}" w:cs="${xml(look.font)}" w:eastAsia="${xml(look.font)}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="it-IT"/></w:rPr></w:rPrDefault>`
    + `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="${LINE[look.spacing]}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="both"/></w:pPr></w:style>'
    + style('Title', 'Title', '<w:keepNext/><w:spacing w:before="240" w:after="240"/><w:jc w:val="center"/>', '<w:b/>')
    + style('Subtitle', 'Subtitle', '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:jc w:val="left"/>', '<w:b/>')
    + style('ActHeading', "Intestazione dell'atto", '<w:jc w:val="center"/>', '<w:b/><w:caps/>')
    + style('Quote', 'Quote', '<w:ind w:left="720" w:right="720"/>', '<w:i/>')
    + style('Signature', 'Signature', '<w:spacing w:before="240"/><w:jc w:val="right"/>')
    + '</w:styles>'
  );
}

type Line = Letterhead['above'][number];
const lineXml = (line: Line): string => `<w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="${line.align}"/></w:pPr>${line.text ? run(line.text, line.bold ? '<w:b/>' : '') : ''}</w:p>`;

/** The logo, scaled to at most 60 by 25 millimetres. */
function logoXml(size: { width: number; height: number }, place: Letterhead['logoPlace']): string {
  const mm = 36_000;
  const scale = Math.min((60 * mm) / size.width, (25 * mm) / size.height);
  const [cx, cy] = [Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale))];
  return `<w:p><w:pPr><w:spacing w:after="60" w:line="240" w:lineRule="auto"/><w:jc w:val="${place}"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Logo"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}
const DRAWING = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const relations = (rows: ReadonlyArray<readonly [id: string, type: string, target: string]>): string =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rows.map(([id, type, target]) => `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export interface DocxInput {
  body: TemplateBody;
  /** The fonts, the size, the spacing and the margins hold always; the rest only with `letterhead`. */
  look: Letterhead;
  letterhead: boolean;
  logo: Buffer | null;
  /** Words written above the text, highlighted: a template that nobody approved says so (§7.2). */
  warning: string | null;
}

export function writeDocx({ body, look, letterhead, logo, warning }: DocxInput): Buffer {
  const { top, right, bottom, left } = look.margins;
  const width = PAGE.width - twips(left) - twips(right);
  const { content, lists } = bodyXml(body, width);
  const size = letterhead && logo ? imageSize(logo) : null;
  const extension = size && logo && imageMime(logo) === 'image/jpeg' ? 'jpeg' : 'png';
  const above = letterhead && (size !== null || look.above.length > 0);
  const below = letterhead && (look.pageNumbers || look.below.length > 0);
  const notice = warning === null ? '' : `<w:p>${run(warning, `<w:b/>${GAP}`)}</w:p>`;
  const section =
    `<w:sectPr>${above ? '<w:headerReference w:type="default" r:id="rId3"/>' : ''}${below ? '<w:footerReference w:type="default" r:id="rId4"/>' : ''}`
    + `<w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/><w:pgMar w:top="${twips(top)}" w:right="${twips(right)}" w:bottom="${twips(bottom)}" w:left="${twips(left)}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
  const parts: Record<string, string | Uint8Array> = {
    '[Content_Types].xml':
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + (size ? `<Default Extension="${extension}" ContentType="image/${extension}"/>` : '')
      + `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/>`
      + `${above ? `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` : ''}${below ? `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` : ''}</Types>`,
    '_rels/.rels': relations([['rId1', 'officeDocument', 'word/document.xml']]),
    'word/document.xml': `${HEAD}<w:document ${W} ${R}><w:body>${notice}${content}${section}</w:body></w:document>`,
    'word/styles.xml': stylesXml(look),
    'word/numbering.xml': numberingXml(lists),
    'word/_rels/document.xml.rels': relations([
      ['rId1', 'styles', 'styles.xml'],
      ['rId2', 'numbering', 'numbering.xml'],
      ...(above ? [['rId3', 'header', 'header1.xml'] as const] : []),
      ...(below ? [['rId4', 'footer', 'footer1.xml'] as const] : []),
    ]),
  };
  if (above) {
    parts['word/header1.xml'] = `${HEAD}<w:hdr ${W} ${R} ${DRAWING}>${size ? logoXml(size, look.logoPlace) : ''}${look.above.map(lineXml).join('')}<w:p/></w:hdr>`;
    if (size && logo) {
      parts['word/_rels/header1.xml.rels'] = relations([['rId1', 'image', `media/logo.${extension}`]]);
      parts[`word/media/logo.${extension}`] = new Uint8Array(logo);
    }
  }
  if (below) {
    const pages = '<w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
    parts['word/footer1.xml'] = `${HEAD}<w:ftr ${W} ${R}>${look.below.map(lineXml).join('')}${look.pageNumbers ? pages : ''}</w:ftr>`;
  }
  const encoder = new TextEncoder();
  const files = Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, typeof part === 'string' ? encoder.encode(part) : part]));
  // A fixed instant: the file does not say when it was made.
  return Buffer.from(zipSync(files, { level: 6, mtime: new Date(1980, 0, 1) }));
}
