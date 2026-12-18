import { FIRM_SHEETS, WRITTEN_ALL, type FirmSheetId } from '../../src/work/excel/firmLayout';
import { dayToSerial, timeToSerial } from '../../src/work/excel/layout';
import { craft } from './support.excel';

/**
 * Workbooks in the firm's format built in code (spec 2026-12-17-work-firm-workbook-format-design §1): sheets with their header row
 * where the template has it (row 2; Regole and Festività row 3; Liste row 1) and «[PROVA]» rows under it. Invented names only; the
 * headers and the labels are the spec's. A day is written as a serial under a date format, as Excel keeps it.
 */

export type Cell = string | number | boolean | null | { day: string } | { time: string } | { formula: string; value?: string | number } | { blank: 'text' | 'day' | 'time' | 'euro' };

export type FirmSheet = { name: string; headerRow: number; headers: string[]; rows: Cell[][]; hidden?: boolean };

const column = (index: number): string => String.fromCharCode(65 + index);
const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function cellXml(ref: string, cell: Cell): string {
  if (cell === null) return '';
  if (typeof cell === 'string') return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`;
  if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
  if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  if ('blank' in cell) return `<c r="${ref}" s="${{ text: 0, day: 1, time: 2, euro: 3 }[cell.blank]}"/>`;
  if ('day' in cell) return `<c r="${ref}" s="1"><v>${dayToSerial(cell.day)}</v></c>`;
  if ('time' in cell) return `<c r="${ref}" s="2"><v>${timeToSerial(cell.time)}</v></c>`;
  const value = cell.value === undefined ? '' : typeof cell.value === 'number' ? `<v>${cell.value}</v>` : `<v>${esc(cell.value)}</v>`;
  return `<c r="${ref}"${typeof cell.value === 'string' ? ' t="str"' : ''}><f>${esc(cell.formula)}</f>${value}</c>`;
}

const STYLES =
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/></numFmts>' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>';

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

// --- The firm's template, empty or filled ------------------------------------------------------------------------------------------------

/** The columns the model has and the template does not: values the export derives, which are no header of the file. */
const NOT_IN_FILE = new Set(['costsCollectedCents', 'receiptsComplete', 'receiptsAnomaly']);

export type TemplateOptions = {
  /** The prepared rows of each input sheet (the template has hundreds; the tests need few). */
  prepared?: number;
  /** Values the template already holds: by sheet, the rows from the first data row, by header. A «filled» template. */
  filled?: Partial<Record<FirmSheetId, Record<string, Cell>[]>>;
  /** Sheets that are not there. */
  without?: FirmSheetId[];
  /** The prepared rows of Regole and Festività (default: as the other sheets, at least 8). */
  supportRows?: number;
  /** A tester beside the rules' table, as the firm's «Prova un calcolo»: formulas in two columns outside the layout's, in the first rows. */
  tester?: boolean;
  /** The rows a view lists, as formula rows: «Scadenzario atti» and «Settimana» (by default «Settimana» has one). */
  views?: { 'Scadenzario atti'?: number; Settimana?: number };
  /** Sheets that have their header and no prepared row. */
  headerOnly?: FirmSheetId[];
  /** The formulas of the computed columns hold a value, as the template's do once Excel has calculated them (default: none, as a template never opened). */
  cachedFormulas?: boolean;
};

/** A synthetic template with the firm's sheets: prepared rows with styled empty input cells and a formula in each computed column. */
export function firmTemplate(options: TemplateOptions = {}): Uint8Array {
  const prepared = options.prepared ?? 6;
  const sheets: FirmSheet[] = [];
  for (const layout of FIRM_SHEETS) {
    if (options.without?.includes(layout.id)) continue;
    if (layout.id === 'lists') {
      const rows = options.filled?.lists ?? [
        { Persone: 'Persona 1 [PROVA]', Competenza: 'Tribunale [PROVA]', 'Tipo procedimento': 'Giudizio [PROVA]', 'Ambito del tipo': 'Giudiziale', Rito: 'Ordinario [PROVA]', 'Ruolo del cliente': 'Attore [PROVA]', Grado: 'Primo grado [PROVA]' },
      ];
      const headers = ['Persone', 'Competenza', 'Tipo procedimento', 'Ambito del tipo', 'Rito', 'Ruolo del cliente', 'Grado'];
      sheets.push({ name: layout.name, headerRow: 1, headers, rows: Array.from({ length: 12 }, (_, at) => headers.map((header) => rows[at]?.[header] ?? { blank: 'text' as const })) });
      continue;
    }
    const columns = layout.columns.filter((column) => !NOT_IN_FILE.has(column.key));
    const tester = options.tester === true && layout.id === 'rules';
    const headers = [...columns.map((column) => column.header), ...(tester ? ['Prova un calcolo: giorni', 'Prova un calcolo: data'] : [])];
    const support = layout.id === 'rules' || layout.id === 'holidays';
    const headerOnly = options.headerOnly?.includes(layout.id) === true;
    const count = headerOnly ? 0 : support ? (options.supportRows ?? Math.max(prepared, 8)) : prepared;
    const filled = headerOnly ? [] : (options.filled?.[layout.id] ?? []);
    const rows: Cell[][] = Array.from({ length: Math.max(count, filled.length) }, (_, at) => {
      const line = layout.headerRow + 1 + at;
      const beside: Cell[] = tester ? [at < 2 ? { formula: `A${line}&"x"` } : null, at < 2 ? { formula: `K${line}&"y"` } : null] : [];
      return [...columns.map((column): Cell => {
        const given = filled[at]?.[column.header];
        if (given !== undefined) return given;
        if (column.kind === 'computed' && !WRITTEN_ALL.has(column.key)) return options.cachedFormulas === true ? { formula: `IF(A${line}<>"",1,"")`, value: 1 } : { formula: `IF(A${line}<>"",1,"")` };
        return { blank: column.type === 'day' ? 'day' : column.type === 'time' ? 'time' : column.type === 'cents' ? 'euro' : 'text' };
      }), ...beside];
    });
    sheets.push({ name: layout.name, headerRow: layout.headerRow, headers, rows });
  }
  // A view that reads the events through its range, and a sheet the export never touches.
  const last = 2 + prepared;
  const views = options.views ?? {};
  const viewRows = (count: number): string => Array.from({ length: count }, (_, at) => `<row r="${at + 2}"><c r="A${at + 2}"><f>A1</f></c></row>`).join('');
  return firmWorkbook(sheets, {
    sheets: [
      ...(views['Scadenzario atti'] ? ([['Scadenzario atti', viewRows(views['Scadenzario atti'])]] as [string, string][]) : []),
      ['Settimana', `<row r="1"><c r="A1"><f>COUNTA(Eventi!$A$3:$A$${last})</f></c></row>${viewRows((views.Settimana ?? 1) - 1)}`],
      ['Leggimi', '<row r="1"><c r="A1" t="inlineStr"><is><t>[PROVA] guida del modello</t></is></c></row>'],
    ],
  });
}
