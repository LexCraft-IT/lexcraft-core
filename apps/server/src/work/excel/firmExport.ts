import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ActivityData } from '../activity';
import { isOpenEvent } from '../alarms';
import { inWork, todayRome } from '../service/common';
import { loadRegister, type PartyData, type RegisterData } from './firmExportData';
import { FIRM_LABELS, FIRM_SHEETS, LIST_COLUMNS, TYPE_AREA_HEADER, WRITTEN_ALL, recogniseFormat, type FirmSheetId, type FirmSheetLayout } from './firmLayout';
import { readChosenFile } from './importFile';
import { writeFileAtomic } from './file';
import { writeCells, InPlaceRefusal, type CellWrite } from './inPlace';
import { lengthenArchive, LengthenStop } from './lengthen';
import { LABELS, SHEETS, YES_NO, fold, findColumns, labelOf, normaliseHeader, serialToDay, type Column, type FoundColumns } from './layout';
import { openWorkbook, saveArchive } from './ooxml';
import { requestPick } from './pick';
import { readWorkbookBytes, refusalCode, WorkbookRefusal, type RawCell, type RawSheet, type RawWorkbook } from './read';
import { recordExcel } from './record';
import { excelRefusal, resultOf } from './refusals';
import { templateDay } from './templateEngine';
import { rememberTemplate, rememberedTemplate } from './templateMemory';

/**
 * The export into the firm's own template (spec 2026-12-17-work-firm-workbook-format-design §2 ←, §6, §8). The template is the firm's
 * file, chosen once with the shell's dialog (`pick.ts`, `templateMemory.ts`) and never written: the result is a new file, saved where the
 * lawyer chooses. Its input sheets are filled in place (`inPlace.ts`), lengthened first where the data do not fit
 * (`lengthen.ts`, the owner's answer 3: no ceiling on rows), and every other part of it is the template's own bytes.
 *
 * - **A template is checked before anything is written**: its header rows must be the firm's format (`recogniseFormat`), and each
 *   sheet's required columns must be there. Columns are found by header text, so the firm may have moved or added some.
 * - **The six input sheets are the register's**: rows from the first data row in code order, and the prepared rows after them are
 *   emptied of input values (the template may be a filled one), never deleted; no formula is written. Dates and times are serials
 *   under the cell's own format, money is euro, «Sì» and «No» are text, several parties in a cell are joined by «; » with the
 *   PECs in the same order.
 * - **The support sheets are merged, never emptied** (Regole, Festività, Liste): what the template already has stays (its national
 *   holidays, its courts, its own rules), what the app has is written over the same entry or into a free place. «Persone» is the
 *   exception: the members are the list.
 * - **Computed dates**: an event the app computes is written with an empty «Data», its origin and its rule, so that the template
 *   computes it. Where the template's engine (`templateEngine.ts`) gives another day than the app's, the app's day is written in
 *   «Data», and the template's «Controllo calcolo» then says «Diversa dal calcolo»: the report lists those events by code.
 * - **What the template cannot say is counted** (`report.cut`), by code and number, never hidden: a list past its 39 values, a partial
 *   amount of costs collected, a fee note's several collections written as their sum, the holidays of one court, the parties of a
 *   role the template has no column for.
 * - **Nothing personal is recorded**: the report goes to the page, the typed event keeps counts only (`record.ts`).
 */

export const firmExportSchema = z.object({ changeTemplate: z.boolean().optional() }).strict();

export const suggestedFirmName = (today: string): string => `Scadenzario-${today}.xlsx`;

/** The values a list of the template holds: rows 2 to 40 under its header. */
const LIST_FIRST = 2;
const LIST_LAST = 40;

const collator = new Intl.Collator('en', { numeric: true });

export type FirmExportReport = {
  written: true;
  name: string;
  /** Rows written, by sheet. */
  rows: Partial<Record<FirmSheetId, number>>;
  /** Rows the template was given, by sheet: its prepared rows did not hold the data and a fifth more. */
  lengthened: Partial<Record<FirmSheetId, number>>;
  /** Events whose date the template computes differently from the app: their codes. The app's day is in «Data». */
  differentDates: string[];
  cut: {
    /** The values of a list the template has no place for (it holds 39), by list. */
    lists: { list: string; cut: number }[];
    /** The proceedings whose costs were collected in part: the file can say only yes or no. */
    partialCosts: string[];
    /** The fee notes with more than one collection, written as their sum and the last day. */
    severalCollections: string[];
    /** The holidays of one court, which the template has no place for. */
    courtHolidays: number;
    /** The parties of a role the template has no column for. */
    partiesWithoutColumn: number;
    /** A code of «Preventivi e parcelle» that two documents hold: written once, for the first (the other is left out). Never emitted twice. */
    duplicateCodes: string[];
    /** The views of the template that show fewer rows than the events open (spec §6.4): the view, the open events, the rows it shows. */
    views: { view: string; open: number; shown: number }[];
  };
  /** Sheets and columns the template does not have, so nothing was written for them. */
  missing: { sheets: string[]; columns: { sheet: string; header: string }[] };
};

// --- The template ------------------------------------------------------------------------------------------------------------------------

type Found = {
  layout: FirmSheetLayout;
  /** The sheet's name in the template. */
  name: string;
  columns: FoundColumns;
  raw: RawSheet;
  firstRow: number;
  /** The last prepared row: the last with a formula, or with any cell when the sheet has none. */
  lastRow: number;
};

const textOf = (cell: RawCell | undefined): string => (cell && typeof cell.value === 'string' ? cell.value.trim() : cell && typeof cell.value === 'number' && !cell.isDate ? String(cell.value) : '');

function discover(raw: RawWorkbook): { found: Map<FirmSheetId, Found>; missingSheets: string[] } {
  const found = new Map<FirmSheetId, Found>();
  const missingSheets: string[] = [];
  for (const layout of FIRM_SHEETS) {
    const sheet = raw.sheets.find((candidate) => fold(candidate.name) === fold(layout.name));
    if (!sheet) {
      missingSheets.push(layout.name);
      continue;
    }
    const header = sheet.rows.find((row) => row.line === layout.headerRow);
    const cells: (string | null)[] = [];
    if (header) for (const [at, cell] of header.cells) cells[at] = cell.value === null ? null : String(cell.value);
    const columns = findColumns(layout, cells);
    const below = sheet.rows.filter((row) => row.line > layout.headerRow);
    // The prepared rows of an input sheet end at its last formula (every row of it has the computed columns' formulas). A support sheet's end is its
    // last row with a cell in a column of the layout: its formulas, if any, are somebody's tester beside the table («Prova un calcolo»), not its rows.
    const own = new Set(columns.index.values());
    const support = layout.id === 'rules' || layout.id === 'holidays';
    const withFormula = below.filter((row) => [...row.cells.values()].some((cell) => cell.formula));
    const lines = (support ? below.filter((row) => [...row.cells.keys()].some((at) => own.has(at))) : withFormula.length > 0 ? withFormula : below).map((row) => row.line);
    found.set(layout.id, { layout, name: sheet.name, columns, raw: sheet, firstRow: layout.headerRow + 1, lastRow: lines.length === 0 ? layout.headerRow : Math.max(...lines) });
  }
  return { found, missingSheets };
}

export const TEMPLATE_COPY = "Il file scelto non è lo scadenzario dello studio: mancano i fogli o le intestazioni che lo riconoscono. Sceglierne un altro.";

// --- Values as the template holds them ----------------------------------------------------------------------------------------

type Value = string | number | boolean | null | undefined;

/** One value as a cell of the template: the kind its column asks (a day under its format, euro, «Sì» or «No» as text). */
function cellFor(column: Column, value: Value): { value: string | number | null; kind: CellWrite['kind'] } {
  if (value === null || value === undefined || value === '') return { value: null, kind: 'empty' };
  if (column.labels && typeof value === 'string') return { value: labelOf(column, value), kind: 'text' };
  switch (column.type) {
    case 'day':
      return { value: String(value), kind: 'day' };
    case 'time':
      return { value: String(value), kind: 'time' };
    case 'cents':
      return { value: Number(value) / 100, kind: 'number' };
    case 'integer':
      return { value: Number(value), kind: 'number' };
    case 'boolean':
      return { value: value === true || value === 'yes' ? YES_NO.yes : YES_NO.no, kind: 'text' };
    default:
      return { value: String(value), kind: 'text' };
  }
}

const joined = (parts: readonly string[]): string | null => (parts.length === 0 ? null : parts.join('; '));

// --- The rows of each sheet -------------------------------------------------------------------------------------------------------------

type Row = Record<string, Value>;

type Built = {
  rows: Partial<Record<FirmSheetId, Row[]>>;
  differentDates: string[];
  partialCosts: string[];
  severalCollections: string[];
  courtHolidays: number;
  partiesWithoutColumn: number;
  duplicateCodes: string[];
  /** The events the template counts as open: not closed by their state, not of a closed practice. */
  openEvents: number;
};

/** The firm's holidays for the template's engine: the days of its sheet «Festività» and those the export adds there. */
function holidaysOf(found: Map<FirmSheetId, Found>, data: RegisterData): Set<string> {
  const out = new Set<string>();
  const sheet = found.get('holidays');
  const date = sheet?.columns.index.get('date');
  if (sheet && date !== undefined) {
    for (const row of sheet.raw.rows) {
      const cell = row.cells.get(date);
      if (row.line >= sheet.firstRow && cell && typeof cell.value === 'number' && cell.isDate) {
        const day = serialToDay(cell.value);
        if (day) out.add(day);
      }
    }
  }
  for (const holiday of data.holidays) if (holiday.court === '') out.add(holiday.date);
  return out;
}

function build(data: RegisterData, holidays: ReadonlySet<string>, hasInsolvencySheet: boolean): Built {
  const partiesAt = (practiceId: string, proceedingId: string | null, role: string): PartyData[] => data.parties.filter((party) => party.practiceId === practiceId && party.proceedingId === proceedingId && party.role === role);
  const names = (parties: readonly PartyData[]): string | null => joined(parties.map((party) => party.name));
  const pecs = (parties: readonly PartyData[]): string | null => (parties.some((party) => party.pec) ? parties.map((party) => party.pec ?? '').join('; ') : null);
  const member = (id: string | null): string | null => (id === null ? null : (data.memberName.get(id) ?? null));
  const proceedingOf = new Map(data.proceedings.map((proceeding) => [proceeding.id, proceeding]));
  const insolvencyOf = new Set(data.insolvencies.map((row) => row.proceedingId));

  // The parties the template has a column for: a practice's clients, counterparties and lawyers, a proceeding's judges, and, when it has the sheet,
  // an insolvency's debtor and curator. The rest is counted.
  const placed = (party: PartyData): boolean =>
    party.proceedingId === null ? ['client', 'counterparty', 'counterparty_lawyer'].includes(party.role) : party.role === 'judge' || (hasInsolvencySheet && insolvencyOf.has(party.proceedingId) && ['counterparty', 'trustee'].includes(party.role));
  const partiesWithoutColumn = data.parties.filter((party) => !placed(party)).length;

  const practices: Row[] = data.practices.map((row) => ({
    code: row.code,
    client: names(partiesAt(row.id, null, 'client')),
    counterparty: names(partiesAt(row.id, null, 'counterparty')),
    counterpartyLawyer: names(partiesAt(row.id, null, 'counterparty_lawyer')),
    counterpartyLawyerPec: pecs(partiesAt(row.id, null, 'counterparty_lawyer')),
    responsible: member(row.responsibleMemberId),
    collaborator: member(row.collaboratorMemberId),
    status: row.status,
    outcome: row.outcome,
    notes: row.notes,
  }));

  const partialCosts: string[] = [];
  const proceedings: Row[] = data.proceedings.map((row) => {
    const whole = row.costsAwardedCents !== null && row.costsAwardedCents > 0 && (row.costsCollectedCents ?? 0) >= row.costsAwardedCents;
    if (!whole && (row.costsCollectedCents ?? 0) > 0) partialCosts.push(row.code);
    return {
      code: row.code,
      practice: row.practice.code,
      type: row.type,
      rite: row.rite,
      degree: row.degree,
      clientRole: row.clientRole,
      subject: row.subject,
      section: row.section,
      outcome: row.outcome,
      notes: row.notes,
      court: row.court,
      judge: names(partiesAt(row.practiceId, row.id, 'judge')),
      docketNumber: row.docketNumber,
      decisionNumber: row.decisionNumber,
      valueCents: row.valueCents,
      valueIndeterminable: row.valueIndeterminable,
      costsAwardedCents: row.costsAwardedCents,
      costsCollected: whole ? 'yes' : 'no',
      status: row.status,
      summerSuspension: row.summerSuspension,
    };
  });

  const practiceStatus = new Map(data.practices.map((practice) => [practice.id, practice.status]));
  const practiceOfProceeding = new Map(data.proceedings.map((proceeding) => [proceeding.id, proceeding.practiceId]));
  const openEvents = data.events.filter((event) => isOpenEvent(event, { status: practiceStatus.get(practiceOfProceeding.get(event.proceedingId) ?? '') ?? 'active' })).length;
  const rulesByCode = new Map(data.rules.map((rule) => [rule.code, rule]));
  const differentDates: string[] = [];
  const events: Row[] = data.events.map((event) => {
    let date: string | null = event.date;
    if (event.originEventId !== null && event.ruleCode !== null) {
      // Computed: «Data» is empty so that the template computes it, unless the day was written by hand over the computation, or the
      // template's engine would give another day than the app's, which the app's day then says (and «Controllo calcolo» shows).
      date = null;
      const rule = rulesByCode.get(event.ruleCode);
      const theirs =
        rule && event.originEvent?.date
          ? templateDay({
              originDay: event.originEvent.date,
              rule: { direction: rule.direction as 'forward' | 'backward', quantity: rule.unit === 'years' ? rule.quantity * 12 : rule.quantity, unit: rule.unit === 'years' ? 'months' : (rule.unit as 'days' | 'months'), summerSuspension: rule.summerSuspension },
              suspension: event.proceeding.summerSuspension === 'yes' ? 'yes' : event.proceeding.summerSuspension === 'no' ? 'no' : null,
              holidays,
            })
          : null;
      if (event.manualOverride !== null) date = event.manualOverride;
      else if (theirs !== event.computedDate) {
        date = event.computedDate;
        differentDates.push(event.code);
      }
    }
    return {
      code: event.code,
      proceeding: event.proceeding.code,
      type: event.type,
      title: event.title,
      date,
      time: event.originEventId === null ? event.time : null,
      mode: event.mode,
      peremptory: event.peremptory,
      origin: event.originEvent?.code ?? null,
      rule: event.ruleCode,
      responsible: member(event.responsibleMemberId),
      noticeDays: event.noticeDays,
      status: event.status,
      doneDate: event.doneDate,
      recheckOn: event.recheckOn,
      hearingOutcome: event.hearingOutcome,
      toVerify: event.toVerify,
      notes: event.notes,
      channel: event.channel,
      receipts: event.receiptsAnomaly ? 'anomaly' : event.receiptsComplete ? 'yes' : event.channel === 'telematic' || event.channel === 'pec' ? 'no' : null,
      receiptsArchived: event.receiptsArchived,
      receiptsArchivedOn: event.receiptsArchivedOn,
      expectedAmountCents: event.expectedAmountCents,
      paidAmountCents: event.paidAmountCents,
    };
  });

  const KIND_MARK: Record<string, string> = { outcome: '[Esito] ', rule_validation: '[Validazione di una regola] ', reconciliation: '[Riconciliazione] ' };
  const diary: Row[] = data.diary.map((row) => ({ date: row.date, practice: row.practice.code, author: member(row.authorMemberId) ?? row.author, text: `${KIND_MARK[row.kind] ?? ''}${row.text}` }));

  const severalCollections: string[] = [];
  const quoteRows = data.quotes.map((row): [string, Row] => [
    row.number,
    {
      code: row.number,
      practice: row.practice.code,
      proceeding: row.proceeding && row.proceeding.deletedAt === null ? row.proceeding.code : null,
      kind: 'quote',
      date: row.date,
      description: row.description,
      amountCents: row.amountCents,
      status: (FIRM_LABELS.quote as Record<string, string>)[row.status] ?? null,
      dueOn: row.dueOn,
      responsible: member(row.responsibleMemberId),
      notes: row.notes,
    },
  ]);
  const feeRows = data.documents.map((row): [string, Row] => {
    const held = data.collections.get(row.id) ?? [];
    const collected = held.reduce((sum, entry) => sum + entry.amountCents, 0);
    if (held.length > 1) severalCollections.push(row.number);
    const total = row.totalCents ?? row.amountCents;
    const state = row.status === 'cancelled' ? 'cancelled' : row.status !== 'issued' ? 'draft' : collected > 0 && collected >= (row.netCents ?? total ?? 0) ? 'collected' : collected > 0 ? 'part_collected' : 'issued';
    return [
      row.number,
      {
        code: row.number,
        practice: row.practice.code,
        proceeding: row.proceeding && row.proceeding.deletedAt === null ? row.proceeding.code : null,
        kind: 'fee',
        date: row.status === 'draft' ? null : row.issuedOn,
        description: row.reason,
        amountCents: total,
        status: (FIRM_LABELS.fee as Record<string, string>)[state],
        invoiceNumber: row.invoiceNumber,
        dueOn: row.dueOn,
        collectedCents: held.length === 0 ? null : collected,
        collectedOn: held.length === 0 ? null : held[held.length - 1].date,
        responsible: member(row.responsibleMemberId),
        notes: row.notes,
      },
    ];
  });
  // A code once: the import takes one row for a code (a PP- code is a quote's or a fee note's, never both), and so does the export.
  const seen = new Set<string>();
  const duplicateCodes: string[] = [];
  const accounting: Row[] = [...quoteRows, ...feeRows]
    .sort((a, b) => collator.compare(a[0], b[0]))
    .filter(([code]) => {
      if (!seen.has(code.toUpperCase())) {
        seen.add(code.toUpperCase());
        return true;
      }
      duplicateCodes.push(code);
      return false;
    })
    .map(([, row]) => row);

  const insolvency: Row[] = data.insolvencies
    .map((row) => {
      const proceeding = proceedingOf.get(row.proceeding.id);
      if (!proceeding) return null;
      const trustees = partiesAt(proceeding.practiceId, proceeding.id, 'trustee');
      return {
        proceeding: row.proceeding.code,
        debtor: names(partiesAt(proceeding.practiceId, proceeding.id, 'counterparty')),
        procedureType: row.procedureType,
        trustee: names(trustees),
        trusteePec: pecs(trustees),
        rank: row.rank,
        claimStatus: row.claimStatus,
        notes: row.notes,
      } as Row;
    })
    .filter((row): row is Row => row !== null)
    .sort((a, b) => collator.compare(String(a.proceeding), String(b.proceeding)));

  const rules: Row[] = data.rules.map((row) => ({
    code: row.code,
    description: row.description,
    reference: row.reference,
    direction: row.direction,
    // A rule in years is written in months, which the template counts the same way.
    quantity: row.unit === 'years' ? row.quantity * 12 : row.quantity,
    unit: row.unit === 'years' ? 'months' : row.unit,
    summerSuspension: row.summerSuspension,
    holidayPolicy: row.holidayPolicy,
    notes: row.notes,
    validated: row.validatedAt !== null,
  }));

  const national = data.holidays.filter((holiday) => holiday.court === '');
  const holidaysRows: Row[] = national.map((row) => ({ date: row.date, label: row.label }));

  return { rows: { practices, proceedings, events, diary, accounting, insolvency, rules, holidays: holidaysRows }, differentDates, partialCosts, severalCollections, courtHolidays: data.holidays.length - national.length, partiesWithoutColumn, duplicateCodes, openEvents };
}

// --- Writing ------------------------------------------------------------------------------------------------------------------------------------

/** The columns of a sheet the export writes: its inputs, and the few computed-looking ones the template holds as plain cells. */
function writable(found: Found): { column: Column; at: number }[] {
  const out: { column: Column; at: number }[] = [];
  for (const column of found.layout.columns) {
    const at = found.columns.index.get(column.key);
    if (at !== undefined && (column.kind === 'input' || WRITTEN_ALL.has(column.key))) out.push({ column, at });
  }
  return out;
}

/** The writes of a sheet's rows from its first data row, and the clearing of the prepared rows after them. */
function writesOf(found: Found, rows: readonly Row[], lastRow: number): CellWrite[] {
  const columns = writable(found);
  const writes: CellWrite[] = [];
  rows.forEach((row, at) => {
    for (const { column, at: index } of columns) {
      const cell = cellFor(column, row[column.key]);
      writes.push({ sheet: found.name, row: found.firstRow + at, column: index, value: cell.value, kind: cell.kind });
    }
  });
  for (let line = found.firstRow + rows.length; line <= lastRow; line += 1) {
    for (const { at: index } of columns) writes.push({ sheet: found.name, row: line, column: index, value: null, kind: 'empty' });
  }
  return writes;
}

/** The text under the key column of the template's rows, by line: what a support sheet already has. */
function keysOf(found: Found, key: string, toText: (cell: RawCell) => string): Map<string, number> {
  const at = found.columns.index.get(key);
  const out = new Map<string, number>();
  if (at === undefined) return out;
  for (const row of found.raw.rows) {
    const cell = row.cells.get(at);
    if (row.line < found.firstRow || !cell) continue;
    const text = toText(cell);
    if (text !== '') out.set(text, row.line);
  }
  return out;
}

const dayText = (cell: RawCell): string => (typeof cell.value === 'number' && cell.isDate ? (serialToDay(cell.value) ?? '') : typeof cell.value === 'string' ? cell.value.trim() : '');
const codeText = (cell: RawCell): string => textOf(cell).toUpperCase();

/**
 * A support sheet merged with the template's own entries: an entry of the app takes the line the template already has for its key, or
 * the first free line (one with an empty key), or a new line past the last prepared one. The template's other entries are left as they are.
 */
function placeEntries(found: Found, key: string, toText: (cell: RawCell) => string, entries: readonly Row[]): { writes: CellWrite[]; lines: number } {
  const taken = keysOf(found, key, toText);
  const keyAt = found.columns.index.get(key);
  const used = new Set(taken.values());
  const free: number[] = [];
  if (keyAt !== undefined) {
    const hasKey = new Set<number>();
    for (const row of found.raw.rows) if (row.line >= found.firstRow && row.cells.get(keyAt) && toText(row.cells.get(keyAt) as RawCell) !== '') hasKey.add(row.line);
    for (let line = found.firstRow; line <= found.lastRow; line += 1) if (!hasKey.has(line)) free.push(line);
  }
  // The last row the template already gives a key to counts whatever the app brings: those lines are the sheet's, and nothing is written over.
  let next = found.lastRow + 1;
  let top = Math.max(found.firstRow - 1, ...taken.values());
  const columns = writable(found);
  const writes: CellWrite[] = [];
  for (const entry of entries) {
    const text = key === 'date' || key === 'code' ? String(entry[key] ?? '') : String(entry[key] ?? '');
    const normal = key === 'code' ? text.toUpperCase() : text;
    let line = taken.get(normal);
    if (line === undefined) {
      line = free.shift();
      if (line === undefined) {
        // Past the prepared rows, skipping any that carries a key (the template's own entry is never overwritten).
        while (used.has(next)) next += 1;
        line = next;
        next += 1;
      }
    }
    used.add(line);
    top = Math.max(top, line);
    for (const { column, at } of columns) {
      const cell = cellFor(column, entry[column.key]);
      writes.push({ sheet: found.name, row: line, column: at, value: cell.value, kind: cell.kind });
    }
  }
  // The rows it takes: up to the last one that carries a key, the template's or the app's, not the prepared ones.
  return { writes, lines: Math.max(0, top - found.firstRow + 1) };
}

/** The lists of «Liste»: the template's own values stay, the app's are added in free places up to row 40; «Persone» are the members. */
function listWrites(found: Found, data: RegisterData): { writes: CellWrite[]; cut: { list: string; cut: number }[] } {
  const writes: CellWrite[] = [];
  const cut: { list: string; cut: number }[] = [];
  const header = found.raw.rows.find((row) => row.line === found.layout.headerRow);
  const columnOf = new Map<string, number>();
  for (const [at, cell] of header?.cells ?? []) {
    const text = textOf(cell);
    if (text !== '' && !columnOf.has(normaliseHeader(text))) columnOf.set(normaliseHeader(text), at);
  }
  const at = (title: string): number | undefined => columnOf.get(normaliseHeader(title));
  const existingIn = (column: number): Map<string, number> => {
    const out = new Map<string, number>();
    for (const row of found.raw.rows) {
      const text = textOf(row.cells.get(column));
      if (row.line >= LIST_FIRST && row.line <= LIST_LAST && text !== '') out.set(text, row.line);
    }
    return out;
  };

  // «Persone»: the members, in their order, over what the list held.
  const people = at('Persone');
  if (people !== undefined) {
    const members = data.members.map((row) => row.name);
    members.slice(0, LIST_LAST - LIST_FIRST + 1).forEach((name, index) => writes.push({ sheet: found.name, row: LIST_FIRST + index, column: people, value: name, kind: 'text' }));
    for (let line = LIST_FIRST + members.length; line <= LIST_LAST; line += 1) writes.push({ sheet: found.name, row: line, column: people, value: null, kind: 'empty' });
    if (members.length > LIST_LAST - LIST_FIRST + 1) cut.push({ list: 'persons', cut: members.length - (LIST_LAST - LIST_FIRST + 1) });
  }

  const fill = (title: string, wanted: readonly string[], listName: string, areas?: Map<string, string>): void => {
    const column = at(title);
    if (column === undefined) return;
    const have = existingIn(column);
    const area = at(TYPE_AREA_HEADER);
    const free: number[] = [];
    for (let line = LIST_FIRST; line <= LIST_LAST; line += 1) if (![...have.values()].includes(line)) free.push(line);
    let left = 0;
    for (const value of wanted) {
      let line = have.get(value);
      if (line === undefined) {
        line = free.shift();
        if (line === undefined) {
          left += 1;
          continue;
        }
        writes.push({ sheet: found.name, row: line, column, value, kind: 'text' });
      }
      const areaLabel = areas?.get(value);
      if (areaLabel && area !== undefined) writes.push({ sheet: found.name, row: line, column: area, value: (LABELS.area as Record<string, string>)[areaLabel] ?? null, kind: 'text' });
    }
    if (left > 0) cut.push({ list: listName, cut: left });
  };

  for (const { header: title, list } of LIST_COLUMNS) {
    const items = data.lists.filter((item) => item.list === list).sort((a, b) => a.position - b.position || collator.compare(a.value, b.value));
    const areas = new Map<string, string>();
    if (list === 'proceeding_types') for (const item of items) if (typeof (item.extra as { area?: unknown } | null)?.area === 'string') areas.set(item.value, (item.extra as { area: string }).area);
    fill(title, items.map((item) => item.value), list, areas);
  }
  // «Grado»: the template's own, and the degrees the data use.
  fill('Grado', [...new Set(data.proceedings.flatMap((row) => (row.degree ? [row.degree] : [])))].sort(collator.compare), 'degrees');
  return { writes, cut };
}

// --- The export, bytes in and bytes out ----------------------------------------------------------------------------------------------------

/** The sheets of the template that are filled from the first data row, in the order the template has them. */
const INPUT_SHEETS: readonly FirmSheetId[] = ['practices', 'proceedings', 'events', 'diary', 'accounting', 'insolvency'];
/** The ones merged with what the template has, by their key column. */
const SUPPORT_SHEETS: readonly { id: 'rules' | 'holidays'; key: string; toText: (cell: RawCell) => string }[] = [
  { id: 'rules', key: 'code', toText: codeText },
  { id: 'holidays', key: 'date', toText: dayText },
];

/** Whether these bytes are the firm's workbook (its header rows say so), or the refusal that says it is not. */
function checkTemplate(bytes: Uint8Array): void {
  let raw: RawWorkbook;
  try {
    raw = readWorkbookBytes(bytes);
  } catch (error) {
    if (error instanceof WorkbookRefusal) throw excelRefusal(refusalCode(error.message), error.message);
    throw error;
  }
  if (recogniseFormat(raw, SHEETS.map((sheet) => sheet.name)).format !== 'firm') throw excelRefusal('excel_template', TEMPLATE_COPY);
}

/** The rows each computed view of the template shows at most when the template has no sheet to count them in (spec §6.4). */
const VIEW_LIMITS: readonly { view: string; shown: number }[] = [
  { view: 'Scadenzario atti', shown: 300 },
  { view: 'Settimana', shown: 150 },
];

/**
 * The views that cannot show every open event: a view lists at most its own prepared rows (the rows of the sheet that carry formulas, when the
 * template has it; the limits of the firm's template otherwise), and the events open are not lengthened into it. By view and count.
 */
function viewsOf(raw: RawWorkbook, open: number): { view: string; open: number; shown: number }[] {
  const out: { view: string; open: number; shown: number }[] = [];
  for (const { view, shown: limit } of VIEW_LIMITS) {
    const sheet = raw.sheets.find((candidate) => fold(candidate.name) === fold(view));
    const prepared = sheet ? sheet.rows.filter((row) => [...row.cells.values()].some((cell) => cell.formula)).length : 0;
    const shown = prepared > 0 ? prepared : limit;
    if (open > shown) out.push({ view, open, shown });
  }
  return out;
}

/** The template filled with the register's data: the bytes, and what the report says (without the name of the file). */
export function fillTemplate(templateBytes: Uint8Array, data: RegisterData): { bytes: Uint8Array; report: Omit<FirmExportReport, 'written' | 'name'> } {
  checkTemplate(templateBytes);
  const raw = readWorkbookBytes(templateBytes);
  const { found, missingSheets } = discover(raw);
  const missingColumns: { sheet: string; header: string }[] = [];
  for (const layout of FIRM_SHEETS) {
    const sheet = found.get(layout.id);
    if (!sheet || layout.id === 'lists') continue;
    // A sheet with its header and no prepared row has nothing to copy a row from (its formulas, its formats): the template is refused, not guessed at.
    if (sheet.lastRow < sheet.firstRow) throw excelRefusal('excel_template', `Nel modello il foglio ${layout.name} non ha righe preparate: ripristinare il modello dello studio.`);
    if (sheet.columns.missingRequired.length > 0) throw excelRefusal('excel_template', `Nel modello manca una colonna del foglio ${layout.name}: ${sheet.columns.missingRequired.map((column) => column.header).join(', ')}.`);
    for (const column of layout.columns) if ((column.kind === 'input' || WRITTEN_ALL.has(column.key)) && !sheet.columns.index.has(column.key) && !['costsCollectedCents', 'receiptsComplete', 'receiptsAnomaly'].includes(column.key)) missingColumns.push({ sheet: layout.name, header: column.header });
  }

  const holidays = holidaysOf(found, data);
  const built = build(data, holidays, found.has('insolvency'));

  let archive = openWorkbook(templateBytes);
  const lengthened: Partial<Record<FirmSheetId, number>> = {};
  const lastRows = new Map<FirmSheetId, number>();
  const grow = (id: FirmSheetId, dataRows: number): void => {
    const sheet = found.get(id) as Found;
    try {
      const result = lengthenArchive(archive, { sheet: sheet.name, firstRow: sheet.firstRow, lastRow: sheet.lastRow, dataRows });
      archive = result.archive;
      if (result.added > 0) lengthened[id] = result.added;
      lastRows.set(id, result.lastRow);
    } catch (error) {
      if (error instanceof LengthenStop) throw excelRefusal('excel_template_lengthen', error.message);
      throw error;
    }
  };

  const writes: CellWrite[] = [];
  const rowsWritten: Partial<Record<FirmSheetId, number>> = {};
  for (const id of INPUT_SHEETS) {
    const sheet = found.get(id);
    if (!sheet) continue;
    const rows = built.rows[id] ?? [];
    grow(id, rows.length);
    rowsWritten[id] = rows.length;
    writes.push(...writesOf(sheet, rows, lastRows.get(id) as number));
  }
  for (const { id, key, toText } of SUPPORT_SHEETS) {
    const sheet = found.get(id);
    if (!sheet) continue;
    const placed = placeEntries(sheet, key, toText, built.rows[id] ?? []);
    grow(id, placed.lines);
    rowsWritten[id] = (built.rows[id] ?? []).length;
    writes.push(...placed.writes);
  }
  const lists = found.get('lists');
  let listCut: { list: string; cut: number }[] = [];
  if (lists) {
    const made = listWrites(lists, data);
    writes.push(...made.writes);
    listCut = made.cut;
    rowsWritten.lists = data.lists.length;
  }

  let out: Uint8Array;
  try {
    out = saveArchive(writeCells(archive, writes));
  } catch (error) {
    if (error instanceof InPlaceRefusal) throw excelRefusal('excel_template', error.message);
    throw error;
  }
  return {
    bytes: out,
    report: {
      rows: rowsWritten,
      lengthened,
      differentDates: built.differentDates,
      cut: { views: viewsOf(raw, built.openEvents), lists: listCut, partialCosts: built.partialCosts, severalCollections: built.severalCollections, courtHolidays: built.courtHolidays, partiesWithoutColumn: built.partiesWithoutColumn, duplicateCodes: built.duplicateCodes },
      missing: { sheets: missingSheets, columns: missingColumns },
    },
  };
}

// --- The route ------------------------------------------------------------------------------------------------------------------------------------

/** Whether two paths are the same file (the result must never overwrite the template). */
function sameFile(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true;
  // Two spellings of one file (a folder that is a link, a synced folder under another name): the same device and inode, when both are there.
  try {
    const first = fs.statSync(a);
    const second = fs.statSync(b);
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

export async function exportFirmWorkbook(userId: string, input: z.infer<typeof firmExportSchema>): Promise<FirmExportReport> {
  let chosenAt: number | null = null;
  let counted: ActivityData<'excel_exported'>['rows'] = {};
  let size = 0;
  let extra: { lengthened: number; differentDates: number } = { lengthened: 0, differentDates: 0 };
  const record = (result: ActivityData<'excel_exported'>['result']) =>
    recordExcel(userId, 'excel_exported', { result, includeLog: false, rows: counted, bytes: size, ms: chosenAt === null ? 0 : Math.round(performance.now() - chosenAt), format: 'firm', ...extra });
  try {
    await inWork(userId, async () => undefined);
    // The template: the one chosen before, while the file is still there and is still the firm's, or the one the lawyer chooses now
    // (`changeTemplate` forgets the old one first). It is remembered once it has been checked, before the second dialog.
    let templatePath: string | null = null;
    let bytes: Buffer | null = null;
    if (input.changeTemplate === true) await inWork(userId, (tx) => rememberTemplate(tx, null));
    else templatePath = await inWork(userId, (tx) => rememberedTemplate(tx));
    if (templatePath !== null) {
      try {
        bytes = readChosenFile(templatePath);
        checkTemplate(bytes);
      } catch {
        // Gone, unreadable or no longer the firm's: asked again.
        templatePath = null;
        bytes = null;
        await inWork(userId, (tx) => rememberTemplate(tx, null));
      }
    }
    if (templatePath === null || bytes === null) {
      templatePath = await requestPick({ mode: 'open', name: 'Scadenzario-modello.xlsx', ext: 'xlsx', cancelled: 'Esportazione annullata.' });
      bytes = readChosenFile(templatePath);
      checkTemplate(bytes);
      const chosen = templatePath;
      await inWork(userId, (tx) => rememberTemplate(tx, chosen));
    }
    const target = await requestPick({ mode: 'save', name: suggestedFirmName(todayRome()), ext: 'xlsx', cancelled: 'Esportazione annullata.' });
    chosenAt = performance.now();
    if (sameFile(target, templatePath)) throw excelRefusal('excel_template_target', 'Il file di destinazione è il modello: scegliere un altro nome, il modello non si sovrascrive.');
    const data = await inWork(userId, (tx, registerId) => loadRegister(tx, registerId));
    const filled = fillTemplate(bytes, data);
    size = filled.bytes.length;
    counted = filled.report.rows;
    extra = { lengthened: Object.values(filled.report.lengthened).reduce((sum, count) => sum + count, 0), differentDates: filled.report.differentDates.length };
    writeFileAtomic(target, filled.bytes);
    await record('done');
    return { written: true, name: path.basename(target), ...filled.report };
  } catch (error) {
    await record(resultOf(error));
    throw error;
  }
}

