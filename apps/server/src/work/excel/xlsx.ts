import { zipSync, type Zippable } from 'fflate';
import { LAYOUT_VERSION, SHEETS, centsToEuro, dayToSerial, headerText, labelOf, timeToSerial, type Column, type SheetId, type SheetLayout } from './layout';
import { startsFormula } from './csv';

/**
 * The writer of a new workbook (spec §5.10): a valid `.xlsx` made from scratch, in LexCraft's own layout (`layout.ts`).
 * SpreadsheetML written by hand, zipped with `fflate` (MIT, no dependency of its own): the same two pieces the linked
 * workbook's in-place edit will use, so that no workbook library ever loads and saves a firm's file (spec §5.3).
 *
 * - **Values only, no formulas.** A cell is a string, a number or a boolean; there is no `<f>` element anywhere.
 * - **Text is an inline string.** An `.xlsx` string cell is never a formula, whatever it says: «=1+1» stays text. A text that
 *   could be read as one when the cell is edited (it starts like a formula, `csv.ts`) also gets the style flag `quotePrefix`,
 *   so that retyping it in Excel does not turn it into one either.
 * - **Computed values are written as values** and marked as computed by LexCraft in the header (`COMPUTED_SUFFIX`), and
 *   shaded grey; the input columns are plain.
 * - **Dates are serials** with a date format: a civil day is its serial (`dd/mm/yyyy`), a time a fraction of a day
 *   (`hh:mm`), an instant a serial with a fraction, in Rome's wall clock (the firm's time). Money is euro with two
 *   decimals, from the integer cents.
 * - **Deterministic.** The same rows give the same bytes: the order of the parts, the timestamp inside the zip (fixed), no
 *   creation date in the properties, no random id. A sheet's rows are in the order they are given.
 * - **Characters.** What XML 1.0 cannot carry (control characters other than tab, line feed and carriage return, a lone
 *   surrogate) becomes U+FFFD. Excel's own escape `_x0041_`, which it reads back as a letter, is written so that the text
 *   stays as it was. A text over 32,767 characters, the most a cell holds, is cut there.
 */

/** A row: the cell values by the column's key. */
export type Row = Readonly<Record<string, string | number | boolean | Date | null | undefined>>;

/** Excel's limits: 1,048,576 rows with the header, 32,767 characters in a cell. */
export const MAX_DATA_ROWS = 1_048_575;
export const MAX_CELL_CHARS = 32_767;

export class WorkbookTooLargeError extends RangeError {
  constructor() {
    super('a sheet holds more rows than a workbook can');
    this.name = 'WorkbookTooLargeError';
  }
}

// --- Text ------------------------------------------------------------------------------------------------------

const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** A text as it goes inside an element or an attribute. */
export function xmlText(text: string): string {
  return text
    .replace(INVALID_XML, '�')
    .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;');
}

/** The letters of a column: 0 is A, 25 is Z, 26 is AA. */
export function columnLetters(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

// --- Rome's wall clock -----------------------------------------------------------------------------------------

const romeParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** An instant as the serial of Rome's clock at that instant (the date, and the time as a fraction), or null for a date that is not one. */
export function instantToSerial(at: Date): number | null {
  if (Number.isNaN(at.getTime())) return null;
  const parts = romeParts.formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  const day = dayToSerial(`${pick('year')}-${pick('month')}-${pick('day')}`);
  if (day === null) return null;
  return day + (Number(pick('hour')) * 3600 + Number(pick('minute')) * 60 + Number(pick('second'))) / 86_400;
}

// --- Styles -----------------------------------------------------------------------------------------------------

const DATE_FORMAT = 164;
const TIME_FORMAT = 165;
const DATETIME_FORMAT = 166;
const EURO_FORMAT = 167;

type StyleKind = 'input' | 'computed';
type CellStyle = { name: string; numFmtId: number; fillId: number; fontId: number; quotePrefix: boolean };

/** The fills: none, the gray125 pattern Excel requires second, the input header, the computed header, the computed cells. */
const FILLS = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'].concat(
  ['FFDDEBF7', 'FFD9D9D9', 'FFF2F2F2'].map((rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`),
);
const FILL = { none: 0, headerInput: 2, headerComputed: 3, computed: 4 } as const;

const NUM_FORMAT: Record<Exclude<Column['type'], 'text' | 'boolean'>, number> = { day: DATE_FORMAT, time: TIME_FORMAT, datetime: DATETIME_FORMAT, integer: 1, cents: EURO_FORMAT };

const STYLES: CellStyle[] = [
  { name: 'header|input', numFmtId: 0, fillId: FILL.headerInput, fontId: 1, quotePrefix: false },
  { name: 'header|computed', numFmtId: 0, fillId: FILL.headerComputed, fontId: 1, quotePrefix: false },
];
for (const kind of ['input', 'computed'] as const) {
  const fillId = kind === 'input' ? FILL.none : FILL.computed;
  STYLES.push({ name: `text|${kind}`, numFmtId: 0, fillId, fontId: 0, quotePrefix: false });
  STYLES.push({ name: `quoted|${kind}`, numFmtId: 0, fillId, fontId: 0, quotePrefix: true });
  STYLES.push({ name: `boolean|${kind}`, numFmtId: 0, fillId, fontId: 0, quotePrefix: false });
  for (const [type, numFmtId] of Object.entries(NUM_FORMAT)) STYLES.push({ name: `${type}|${kind}`, numFmtId, fillId, fontId: 0, quotePrefix: false });
}
const styleIndex = (name: string): number => STYLES.findIndex((style) => style.name === name);

function stylesXml(): string {
  const xfs = STYLES.map(
    (style) =>
      `<xf numFmtId="${style.numFmtId}" fontId="${style.fontId}" fillId="${style.fillId}" borderId="0" xfId="0"${style.numFmtId ? ' applyNumberFormat="1"' : ''}${style.fillId ? ' applyFill="1"' : ''}${style.fontId ? ' applyFont="1"' : ''}${style.quotePrefix ? ' quotePrefix="1"' : ''}/>`,
  ).join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="4">` +
    `<numFmt numFmtId="${DATE_FORMAT}" formatCode="dd/mm/yyyy"/>` +
    `<numFmt numFmtId="${TIME_FORMAT}" formatCode="hh:mm"/>` +
    `<numFmt numFmtId="${DATETIME_FORMAT}" formatCode="dd/mm/yyyy\\ hh:mm:ss"/>` +
    `<numFmt numFmtId="${EURO_FORMAT}" formatCode="#,##0.00\\ &quot;€&quot;"/>` +
    `</numFmts>` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>` +
    `<fills count="${FILLS.length}">${FILLS.join('')}</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${STYLES.length}">${xfs}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  );
}

// --- Cells ------------------------------------------------------------------------------------------------------

const inlineString = (ref: string, style: number, text: string): string => {
  const cut = text.length > MAX_CELL_CHARS ? text.slice(0, MAX_CELL_CHARS) : text;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(cut)}</t></is></c>`;
};
const numberCell = (ref: string, style: number, value: number): string => `<c r="${ref}" s="${style}"><v>${String(value)}</v></c>`;

/** One cell of a data row, or an empty string for an empty value. A value of the wrong shape for its column is written as text, never dropped. */
function dataCell(column: Column, value: Row[string], ref: string): string {
  if (value === null || value === undefined || value === '') return '';
  const kind: StyleKind = column.kind;
  const asText = (text: string) => inlineString(ref, styleIndex(`${startsFormula(text) ? 'quoted' : 'text'}|${kind}`), text);
  switch (column.type) {
    case 'boolean':
      if (typeof value === 'boolean') return `<c r="${ref}" s="${styleIndex(`boolean|${kind}`)}" t="b"><v>${value ? 1 : 0}</v></c>`;
      return asText(String(value));
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value) ? numberCell(ref, styleIndex(`integer|${kind}`), value) : asText(String(value));
    case 'cents':
      return typeof value === 'number' && Number.isFinite(value) ? numberCell(ref, styleIndex(`cents|${kind}`), centsToEuro(value)) : asText(String(value));
    case 'day': {
      const serial = typeof value === 'string' ? dayToSerial(value) : null;
      return serial === null ? asText(String(value)) : numberCell(ref, styleIndex(`day|${kind}`), serial);
    }
    case 'time': {
      const serial = typeof value === 'string' ? timeToSerial(value) : null;
      return serial === null ? asText(String(value)) : numberCell(ref, styleIndex(`time|${kind}`), serial);
    }
    case 'datetime': {
      const at = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
      const serial = at === null ? null : instantToSerial(at);
      return serial === null ? asText(String(value)) : numberCell(ref, styleIndex(`datetime|${kind}`), serial);
    }
    case 'text':
      return asText(typeof value === 'string' ? labelOf(column, value) : String(value));
  }
}

function sheetXml(sheet: SheetLayout, rows: readonly Row[], selected: boolean): string {
  if (rows.length > MAX_DATA_ROWS) throw new WorkbookTooLargeError();
  const last = columnLetters(sheet.columns.length - 1);
  const lastRow = rows.length + 1;
  const header = sheet.columns
    .map((column, at) => inlineString(`${columnLetters(at)}1`, styleIndex(`header|${column.kind === 'computed' && !sheet.readOnly ? 'computed' : 'input'}`), headerText(sheet, column)))
    .join('');
  const body = rows
    .map((row, at) => {
      const n = at + 2;
      return `<row r="${n}">${sheet.columns.map((column, c) => dataCell(column, row[column.key], `${columnLetters(c)}${n}`)).join('')}</row>`;
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${last}${lastRow}"/>` +
    `<sheetViews><sheetView${selected ? ' tabSelected="1"' : ''} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${sheet.columns.map((column, at) => `<col min="${at + 1}" max="${at + 1}" width="${Math.max(column.width, headerText(sheet, column).length * 0.9)}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData><row r="1">${header}</row>${body}</sheetData>` +
    `<autoFilter ref="A1:${last}${lastRow}"/>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `</worksheet>`
  );
}

// --- The package ------------------------------------------------------------------------------------------------

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The workbook's own properties: who made it and the layout's version, so a later read can tell a LexCraft export. No date. */
export const WORKBOOK_SUBJECT = `LexCraft layout ${LAYOUT_VERSION}`;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * `new Date(1980, 0, 1)` in local time: the zip stores the local date and time it is given, and 1 January 1980 is the
 * earliest it can hold, so the same fields come out whatever the zone of the machine. Made at each use, so that it
 * follows the zone the process is in at that moment.
 */
const zipTime = (): Date => new Date(1980, 0, 1, 0, 0, 0);

/**
 * A workbook from the rows of each sheet, in the layout's order. Every sheet of the layout is written, empty ones with
 * their headers, except the log, which is written only when `rows.log` is given (the lawyer asked for it, spec §5.4).
 */
export function writeWorkbook(rows: Partial<Record<SheetId, readonly Row[]>>): Uint8Array {
  const sheets = SHEETS.filter((sheet) => !sheet.onRequest || rows[sheet.id] !== undefined);
  const parts: Record<string, Uint8Array> = {};
  const add = (name: string, xml: string) => {
    parts[name] = utf8(xml);
  };

  add(
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      sheets.map((_, at) => `<Override PartName="/xl/worksheets/sheet${at + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
      `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
      `</Types>`,
  );
  add(
    '_rels/.rels',
    `${XML}<Relationships xmlns="${PKG_REL_NS}">` +
      `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
      `<Relationship Id="rId3" Type="${REL_NS}/extended-properties" Target="docProps/app.xml"/>` +
      `</Relationships>`,
  );
  add(
    'docProps/core.xml',
    `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
      `<dc:title>Scadenzario LexCraft</dc:title><dc:subject>${xmlText(WORKBOOK_SUBJECT)}</dc:subject><dc:creator>LexCraft</dc:creator>` +
      `</cp:coreProperties>`,
  );
  add('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>LexCraft</Application></Properties>`);
  add(
    'xl/workbook.xml',
    `${XML}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><workbookPr date1904="0"/><bookViews><workbookView activeTab="0"/></bookViews>` +
      `<sheets>${sheets.map((sheet, at) => `<sheet name="${xmlText(sheet.name)}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`).join('')}</sheets>` +
      `<definedNames>${sheets
        .map((sheet, at) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${at}" hidden="1">'${xmlText(sheet.name)}'!$A$1:$${columnLetters(sheet.columns.length - 1)}$${(rows[sheet.id]?.length ?? 0) + 1}</definedName>`)
        .join('')}</definedNames>` +
      `</workbook>`,
  );
  add(
    'xl/_rels/workbook.xml.rels',
    `${XML}<Relationships xmlns="${PKG_REL_NS}">` +
      sheets.map((_, at) => `<Relationship Id="rId${at + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${at + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/>` +
      `</Relationships>`,
  );
  add('xl/styles.xml', stylesXml());
  sheets.forEach((sheet, at) => add(`xl/worksheets/sheet${at + 1}.xml`, sheetXml(sheet, rows[sheet.id] ?? [], at === 0)));

  const zippable: Zippable = {};
  for (const [name, data] of Object.entries(parts)) zippable[name] = [data, { level: 6, mtime: zipTime() }];
  return zipSync(zippable);
}
