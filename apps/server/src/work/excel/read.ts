import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import type { ExcelRefusal } from './refusals';

/**
 * The reader of a workbook (spec §5.2): only the bytes of an `.xlsx` in, only values out. Pure: no database, no file, no
 * clock, and nothing of it ever evaluates a formula.
 *
 * - **Refusals have a reason** (`WorkbookRefusal`, fixed Italian text that never repeats what the file says): a macro
 *   workbook, a binary format, a file over 20 MB, an archive with more than 2,000 entries or more than 200 MB once
 *   inflated, a part that declares a document type definition, a part that is not well-formed UTF-8 XML.
 * - **The limits are enforced while inflating**, never from what a header declares: a zip bomb lies in its headers. The
 *   archive is read with fflate's streaming `Unzip`, fed 16 KB of compressed data at a time (a deflate stream grows by 1,032
 *   times at most, so a slice cannot become more than about 16 MB before it is counted), and the byte count of every chunk
 *   that comes out is checked as it comes. The entries are counted as their headers are met.
 * - **No document type definition, ever.** Every XML part is looked at as text before a parser sees it: one that holds
 *   `<!DOCTYPE` or `<!ENTITY` (in any case) is refused, whatever is in it. Then `saxes` (ISC) parses it; it fetches nothing
 *   and knows only the five predefined entities and numeric references, so no entity could expand, and its `doctype` event
 *   is an error as well. OWASP's guidance against XML external entities is to disable DTDs altogether.
 * - **The work is bounded, not only the bytes** (the parse is synchronous and the server has one thread): elements are
 *   nested at most `MAX_DEPTH` deep (`saxes` costs the square of the depth), a workbook has at most `MAX_SHEETS` sheets, each
 *   sheet part is read once and no two sheets share one, a sheet counts every row (an empty one too) and every cell against
 *   `MAX_ROWS` and `MAX_CELLS`, a number format code is looked at only up to `MAX_FORMAT_CODE` characters and in one linear
 *   pass, and an archive that names an entry twice is refused. Rows and cells must come in order, once each: a row number
 *   or a column that goes back or repeats is a file refused, never read by guessing which of two rows counts.
 * - **Values only.** A cell is a string (shared or inline), a number, a boolean, or empty; a formula's cached value is
 *   kept apart (`formula: true`) and never taken for the value of an input column (`rows.ts`). A cell's style says whether
 *   its number is a date (`isDate`): a day, a time or an instant is a number under a date format, and only then.
 * - Text is read as Excel reads it: `_xHHHH_` is the character it names, so that what `xlsx.ts` escapes comes back as typed.
 */

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_ENTRIES = 2_000;
export const MAX_INFLATED_BYTES = 200 * 1024 * 1024;
/**
 * What a workbook may hold: a lawyer's register is thousands of rows, not millions. A bigger one is refused, not cut. The
 * figures are what one import may read (its transaction grows with the plan, `transactionMs` of `import.ts`, about 1.5 ms a write
 * on a laptop, measured by the scale test): a register of ten thousand events with thirty columns each is 300,000 cells, and `MAX_OPS`
 * of `plan.ts` bounds the writes.
 */
export const MAX_CELLS = 500_000;
export const MAX_ROWS = 50_000;
/** Nesting of XML elements: a sheet is five deep. `saxes` costs the square of the depth. */
export const MAX_DEPTH = 64;
export const MAX_SHEETS = 32;
/** A number format code is a few dozen characters; a longer one is not taken for a date. */
export const MAX_FORMAT_CODE = 255;
const FEED_BYTES = 16 * 1024;

/** A refusal of the whole file, with the reason the lawyer reads. */
export class WorkbookRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkbookRefusal';
  }
}

export const REFUSALS = {
  empty: "Il file non è disponibile o è vuoto: se è in una cartella sincronizzata, renderlo disponibile offline e riprovare.",
  tooBig: 'Il file supera i 20 MB: non viene letto.',
  notZip: 'Il file non è una cartella di lavoro .xlsx.',
  macro: 'La cartella di lavoro contiene macro (.xlsm): LexCraft legge solo file .xlsx, senza macro.',
  binary: 'Il formato binario (.xlsb o .xls) non è letto: salvare il file come .xlsx.',
  entries: `Il file contiene troppi elementi (più di ${MAX_ENTRIES}): non viene letto.`,
  inflated: 'Il file, una volta decompresso, supera i 200 MB: non viene letto.',
  dtd: 'Il file dichiara una definizione di tipo di documento (DTD): non viene letto.',
  xml: 'Il file non è una cartella di lavoro .xlsx valida: una sua parte non è leggibile.',
  encoding: 'Il file usa una codifica che non è UTF-8: non viene letto.',
  unreadable: 'Il file non è una cartella di lavoro .xlsx valida.',
  tooManyCells: 'Il file contiene troppe celle o troppe righe: non viene letto.',
  tooManySheets: 'Il file contiene troppi fogli, o più fogli che puntano alla stessa pagina: non viene letto.',
  duplicateEntry: 'Il file nomina due volte lo stesso elemento: non viene letto.',
  disorder: 'Il file non è una cartella di lavoro valida: righe o celle fuori ordine o ripetute.',
  noSheets: 'Il file non contiene fogli leggibili.',
  template: 'È un modello di Excel (.xltx): salvarlo come cartella di lavoro .xlsx e sceglierlo di nuovo.',
} as const;

/** The stable name of each refusal (`refusals.ts`). */
const REFUSAL_CODES: Record<keyof typeof REFUSALS, ExcelRefusal> = {
  empty: 'excel_empty',
  tooBig: 'excel_too_big',
  notZip: 'excel_not_workbook',
  macro: 'excel_macro',
  binary: 'excel_binary',
  entries: 'excel_entries',
  inflated: 'excel_inflated',
  dtd: 'excel_dtd',
  xml: 'excel_not_workbook',
  encoding: 'excel_encoding',
  unreadable: 'excel_not_workbook',
  tooManyCells: 'excel_cells',
  tooManySheets: 'excel_sheets',
  duplicateEntry: 'excel_not_workbook',
  disorder: 'excel_disorder',
  noSheets: 'excel_no_sheets',
  template: 'excel_not_workbook',
};
const CODE_OF = new Map<string, ExcelRefusal>(Object.entries(REFUSALS).map(([key, text]) => [text, REFUSAL_CODES[key as keyof typeof REFUSALS]]));
/** The stable name that goes with one of the texts of `REFUSALS`. */
export const refusalCode = (text: string): ExcelRefusal => CODE_OF.get(text) ?? 'excel_not_workbook';

// --- The archive -------------------------------------------------------------------------------------------------

/** The refusal that goes with a file name's extension, or null for `.xlsx`: the shell offers `.xlsx`, but a name can be anything. */
export function extensionRefusal(name: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.xlsm') || lower.endsWith('.xltm') || lower.endsWith('.xlam')) return REFUSALS.macro;
  if (lower.endsWith('.xlsb') || lower.endsWith('.xls') || lower.endsWith('.xlt')) return REFUSALS.binary;
  return null;
}

const PARTS_WANTED = /^(?:\[Content_Types\]\.xml|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/styles\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/[^/]+\.xml)$/;

/**
 * The parts of the archive the reader needs, by name, inflated under the limits; and the names of all the entries. With
 * `keepAll` every part is kept (the in-place writer copies the ones it does not edit, `inPlace.ts`): the limits are the same.
 */
function unzipLimited(bytes: Uint8Array, keepAll = false): { parts: Map<string, Uint8Array>; names: string[] } {
  const parts = new Map<string, Uint8Array>();
  const names: string[] = [];
  let inflated = 0;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  const seen = new Set<string>();
  unzip.onfile = (file) => {
    if (seen.has(file.name)) throw new WorkbookRefusal(REFUSALS.duplicateEntry);
    seen.add(file.name);
    names.push(file.name);
    if (names.length > MAX_ENTRIES) throw new WorkbookRefusal(REFUSALS.entries);
    const chunks: Uint8Array[] = [];
    const keep = keepAll || PARTS_WANTED.test(file.name);
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      inflated += chunk.length;
      if (inflated > MAX_INFLATED_BYTES) throw new WorkbookRefusal(REFUSALS.inflated);
      if (keep && chunk.length > 0) chunks.push(chunk);
      if (final && keep) {
        const out = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
        let at = 0;
        for (const part of chunks) {
          out.set(part, at);
          at += part.length;
        }
        parts.set(file.name, out);
      }
    };
    file.start();
  };
  try {
    for (let at = 0; at < bytes.length; at += FEED_BYTES) unzip.push(bytes.subarray(at, Math.min(at + FEED_BYTES, bytes.length)), at + FEED_BYTES >= bytes.length);
  } catch (error) {
    if (error instanceof WorkbookRefusal) throw error;
    throw new WorkbookRefusal(REFUSALS.unreadable);
  }
  return { parts, names };
}

// --- XML ---------------------------------------------------------------------------------------------------------

const DTD = /<!\s*(?:DOCTYPE|ENTITY)/i;

/** The text of an XML part: UTF-8 only, no document type definition. */
export function xmlTextOf(part: Uint8Array): string {
  // UTF-16 (a byte order mark of either kind) and every other encoding are refused, not guessed.
  if ((part[0] === 0xff && part[1] === 0xfe) || (part[0] === 0xfe && part[1] === 0xff)) throw new WorkbookRefusal(REFUSALS.encoding);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(part);
  } catch {
    throw new WorkbookRefusal(REFUSALS.encoding);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const declared = /^<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/.exec(text.slice(0, 200));
  if (declared && declared[1].toLowerCase() !== 'utf-8') throw new WorkbookRefusal(REFUSALS.encoding);
  if (DTD.test(text)) throw new WorkbookRefusal(REFUSALS.dtd);
  return text;
}

export type Handlers = {
  open?: (local: string, attribute: (name: string) => string | undefined, stack: readonly string[]) => void;
  close?: (local: string, stack: readonly string[]) => void;
  text?: (text: string, stack: readonly string[]) => void;
};

/** Parses a part with `saxes`, namespace-aware (a producer may prefix the elements), calling back with local names. */
export function parseXml(part: Uint8Array, handlers: Handlers): void {
  const text = xmlTextOf(part);
  const parser = new SaxesParser({ xmlns: true, position: false });
  const stack: string[] = [];
  parser.on('doctype', () => {
    throw new WorkbookRefusal(REFUSALS.dtd);
  });
  parser.on('error', (error) => {
    throw error;
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    // `saxes` costs the square of the depth: a part nested deeper than any workbook is refused at once.
    if (stack.length >= MAX_DEPTH) throw new WorkbookRefusal(REFUSALS.xml);
    stack.push(tag.local);
    handlers.open?.(
      tag.local,
      (name) => {
        for (const attribute of Object.values(tag.attributes)) if (attribute.local === name && (attribute.prefix === '' || name === 'id')) return attribute.value;
        return undefined;
      },
      stack,
    );
    if (tag.isSelfClosing) {
      handlers.close?.(tag.local, stack);
      stack.pop();
    }
  });
  parser.on('closetag', (tag: SaxesTagNS) => {
    if (tag.isSelfClosing) return;
    handlers.close?.(tag.local, stack);
    stack.pop();
  });
  parser.on('text', (chunk) => handlers.text?.(chunk, stack));
  parser.on('cdata', (chunk) => handlers.text?.(chunk, stack));
  try {
    parser.write(text).close();
  } catch (error) {
    if (error instanceof WorkbookRefusal) throw error;
    throw new WorkbookRefusal(REFUSALS.xml);
  }
}

/** `_xHHHH_` as the character it names, left to right, each sequence once (`_x005F_` is an underscore). */
export const unescapeExcel = (text: string): string => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));

// --- The workbook ------------------------------------------------------------------------------------------------

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/**
 * Whether a number format code shows a date or a time: a `d`, `m`, `y`, `h` or `s` outside quotes, escapes and brackets
 * (`[h]`, `[mm]`, `[ss]`, elapsed time, count). One pass over at most `MAX_FORMAT_CODE` characters, with no pattern that
 * backtracks: an unclosed quote or bracket is looked for once and, not found, is a plain character.
 */
export function isDateFormatCode(code: string): boolean {
  if (code.length > MAX_FORMAT_CODE || /^general$/i.test(code.trim())) return false;
  let noQuote = false;
  let noBracket = false;
  for (let at = 0; at < code.length; at += 1) {
    const char = code[at];
    if (char === '"' && !noQuote) {
      const end = code.indexOf('"', at + 1);
      if (end === -1) noQuote = true;
      else at = end;
    } else if (char === '\\' || char === '_' || char === '*') {
      at += 1;
    } else if (char === '[' && !noBracket) {
      const end = code.indexOf(']', at + 1);
      if (end === -1) {
        noBracket = true;
      } else {
        if (/^(?:h+|m+|s+)$/i.test(code.slice(at + 1, end))) return true;
        at = end;
      }
    } else if (/[dmyhs]/i.test(char)) {
      return true;
    }
  }
  return false;
}

export type SheetRef = { name: string; relId: string; hidden: boolean };

export function parseWorkbookXml(part: Uint8Array): { sheets: SheetRef[]; date1904: boolean } {
  const sheets: SheetRef[] = [];
  let date1904 = false;
  parseXml(part, {
    open: (local, attribute) => {
      if (local === 'sheet') {
        const name = attribute('name');
        const relId = attribute('id');
        const state = attribute('state');
        if (sheets.length >= MAX_SHEETS) throw new WorkbookRefusal(REFUSALS.tooManySheets);
        if (name !== undefined && relId !== undefined) sheets.push({ name, relId, hidden: state === 'hidden' || state === 'veryHidden' });
      } else if (local === 'workbookPr') {
        const flag = attribute('date1904');
        date1904 = flag === '1' || flag === 'true';
      }
    },
  });
  return { sheets, date1904 };
}

/** The target of each relationship: `Id` → part name inside the archive. */
export function parseRelationships(part: Uint8Array): Map<string, string> {
  const targets = new Map<string, string>();
  parseXml(part, {
    open: (local, attribute) => {
      if (local !== 'Relationship') return;
      const id = attribute('Id');
      const target = attribute('Target');
      const type = attribute('Type') ?? '';
      if (id === undefined || target === undefined || !/\/worksheet$/.test(type)) return;
      const joined = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      const resolved: string[] = [];
      for (const segment of joined.split('/')) {
        if (segment === '..') resolved.pop();
        else if (segment !== '.' && segment !== '') resolved.push(segment);
      }
      targets.set(id, resolved.join('/'));
    },
  });
  return targets;
}

function parseSharedStrings(part: Uint8Array): string[] {
  const strings: string[] = [];
  let current: string | null = null;
  parseXml(part, {
    open: (local, _attribute, stack) => {
      if (local === 'si' && stack.length === 2) current = '';
    },
    close: (local, stack) => {
      if (local === 'si' && stack.length === 2 && current !== null) {
        strings.push(unescapeExcel(current));
        current = null;
      }
    },
    // Only the text of `<t>` directly in `<si>` or in a run `<r>`: the phonetic runs (`<rPh>`) are not the string.
    text: (text, stack) => {
      if (current === null || stack[stack.length - 1] !== 't') return;
      const parent = stack[stack.length - 2];
      if (parent === 'si' || (parent === 'r' && stack[stack.length - 3] === 'si')) current += text;
    },
  });
  return strings;
}

/** Whether each cell format index (`s` of a cell) is a date or time format. */
function parseStyles(part: Uint8Array | undefined): boolean[] {
  if (!part) return [];
  const custom = new Map<number, string>();
  // A format is looked at once, whatever the number of cell formats that use it.
  const isDate = new Map<number, boolean>();
  const dates: boolean[] = [];
  parseXml(part, {
    open: (local, attribute, stack) => {
      if (local === 'numFmt') {
        const id = Number(attribute('numFmtId'));
        const code = attribute('formatCode');
        if (Number.isInteger(id) && code !== undefined) custom.set(id, code);
      } else if (local === 'xf' && stack.includes('cellXfs')) {
        const id = Number(attribute('numFmtId') ?? 0);
        if (!BUILTIN_DATE_FORMATS.has(id) && custom.has(id) && !isDate.has(id)) isDate.set(id, isDateFormatCode(custom.get(id) as string));
        dates.push(BUILTIN_DATE_FORMATS.has(id) || isDate.get(id) === true);
      }
    },
  });
  return dates;
}

/** One cell as the file holds it. A number under a date format is `isDate`; a formula's value is a cached one. */
export type RawCell = { value: string | number | boolean | null; isDate: boolean; formula: boolean; /** The formula's text (cut short), never evaluated: `TRUE()` is how LibreOffice saves a boolean. */ formulaText: string; error: boolean };
/** A row of a sheet: its line number in the file and its cells by 0-based column. */
export type RawRow = { line: number; cells: Map<number, RawCell> };
export type RawSheet = { name: string; /** Hidden in Excel (`hidden`, `veryHidden`): read all the same, and the preview says so. */ hidden: boolean; rows: RawRow[] };
export type RawWorkbook = { sheets: RawSheet[]; date1904: boolean };

const columnIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, letter) => n * 26 + (letter.charCodeAt(0) - 64), 0) - 1;

function parseSheet(name: string, part: Uint8Array, shared: readonly string[], dates: readonly boolean[], budget: { cells: number; rows: number }, hidden: boolean): RawSheet {
  const rows: RawRow[] = [];
  // A row is made when its first cell comes: a row with none (an empty `<row/>`, as many as the file likes) costs a count only.
  let row: RawRow | null = null;
  let inRow = false;
  let line = 0;
  let nextColumn = 0;
  let lastColumn = -1;
  let cell: { column: number; type: string; style: number; value: string; inline: string; hasV: boolean; formula: boolean; formulaText: string } | null = null;
  parseXml(part, {
    open: (local, attribute, stack) => {
      if (local === 'row' && stack[stack.length - 2] === 'sheetData') {
        if (--budget.rows < 0) throw new WorkbookRefusal(REFUSALS.tooManyCells);
        const wanted = attribute('r');
        const given = wanted === undefined ? NaN : Number(wanted);
        // The rows come in order, each once: two rows on one line would be two different rows for the preview and the apply.
        if (wanted !== undefined && (!Number.isInteger(given) || given <= line)) throw new WorkbookRefusal(REFUSALS.disorder);
        line = wanted === undefined ? line + 1 : given;
        inRow = true;
        row = null;
        nextColumn = 0;
        lastColumn = -1;
      } else if (local === 'c' && inRow && stack[stack.length - 2] === 'row') {
        const ref = /^([A-Za-z]{1,3})(\d+)$/.exec(attribute('r') ?? '');
        const column = ref ? columnIndex(ref[1]) : nextColumn;
        // A cell goes after the one before it in its row, and sits in the row it says.
        if (column <= lastColumn || (ref !== null && Number(ref[2]) !== line)) throw new WorkbookRefusal(REFUSALS.disorder);
        lastColumn = column;
        nextColumn = column + 1;
        row ??= { line, cells: new Map() };
        cell = { column, type: attribute('t') ?? 'n', style: Number(attribute('s') ?? 0), value: '', inline: '', hasV: false, formula: false, formulaText: '' };
        if (--budget.cells < 0) throw new WorkbookRefusal(REFUSALS.tooManyCells);
      } else if (local === 'f' && cell !== null) {
        cell.formula = true;
      } else if (local === 'v' && cell !== null) {
        cell.hasV = true;
      }
    },
    text: (text, stack) => {
      if (cell === null) return;
      const top = stack[stack.length - 1];
      if (top === 'v') cell.value += text;
      else if (top === 'f' && cell.formulaText.length < 200) cell.formulaText += text;
      else if (top === 't' && stack.includes('is') && !stack.includes('rPh')) cell.inline += text;
    },
    close: (local, stack) => {
      if (local === 'c' && cell !== null && row !== null && stack[stack.length - 2] === 'row') {
        row.cells.set(cell.column, finishCell(cell, shared, dates));
        cell = null;
      } else if (local === 'row' && inRow && stack[stack.length - 2] === 'sheetData') {
        if (row !== null) rows.push(row);
        row = null;
        inRow = false;
      }
    },
  });
  return { name, hidden, rows };
}

function finishCell(cell: { type: string; style: number; value: string; inline: string; hasV: boolean; formula: boolean; formulaText: string }, shared: readonly string[], dates: readonly boolean[]): RawCell {
  const base = { formula: cell.formula, formulaText: cell.formulaText.trim(), error: false, isDate: false };
  switch (cell.type) {
    case 's': {
      // A shared-string cell with no index, or one that points nowhere, is damaged: an error, never «empty» (which would clear a field).
      const text = cell.hasV && /^\s*\d+\s*$/.test(cell.value) ? shared[Number(cell.value)] : undefined;
      return text === undefined ? { ...base, value: null, error: true } : { ...base, value: text };
    }
    case 'inlineStr':
      return { ...base, value: unescapeExcel(cell.inline) };
    case 'str':
    case 'd':
      return { ...base, value: cell.hasV ? unescapeExcel(cell.value) : null };
    case 'b':
      return { ...base, value: cell.hasV ? cell.value.trim() === '1' || cell.value.trim().toLowerCase() === 'true' : null };
    case 'e':
      return { ...base, value: null, error: true };
    default: {
      if (!cell.hasV || cell.value.trim() === '') return { ...base, value: null };
      const number = Number(cell.value);
      return Number.isFinite(number) ? { ...base, value: number, isDate: dates[cell.style] === true } : { ...base, value: null, error: true };
    }
  }
}

/**
 * Opens the archive of a workbook under the limits of the module's comment: the checks on the bytes, then every entry inflated
 * (`keepAll`) or only the parts the reader needs, and a refusal for a binary or a macro workbook. Shared by the reader and by
 * the in-place writer, so that both refuse the same files for the same reasons.
 */
export function openArchive(bytes: Uint8Array, keepAll = false): { parts: Map<string, Uint8Array>; names: string[] } {
  if (bytes.length === 0) throw new WorkbookRefusal(REFUSALS.empty);
  if (bytes.length > MAX_FILE_BYTES) throw new WorkbookRefusal(REFUSALS.tooBig);
  // An old binary workbook (.xls) is an OLE file, not a zip.
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new WorkbookRefusal(REFUSALS.binary);
  if (!(bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4)) throw new WorkbookRefusal(REFUSALS.notZip);

  const opened = unzipLimited(bytes, keepAll);
  if (opened.names.includes('xl/workbook.bin')) throw new WorkbookRefusal(REFUSALS.binary);
  if (opened.names.some((name) => /(^|\/)vbaProject\.bin$/i.test(name))) throw new WorkbookRefusal(REFUSALS.macro);
  return opened;
}

/** Reads the bytes of a workbook under the limits of the module's comment, or throws a `WorkbookRefusal`. */
export function readWorkbookBytes(bytes: Uint8Array): RawWorkbook {
  const { parts } = openArchive(bytes);
  const types = parts.get('[Content_Types].xml');
  const workbookPart = parts.get('xl/workbook.xml');
  const relsPart = parts.get('xl/_rels/workbook.xml.rels');
  if (!types || !workbookPart || !relsPart) throw new WorkbookRefusal(REFUSALS.unreadable);

  let macroEnabled = false;
  parseXml(types, {
    open: (_local, attribute) => {
      if (/macroEnabled/i.test(attribute('ContentType') ?? '')) macroEnabled = true;
    },
  });
  if (macroEnabled) throw new WorkbookRefusal(REFUSALS.macro);

  const { sheets, date1904 } = parseWorkbookXml(workbookPart);
  const targets = parseRelationships(relsPart);
  const shared = parts.has('xl/sharedStrings.xml') ? parseSharedStrings(parts.get('xl/sharedStrings.xml') as Uint8Array) : [];
  const dates = parseStyles(parts.get('xl/styles.xml'));
  const budget = { cells: MAX_CELLS, rows: MAX_ROWS };
  const out: RawSheet[] = [];
  const used = new Set<string>();
  for (const sheet of sheets) {
    const target = targets.get(sheet.relId);
    // A part is read once: two sheets that point at one would read it twice, and a workbook can name one thousands of times.
    if (target !== undefined && used.has(target)) throw new WorkbookRefusal(REFUSALS.tooManySheets);
    const part = target === undefined ? undefined : parts.get(target);
    if (!part) continue;
    used.add(target as string);
    out.push(parseSheet(sheet.name, part, shared, dates, budget, sheet.hidden));
  }
  if (out.length === 0) throw new WorkbookRefusal(REFUSALS.noSheets);
  return { sheets: out, date1904 };
}
