import { SHEETS, dayToSerial, euroToCents, findColumns, normaliseHeader, serialToDay, serialToTime, valueOfLabel, type Column, type FoundColumns, type SheetId } from './layout';
import type { FirmSheetId } from './firmLayout';
import type { RawCell, RawRow, RawWorkbook } from './read';

/** The sheets a workbook is read into: LexCraft's, and the firm's accounting and insolvency ones. */
export type ReadId = SheetId | FirmSheetId;

/** What a sheet is read by: its id, the row of its headers, its columns (`SheetLayout` and the firm's `FirmSheetLayout` are both). */
export type ReadLayout = { id: ReadId; headerRow: number; columns: readonly Column[] };

/**
 * The rows of a read workbook in the layout's terms (spec §5.2, §5.10): each sheet found by its name, its columns by their
 * header text (`findColumns`), each input cell turned into the typed value the model keeps, the Italian texts of the fixed
 * lists turned back into their values. Pure.
 *
 * - **What a cell says.** For an input column found in the sheet, `values[key]` is: the typed value; `null` when the cell is
 *   empty and the field can be cleared; absent when the cell is empty and the field cannot be (a status, a type, a title, a
 *   boolean: an empty cell leaves what the app has, and on a new row the field's default). A column the sheet does not have
 *   is absent too, so a sheet without a column never touches that field.
 * - **A cell that cannot be read is a problem of its row** (`problems`), never guessed: a date that is not a date, a
 *   number with a third decimal, a text the fixed list does not know, a formula, an error.
 * - **Dates** are numbers under a date format (`isDate`, from the styles) or text written `AAAA-MM-GG` or `GG/MM/AAAA`;
 *   a number under no date format is not taken for a day. A workbook on the 1904 calendar is read as such.
 * - **Computed columns** are never input. Their cached values are kept apart in `cached`, for the cross-check.
 * - **Codes** are upper-cased and trimmed: `p-001` is `P-001`. A row without a code has `code: null`.
 * - **A row with nothing typed is not a row.** A row whose input cells are all empty is skipped, whatever its computed columns hold:
 *   the firm's template is prepared with hundreds of empty rows, each with its formulas and their cached values, and the plan must
 *   neither count them nor refuse them as «senza codice». A cell counts as typed when it holds a value and is not in a computed
 *   column (the parties, which the firm's layout declares computed and which are typed, are named by `typedComputed`) and not a
 *   formula of a column the layout does not know. A row with any typed cell and no code is still a row, and is refused.
 * - **Members are names.** A member column (`Column.member`) holds the written name; `plan.ts` matches it to a member of the
 *   firm. **Parties are the app's:** the columns the workbook had before the parties (`RETIRED_COLUMNS`: Cliente,
 *   Controparte, Avvocato controparte, PEC avvocato controparte, Giudice) are never read; a sheet that still has one says so
 *   in `ignoredColumns`, and the preview warns of it.
 */

export type ImportRow = {
  /** The line in the file. */
  line: number;
  /** The row's own code, for the sheets that have one. */
  code: string | null;
  values: Record<string, unknown>;
  /** The keys whose cell holds something. */
  present: Set<string>;
  problems: string[];
  cached: Record<string, RawCell>;
  /**
   * The firm's format (`firmPlan.ts`): the members this row names whom the plan could not match, by the field they go in (a written
   * name, to be given an id by the lawyer's choice at the apply). Never set by the reader.
   */
  people?: Record<string, string>;
  /** The firm's format: the day written in «Data» of an event that is computed (an origin and a rule), for the plan to compare with the computation. */
  writtenDay?: string | null;
  /**
   * The firm's format (`plan.ts`): why the plan changed what the row says, a fixed text counted in `SheetReport.adjustedBy` and said on the row
   * (a computed event whose origin has no day, made undated and to verify). Never set by the reader.
   */
  adjusted?: string;
  /** The text a yes-or-no column held that is neither yes nor no (`Column.freeText`), by column key; the value of the column is then yes. */
  freeText?: Record<string, string>;
};

export type SheetRows = {
  id: ReadId;
  /** The sheet's name in the file. */
  name: string;
  found: FoundColumns;
  /** Why the sheet cannot be read at all (a header missing, ambiguous), or null. */
  error: string | null;
  /** The headers of columns the layout once had and the import never writes (the parties): present in this sheet, left alone. */
  ignoredColumns: string[];
  /** The sheet is hidden in Excel: read all the same, and the preview says so. */
  hidden: boolean;
  rows: ImportRow[];
};

/**
 * The columns an earlier layout had for what are now the parties of a practice and of a proceeding (the address book's):
 * a workbook that still has them is read without them, and the import never writes a party. By sheet, by header text.
 */
export const RETIRED_COLUMNS: Readonly<Partial<Record<ReadId, readonly string[]>>> = {
  practices: ['Cliente', 'Controparte', 'Avvocato controparte', 'PEC avvocato controparte'],
  proceedings: ['Giudice'],
};

export type ReadSheets = {
  sheets: Partial<Record<ReadId, SheetRows>>;
  /** The names of the sheets of the file that are not part of the layout, or are written by the app alone (the log). */
  ignored: string[];
};

/** The columns whose text is a code of a row: upper-cased and trimmed. */
const CODE_KEYS = new Set(['code', 'practice', 'proceeding', 'origin', 'rule']);
/** A text field the model gives a default to: an empty cell leaves it as it is. */
const DEFAULTED = new Set(['status', 'holidayPolicy', 'kind']);

/** Whether an empty cell clears the field (it can be null) rather than leaves it. */
export const isClearable = (column: Column): boolean => !column.required && column.type !== 'boolean' && !DEFAULTED.has(column.key);

const TRUE_TEXT = new Set(['sì', 'si', 's', 'vero', 'true', '1', 'x']);
const FALSE_TEXT = new Set(['no', 'n', 'falso', 'false', '0']);

type Converted = { empty: true } | { value: unknown; text?: string } | { problem: string };

const NOT_A_DAY = 'non è una data (si scrive AAAA-MM-GG o GG/MM/AAAA).';

function convertCell(column: Column, cell: RawCell, date1904: boolean): Converted {
  if (cell.error) return { problem: 'la cella contiene un errore.' };
  if (cell.formula && !(column.type === 'boolean' && /^(TRUE|FALSE)\(\)$/i.test(cell.formulaText))) {
    return { problem: 'la cella contiene una formula: scrivere il valore.' };
  }
  const raw = cell.value;
  if (raw === null || (typeof raw === 'string' && (column.type === 'text' ? raw === '' : raw.trim() === ''))) return { empty: true };
  switch (column.type) {
    case 'text': {
      const text = typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : null;
      if (text === null) return { problem: 'valore non valido.' };
      const normal = CODE_KEYS.has(column.key) ? text.trim().toUpperCase() : text;
      if (column.labels) {
        const value = valueOfLabel(column, normal);
        return value === null ? { problem: 'valore non previsto.' } : { value };
      }
      return { value: normal };
    }
    case 'day': {
      if (typeof raw === 'number') {
        if (!cell.isDate) return { problem: 'è un numero senza formato data.' };
        const day = serialToDay(date1904 ? raw + 1462 : raw);
        return day === null ? { problem: NOT_A_DAY } : { value: day };
      }
      if (typeof raw !== 'string') return { problem: NOT_A_DAY };
      const text = raw.trim();
      const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(text);
      if (iso) return dayToSerial(iso[1]) === null ? { problem: NOT_A_DAY } : { value: iso[1] };
      const italian = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
      if (italian) {
        const day = `${italian[3]}-${italian[2].padStart(2, '0')}-${italian[1].padStart(2, '0')}`;
        return dayToSerial(day) === null ? { problem: NOT_A_DAY } : { value: day };
      }
      return { problem: NOT_A_DAY };
    }
    case 'time': {
      if (typeof raw === 'number') {
        if (!cell.isDate) return { problem: 'è un numero senza formato orario.' };
        const time = serialToTime(raw);
        return time === null ? { problem: 'non è un orario.' } : { value: time };
      }
      const match = typeof raw === 'string' ? /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw.trim()) : null;
      if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return { problem: 'non è un orario (si scrive HH:MM).' };
      return { value: `${match[1].padStart(2, '0')}:${match[2]}` };
    }
    case 'integer': {
      if (typeof raw === 'number') return Number.isInteger(raw) ? { value: raw } : { problem: 'non è un numero intero.' };
      if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return { value: Number(raw.trim()) };
      return { problem: 'non è un numero intero.' };
    }
    case 'cents': {
      let euro: number | null = null;
      if (typeof raw === 'number') euro = raw;
      else if (typeof raw === 'string') {
        const text = raw.replace(/[\s€ ]/g, '');
        if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) euro = Number(text.replace(/\./g, '').replace(',', '.'));
        else if (/^\d+([.,]\d{1,2})?$/.test(text)) euro = Number(text.replace(',', '.'));
      }
      if (euro === null || !Number.isFinite(euro)) return { problem: 'non è un importo.' };
      const cents = euroToCents(euro);
      if (Math.abs(euro * 100 - cents) > 1e-6) return { problem: 'ha più di due decimali.' };
      return { value: cents };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { value: raw };
      if (typeof raw === 'number' && (raw === 0 || raw === 1)) return { value: raw === 1 };
      const text = typeof raw === 'string' ? raw.trim().toLocaleLowerCase('it') : '';
      if (TRUE_TEXT.has(text)) return { value: true };
      if (FALSE_TEXT.has(text)) return { value: false };
      // A text of the firm's own where the template asks yes or no: yes, and the text is kept (`freeText`).
      if (column.freeText && typeof raw === 'string') return { value: true, text: raw.trim() };
      return { problem: 'non è sì o no.' };
    }
    case 'datetime':
      return { problem: 'non si importa.' };
  }
}

const isEmpty = (cell: RawCell): boolean => cell.value === null || (typeof cell.value === 'string' && cell.value.trim() === '');

/**
 * Whether a row holds nothing the lawyer typed: every cell is empty, or is a computed column's, or a formula in a column of the file the
 * layout does not know (a view's alarm). `typedComputed` are the keys of computed columns that are typed all the same.
 */
function nothingTyped(row: RawRow, columns: readonly Column[], index: ReadonlyMap<string, number>, typedComputed: ReadonlySet<string>): boolean {
  const known = new Map<number, Column>();
  for (const column of columns) {
    const at = index.get(column.key);
    if (at !== undefined) known.set(at, column);
  }
  for (const [at, cell] of row.cells) {
    if (isEmpty(cell)) continue;
    const column = known.get(at);
    if (column === undefined ? cell.formula : column.kind === 'computed' && !typedComputed.has(column.key)) continue;
    return false;
  }
  return true;
}

export function interpretSheet(layout: ReadLayout, name: string, rows: readonly RawRow[], date1904: boolean, hidden: boolean, typedComputed: ReadonlySet<string> = new Set()): SheetRows {
  const header = rows.find((row) => row.line === layout.headerRow);
  const headerCells: (string | null)[] = [];
  if (header) for (const [column, cell] of header.cells) headerCells[column] = cell.value === null ? null : String(cell.value);
  const found = findColumns(layout, headerCells);
  const retired = new Set((RETIRED_COLUMNS[layout.id] ?? []).map(normaliseHeader));
  const ignoredColumns = [...new Set(found.unknown.filter((text) => retired.has(normaliseHeader(text))))];
  const base = { id: layout.id, name, found, ignoredColumns, hidden, rows: [] as ImportRow[] };
  if (!header) return { ...base, error: 'Manca la riga delle intestazioni.' };
  if (found.duplicates.length > 0) return { ...base, error: `Intestazioni ripetute: ${found.duplicates.join(', ')}.` };
  if (found.missingRequired.length > 0) return { ...base, error: `Mancano le colonne obbligatorie: ${found.missingRequired.map((column) => column.header).join(', ')}.` };

  const out: ImportRow[] = [];
  for (const raw of [...rows].filter((row) => row.line > layout.headerRow).sort((a, b) => a.line - b.line)) {
    if (nothingTyped(raw, layout.columns, found.index, typedComputed)) continue;
    const row: ImportRow = { line: raw.line, code: null, values: {}, present: new Set(), problems: [], cached: {} };
    for (const column of layout.columns) {
      const at = found.index.get(column.key);
      if (at === undefined) continue;
      const cell = raw.cells.get(at);
      if (column.kind === 'computed') {
        if (cell) row.cached[column.key] = cell;
        continue;
      }
      const converted: Converted = cell ? convertCell(column, cell, date1904) : { empty: true };
      if ('problem' in converted) row.problems.push(`${column.header}: ${converted.problem}`);
      else if ('empty' in converted) {
        if (isClearable(column)) row.values[column.key] = null;
      } else {
        row.values[column.key] = converted.value;
        row.present.add(column.key);
        if (converted.text !== undefined) (row.freeText ??= {})[column.key] = converted.text;
      }
    }
    const code = row.values.code;
    row.code = layout.columns.some((column) => column.key === 'code') && typeof code === 'string' && code !== '' ? code : null;
    out.push(row);
  }
  return { ...base, error: null, rows: out };
}

/** Every sheet of the workbook that is part of the layout, interpreted; the others are named in `ignored`. */
export function interpretWorkbook(workbook: RawWorkbook): ReadSheets {
  const sheets: Partial<Record<ReadId, SheetRows>> = {};
  const ignored: string[] = [];
  for (const raw of workbook.sheets) {
    const layout = SHEETS.find((candidate) => candidate.name.toLocaleLowerCase('it') === raw.name.trim().toLocaleLowerCase('it'));
    if (!layout || layout.readOnly || sheets[layout.id]) {
      ignored.push(raw.name);
      continue;
    }
    sheets[layout.id] = interpretSheet(layout, raw.name, raw.rows, workbook.date1904, raw.hidden);
  }
  return { sheets, ignored };
}
