import { columnIndex, MAX_COLUMN, MAX_ROW } from './ooxml';
import { columnLetters } from './xlsx';

/**
 * A tokenizer for the formulas of a workbook, A1 syntax (spec 2026-12-17 §6.4): it finds the references in a formula's text so
 * that the lengthening of a sheet can move the ends of the ranges that run over it, and refuse what it cannot read. Pure, and
 * it never evaluates anything.
 *
 * What it knows: string literals (`"a ""quoted"" text"`), quoted sheet names (`'Preventivi e parcelle'!$B$3:$B$502`, an
 * apostrophe doubled), unquoted ones (`Eventi!A1`), a cell, a range, a whole column (`$A:$A`) or a whole row range (`3:102`),
 * a function (and the `_xlfn.` prefix newer ones carry), an array constant (`{...}`, skipped as one piece), an error literal,
 * a spill reference (`A1#`), a reference through several sheets (`Sheet1:Sheet3!A1`).
 *
 * What it reports as «unsupported», for the caller to refuse (their reach cannot be read from the text): a reference into
 * another workbook (`[1]Sheet!A1`), a structured reference (`Table1[Column]`), R1C1 notation. A colon that joins something other than
 * two references (`A1:INDEX(...)`) is a `colon` token of its own.
 *
 * Every token has its `start` and `end` in the text, and the tokens tile the text: joining their slices gives the text back, so a
 * rewrite replaces the tokens it changes and leaves every other character as it was.
 */

/** One end of a reference: the column and the row it names (null when the reference does not name one) and whether each is anchored with `$`. */
export type Corner = { column: number | null; columnAbs: boolean; row: number | null; rowAbs: boolean };

/** The sheet a reference names: one, or two for a reference through the sheets between them (`Sheet1:Sheet3!`). */
export type SheetQualifier = { first: string; last: string | null };

export type RefShape = 'cell' | 'range' | 'columns' | 'rows';

export type RefToken = {
  type: 'ref';
  start: number;
  end: number;
  /** Where the cell part begins, after `Sheet!`. */
  refStart: number;
  /** Where the cell part ends, before a spill sign. */
  refEnd: number;
  sheet: SheetQualifier | null;
  shape: RefShape;
  from: Corner;
  /** The same as `from` for a single cell. */
  to: Corner;
  spill: boolean;
};

export type Token =
  | RefToken
  | { type: 'string'; start: number; end: number; value: string }
  | { type: 'function'; start: number; end: number; name: string }
  | { type: 'unsupported'; start: number; end: number; kind: 'external' | 'structured' | 'r1c1' }
  | { type: 'colon'; start: number; end: number }
  | { type: 'other'; start: number; end: number };

const IDENT = /[\p{L}_\\][\p{L}\p{N}_.\\]*/uy;
const IDENT_PART = /[\p{L}\p{N}_.\\]/u;
const CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/y;
const COLUMNS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y;
const ROWS = /(\$?)(\d{1,7}):(\$?)(\d{1,7})/y;
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const R1C1 = /R(?:\[-?\d+\]|\d+)?C(?:\[-?\d+\]|\d+)?(?![\p{L}\p{N}_.])/iuy;
const THREE_D = /:([\p{L}_\\][\p{L}\p{N}_.\\]*)!/uy;

function sticky(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Whether the character at `at` could continue a name, so that what came before is not a reference of its own. */
function continuesName(text: string, at: number): boolean {
  const char = text[at];
  return char !== undefined && (IDENT_PART.test(char) || char === '(' || char === '!' || char === '[');
}

const corner = (column: string | null, columnAbs: string, row: string | null, rowAbs: string): Corner => ({
  column: column === null ? null : columnIndex(column),
  columnAbs: columnAbs === '$',
  row: row === null ? null : Number(row),
  rowAbs: rowAbs === '$',
});

const validCorner = (c: Corner): boolean => (c.column === null || c.column <= MAX_COLUMN) && (c.row === null || (c.row >= 1 && c.row <= MAX_ROW));

/** The reference that starts at `at` (a cell, a range, whole columns or whole rows), without its sheet, or null. */
function referencePart(text: string, at: number): { end: number; shape: RefShape; from: Corner; to: Corner } | null {
  const cell = sticky(CELL, text, at);
  if (cell !== null) {
    const from = corner(cell[2], cell[1], cell[4], cell[3]);
    let end = at + cell[0].length;
    let to = from;
    let shape: RefShape = 'cell';
    if (text[end] === ':') {
      const second = sticky(CELL, text, end + 1);
      if (second !== null) {
        const candidate = corner(second[2], second[1], second[4], second[3]);
        if (validCorner(candidate) && !continuesName(text, end + 1 + second[0].length)) {
          to = candidate;
          shape = 'range';
          end = end + 1 + second[0].length;
        }
      }
    }
    if (!validCorner(from) || continuesName(text, end)) return null;
    return { end, shape, from, to };
  }
  const columns = sticky(COLUMNS, text, at);
  if (columns !== null) {
    const from = corner(columns[2], columns[1], null, '');
    const to = corner(columns[4], columns[3], null, '');
    const end = at + columns[0].length;
    return validCorner(from) && validCorner(to) && !continuesName(text, end) ? { end, shape: 'columns', from, to } : null;
  }
  const rows = sticky(ROWS, text, at);
  if (rows !== null) {
    const from = corner(null, '', rows[2], rows[1]);
    const to = corner(null, '', rows[4], rows[3]);
    const end = at + rows[0].length;
    return validCorner(from) && validCorner(to) && !continuesName(text, end) ? { end, shape: 'rows', from, to } : null;
  }
  return null;
}

/** The index of the bracket that closes the one at `at` (they nest), or -1. */
function closingBracket(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === '[') depth += 1;
    else if (text[i] === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** A sheet name as written before `!`, as the qualifier it makes (a colon in it means the sheets between two). */
function qualifierOf(name: string): SheetQualifier {
  const colon = name.indexOf(':');
  return colon < 0 ? { first: name, last: null } : { first: name.slice(0, colon), last: name.slice(colon + 1) };
}

/** Tokenizes a formula's text (without the leading `=`, as a workbook stores it). */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const push = (token: Token) => {
    tokens.push(token);
    return token.end;
  };
  /** A reference after `prefixEnd`, with the sheet the prefix names, or null when none starts there. */
  const reference = (start: number, refStart: number, sheet: SheetQualifier | null): number | null => {
    const part = referencePart(text, refStart);
    if (part === null) return null;
    const spill = text[part.end] === '#';
    return push({ type: 'ref', start, end: part.end + (spill ? 1 : 0), refStart, refEnd: part.end, sheet, shape: part.shape, from: part.from, to: part.to, spill });
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      for (; j < text.length; j += 1) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') j += 1;
          else break;
        }
      }
      const end = Math.min(j + 1, text.length);
      i = push({ type: 'string', start: i, end, value: text.slice(i + 1, j).replace(/""/g, '"') });
    } else if (char === "'") {
      let j = i + 1;
      for (; j < text.length; j += 1) {
        if (text[j] === "'") {
          if (text[j + 1] === "'") j += 1;
          else break;
        }
      }
      const name = text.slice(i + 1, j).replace(/''/g, "'");
      const bang = j + 1;
      if (text[bang] !== '!') {
        i = push({ type: 'other', start: i, end: Math.min(j + 1, text.length) });
      } else if (/\[[^\]]*\]/.test(name)) {
        const after = referencePart(text, bang + 1);
        i = push({ type: 'unsupported', start: i, end: after === null ? bang + 1 : after.end, kind: 'external' });
      } else {
        i = reference(i, bang + 1, qualifierOf(name)) ?? push({ type: 'other', start: i, end: bang + 1 });
      }
    } else if (char === '[') {
      const close = closingBracket(text, i);
      const end = close < 0 ? text.length : close + 1;
      const sheet = sticky(IDENT, text, end);
      if (/^\[\d+\]$/.test(text.slice(i, end)) && sheet !== null && text[end + sheet[0].length] === '!') {
        const after = referencePart(text, end + sheet[0].length + 1);
        i = push({ type: 'unsupported', start: i, end: after === null ? end + sheet[0].length + 1 : after.end, kind: 'external' });
      } else {
        i = push({ type: 'unsupported', start: i, end, kind: 'structured' });
      }
    } else if (char === '{') {
      let j = i + 1;
      let inString = false;
      for (; j < text.length; j += 1) {
        if (text[j] === '"') inString = !inString;
        else if (text[j] === '}' && !inString) break;
      }
      i = push({ type: 'other', start: i, end: Math.min(j + 1, text.length) });
    } else if (char === '#') {
      const found = /#[A-Za-z0-9/]+[!?]?/y;
      found.lastIndex = i;
      const match = found.exec(text);
      i = push({ type: 'other', start: i, end: i + (match === null ? 1 : match[0].length) });
    } else if (char === ':') {
      i = push({ type: 'colon', start: i, end: i + 1 });
    } else if (/[$A-Za-z0-9_\\]/.test(char) || /\p{L}/u.test(char)) {
      const ref = reference(i, i, null);
      if (ref !== null) {
        i = ref;
        continue;
      }
      const r1c1 = /^[Rr]/.test(char) ? sticky(R1C1, text, i) : null;
      if (r1c1 !== null && /[\[\d]/.test(r1c1[0])) {
        i = push({ type: 'unsupported', start: i, end: i + r1c1[0].length, kind: 'r1c1' });
        continue;
      }
      const ident = sticky(IDENT, text, i);
      if (ident === null) {
        const number = sticky(NUMBER, text, i);
        i = push({ type: 'other', start: i, end: i + (number === null ? 1 : number[0].length) });
        continue;
      }
      const end = i + ident[0].length;
      if (text[end] === '!') {
        i = reference(i, end + 1, { first: ident[0], last: null }) ?? push({ type: 'other', start: i, end: end + 1 });
      } else if (text[end] === ':' && sticky(THREE_D, text, end) !== null) {
        const second = sticky(THREE_D, text, end) as RegExpExecArray;
        const bang = end + second[0].length;
        i = reference(i, bang, { first: ident[0], last: second[1] }) ?? push({ type: 'other', start: i, end: bang });
      } else if (text[end] === '(') {
        i = push({ type: 'function', start: i, end, name: ident[0] });
      } else {
        i = push({ type: 'other', start: i, end });
      }
    } else {
      i = push({ type: 'other', start: i, end: i + 1 });
    }
  }
  return tokens;
}

/** A function's name as the calculation knows it: upper case, without the `_xlfn.` and `_xlws.` prefixes newer functions carry. */
export const functionName = (name: string): string => name.replace(/^(?:_xlfn\.)?(?:_xlws\.)?/i, '').toUpperCase();

// --- Writing references back ------------------------------------------------------------------------------------

function renderCorner(c: Corner): string {
  const column = c.column === null ? '' : `${c.columnAbs ? '$' : ''}${columnLetters(c.column)}`;
  const row = c.row === null ? '' : `${c.rowAbs ? '$' : ''}${c.row}`;
  return column + row;
}

/** The cell part of a reference as text, from its corners. */
export function renderRefPart(shape: RefShape, from: Corner, to: Corner): string {
  return shape === 'cell' ? renderCorner(from) : `${renderCorner(from)}:${renderCorner(to)}`;
}

/** The text of a reference with other corners, its sheet (as written) and its spill sign kept. */
export function renderRef(text: string, token: RefToken, from: Corner, to: Corner): string {
  return text.slice(token.start, token.refStart) + renderRefPart(token.shape, from, to) + (token.spill ? '#' : '');
}

/** The text with some tokens' text replaced: `replace` gives the new text of a token, or null to keep it. */
export function rewriteTokens(text: string, tokens: readonly Token[], replace: (token: Token) => string | null): string {
  let out = '';
  let cursor = 0;
  for (const token of tokens) {
    const next = replace(token);
    if (next === null) continue;
    out += text.slice(cursor, token.start) + next;
    cursor = token.end;
  }
  return out + text.slice(cursor);
}

/**
 * The formula as Excel's fill-down writes it `rows` rows lower: every reference's relative row moves by that many rows, an
 * anchored one (`$`) stays, whole columns and other sheets' references move the same way (a relative row is relative wherever it
 * points). Throws a `RangeError` when a row would go past the last row of a sheet.
 */
export function fillDown(text: string, tokens: readonly Token[], rows: number): string {
  return rewriteTokens(text, tokens, (token) => {
    if (token.type !== 'ref') return null;
    const move = (c: Corner): Corner => {
      if (c.row === null || c.rowAbs) return c;
      const row = c.row + rows;
      if (row < 1 || row > MAX_ROW) throw new RangeError('a reference would leave the sheet');
      return { ...c, row };
    };
    const from = move(token.from);
    const to = token.shape === 'cell' ? from : move(token.to);
    return from === token.from && to === token.to ? null : renderRef(text, token, from, to);
  });
}
