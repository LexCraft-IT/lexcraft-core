import { startsFormula } from './csv';
import { dayToSerial, timeToSerial } from './layout';
import {
  applyEdits,
  cellRef,
  cloneArchive,
  columnIndex,
  findSheet,
  forceRecalculation,
  listSheets,
  openWorkbook,
  parseCellRef,
  partText,
  readAttr,
  saveArchive,
  scanXml,
  setAttr,
  setPartText,
  MAX_COLUMN,
  MAX_ROW,
  type Archive,
  type Edit,
  type Tag,
} from './ooxml';
import { MAX_CELLS, REFUSALS, WorkbookRefusal, parseWorkbookXml } from './read';
import { MAX_CELL_CHARS, xmlText } from './xlsx';

/**
 * Writing into the firm's own template (spec 2026-12-17 §6.1): the `.xlsx` is edited where it is. Of every sheet the plan names,
 * only the cells the plan writes change; every other part of the archive is copied byte for byte, in the same order. Pure: the
 * template's bytes and the plan in, the bytes of the filled workbook out; no file, no database, no clock.
 *
 * - **Why in place.** A workbook library that loads and saves keeps what it models and drops the rest (conditional formats,
 *   validations, protections it does not know). Here each edit is «replace these characters» (`ooxml.ts`), so what a sheet holds
 *   that the plan did not name is the template's own text.
 * - **A cell keeps its style** (`s`), so the template's date, euro and time formats apply to what is written. A cell the template
 *   has no element for (a column the rows never filled) is made with the style of its row when the row has one, else of its column.
 *   Cells come in column order and rows in row order, as the format requires; a missing cell or row is made where it belongs.
 * - **Text is an inline string** (`t="inlineStr"`, escaped as `xlsx.ts` does), never a formula, whatever it says. A text that
 *   begins like a formula (`csv.ts`: `=`, `+`, `-`, `@`, a tab, a line break, their full-width forms) is also written in a copy of the
 *   cell's style with `quotePrefix`, so that retyping it in Excel does not turn it into one either: `styles.xml` then gains those
 *   copies at the end of `cellXfs` (no existing style changes, so no cell the plan does not write looks different) and is the only
 *   part besides the sheets, the workbook and what recalculation touches that is not copied.
 * - **Booleans.** The firm's template keeps «Sì» and «No» as text, so the caller writes those with kind `text`. Kind `boolean` is
 *   for a template that keeps a real boolean (`t="b"`).
 * - **A formula is never written over.** A plan that names a cell holding a formula (`<f>`) is refused with an error that names the
 *   sheet and the cell, and nothing is returned. Kind `empty` removes a cell's value and keeps its style.
 * - **Recalculation.** The workbook is set to compute every formula when it is opened (`fullCalcOnLoad`) and its calculation chain is
 *   dropped (`ooxml.ts`), so the computed views are right in Excel and LibreOffice without the formulas' cached values being touched.
 */

export type CellKind = 'text' | 'number' | 'day' | 'time' | 'boolean' | 'empty';

/**
 * One cell to write: the sheet by name, the 1-based row, the column (0-based, or letters), and the value of the kind given. A `day`
 * is `YYYY-MM-DD` (or the serial), a `time` is `HH:MM` (or the fraction of a day); a null value, or an empty text, is an empty cell.
 */
export type CellWrite = { sheet: string; row: number; column: number | string; value: string | number | boolean | null; kind: CellKind };

export type InPlaceReason = 'sheet_missing' | 'formula_cell' | 'bad_cell' | 'bad_value' | 'duplicate' | 'too_big';

/** The plan cannot be written into the template: which cell, and why. The message is the Italian sentence the lawyer reads. */
export class InPlaceRefusal extends Error {
  constructor(
    readonly reason: InPlaceReason,
    message: string,
    readonly sheet: string,
    readonly cell: string,
  ) {
    super(message);
    this.name = 'InPlaceRefusal';
  }
}

type Located = { write: CellWrite; column: number; ref: string; content: Content };

type CellFact = { column: number; tag: Tag; closeEnd: number; formula: boolean };
type RowFact = { row: number; tag: Tag; closeStart: number; closeEnd: number; cells: CellFact[] };
type SheetFacts = {
  rows: RowFact[];
  sheetData: { tag: Tag; closeStart: number; closeEnd: number } | null;
  dimension: Tag | null;
  /** The style of the cells of a column that has none of its own, by 0-based column. */
  columnStyles: { min: number; max: number; style: string }[];
  /** The ranges array formulas cover (`<f t="array" ref="B1:B3">`, a dynamic array's spill too): the cells after the first hold no `<f>`. */
  arrays: { minRow: number; maxRow: number; minColumn: number; maxColumn: number }[];
};

const inArray = (facts: SheetFacts, item: { write: CellWrite; column: number }): boolean =>
  facts.arrays.some((range) => range.minRow <= item.write.row && item.write.row <= range.maxRow && range.minColumn <= item.column && item.column <= range.maxColumn);

function scanFacts(xml: string): SheetFacts {
  const facts: SheetFacts = { rows: [], sheetData: null, dimension: null, columnStyles: [], arrays: [] };
  let root = true;
  let line = 0;
  let row: RowFact | null = null;
  let cell: CellFact | null = null;
  let column = -1;
  let cells = 0;
  const arraysOf = facts.arrays;
  scanXml(xml, {
    open: (tag, stack) => {
      if (root) {
        if (tag.name !== 'worksheet') throw new WorkbookRefusal(REFUSALS.unreadable);
        root = false;
        return;
      }
      const parent = stack[stack.length - 1]?.name;
      if (tag.name === 'row' && parent === 'sheetData') {
        const given = readAttr(tag.attrs, 'r');
        line = given === undefined ? line + 1 : Number(given);
        row = { row: line, tag, closeStart: tag.end, closeEnd: tag.end, cells: [] };
        column = -1;
      } else if (tag.name === 'c' && parent === 'row' && row !== null) {
        if (++cells > MAX_CELLS) throw new WorkbookRefusal(REFUSALS.tooManyCells);
        const at = parseCellRef(readAttr(tag.attrs, 'r') ?? '');
        column = at === null ? column + 1 : at.column;
        cell = { column, tag, closeEnd: tag.end, formula: false };
        row.cells.push(cell);
      } else if (tag.name === 'f' && parent === 'c' && cell !== null) {
        cell.formula = true;
        if (readAttr(tag.attrs, 't') === 'array') {
          const [from, to] = (readAttr(tag.attrs, 'ref') ?? '').split(':').map((piece) => parseCellRef(piece));
          const first = from ?? (row === null ? null : { column, row: row.row });
          const last = to ?? first;
          if (first && last) arraysOf.push({ minRow: Math.min(first.row, last.row), maxRow: Math.max(first.row, last.row), minColumn: Math.min(first.column, last.column), maxColumn: Math.max(first.column, last.column) });
        }
      } else if (tag.name === 'dimension' && parent === 'worksheet') {
        facts.dimension = tag;
      } else if (tag.name === 'col' && parent === 'cols') {
        const style = readAttr(tag.attrs, 'style');
        const min = Number(readAttr(tag.attrs, 'min'));
        const max = Number(readAttr(tag.attrs, 'max'));
        if (style !== undefined && Number.isInteger(min) && Number.isInteger(max)) facts.columnStyles.push({ min: min - 1, max: max - 1, style });
      }
    },
    close: (tag, closeStart, closeEnd, stack) => {
      const parent = stack[stack.length - 1]?.name;
      if (tag.name === 'c' && parent === 'row' && cell !== null) {
        cell.closeEnd = closeEnd;
        cell = null;
      } else if (tag.name === 'row' && parent === 'sheetData' && row !== null) {
        row.closeStart = closeStart;
        row.closeEnd = closeEnd;
        facts.rows.push(row);
        row = null;
      } else if (tag.name === 'sheetData' && parent === 'worksheet') {
        facts.sheetData = { tag, closeStart, closeEnd };
      }
    },
  });
  return facts;
}

// --- The plan ---------------------------------------------------------------------------------------------------

function locate(write: CellWrite, date1904: boolean): Located {
  const column = typeof write.column === 'number' ? write.column : /^[A-Za-z]{1,3}$/.test(write.column) ? columnIndex(write.column) : -1;
  if (!Number.isInteger(write.row) || write.row < 1 || write.row > MAX_ROW || !Number.isInteger(column) || column < 0 || column > MAX_COLUMN) {
    throw new InPlaceRefusal('bad_cell', 'Una cella da scrivere nel modello non esiste.', write.sheet, `${String(write.column)}${write.row}`);
  }
  const ref = cellRef(column, write.row);
  return { write, column, ref, content: contentOf(write, ref, date1904) };
}

/** The days between the two calendars of a workbook: 1 January 1904 is serial 1462 of the 1900 calendar. */
const DAYS_1904 = 1462;

/** What a write puts in the cell: nothing, a text, or a value with its `t`. A value of the wrong kind is refused, never coerced. */
type Content = { type: 'empty' } | { type: 'text'; text: string } | { type: 'number'; value: number } | { type: 'boolean'; value: boolean };

function contentOf(write: CellWrite, ref: string, date1904: boolean): Content {
  const bad = (): never => {
    throw new InPlaceRefusal('bad_value', 'Un valore da scrivere nel modello non è del tipo della sua colonna.', write.sheet, ref);
  };
  if (write.kind === 'empty' || write.value === null || (write.kind === 'text' && write.value === '')) return { type: 'empty' };
  const { value } = write;
  switch (write.kind) {
    case 'text':
      return typeof value === 'string' ? { type: 'text', text: value.length > MAX_CELL_CHARS ? value.slice(0, MAX_CELL_CHARS) : value } : bad();
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? { type: 'number', value } : bad();
    case 'day': {
      // A day written as `YYYY-MM-DD` is counted in the calendar the workbook has (`date1904`); a number is already a serial of that one.
      const serial = typeof value === 'string' ? dayToSerial(value) : value;
      const counted = typeof serial === 'number' && typeof value === 'string' && date1904 ? serial - DAYS_1904 : serial;
      return typeof counted === 'number' && Number.isFinite(counted) && counted >= 0 ? { type: 'number', value: counted } : bad();
    }
    case 'time': {
      const serial = typeof value === 'string' ? timeToSerial(value) : value;
      return typeof serial === 'number' && Number.isFinite(serial) ? { type: 'number', value: serial } : bad();
    }
    case 'boolean':
      return typeof value === 'boolean' ? { type: 'boolean', value } : bad();
  }
}

// --- The styles -------------------------------------------------------------------------------------------------

/**
 * Copies of cell formats with `quotePrefix`, added at the end of `cellXfs`: for each source index asked, the index of its copy
 * (itself when it has the flag already). An index that is not in `cellXfs` has no copy.
 */
function quotedStyles(archive: Archive, sources: ReadonlySet<number>): Map<number, number> {
  const mapping = new Map<number, number>();
  if (sources.size === 0 || !archive.parts.has('xl/styles.xml')) return mapping;
  const xml = partText(archive, 'xl/styles.xml');
  const xfs: { tag: Tag; closeEnd: number }[] = [];
  let cellXfs: { tag: Tag; closeStart: number } | null = null;
  let open: Tag | null = null;
  scanXml(xml, {
    open: (tag) => {
      if (tag.name === 'cellXfs' && tag.depth === 1) open = tag;
    },
    close: (tag, closeStart, closeEnd, stack) => {
      if (tag.name === 'xf' && stack[stack.length - 1] === open && open !== null) xfs.push({ tag, closeEnd });
      else if (tag.name === 'cellXfs' && tag.depth === 1) cellXfs = { tag, closeStart };
    },
  });
  const group = cellXfs as { tag: Tag; closeStart: number } | null;
  if (group === null || group.tag.selfClosing) return mapping;
  let clones = '';
  let count = xfs.length;
  for (const index of [...sources].sort((a, b) => a - b)) {
    const xf = xfs[index];
    if (xf === undefined) continue;
    const whole = xml.slice(xf.tag.start, xf.closeEnd);
    if (readAttr(xf.tag.attrs, 'quotePrefix') === '1') {
      mapping.set(index, index);
      continue;
    }
    const openText = xml.slice(xf.tag.start, xf.tag.end);
    clones += setAttr(openText, 'quotePrefix', '1') + whole.slice(openText.length);
    mapping.set(index, count);
    count += 1;
  }
  if (count === xfs.length) return mapping;
  const edits: Edit[] = [
    { start: group.tag.start, end: group.tag.end, text: setAttr(xml.slice(group.tag.start, group.tag.end), 'count', String(count)) },
    { start: group.closeStart, end: group.closeStart, text: clones },
  ];
  setPartText(archive, 'xl/styles.xml', applyEdits(xml, edits));
  return mapping;
}

// --- Writing ----------------------------------------------------------------------------------------------------

/** The style a cell has, or would have: its own, else its row's (when the row has a format of its own), else its column's. */
function baseStyle(facts: SheetFacts, row: RowFact | undefined, cell: CellFact | undefined, column: number): string | undefined {
  if (cell !== undefined) return readAttr(cell.tag.attrs, 's');
  if (row !== undefined && readAttr(row.tag.attrs, 'customFormat') === '1' && readAttr(row.tag.attrs, 's') !== undefined) return readAttr(row.tag.attrs, 's');
  return facts.columnStyles.find((range) => range.min <= column && column <= range.max)?.style;
}

function cellXml(ref: string, style: string | undefined, content: Content): string {
  const s = style === undefined ? '' : ` s="${xmlText(style)}"`;
  switch (content.type) {
    case 'empty':
      return `<c r="${ref}"${s}/>`;
    case 'text':
      return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(content.text)}</t></is></c>`;
    case 'number':
      return `<c r="${ref}"${s}><v>${String(content.value)}</v></c>`;
    case 'boolean':
      return `<c r="${ref}"${s} t="b"><v>${content.value ? 1 : 0}</v></c>`;
  }
}

/**
 * Writes the plan into the parts of a workbook. Returns a new set of parts; the one given is not changed. Throws an
 * `InPlaceRefusal` (a cell with a formula, a sheet the template does not have, a value of the wrong kind) and returns nothing.
 */
export function writeCells(archive: Archive, writes: readonly CellWrite[]): Archive {
  const sheets = listSheets(archive);
  const date1904 = parseWorkbookXml(archive.parts.get('xl/workbook.xml') as Uint8Array).date1904;
  const bySheet = new Map<number, Located[]>();
  const seen = new Set<string>();
  for (const write of writes) {
    const found = findSheet(sheets, write.sheet);
    if (found === undefined || found.part === undefined || !archive.parts.has(found.part)) {
      throw new InPlaceRefusal('sheet_missing', `Il modello non ha il foglio ${write.sheet}.`, write.sheet, '');
    }
    const item = locate(write, date1904);
    const key = `${found.index}|${item.ref}`;
    if (seen.has(key)) throw new InPlaceRefusal('duplicate', `Il piano scrive due volte la cella ${write.sheet}!${item.ref}.`, write.sheet, item.ref);
    seen.add(key);
    const list = bySheet.get(found.index);
    if (list === undefined) bySheet.set(found.index, [item]);
    else list.push(item);
  }

  // Each sheet as the file has it, and the style each write would take, before anything is changed.
  type Plan = { name: string; part: string; xml: string; facts: SheetFacts; items: Located[] };
  const plans: Plan[] = [];
  const quoteSources = new Set<number>();
  for (const sheet of sheets) {
    const items = bySheet.get(sheet.index);
    if (items === undefined || sheet.part === undefined) continue;
    const xml = partText(archive, sheet.part);
    const facts = scanFacts(xml);
    items.sort((a, b) => a.write.row - b.write.row || a.column - b.column);
    const rowsByNumber = new Map(facts.rows.map((entry) => [entry.row, entry]));
    for (const item of items) {
      const row = rowsByNumber.get(item.write.row);
      const cell = row?.cells.find((entry) => entry.column === item.column);
      if (cell?.formula) {
        throw new InPlaceRefusal('formula_cell', `Il modello ha una formula in ${sheet.name}!${item.ref}: LexCraft non la sovrascrive.`, sheet.name, item.ref);
      }
      if (inArray(facts, item)) {
        throw new InPlaceRefusal('formula_cell', `Il modello ha una formula a matrice che copre ${sheet.name}!${item.ref}: LexCraft non la sovrascrive.`, sheet.name, item.ref);
      }
      const { content } = item;
      if (content.type === 'text' && startsFormula(content.text)) quoteSources.add(Number(baseStyle(facts, row, cell, item.column) ?? 0));
    }
    plans.push({ name: sheet.name, part: sheet.part, xml, facts, items });
  }

  const out = cloneArchive(archive);
  const quoted = quotedStyles(out, quoteSources);
  let cells = 0;
  for (const plan of plans) {
    const { xml, facts } = plan;
    const edits: Edit[] = [];
    let fromNothing = '';
    const rowsByNumber = new Map(facts.rows.map((row) => [row.row, row]));
    // New cells of an existing row and new rows are inserted at the place that keeps the order.
    const grouped = new Map<number, Located[]>();
    for (const item of plan.items) {
      const list = grouped.get(item.write.row);
      if (list === undefined) grouped.set(item.write.row, [item]);
      else list.push(item);
    }
    let bounds = { minColumn: Infinity, maxColumn: -1, maxRow: 0 };

    for (const [rowNumber, items] of grouped) {
      const row = rowsByNumber.get(rowNumber);
      const made: { at: number; text: string }[] = [];
      const styleOf = (item: Located, cell: CellFact | undefined): string | undefined => {
        const base = baseStyle(facts, row, cell, item.column);
        const { content } = item;
        if (content.type !== 'text' || !startsFormula(content.text)) return base;
        const copy = quoted.get(Number(base ?? 0));
        return copy === undefined ? base : String(copy);
      };
      for (const item of items) {
        bounds = { minColumn: Math.min(bounds.minColumn, item.column), maxColumn: Math.max(bounds.maxColumn, item.column), maxRow: Math.max(bounds.maxRow, rowNumber) };
        cells += 1;
        const existing = row?.cells.find((cell) => cell.column === item.column);
        const text = cellXml(item.ref, styleOf(item, existing), item.content);
        if (existing !== undefined) {
          edits.push({ start: existing.tag.start, end: existing.closeEnd, text });
        } else {
          const after = row?.cells.find((cell) => cell.column > item.column);
          made.push({ at: row === undefined ? 0 : after !== undefined ? after.tag.start : row.closeStart, text });
        }
      }
      if (row !== undefined) {
        if (made.length > 0) {
          // The row's hint of where its cells are (`spans`) would be stale: it is only a hint, and is left out.
          const rowTag = xml.slice(row.tag.start, row.tag.end);
          if (row.tag.selfClosing) {
            edits.push({ start: row.tag.start, end: row.tag.end, text: `${setAttr(rowTag, 'spans', null).replace(/\s*\/>$/, '>')}${made.map((cell) => cell.text).join('')}</row>` });
          } else {
            edits.push({ start: row.tag.start, end: row.tag.end, text: setAttr(rowTag, 'spans', null) });
            for (const cell of made) edits.push({ start: cell.at, end: cell.at, text: cell.text });
          }
        }
      } else {
        if (facts.sheetData === null) throw new WorkbookRefusal(REFUSALS.unreadable);
        const next = facts.rows.find((entry) => entry.row > rowNumber);
        const element = `<row r="${rowNumber}">${made.map((cell) => cell.text).join('')}</row>`;
        if (facts.sheetData.tag.selfClosing) {
          // A sheet data element with no rows: the new rows (they come in row order) all go inside one element, made below.
          fromNothing += element;
        } else {
          const at = next !== undefined ? next.tag.start : facts.sheetData.closeStart;
          edits.push({ start: at, end: at, text: element });
        }
      }
    }

    if (fromNothing !== '' && facts.sheetData !== null) edits.push({ start: facts.sheetData.tag.start, end: facts.sheetData.tag.end, text: `<sheetData>${fromNothing}</sheetData>` });

    if (facts.dimension !== null && bounds.maxColumn >= 0) {
      const ref = readAttr(facts.dimension.attrs, 'ref') ?? '';
      const [from, to] = ref.split(':').map((piece) => parseCellRef(piece));
      if (from !== undefined && from !== null) {
        const last = to ?? from;
        const widened = `${cellRef(Math.min(from.column, bounds.minColumn), from.row)}:${cellRef(Math.max(last.column, bounds.maxColumn), Math.max(last.row, bounds.maxRow))}`;
        if (widened !== `${cellRef(from.column, from.row)}:${cellRef(last.column, last.row)}`) {
          edits.push({ start: facts.dimension.start, end: facts.dimension.end, text: setAttr(xml.slice(facts.dimension.start, facts.dimension.end), 'ref', widened) });
        }
      }
    }
    setPartText(out, plan.part, applyEdits(xml, edits));
  }
  if (cells > MAX_CELLS) throw new InPlaceRefusal('too_big', 'Il piano scrive troppe celle nel modello.', '', '');
  forceRecalculation(out);
  return out;
}

/** The same on the bytes of a template: the bytes of the workbook with the plan written, or a refusal and nothing. */
export function writeInPlace(template: Uint8Array, writes: readonly CellWrite[]): Uint8Array {
  return saveArchive(writeCells(openWorkbook(template), writes));
}
