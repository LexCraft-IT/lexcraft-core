import { fillDown, renderRef, renderRefPart, tokenize, functionName, rewriteTokens, type Corner, type RefToken, type Token } from './formula';
import {
  applyEdits,
  cloneArchive,
  decodeXml,
  encodeText,
  findSheet,
  forceRecalculation,
  listSheets,
  localName,
  openWorkbook,
  parseCellRef,
  partText,
  readAttr,
  saveArchive,
  scanXml,
  setAttr,
  setPartText,
  MAX_ROW,
  type Archive,
  type Edit,
  type SheetInfo,
  type Tag,
} from './ooxml';
import { MAX_CELLS, MAX_ROWS, REFUSALS, WorkbookRefusal } from './read';
import { columnLetters } from './xlsx';

/**
 * Lengthening an input sheet of the firm's template (spec 2026-12-17 §6.4, the owner's answer 3: no ceiling on rows). When the
 * data need more rows than the sheet has prepared, the sheet is given more, in memory, before anything is written in it: the new
 * rows are copies of its last prepared row `L` as Excel's fill-down makes them, and every range over its rows that ran to `L` now
 * runs to the new last row `L'`. Pure: the parts of a workbook in, the parts out; nothing is written anywhere.
 *
 * - **How long.** `L'` leaves the data and at least 20% more prepared rows, the count rounded up to the next hundred (1,240 rows of
 *   data give 1,500 prepared rows). A sheet that already has that margin is not touched, and the same archive comes back.
 * - **The rows.** Each new row copies row `L`: its attributes (height, hidden, style) and, cell by cell, the style and the formula
 *   with its relative row references moved by the distance and the anchored ones (`$`) kept. A cell without a formula stays
 *   empty: the input cells of a new row are for the data. The formulas of the new rows carry no cached value.
 * - **The ranges.** Every formula of every sheet (the blue views included) is read with the tokenizer of `formula.ts`, and so are the
 *   defined names (the print area and the filter database are defined names), the data validations' lists and the conditional
 *   formats' formulas, and the chart series: a range over the sheet that runs from the first data row (or above it, for a
 *   header) to `L` ends at `L'`. The `sqref` of a validation, a conditional format, a protected range, the sheet's autofilter and its
 *   `dimension` grow the same way, and only the piece that ends at `L` (a broken `B3:B99 B101:B154` keeps its pieces). The panes stay.
 *   A format or a validation of the sheet whose every `sqref` piece lies inside the data, short of `L`, is an orphan fragment (copy and
 *   paste leave them): it applies to none of the new rows, so its `sqref` stays and its formulas are read tolerantly (anchored ranges that
 *   end at `L` still move; a range or cell of the data it does not follow is left, not a stop; INDIRECT, OFFSET, unsupported forms, a
 *   reference past `L` still stop). Every other rule (a piece at `L`, past it, above the data, whole columns) takes the normal path. In the
 *   formulas of a rule that grows, a row-relative reference is relative to the top-left cell of its `sqref` (Excel's rule), never a «fixed
 *   cell of the data»: it needs no check and no rewrite, and only the anchored ranges that end at `L` move.
 * - **A running range is a relative reference.** `$AH$3:$AH3` is anchored at its start and not at its end, so in a row of the sheet
 *   it moves with the row, as fill-down moves it, and is never extended.
 * - **It stops, and nothing is returned,** when something over the sheet cannot be lengthened with certainty (`LengthenStop`, whose
 *   message says in Italian which cell reads what): a reference into the data rows that is neither the same row, nor a range from the
 *   first data row to `L`, nor an anchored cell above the data; a reference to a row after `L`, which the new rows would
 *   overwrite; a shared or array formula over the sheet's rows; a table on the sheet; a reference into another workbook, a
 *   structured reference or R1C1 notation anywhere; INDIRECT or OFFSET in a formula that sits on the sheet, reads it or names it
 *   in a literal; something in the rows after `L`; a merged range over the data; the extension elements of the sheet that hold
 *   validations or conditional formats of their own; a pivot table that reads the sheet.
 * - **Limits of the reading.** What a formula builds as text (`INDIRECT(A1)` fed from a cell) is not in the formula and cannot be seen.
 *   The result keeps the reader's limits (`MAX_CELLS`, `MAX_ROWS`), so a file that would not be read again is a stop too.
 */

const STOP_PREFIX = 'Il modello non si può allungare con certezza: ';

export type StopReason =
  | 'sheet_missing'
  | 'row_missing'
  | 'too_long'
  | 'range_short'
  | 'beyond_last'
  | 'fixed_cell'
  | 'relative_above'
  | 'shared_formula'
  | 'table'
  | 'external'
  | 'structured'
  | 'r1c1'
  | 'indirect'
  | 'three_d'
  | 'colon'
  | 'content_below'
  | 'merge'
  | 'extension'
  | 'pivot'
  | 'too_big';

/** The sheet cannot be lengthened with certainty: where, and what it reads. Its message is the Italian sentence the lawyer reads. */
export class LengthenStop extends Error {
  constructor(
    readonly reason: StopReason,
    detail: string,
    /** The sheet the offending formula or structure is on (empty for a defined name). */
    readonly sheet: string,
    /** The cell, or what stands in its place (a defined name, a validation's range). */
    readonly cell: string,
    /** The reference (or the structure) that cannot be lengthened. */
    readonly reference: string,
  ) {
    super(`${STOP_PREFIX}${detail}`);
    this.name = 'LengthenStop';
  }
}

/** What to lengthen: the sheet by its name, its first data row, its last prepared row, and how many data rows are needed. */
export type LengthenRequest = { sheet: string; firstRow: number; lastRow: number; dataRows: number };

export type Lengthened = { archive: Archive; /** The last prepared row now. */ lastRow: number; /** The rows added. */ added: number };

/** The share of empty prepared rows after the data, the owner's «almeno un 20%». */
export const SPARE_SHARE = 0.2;

/**
 * The last prepared row the sheet must have, or null when it has the margin already. The prepared rows are the data and a fifth
 * more, counted up to the next hundred.
 */
export function targetLastRow(firstRow: number, lastRow: number, dataRows: number): number | null {
  const prepared = lastRow - firstRow + 1;
  const needed = Math.ceil(dataRows * (1 + SPARE_SHARE) - 1e-9);
  if (prepared >= needed) return null;
  return firstRow - 1 + Math.ceil(needed / 100) * 100;
}

// --- What a formula may say about the sheet ----------------------------------------------------------------------

type Context = {
  /** The sheet's name as the workbook has it. */
  name: string;
  lower: string;
  first: number;
  last: number;
  newLast: number;
  /** The place of each sheet (by lower-case name) among the sheets. */
  order: Map<string, number>;
  index: number;
};

/** Where a formula (or a validation, a name…) sits: what its relative references are relative to. */
type Host = {
  sheet: string;
  /** The cell, or a label of what holds the formula. */
  cell: string;
  /** Whether it sits on the sheet being lengthened. */
  onTarget: boolean;
  /** The row its relative references count from: the cell's row, a validation's first row. Null for a defined name. */
  row: number | null;
  /** A shared or array formula: the cells that share it are not read one by one. */
  shared: boolean;
  /**
   * A conditional format's or a validation's formula: its relative references are relative to the top-left cell of the `sqref`
   * (Excel's rule), the same offset for every cell it covers, so they are not «cells of the data» and need no rewrite.
   */
  anchored?: boolean;
  /**
   * A fragment of a format or validation that applies to none of the new rows: anchored ranges that end at the last row still move,
   * but a range or a cell of the data it does not follow is left as it is instead of stopping.
   */
  tolerant?: boolean;
};

const where = (host: Host): string => (host.sheet === '' ? host.cell : /^[A-Z]{1,3}\d+$/.test(host.cell) ? `${host.sheet}!${host.cell}` : `${host.sheet} (${host.cell})`);

function stop(reason: StopReason, detail: string, host: Host, reference: string): never {
  throw new LengthenStop(reason, detail, host.sheet, host.cell, reference);
}

/** The sheet a reference names: the lengthened one, another, or a span of sheets that may include it. */
function sheetOf(token: RefToken, host: Host, ctx: Context): 'target' | 'other' | 'span' {
  if (token.sheet === null) return host.onTarget ? 'target' : 'other';
  const first = token.sheet.first.toLowerCase();
  if (token.sheet.last === null) return first === ctx.lower ? 'target' : 'other';
  const last = token.sheet.last.toLowerCase();
  if (first === ctx.lower || last === ctx.lower) return 'span';
  const a = ctx.order.get(first);
  const b = ctx.order.get(last);
  return a !== undefined && b !== undefined && Math.min(a, b) < ctx.index && ctx.index < Math.max(a, b) ? 'span' : 'other';
}

/**
 * What a reference over the sheet's rows becomes: null when it stays as written, or its corners when its end moves to `L'`.
 * Throws a stop when it is something the new rows would break.
 */
function classify(text: string, token: RefToken, host: Host, ctx: Context): { from: Corner; to: Corner } | null {
  if (token.shape === 'columns') return null;
  // A relative end in a format's own formula moves with the cell the format is applied to: nothing to check, nothing to rewrite.
  if (host.anchored && host.onTarget && !token.to.rowAbs && !token.from.rowAbs) return null;
  const { first: F, last: L } = ctx;
  let start = token.from;
  let end = token.to;
  if ((start.row as number) > (end.row as number)) [start, end] = [end, start];
  const sRow = start.row as number;
  const eRow = end.row as number;
  const text0 = token.sheet === null && host.onTarget ? `${ctx.name}!${text.slice(token.start, token.end)}` : text.slice(token.start, token.end);
  const hostInData = host.onTarget && host.row !== null && host.row >= F && host.row <= L;
  const sameRow = (c: Corner): boolean => hostInData && !c.rowAbs && c.row === host.row;
  const fail = (reason: StopReason, detail: string): never => stop(reason, `${where(host)} ${detail}`, host, text0);
  // A tolerant host (an orphan fragment) lets the references it does not follow stay as they are; nothing else.
  const tolerate = (reason: 'range_short' | 'fixed_cell', detail: string): null => (host.tolerant ? null : fail(reason, detail));

  // A shared or array formula is read once, from its first cell: only anchored rows mean the same in every cell it covers.
  if (host.shared && (!start.rowAbs || !end.rowAbs)) fail('shared_formula', `è una formula condivisa o a matrice che legge ${text0} con righe relative`);

  if (eRow > L) fail('beyond_last', `legge ${text0}, oltre l'ultima riga preparata (${L}), che le righe nuove riempirebbero`);
  if (eRow < F) {
    // A header or a yellow cell above the data: it must not move when a row of the sheet is copied down.
    if (hostInData && (!start.rowAbs || !end.rowAbs)) fail('relative_above', `legge ${text0}, un riferimento relativo sopra i dati che le righe nuove sposterebbero sui dati`);
    return null;
  }
  if (token.shape === 'cell') {
    if (sameRow(start)) return null;
    return tolerate('fixed_cell', `legge ${text0}, una cella dei dati che le righe nuove non possono seguire`);
  }
  if (eRow === L) {
    if (end.rowAbs || !hostInData) {
      // A range from the first data row (or a header above it) to the last: its end moves. Its start must stay or follow the row.
      if (sRow <= F && (start.rowAbs || !hostInData)) return { from: start, to: { ...end, row: ctx.newLast } };
      if (hostInData && sameRow(start)) return { from: start, to: { ...end, row: ctx.newLast } };
      return tolerate('range_short', `legge ${text0}, che non parte dalla prima riga dei dati (${F})`);
    }
    // A relative end in a row of the sheet that is its own row: a running range, which fill-down moves (and no extension would).
    if (eRow === host.row && ((start.rowAbs && sRow <= F) || sameRow(start))) return null;
    return tolerate('range_short', `legge ${text0}, un intervallo con la fine relativa che non è quella della sua riga`);
  }
  // The end is inside the data, short of the last row: only a running range or a range over the row itself is understood.
  if (hostInData && !end.rowAbs && eRow === host.row && ((start.rowAbs && sRow <= F) || sameRow(start))) return null;
  return tolerate('range_short', `legge ${text0}, che non arriva all'ultima riga (${L})`);
}

/**
 * A formula's text with the ranges over the sheet moved to `L'`; the same text when there is none. Throws a stop for what
 * cannot be lengthened.
 */
function rewriteFormula(text: string, host: Host, ctx: Context): string {
  const tokens = tokenize(text);
  let reachesTarget = host.onTarget;
  let namesTarget = false;
  let dynamic: string | null = null;
  const changes = new Map<Token, string>();
  for (const token of tokens) {
    if (token.type === 'unsupported') {
      const reference = text.slice(token.start, token.end);
      const label = token.kind === 'external' ? 'un riferimento a un altro file' : token.kind === 'structured' ? 'un riferimento a tabella' : 'una notazione R1C1';
      stop(token.kind, `${where(host)} usa ${label} (${reference}), che non si legge con certezza`, host, reference);
    } else if (token.type === 'string') {
      if (token.value.toLowerCase().includes(ctx.lower)) namesTarget = true;
    } else if (token.type === 'function') {
      const name = functionName(token.name);
      if (name === 'INDIRECT' || name === 'OFFSET') dynamic = name;
    } else if (token.type === 'ref') {
      const sheet = sheetOf(token, host, ctx);
      if (sheet === 'span') {
        const reference = text.slice(token.start, token.end);
        stop('three_d', `${where(host)} legge ${reference}, un riferimento attraverso più fogli che comprende ${ctx.name}`, host, reference);
      }
      if (sheet !== 'target') continue;
      reachesTarget = true;
      const moved = classify(text, token, host, ctx);
      if (moved !== null) changes.set(token, renderRef(text, token, moved.from, moved.to));
    }
  }
  if (reachesTarget || namesTarget) {
    if (dynamic !== null) stop('indirect', `${where(host)} usa ${dynamic} su ${ctx.name}, e dove arriva non si legge con certezza`, host, dynamic);
    const colon = tokens.find((token) => token.type === 'colon');
    if (colon !== undefined && reachesTarget) {
      const reference = text.slice(Math.max(0, colon.start - 24), colon.end + 24);
      stop('colon', `${where(host)} compone un intervallo che non si legge con certezza (${reference})`, host, reference);
    }
  }
  return changes.size === 0 ? text : rewriteTokens(text, tokens, (token) => changes.get(token) ?? null);
}

/** The pieces of a `sqref` (or a `ref`) with the one that ends at `L` ending at `L'`; null when none does. */
function extendRanges(value: string, ctx: Context): string | null {
  let changed = false;
  const pieces = value
    .split(/\s+/)
    .filter((piece) => piece !== '')
    .map((piece) => {
      const tokens = tokenize(piece);
      const only = tokens[0];
      if (tokens.length !== 1 || only === undefined || only.type !== 'ref' || only.sheet !== null || only.shape === 'columns') return piece;
      if (only.to.row !== ctx.last || (only.from.row as number) > ctx.last) return piece;
      changed = true;
      return renderRefPart(only.shape === 'rows' ? 'rows' : 'range', only.from, { ...only.to, row: ctx.newLast });
    });
  return changed ? pieces.join(' ') : null;
}

/** The top row of a `sqref`: what the relative references of a validation or a conditional format count from. */
function anchorRow(sqref: string): number | null {
  let top: number | null = null;
  for (const piece of sqref.split(/\s+/)) {
    const token = piece === '' ? undefined : tokenize(piece)[0];
    if (token === undefined || token.type !== 'ref' || token.from.row === null) continue;
    const row = Math.min(token.from.row, token.to.row ?? token.from.row);
    top = top === null ? row : Math.min(top, row);
  }
  return top;
}

/**
 * Whether a `sqref` is only a fragment inside the data: every piece lies between the first data row and the row before the last,
 * so none of it is on a row the lengthening adds, whatever it is. A piece that ends at the last row, runs past it (a whole column),
 * starts above the data (a header) or names whole columns is not: that rule applies to the new rows.
 */
function isFragment(sqref: string, ctx: Context): boolean {
  const pieces = sqref.split(/\s+/).filter((piece) => piece !== '');
  return (
    pieces.length > 0 &&
    pieces.every((piece) => {
      const token = tokenize(piece)[0];
      return tokenize(piece).length === 1 && token?.type === 'ref' && token.sheet === null && token.shape !== 'columns' && token.from.row !== null && token.to.row !== null && Math.min(token.from.row, token.to.row) >= ctx.first && Math.max(token.from.row, token.to.row) < ctx.last;
    })
  );
}

// --- The workbook -----------------------------------------------------------------------------------------------

type CellCopy = { column: number; style: string | undefined; formula: { attrs: string; text: string } | null };

type TargetFacts = { rowL: { tag: Tag; closeEnd: number; cells: CellCopy[] } | null; empties: Edit[] };

type Budget = { cells: number; rows: number };

/** The namespace of the elements Excel's extensions use for formulas and ranges (`xm:f`, `xm:sqref`), whatever prefix a file gives it. */
const XM_NAMESPACE = 'http://schemas.microsoft.com/office/excel/2006/main';
const XMLNS = /\sxmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** One worksheet part: the edits it needs, and, for the lengthened sheet, what the new rows are made of. */
function scanSheet(info: SheetInfo, xml: string, ctx: Context, budget: Budget): { edits: Edit[]; facts: TargetFacts | null } {
  const isTarget = info.index === ctx.index;
  const edits: Edit[] = [];
  const facts: TargetFacts | null = isTarget ? { rowL: null, empties: [] } : null;
  let root = true;
  let line = 0;
  let row: { r: number; tag: Tag; content: string | null; copies: CellCopy[] | null } | null = null;
  // A validation or a conditional format of the lengthened sheet whose every piece lies inside the data, short of its last row, applies to none
  // of the new rows (an orphan fragment left by copy and paste): its sqref stays, and its formulas are read in a tolerant way (`Host.tolerant`).
  let validation: { sqref: string; anchor: number | null; orphan: boolean } | null = null;
  let formatting: { sqref: string; anchor: number | null; orphan: boolean } | null = null;
  let cellColumn = -1;

  const formulaEdit = (tag: Tag, closeStart: number, host: Host): string => {
    const original = decodeXml(xml.slice(tag.end, closeStart));
    const next = rewriteFormula(original, host, ctx);
    if (next !== original) edits.push({ start: tag.end, end: closeStart, text: encodeText(next) });
    return next;
  };
  const attrEdit = (tag: Tag, name: string, value: string | null): void => {
    if (value !== null) edits.push({ start: tag.start, end: tag.end, text: setAttr(xml.slice(tag.start, tag.end), name, value) });
  };
  const hostAt = (cell: string, row0: number | null, shared = false, anchored = false, tolerant = false): Host => ({ sheet: info.name, cell, onTarget: isTarget, row: row0, shared, anchored, tolerant });

  // The prefixes bound to the extension namespace, and the element that makes it the default one (its descendants without a prefix are in it).
  const xmPrefixes = new Set<string>();
  let xmDefault: Tag | null = null;
  const isXm = (tag: Tag, local: string): boolean => {
    if (localName(tag.name) !== local) return false;
    const colon = tag.name.indexOf(':');
    return colon < 0 ? xmDefault !== null : xmPrefixes.has(tag.name.slice(0, colon));
  };

  scanXml(xml, {
    open: (tag, stack) => {
      if (tag.attrs.includes('xmlns')) {
        for (const declared of tag.attrs.matchAll(XMLNS)) {
          if (decodeXml(declared[2] ?? declared[3] ?? '') !== XM_NAMESPACE) continue;
          if (declared[1] === undefined) xmDefault ??= tag;
          else xmPrefixes.add(declared[1]);
        }
      }
      if (root) {
        // Every element is read by its plain name below: a prefixed worksheet would be read as having no formulas.
        if (tag.name !== 'worksheet') throw new WorkbookRefusal(REFUSALS.unreadable);
        root = false;
        return;
      }
      const parent = stack[stack.length - 1]?.name;
      if (tag.name === 'row' && parent === 'sheetData') {
        if (--budget.rows < 0) throw new LengthenStop('too_big', 'il modello allungato avrebbe troppe righe per essere letto di nuovo', info.name, '', '');
        const given = readAttr(tag.attrs, 'r');
        line = given === undefined ? line + 1 : Number(given);
        row = { r: line, tag, content: null, copies: isTarget && line === ctx.last ? [] : null };
        cellColumn = -1;
      } else if (tag.name === 'c' && parent === 'row' && row !== null) {
        if (--budget.cells < 0) throw new LengthenStop('too_big', 'il modello allungato avrebbe troppe celle per essere letto di nuovo', info.name, '', '');
        const at = parseCellRef(readAttr(tag.attrs, 'r') ?? '');
        cellColumn = at === null ? cellColumn + 1 : at.column;
        row.copies?.push({ column: cellColumn, style: readAttr(tag.attrs, 's'), formula: null });
      } else if ((tag.name === 'v' || tag.name === 'f' || tag.name === 'is') && parent === 'c' && row !== null) {
        row.content ??= `${columnLetters(Math.max(cellColumn, 0))}${row.r}`;
      } else if (isTarget && tag.name === 'tableParts') {
        stop('table', `${info.name} contiene una tabella di Excel, che non si allunga con certezza`, hostAt('tabella', null), 'tableParts');
      } else if (isTarget && tag.name === 'mergeCell') {
        const ref = readAttr(tag.attrs, 'ref') ?? '';
        for (const piece of ref.split(/\s+/)) {
          const token = tokenize(piece)[0];
          if (token?.type === 'ref' && Math.max(token.from.row ?? 0, token.to.row ?? 0) >= ctx.first) stop('merge', `${info.name} ha celle unite (${ref}) sulle righe dei dati`, hostAt(ref, null), ref);
        }
      } else if (isTarget && (isXm(tag, 'sqref') || isXm(tag, 'f'))) {
        stop('extension', `${info.name} ha convalide o formattazioni condizionali in un'estensione che non si allunga con certezza`, hostAt('estensione', null), tag.name);
      } else if (tag.name === 'dimension' && isTarget) {
        const extended = extendRanges(readAttr(tag.attrs, 'ref') ?? '', ctx);
        if (extended !== null) attrEdit(tag, 'ref', extended);
      } else if (isTarget && (tag.name === 'autoFilter' || tag.name === 'sortState') && (parent === 'worksheet' || parent === 'autoFilter')) {
        const extended = extendRanges(readAttr(tag.attrs, 'ref') ?? '', ctx);
        if (extended !== null) attrEdit(tag, 'ref', extended);
      } else if (tag.name === 'dataValidation') {
        const sqref = readAttr(tag.attrs, 'sqref') ?? '';
        const extended = isTarget ? extendRanges(sqref, ctx) : null;
        validation = { sqref, anchor: anchorRow(sqref), orphan: isTarget && isFragment(sqref, ctx) };
        if (extended !== null) attrEdit(tag, 'sqref', extended);
      } else if (tag.name === 'conditionalFormatting') {
        const sqref = readAttr(tag.attrs, 'sqref') ?? '';
        const extended = isTarget ? extendRanges(sqref, ctx) : null;
        formatting = { sqref, anchor: anchorRow(sqref), orphan: isTarget && isFragment(sqref, ctx) };
        if (extended !== null) attrEdit(tag, 'sqref', extended);
      } else if (isTarget && (tag.name === 'protectedRange' || tag.name === 'ignoredError')) {
        const extended = extendRanges(readAttr(tag.attrs, 'sqref') ?? '', ctx);
        if (extended !== null) attrEdit(tag, 'sqref', extended);
      } else if (tag.name === 'cfvo' && formatting !== null && readAttr(tag.attrs, 'type') === 'formula') {
        const original = readAttr(tag.attrs, 'val') ?? '';
        const next = rewriteFormula(original, hostAt(`formato condizionale ${formatting.sqref}`, formatting.anchor, false, true, formatting.orphan), ctx);
        if (next !== original) attrEdit(tag, 'val', next);
      }
    },
    close: (tag, closeStart, closeEnd, stack) => {
      const parent = stack[stack.length - 1];
      // The default extension namespace ends with the element that declared it, after that element has been read as one of its own.
      const endsDefault = xmDefault === tag;
      if (tag.name === 'f' && parent?.name === 'c' && row !== null) {
        const at = parseCellRef(readAttr(parent.attrs, 'r') ?? '');
        const type = readAttr(tag.attrs, 't');
        const shared = type === 'shared' || type === 'array';
        const cell = at === null ? `?${row.r}` : `${columnLetters(at.column)}${at.row}`;
        if (shared) {
          const refRows = (readAttr(tag.attrs, 'ref') ?? '').split(':').map((piece) => parseCellRef(piece)?.row ?? 0);
          if (isTarget && Math.max(row.r, ...refRows) >= ctx.first) {
            stop('shared_formula', `${where(hostAt(cell, row.r))} è una formula condivisa o a matrice sulle righe dei dati di ${ctx.name}`, hostAt(cell, row.r), type ?? '');
          }
        }
        if (tag.selfClosing) {
          if (row.copies !== null && row.copies.length > 0) row.copies[row.copies.length - 1].formula = { attrs: tag.attrs, text: '' };
        } else {
          const next = formulaEdit(tag, closeStart, hostAt(cell, row.r, shared));
          if (row.copies !== null && row.copies.length > 0) row.copies[row.copies.length - 1].formula = { attrs: tag.attrs, text: next };
        }
      } else if (tag.name === 'row' && parent?.name === 'sheetData' && row !== null) {
        if (isTarget && facts !== null) {
          if (row.r === ctx.last) facts.rowL = { tag: row.tag, closeEnd, cells: row.copies ?? [] };
          else if (row.r > ctx.last && row.content !== null) {
            stop('content_below', `${info.name}!${row.content} è dopo l'ultima riga preparata (${ctx.last}) e le righe nuove la coprirebbero`, hostAt(row.content, row.r), row.content);
          } else if (row.r > ctx.last && row.r <= ctx.newLast) facts.empties.push({ start: row.tag.start, end: closeEnd, text: '' });
        }
        row = null;
      } else if ((localName(tag.name) === 'formula1' || localName(tag.name) === 'formula2') && validation !== null && parent?.name === 'dataValidation') {
        formulaEdit(tag, closeStart, hostAt(`convalida ${validation.sqref}`, validation.anchor, false, true, validation.orphan));
      } else if (tag.name === 'formula' && formatting !== null && parent?.name === 'cfRule') {
        formulaEdit(tag, closeStart, hostAt(`formato condizionale ${formatting.sqref}`, formatting.anchor, false, true, formatting.orphan));
      } else if (isXm(tag, 'f') && !isTarget) {
        formulaEdit(tag, closeStart, hostAt('estensione', null));
      } else if (tag.name === 'dataValidation') {
        validation = null;
      } else if (tag.name === 'conditionalFormatting') {
        formatting = null;
      }
      if (endsDefault) xmDefault = null;
    },
  });
  return { edits, facts };
}

/** The new rows as text, from row `L` (its tag, its cells), after the formulas of row `L` have been read once. */
function newRows(rowL: NonNullable<TargetFacts['rowL']>, xml: string, ctx: Context, info: SheetInfo): string {
  const openTag = xml.slice(rowL.tag.start, rowL.tag.end);
  const formulas = rowL.cells.map((cell) => (cell.formula === null ? null : { cell, tokens: tokenize(cell.formula.text) }));
  let out = '';
  for (let n = ctx.last + 1; n <= ctx.newLast; n += 1) {
    const tag = setAttr(openTag, 'r', String(n));
    if (rowL.tag.selfClosing) {
      out += tag;
      continue;
    }
    out += tag;
    for (let at = 0; at < rowL.cells.length; at += 1) {
      const cell = rowL.cells[at];
      const style = cell.style === undefined ? '' : ` s="${cell.style}"`;
      const ref = `${columnLetters(cell.column)}${n}`;
      const formula = formulas[at];
      if (formula === null) {
        out += `<c r="${ref}"${style}/>`;
        continue;
      }
      let text: string;
      try {
        text = fillDown(formula.cell.formula?.text ?? '', formula.tokens, n - ctx.last);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        const host: Host = { sheet: info.name, cell: `${columnLetters(cell.column)}${ctx.last}`, onTarget: true, row: ctx.last, shared: false };
        return stop('too_long', `${where(host)} ha una formula che, copiata fino alla riga ${ctx.newLast}, uscirebbe dal foglio`, host, formula.cell.formula?.text ?? '');
      }
      const attrs = formula.cell.formula?.attrs ?? '';
      out += text === '' ? `<c r="${ref}"${style}><f${attrs}/></c>` : `<c r="${ref}"${style}><f${attrs}>${encodeText(text)}</f></c>`;
    }
    out += '</row>';
  }
  return out;
}

/** The worksheet parts of a workbook that other parts may read the sheet through: chart series (`c:f`). */
const CHART_PART = /^xl\/charts\/[^/]+\.xml$/;
const PIVOT_CACHE_PART = /^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/;

/**
 * Lengthens a sheet in the parts of a workbook. Returns the parts as they are (the same object) when the sheet has the margin
 * already; otherwise a new set of parts and nothing of the old one is changed. Throws a `LengthenStop`, and returns nothing, when
 * something over the sheet cannot be lengthened with certainty.
 */
export function lengthenArchive(archive: Archive, request: LengthenRequest): Lengthened {
  const { firstRow, lastRow, dataRows } = request;
  if (![firstRow, lastRow, dataRows].every((n) => Number.isInteger(n)) || firstRow < 1 || lastRow < firstRow || dataRows < 0) {
    throw new RangeError('rows must be whole numbers, the last not before the first');
  }
  const newLast = targetLastRow(firstRow, lastRow, dataRows);
  if (newLast === null) return { archive, lastRow, added: 0 };

  const sheets = listSheets(archive);
  const target = findSheet(sheets, request.sheet);
  const labelHost: Host = { sheet: request.sheet, cell: '', onTarget: false, row: null, shared: false };
  if (target === undefined || target.part === undefined || !archive.parts.has(target.part)) stop('sheet_missing', `il foglio ${request.sheet} non c'è nel modello`, labelHost, request.sheet);
  if (newLast > MAX_ROW) stop('too_long', `${target.name} supererebbe il numero di righe che un foglio può avere`, labelHost, String(newLast));

  // The row to copy comes first: a template without it is told so, not told about every range that fails to reach it.
  if (!new RegExp(`<row(?=[\\s>])[^>]*?\\sr="${lastRow}"`).test(partText(archive, target.part))) {
    stop('row_missing', `${target.name} non ha la riga ${lastRow}, l'ultima preparata, da copiare`, { ...labelHost, sheet: target.name }, String(lastRow));
  }

  const ctx: Context = {
    name: target.name,
    lower: target.name.toLowerCase(),
    first: firstRow,
    last: lastRow,
    newLast,
    order: new Map(sheets.map((sheet) => [sheet.name.toLowerCase(), sheet.index])),
    index: target.index,
  };
  const budget: Budget = { cells: MAX_CELLS, rows: MAX_ROWS };
  const out = cloneArchive(archive);
  const texts = new Map<string, string>();

  // The workbook: R1C1 as the way formulas are shown, and the defined names (print area, filter database, named ranges).
  const workbook = partText(archive, 'xl/workbook.xml');
  const workbookEdits: Edit[] = [];
  scanXml(workbook, {
    open: (tag) => {
      if (tag.name === 'calcPr' && readAttr(tag.attrs, 'refMode') === 'R1C1') stop('r1c1', 'il modello mostra le formule in notazione R1C1', labelHost, 'refMode');
    },
    close: (tag, closeStart) => {
      if (tag.name !== 'definedName' || tag.selfClosing) return;
      const host: Host = { sheet: '', cell: `nome definito ${readAttr(tag.attrs, 'name') ?? ''}`, onTarget: false, row: null, shared: false };
      const original = decodeXml(workbook.slice(tag.end, closeStart));
      const next = rewriteFormula(original, host, ctx);
      if (next !== original) workbookEdits.push({ start: tag.end, end: closeStart, text: encodeText(next) });
    },
  });
  if (workbookEdits.length > 0) texts.set('xl/workbook.xml', applyEdits(workbook, workbookEdits));

  // Every worksheet.
  let facts: TargetFacts | null = null;
  let targetXml = '';
  const targetEdits: Edit[] = [];
  for (const sheet of sheets) {
    if (sheet.part === undefined || !archive.parts.has(sheet.part)) continue;
    const xml = partText(archive, sheet.part);
    const scanned = scanSheet(sheet, xml, ctx, budget);
    if (sheet.index === ctx.index) {
      facts = scanned.facts;
      targetXml = xml;
      targetEdits.push(...scanned.edits);
    } else if (scanned.edits.length > 0) {
      texts.set(sheet.part, applyEdits(xml, scanned.edits));
    }
  }
  if (facts === null || facts.rowL === null) {
    stop('row_missing', `${target.name} non ha la riga ${lastRow}, l'ultima preparata, da copiare`, { ...labelHost, sheet: target.name }, String(lastRow));
  }
  budget.cells -= facts.rowL.cells.length * (newLast - lastRow);
  budget.rows -= newLast - lastRow;
  if (budget.cells < 0 || budget.rows < 0) stop('too_big', 'il modello allungato avrebbe troppe righe o celle per essere letto di nuovo', { ...labelHost, sheet: target.name }, String(newLast));
  targetEdits.push(...facts.empties, { start: facts.rowL.closeEnd, end: facts.rowL.closeEnd, text: newRows(facts.rowL, targetXml, ctx, target) });
  texts.set(target.part, applyEdits(targetXml, targetEdits));

  // The parts that read the sheet from outside a worksheet: chart series are lengthened like any range; a pivot table stops.
  for (const name of archive.names) {
    if (!CHART_PART.test(name) && !PIVOT_CACHE_PART.test(name)) continue;
    const xml = partText(archive, name);
    const edits: Edit[] = [];
    scanXml(xml, {
      open: (tag) => {
        if (PIVOT_CACHE_PART.test(name) && localName(tag.name) === 'worksheetSource' && (readAttr(tag.attrs, 'sheet') ?? '').toLowerCase() === ctx.lower) {
          stop('pivot', `una tabella pivot legge ${ctx.name}, e non si allunga con certezza`, { ...labelHost, sheet: '', cell: name }, name);
        }
      },
      close: (tag, closeStart) => {
        if (!CHART_PART.test(name) || localName(tag.name) !== 'f' || tag.selfClosing) return;
        const host: Host = { sheet: '', cell: `grafico ${name}`, onTarget: false, row: null, shared: false };
        const original = decodeXml(xml.slice(tag.end, closeStart));
        const next = rewriteFormula(original, host, ctx);
        if (next !== original) edits.push({ start: tag.end, end: closeStart, text: encodeText(next) });
      },
    });
    if (edits.length > 0) texts.set(name, applyEdits(xml, edits));
  }

  for (const [name, text] of texts) setPartText(out, name, text);
  forceRecalculation(out);
  return { archive: out, lastRow: newLast, added: newLast - lastRow };
}

/** The same on the bytes of a workbook; the same bytes come back when the sheet has the margin already. */
export function lengthenWorkbook(bytes: Uint8Array, request: LengthenRequest): { bytes: Uint8Array; lastRow: number; added: number } {
  const archive = openWorkbook(bytes);
  const lengthened = lengthenArchive(archive, request);
  return { bytes: lengthened.added === 0 ? bytes : saveArchive(lengthened.archive), lastRow: lengthened.lastRow, added: lengthened.added };
}
