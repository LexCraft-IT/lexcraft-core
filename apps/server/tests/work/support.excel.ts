import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import ExcelJS from 'exceljs';
import { attachShellPicker, type ShellPicker } from '../../src/work/excel/pick';

/** Helpers shared by the Excel tests: an independent reader (`exceljs`, a development dependency) and the raw parts of the archive. */

export async function readWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  return workbook;
}

/** Every part of the archive as text, by its name in the zip. */
export function parts(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(unzipSync(bytes))) out[name] = new TextDecoder().decode(data);
  return out;
}

/** The header cells of a sheet, as written. */
export function headers(sheet: ExcelJS.Worksheet): string[] {
  const row = sheet.getRow(1);
  return Array.from({ length: row.cellCount }, (_, at) => String(row.getCell(at + 1).value ?? ''));
}

/** The cell under the header named `header` in row `row`. */
export function cellOf(sheet: ExcelJS.Worksheet, header: string, row: number): ExcelJS.Cell {
  const at = headers(sheet).indexOf(header);
  if (at < 0) throw new Error(`no column ${header}`);
  return sheet.getRow(row).getCell(at + 1);
}

// --- The shell's side of the pick channel, and temporary folders ---------------------------------------------------------

export const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** Waits (polling) until `until` holds. */
export async function wait(until: () => boolean, label: string): Promise<void> {
  for (let tries = 0; tries < 600 && !until(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  if (!until()) throw new Error(`timed out waiting for ${label}`);
}

/** A fake shell: the lines the server wrote on its stdout, and the way to answer them on its stdin. */
export function fakeShell(options: { timeoutMs?: number } = {}) {
  const lines: string[] = [];
  const picker: ShellPicker = attachShellPicker((line) => lines.push(line), options);
  const pick = (at = -1) => {
    const match = /^LEXCRAFT_PICK id=([0-9a-f-]{36}) mode=(save|open) name=([A-Za-z0-9+/=]*) ext=(?:xlsx|zip)\n$/.exec(lines.at(at) ?? '');
    if (!match) throw new Error(`no pick line: ${JSON.stringify(lines.at(at))}`);
    return { id: match[1], mode: match[2], name: Buffer.from(match[3], 'base64').toString('utf8') };
  };
  return { lines, picker, pick, choose: (target: string, saved?: string) => picker.handleLine(`pick id=${pick().id} path=${b64(target)}${saved === undefined ? '' : ` saved=${b64(saved)}`}`), cancel: () => picker.handleLine(`pick id=${pick().id} cancel`) };
}

const folders: string[] = [];
/** A temporary folder, removed by `cleanFolders`. */
export function tempFolder(prefix = 'lexcraft-excel'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  folders.push(dir);
  return dir;
}
export function cleanFolders(): void {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

// --- Workbooks made by hand -----------------------------------------------------------------------------------------------

/** One part of an archive made by hand. */
export type Part = string | Uint8Array;

/** The parts of a workbook written by `writeWorkbook` (or by hand), changed by `change`, zipped again. */
export function rewrite(bytes: Uint8Array, change: (parts: Record<string, Uint8Array>) => void): Uint8Array {
  const parts = unzipSync(bytes);
  change(parts);
  return zipSync(parts);
}

/**
 * A minimal workbook made by hand, to control every byte of its XML: `sheets` are `[name, <sheetData> content]`, the shared
 * strings and the styles as the test writes them.
 */
export function craft(options: {
  sheets: [string, string][];
  sharedStrings?: string;
  styles?: string;
  workbookPr?: string;
  extraParts?: Record<string, Part>;
  contentTypeExtra?: string;
}): Uint8Array {
  const enc = (text: Part) => (typeof text === 'string' ? new TextEncoder().encode(text) : text);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const parts: Record<string, Part> = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${options.contentTypeExtra ?? ''}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${rel}">${options.workbookPr ?? ''}<sheets>${options.sheets.map(([name], at) => `<sheet name="${name}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${options.sheets.map((_, at) => `<Relationship Id="rId${at + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${at + 1}.xml"/>`).join('')}</Relationships>`,
  };
  options.sheets.forEach(([, data], at) => {
    parts[`xl/worksheets/sheet${at + 1}.xml`] = `${head}<worksheet xmlns="${main}"><sheetData>${data}</sheetData></worksheet>`;
  });
  if (options.sharedStrings !== undefined) parts['xl/sharedStrings.xml'] = `${head}<sst xmlns="${main}">${options.sharedStrings}</sst>`;
  if (options.styles !== undefined) parts['xl/styles.xml'] = `${head}<styleSheet xmlns="${main}">${options.styles}</styleSheet>`;
  Object.assign(parts, options.extraParts ?? {});
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, data]) => [name, enc(data)])));
}

/** A row of `<c>` elements: `cells` are `[column letters, attributes, inner XML]`. */
export const xmlRow = (line: number, cells: [string, string, string][]): string => `<row r="${line}">${cells.map(([column, attributes, inner]) => `<c r="${column}${line}" ${attributes}>${inner}</c>`).join('')}</row>`;
/** A row of inline strings. */
export const textRow = (line: number, texts: string[]): string => xmlRow(line, texts.map((text, at) => [String.fromCharCode(65 + at), 't="inlineStr"', `<is><t>${text}</t></is>`] as [string, string, string]));
