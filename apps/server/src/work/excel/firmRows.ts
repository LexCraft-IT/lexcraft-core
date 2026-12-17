import { sheetOf, valueOfLabel, fold } from './layout';
import { FIRM_SHEETS, LIST_COLUMNS, TYPE_AREA_HEADER, type FirmSheetLayout } from './firmLayout';
import { normaliseHeader } from './layout';
import type { RawCell, RawRow, RawWorkbook } from './read';
import { interpretSheet, type ImportRow, type ReadSheets, type SheetRows } from './rows';

/**
 * The rows of a firm's workbook in the plan's terms (spec 2026-12-17-work-firm-workbook-format-design §2): each sheet found by its
 * name, its columns by header text, the cells turned into typed values as `rows.ts` does for LexCraft's own, then what only the
 * firm's format says turned into the model's words. Pure.
 *
 * - **Receipts**: «Ricevute complete» says «Sì», «No» or «Anomalia»; the model has two booleans. «Anomalia» is not complete and has the
 *   anomaly; «Sì» is complete; «No» is neither. An empty cell leaves both.
 * - **A computed event** (an origin and a rule) has an empty «Data» when the template computes it: a day written there is kept apart
 *   (`writtenDay`), for the plan to compare with what the app computes. A hand-dated event keeps its day as it is.
 * - **The diary**: an author that is no person («Migrazione», «Fusione dei file») is a source: the row has no author and the name
 *   stays at the start of the text. A kind written as a mark at the start of the text («[Esito] …») is the entry's kind, and the mark
 *   goes. The diary has no «Riga vecchio foglio»: it is a header the layout does not know, and is left alone.
 * - **Liste** is read column by column (`LIST_COLUMNS`), the area of a type from «Ambito del tipo» on the same row, into the rows of
 *   LexCraft's own lists sheet, which the plan reads as it reads that one.
 * - A party cell that holds a formula is a problem of its row, as any cell: the names are written, never computed.
 */

/** The authors that are a source of an entry and not a member: the migration of an old sheet, the merge of two files. */
export const NOT_PEOPLE: ReadonlySet<string> = new Set(['migrazione', 'fusione dei file']);

const KIND_MARK = /^\[(nota|esito|validazione di una regola|riconciliazione)\]\s*/i;

function receipts(row: ImportRow): void {
  const said = row.values.receipts;
  delete row.values.receipts;
  row.present.delete('receipts');
  if (said === 'yes' || said === 'no' || said === 'anomaly') {
    row.values.receiptsComplete = said === 'yes';
    row.values.receiptsAnomaly = said === 'anomaly';
  }
}

function computedDate(row: ImportRow): void {
  if (typeof row.values.origin !== 'string') return;
  row.writtenDay = typeof row.values.date === 'string' ? row.values.date : null;
  row.values.date = null;
}

function diaryEntry(row: ImportRow): void {
  const text = row.values.text;
  if (typeof text !== 'string') return;
  const kindColumn = sheetOf('diary').columns.find((column) => column.key === 'kind');
  const mark = KIND_MARK.exec(text);
  let body = text;
  if (mark && kindColumn) {
    const kind = valueOfLabel(kindColumn, mark[1]);
    if (kind !== null) {
      row.values.kind = kind;
      body = text.slice(mark[0].length);
    }
  }
  const author = row.values.author;
  if (typeof author === 'string' && NOT_PEOPLE.has(fold(author))) {
    body = `${author.trim()}: ${body}`;
    row.values.author = null;
  }
  row.values.text = body;
}

function adjust(layout: FirmSheetLayout, rows: ImportRow[]): void {
  for (const row of rows) {
    for (const column of layout.columns) {
      // A party cell with a formula is not a name: the cell is read, and refused, as an input would be.
      const cell = row.cached[column.key];
      if (column.kind === 'computed' && cell?.formula && PARTY_KEYS.has(column.key)) row.problems.push(`${column.header}: la cella contiene una formula: scrivere il nome.`);
    }
    if (layout.id === 'events') {
      receipts(row);
      computedDate(row);
    } else if (layout.id === 'diary') diaryEntry(row);
  }
}

const PARTY_KEYS = new Set(['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec', 'judge', 'debtor', 'trustee', 'trusteePec']);

// --- Liste ------------------------------------------------------------------------------------------------------------

const textOf = (cell: RawCell | undefined): string => (cell && typeof cell.value === 'string' ? cell.value.trim() : cell && typeof cell.value === 'number' ? String(cell.value) : '');

function listsOf(name: string, rows: readonly RawRow[], hidden: boolean): SheetRows {
  const layout = FIRM_SHEETS.find((sheet) => sheet.id === 'lists') as FirmSheetLayout;
  const header = rows.find((row) => row.line === layout.headerRow);
  const base = { id: 'lists' as const, name, found: { index: new Map<string, number>(), missingRequired: [], missingOptional: [], unknown: [], duplicates: [] }, ignoredColumns: [], hidden };
  if (!header) return { ...base, error: 'Manca la riga delle intestazioni.', rows: [] };
  const columnOf = new Map<string, number>();
  for (const [at, cell] of header.cells) {
    const text = textOf(cell);
    if (text !== '' && !columnOf.has(normaliseHeader(text))) columnOf.set(normaliseHeader(text), at);
  }
  const areaAt = columnOf.get(normaliseHeader(TYPE_AREA_HEADER));
  const areaColumn = sheetOf('lists').columns.find((column) => column.key === 'area');
  const out: ImportRow[] = [];
  for (const { header: title, list } of LIST_COLUMNS) {
    const at = columnOf.get(normaliseHeader(title));
    if (at === undefined) continue;
    let position = 0;
    for (const row of [...rows].filter((candidate) => candidate.line > layout.headerRow).sort((a, b) => a.line - b.line)) {
      const value = textOf(row.cells.get(at));
      if (value === '') continue;
      const entry: ImportRow = { line: row.line, code: null, values: { list, value, position }, present: new Set(['list', 'value', 'position']), problems: [], cached: {} };
      if (list === 'proceeding_types' && areaAt !== undefined && areaColumn) {
        const written = textOf(row.cells.get(areaAt));
        if (written !== '') {
          const area = valueOfLabel(areaColumn, written);
          if (area === null) entry.problems.push('Ambito del tipo: valore non previsto.');
          else {
            entry.values.area = area;
            entry.present.add('area');
          }
        }
      }
      position += 1;
      out.push(entry);
    }
  }
  return { ...base, error: null, rows: out };
}

// --- The workbook -------------------------------------------------------------------------------------------------------

/** Every sheet of the firm's workbook that the app reads, interpreted; the others (the views, the log, the guide) are named in `ignored`. */
export function interpretFirmWorkbook(workbook: RawWorkbook): ReadSheets {
  const sheets: ReadSheets['sheets'] = {};
  const ignored: string[] = [];
  for (const raw of workbook.sheets) {
    const layout = FIRM_SHEETS.find((candidate) => fold(candidate.name) === fold(raw.name));
    if (!layout || sheets[layout.id]) {
      ignored.push(raw.name);
      continue;
    }
    if (layout.id === 'lists') {
      sheets.lists = listsOf(raw.name, raw.rows, raw.hidden);
      continue;
    }
    const read = interpretSheet(layout, raw.name, raw.rows, workbook.date1904, raw.hidden);
    adjust(layout, read.rows);
    sheets[layout.id] = read;
  }
  return { sheets, ignored };
}
