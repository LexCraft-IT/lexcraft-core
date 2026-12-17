import { dayToSerial, timeToSerial } from '../../src/work/excel/layout';
import { craft } from './support.excel';

/**
 * Workbooks in the firm's format built in code (spec 2026-12-17-work-firm-workbook-format-design §1): sheets with their header row
 * where the template has it (row 2; Regole and Festività row 3; Liste row 1) and «[PROVA]» rows under it. Invented names only; the
 * headers and the labels are the spec's. A day is written as a serial under a date format, as Excel keeps it.
 */

export type Cell = string | number | boolean | null | { day: string } | { time: string } | { formula: string; value?: string | number };

export type FirmSheet = { name: string; headerRow: number; headers: string[]; rows: Cell[][]; hidden?: boolean };

const column = (index: number): string => String.fromCharCode(65 + index);
const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function cellXml(ref: string, cell: Cell): string {
  if (cell === null) return '';
  if (typeof cell === 'string') return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`;
  if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
  if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  if ('day' in cell) return `<c r="${ref}" s="1"><v>${dayToSerial(cell.day)}</v></c>`;
  if ('time' in cell) return `<c r="${ref}" s="2"><v>${timeToSerial(cell.time)}</v></c>`;
  const value = cell.value === undefined ? '' : typeof cell.value === 'number' ? `<v>${cell.value}</v>` : `<v>${esc(cell.value)}</v>`;
  return `<c r="${ref}"${typeof cell.value === 'string' ? ' t="str"' : ''}><f>${esc(cell.formula)}</f>${value}</c>`;
}

const STYLES =
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/></numFmts>' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>';

/** The bytes of a workbook with these sheets. */
export function firmWorkbook(sheets: readonly FirmSheet[], extra: { sheets?: [string, string][] } = {}): Uint8Array {
  const made: [string, string][] = sheets.map((sheet) => {
    const rows = [`<row r="${sheet.headerRow}">${sheet.headers.map((header, at) => cellXml(`${column(at)}${sheet.headerRow}`, header)).join('')}</row>`];
    sheet.rows.forEach((cells, at) => {
      const line = sheet.headerRow + 1 + at;
      rows.push(`<row r="${line}">${cells.map((cell, index) => cellXml(`${column(index)}${line}`, cell)).join('')}</row>`);
    });
    return [sheet.name, rows.join('')];
  });
  return craft({
    sheets: [...made, ...(extra.sheets ?? [])],
    styles: STYLES,
    workbookPr: '',
  });
}
