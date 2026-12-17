import { zipSync, type Zippable } from 'fflate';
import { REFUSALS, WorkbookRefusal, openArchive, parseRelationships, parseWorkbookXml, parseXml, xmlTextOf } from './read';
import { columnLetters } from './xlsx';

/**
 * The package of a workbook, as the in-place engine sees it (spec 2026-12-17 §6.1): the parts of an `.xlsx` by name, in the
 * order of the archive, and a small scanner that tells where in a part's text each element starts and ends, so that an edit
 * replaces those characters and nothing else. Pure: bytes in, bytes out.
 *
 * - **Why a scanner and not a parser that writes.** A workbook library that loads and saves keeps what it models and drops
 *   the rest (conditional formats, validations, protections it does not know). Here the part's text is kept whole and an edit
 *   is a list of «replace these characters»: what the edit does not name is the file's own text, to the byte.
 * - **The input is checked before it is scanned.** `openWorkbook` opens the archive under the reader's limits (`read.ts`: size,
 *   entries, inflated bytes, no macros) and `partText` runs a part through the reader's own checks (UTF-8, no document type
 *   definition) and a real XML parser (`saxes`, depth-bounded) before the scanner trusts its text to be well-formed.
 * - **Deterministic.** `saveArchive` writes the parts in the order they were read, with a fixed timestamp.
 */

/** The parts of a workbook by name, and their order in the archive. */
export type Archive = { names: string[]; parts: Map<string, Uint8Array> };

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `new Date(1980, 0, 1)` in local time, as `xlsx.ts` does: the zip stores local fields, so the same ones come out in any zone. */
const zipTime = (): Date => new Date(1980, 0, 1, 0, 0, 0);

/** Opens the bytes of a workbook under the reader's limits, keeping every part, or throws a `WorkbookRefusal`. */
export function openWorkbook(bytes: Uint8Array): Archive {
  const { parts, names } = openArchive(bytes, true);
  const types = parts.get('[Content_Types].xml');
  if (!types || !parts.has('xl/workbook.xml') || !parts.has('xl/_rels/workbook.xml.rels')) throw new WorkbookRefusal(REFUSALS.unreadable);
  const typesText = xmlTextOf(types);
  if (/macroEnabled/i.test(typesText)) throw new WorkbookRefusal(REFUSALS.macro);
  // An Excel template (.xltx) is not a workbook: Excel would open it as a new file, and what is written in it would be lost on save.
  if (/spreadsheetml\.template\.main\+xml/i.test(typesText)) throw new WorkbookRefusal(REFUSALS.template);
  return { names, parts };
}

/** A copy that can be changed without touching the original (the parts' bytes are shared, never changed in place). */
export const cloneArchive = (archive: Archive): Archive => ({ names: [...archive.names], parts: new Map(archive.parts) });

/** The archive as bytes: the parts in their order, deterministic (the same parts give the same bytes). */
export function saveArchive(archive: Archive): Uint8Array {
  const zippable: Zippable = {};
  for (const name of archive.names) {
    const data = archive.parts.get(name);
    if (data !== undefined) zippable[name] = [data, { level: 6, mtime: zipTime() }];
  }
  return zipSync(zippable);
}

export function removePart(archive: Archive, name: string): void {
  archive.parts.delete(name);
  archive.names = archive.names.filter((entry) => entry !== name);
}

/** The text of an XML part, after the reader's checks and a full parse: what the scanner may rely on. */
export function partText(archive: Archive, name: string): string {
  const part = archive.parts.get(name);
  if (part === undefined) throw new WorkbookRefusal(REFUSALS.unreadable);
  const text = xmlTextOf(part);
  parseXml(part, {});
  return text;
}

export const setPartText = (archive: Archive, name: string, text: string): void => {
  archive.parts.set(name, utf8(text));
};

// --- Sheets -----------------------------------------------------------------------------------------------------

/** A sheet of the workbook: its name, its place among the sheets (what `localSheetId` of a defined name counts), its part. */
export type SheetInfo = { name: string; index: number; part: string | undefined; hidden: boolean };

/** The sheets of the workbook in order, with the part of each (undefined for a sheet that is not a worksheet). */
export function listSheets(archive: Archive): SheetInfo[] {
  const workbook = archive.parts.get('xl/workbook.xml');
  const rels = archive.parts.get('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new WorkbookRefusal(REFUSALS.unreadable);
  const { sheets } = parseWorkbookXml(workbook);
  const targets = parseRelationships(rels);
  return sheets.map((sheet, index) => ({ name: sheet.name, index, part: targets.get(sheet.relId), hidden: sheet.hidden }));
}

/** A sheet by its name, which Excel compares without regard to case; undefined when there is none or the name is ambiguous. */
export function findSheet(sheets: readonly SheetInfo[], name: string): SheetInfo | undefined {
  const wanted = name.toLowerCase();
  const found = sheets.filter((sheet) => sheet.name.toLowerCase() === wanted);
  return found.length === 1 ? found[0] : undefined;
}

// --- Text of XML ------------------------------------------------------------------------------------------------

/** The characters an XML text or attribute holds, from their escaped form. */
export const decodeXml = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_all, body: string) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return String.fromCodePoint(body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10));
    }
  });

/** A text as it goes between tags. */
export const encodeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');

/** A text as it goes in a double-quoted attribute: tab and line breaks as references, or a parser would turn them into spaces. */
export const encodeAttr = (text: string): string => encodeText(text).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;');

// --- The scanner ------------------------------------------------------------------------------------------------

/** An opening tag: its name as written (with a prefix, if any), where it starts and ends in the text, and the text of its attributes. */
export type Tag = { name: string; start: number; end: number; selfClosing: boolean; attrs: string; depth: number };

export type ScanHandlers = {
  /** `stack` is the open elements above this one, the parent last. */
  open?: (tag: Tag, stack: readonly Tag[]) => void;
  /** For an element with content, `closeStart` and `closeEnd` bound its closing tag; for a self-closing one both are `tag.end`. */
  close?: (tag: Tag, closeStart: number, closeEnd: number, stack: readonly Tag[]) => void;
};

/** The name of an element without its prefix. */
export const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

/**
 * Walks the text of a well-formed XML part and reports each element with its offsets. Comments, processing instructions and
 * CDATA sections are skipped, a `>` inside an attribute value does not end a tag, and text is never reported: a caller that
 * wants the text of an element slices it between `tag.end` and `closeStart`. The text must have passed `partText` first.
 */
export function scanXml(xml: string, handlers: ScanHandlers): void {
  const stack: Tag[] = [];
  const length = xml.length;
  let at = 0;
  while (at < length) {
    const lt = xml.indexOf('<', at);
    if (lt < 0) break;
    const next = xml.charCodeAt(lt + 1);
    if (next === 33 /* ! */) {
      if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt + 4);
        at = end < 0 ? length : end + 3;
      } else if (xml.startsWith('<![CDATA[', lt)) {
        const end = xml.indexOf(']]>', lt + 9);
        at = end < 0 ? length : end + 3;
      } else {
        const end = xml.indexOf('>', lt);
        at = end < 0 ? length : end + 1;
      }
      continue;
    }
    if (next === 63 /* ? */) {
      const end = xml.indexOf('?>', lt + 2);
      at = end < 0 ? length : end + 2;
      continue;
    }
    if (next === 47 /* / */) {
      const end = xml.indexOf('>', lt);
      const tag = stack.pop();
      if (end < 0 || tag === undefined) return;
      handlers.close?.(tag, lt, end + 1, stack);
      at = end + 1;
      continue;
    }
    let nameEnd = lt + 1;
    while (nameEnd < length) {
      const code = xml.charCodeAt(nameEnd);
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 47 || code === 62) break;
      nameEnd += 1;
    }
    let quote = 0;
    let end = nameEnd;
    for (; end < length; end += 1) {
      const code = xml.charCodeAt(end);
      if (quote !== 0) {
        if (code === quote) quote = 0;
      } else if (code === 34 || code === 39) quote = code;
      else if (code === 62) break;
    }
    const selfClosing = xml.charCodeAt(end - 1) === 47;
    const tag: Tag = { name: xml.slice(lt + 1, nameEnd), start: lt, end: end + 1, selfClosing, attrs: xml.slice(nameEnd, selfClosing ? end - 1 : end), depth: stack.length };
    handlers.open?.(tag, stack);
    if (selfClosing) handlers.close?.(tag, tag.end, tag.end, stack);
    else stack.push(tag);
    at = end + 1;
  }
}

const attributeMatchers = new Map<string, RegExp>();
function attributeMatcher(name: string): RegExp {
  let matcher = attributeMatchers.get(name);
  if (matcher === undefined) {
    matcher = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
    attributeMatchers.set(name, matcher);
  }
  return matcher;
}

/** An attribute's value, with its entities resolved, from the attribute text of a tag; undefined when there is none. */
export function readAttr(attrs: string, name: string): string | undefined {
  const found = attributeMatcher(name).exec(attrs);
  if (found === null) return undefined;
  return decodeXml(found[1] ?? found[2] ?? '');
}

/**
 * An opening tag with an attribute set (or removed, with null): the rest of the tag is as it was. `tagText` is the whole
 * opening tag, `<row r="5" spans="1:3">`.
 */
export function setAttr(tagText: string, name: string, value: string | null): string {
  const matcher = attributeMatcher(name);
  const found = matcher.exec(tagText);
  if (found !== null) {
    const lead = found[0].match(/^\s*/)?.[0] ?? '';
    return tagText.slice(0, found.index) + (value === null ? '' : `${lead}${name}="${encodeAttr(value)}"`) + tagText.slice(found.index + found[0].length);
  }
  if (value === null) return tagText;
  const tail = tagText.endsWith('/>') ? 2 : 1;
  return `${tagText.slice(0, tagText.length - tail)} ${name}="${encodeAttr(value)}"${tagText.slice(tagText.length - tail)}`;
}

/** A change to a text: the characters from `start` up to `end` become `text` (a zero-length range is an insertion). */
export type Edit = { start: number; end: number; text: string };

/** Applies edits to a text. They must not overlap; ones at the same place keep the order they were given in. */
export function applyEdits(xml: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - a.start - (b.end - b.start));
  let out = '';
  let cursor = 0;
  for (const edit of ordered) {
    if (edit.start < cursor) throw new Error('overlapping edits');
    out += xml.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + xml.slice(cursor);
}

// --- Cells ------------------------------------------------------------------------------------------------------

/** The 0-based index of a column from its letters. */
export const columnIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, letter) => n * 26 + (letter.charCodeAt(0) - 64), 0) - 1;

export const MAX_COLUMN = 16_383;
export const MAX_ROW = 1_048_576;

/** A cell reference `AB12` as its 0-based column and 1-based row, or null. */
export function parseCellRef(ref: string): { column: number; row: number } | null {
  const found = /^([A-Za-z]{1,3})(\d{1,7})$/.exec(ref);
  if (!found) return null;
  const column = columnIndex(found[1]);
  const row = Number(found[2]);
  return column <= MAX_COLUMN && row >= 1 && row <= MAX_ROW ? { column, row } : null;
}

export const cellRef = (column: number, row: number): string => `${columnLetters(column)}${row}`;

// --- Recalculation ----------------------------------------------------------------------------------------------

/**
 * Makes the program that opens the file compute every formula again: `fullCalcOnLoad="1"` on `calcPr` of the workbook (added when
 * there is none), and no calculation chain, which lists the cells that hold formulas and would be stale (the part, its
 * relationship and its content type are removed; a program makes a new one when it saves). The cached values of the formulas stay in
 * the file as they were: a program that recalculates on load ignores them, and one that does not shows what the template showed.
 */
export function forceRecalculation(archive: Archive): void {
  const workbook = partText(archive, 'xl/workbook.xml');
  let calcPr: Tag | undefined;
  let insertAfter = -1;
  scanXml(workbook, {
    open: (tag) => {
      if (tag.depth === 1 && tag.name === 'calcPr') calcPr = tag;
    },
    close: (tag, _closeStart, closeEnd) => {
      if (tag.depth === 1 && ['sheets', 'functionGroups', 'externalReferences', 'definedNames'].includes(tag.name)) insertAfter = Math.max(insertAfter, closeEnd);
    },
  });
  if (calcPr !== undefined) {
    const whole = workbook.slice(calcPr.start, calcPr.end);
    setPartText(archive, 'xl/workbook.xml', workbook.slice(0, calcPr.start) + setAttr(whole, 'fullCalcOnLoad', '1') + workbook.slice(calcPr.end));
  } else {
    if (insertAfter < 0) throw new WorkbookRefusal(REFUSALS.unreadable);
    setPartText(archive, 'xl/workbook.xml', `${workbook.slice(0, insertAfter)}<calcPr fullCalcOnLoad="1"/>${workbook.slice(insertAfter)}`);
  }

  if (archive.parts.has('xl/calcChain.xml')) removePart(archive, 'xl/calcChain.xml');
  dropElements(archive, 'xl/_rels/workbook.xml.rels', (tag) => tag.name === 'Relationship' && /\/calcChain$/.test(readAttr(tag.attrs, 'Type') ?? ''));
  dropElements(archive, '[Content_Types].xml', (tag) => tag.name === 'Override' && /^\/?xl\/calcChain\.xml$/i.test(readAttr(tag.attrs, 'PartName') ?? ''));
}

/** Removes from a part the elements `isTarget` picks (and what is inside them); the part is untouched when there is none. */
function dropElements(archive: Archive, name: string, isTarget: (tag: Tag) => boolean): void {
  if (!archive.parts.has(name)) return;
  const text = partText(archive, name);
  const edits: Edit[] = [];
  scanXml(text, {
    close: (tag, _closeStart, closeEnd) => {
      if (isTarget(tag)) edits.push({ start: tag.start, end: closeEnd, text: '' });
    },
  });
  if (edits.length > 0) setPartText(archive, name, applyEdits(text, edits));
}
