/**
 * CSV for a spreadsheet program (spec §5.10). A text that begins with `=`, `+`, `-` or `@` is read by Excel and
 * LibreOffice as a formula when a CSV is opened: «=HYPERLINK(...)» in a counterparty's name would run. OWASP's list of the
 * characters that start a formula is `=`, `+`, `-`, `@`, tab, carriage return and line feed, and their full-width forms
 * (the four that have one): such a text gets a single quote in front, which the program shows as nothing and reads as «this
 * is text». The workbook itself needs none of this: in an `.xlsx` a cell written as a string is never a formula (`xlsx.ts`).
 *
 * Nothing in the app writes a CSV yet; this is the one function every later CSV goes through.
 */

/** The characters that may start a formula, OWASP's list, plus the full-width forms of `=`, `+`, `-` and `@`. */
const FORMULA_STARTS = new Set(['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠']);

/**
 * Whether a text could be read as a formula: it starts with one of the characters, or with spaces and then one (a
 * program that trims the cell would find it). Empty text is not.
 */
export function startsFormula(text: string): boolean {
  if (text === '') return false;
  if (FORMULA_STARTS.has(text[0])) return true;
  const first = text.trimStart()[0];
  return first !== undefined && FORMULA_STARTS.has(first);
}

/** A text as safe to open in a spreadsheet program: a single quote in front of anything that could be a formula. */
export function neutraliseFormula(text: string): string {
  return startsFormula(text) ? `'${text}` : text;
}

export type CsvValue = string | number | boolean | null | undefined;

/**
 * One field of a CSV row (RFC 4180): quoted when it holds a comma, a quote or a line break, the quotes doubled. A text is
 * neutralised first. A number is written as it is: its minus sign is a sign, not a formula, and only a finite one is a
 * number (anything else is written as text, neutralised). A boolean is `TRUE` or `FALSE`; null and undefined are empty.
 */
export function csvField(value: CsvValue): string {
  let text: string;
  if (value === null || value === undefined) text = '';
  else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
  else if (typeof value === 'boolean') text = value ? 'TRUE' : 'FALSE';
  else text = neutraliseFormula(String(value));
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A CSV row, without its line break. */
export const csvRow = (values: readonly CsvValue[]): string => values.map(csvField).join(',');

/** A CSV document: its rows, each ending with CRLF as RFC 4180 says. */
export const csvDocument = (rows: readonly (readonly CsvValue[])[]): string => rows.map((row) => `${csvRow(row)}\r\n`).join('');
