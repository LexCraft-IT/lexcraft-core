import { unzipSync } from 'fflate';
import ExcelJS from 'exceljs';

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
