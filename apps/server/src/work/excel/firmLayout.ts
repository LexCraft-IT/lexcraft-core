import { LABELS, YES_NO, computed, fold, input, normaliseHeader, type Column, type SheetId } from './layout';
import type { RawWorkbook } from './read';

/**
 * The layout of the firm's own workbook, «scadenzario dello studio» (spec 2026-12-17-work-firm-workbook-format-design §1, §2),
 * declared as `layout.ts` declares LexCraft's: per sheet its name, the row that holds the headers and its columns by header
 * text. Pure: no database, no file. Nothing of any firm's file is here: the headers and the labels are the spec's, which the
 * owner wrote down from the empty template.
 *
 * - **Columns are found by header text** (`findColumns`), so the firm may move or add columns. Only the columns the app reads
 *   are declared; every other header (the formulas of the computed views, a column of the firm's own) is `unknown` to the layout and
 *   left alone.
 * - **Computed columns are never input.** The template's formulas (a practice's last quote, a proceeding's collected sum, an event's
 *   effective date) are declared as `computed` where the preview reads them, and only their cached value is kept.
 * - **The parties are cells of text.** A practice's «Cliente», «Controparte», «Avvocato di controparte» and «PEC avvocato
 *   controparte», a proceeding's «Giudice», an insolvency's «Debitore», «Curatore» and «PEC curatore» hold names (several, joined
 *   by «;»); they are declared `computed`, which keeps them out of the row's fields and in `cached`, for the parties step of the
 *   plan (`firmPlan.ts`) to read. They are inputs all the same: the plan writes them, as parties of the address book.
 * - **The labels are the firm's** (the template's validations): «Cartolare (art. 127-ter)», «Deposito telematico», «avanti»…
 *   Their short forms are read too (`aliases`), never written.
 * - **Liste** is not a table: each list is a column of values under its name (row 1). `LIST_COLUMNS` says which column is which
 *   list of the app.
 */

/** The sheets of the firm's format: the ones LexCraft's layout has, and the two accounting and insolvency ones it has not. */
export type FirmSheetId = Exclude<SheetId, 'log'> | 'accounting' | 'insolvency';

export type FirmSheetLayout = {
  id: FirmSheetId;
  name: string;
  /** The row that holds the headers (1-based). */
  headerRow: number;
  columns: readonly Column[];
};

export const FIRM_FORMAT_NAME = 'Scadenzario dello studio (v3)';

// --- The labels the template's validations offer ----------------------------------------------------------------------

export const FIRM_LABELS = {
  eventMode: { in_person: 'In presenza', written: 'Cartolare (art. 127-ter)', remote: 'Da remoto (art. 127-bis)' },
  eventChannel: { telematic: 'Deposito telematico', pec: 'PEC (notifica o invio)', unep: 'Notifica UNEP', other: 'Altro' },
  receipts: { yes: 'Sì', no: 'No', anomaly: 'Anomalia' },
  ruleDirection: { forward: 'avanti', backward: 'indietro' },
  ruleUnit: { days: 'giorni', months: 'mesi', years: 'anni' },
  holidayPolicy: { extend: 'Proroga al primo giorno non festivo (art. 155 c.p.c.)', anticipate: 'Anticipa al giorno non festivo precedente' },
  quote: { to_do: 'Da fare', sent: 'Inviato', accepted: 'Accettato', rejected: 'Rifiutato' },
  fee: { draft: 'Da emettere', issued: 'Emessa', part_collected: 'Pagata in parte', collected: 'Pagata', cancelled: 'Annullata' },
  documentKind: { quote: 'Preventivo', fee: 'Parcella' },
  claim: {
    to_file: 'Da depositare',
    filed: 'Depositata',
    late_to_file: 'Tardiva da depositare',
    late_filed: 'Tardiva depositata',
    admitted: 'Ammessa',
    partly_admitted: 'Ammessa in parte',
    excluded: 'Esclusa',
    closed: 'Chiuso',
  },
} as const satisfies Record<string, Readonly<Record<string, string>>>;

/** Short forms the cells may hold instead of the template's own labels. */
const ALIASES = {
  eventMode: { written: ['Cartolare'], remote: ['Da remoto', 'Remoto'] },
  eventChannel: { pec: ['PEC'] },
  holidayPolicy: { extend: ['Proroga'], anticipate: ['Anticipa'] },
} as const;

// --- The sheets -------------------------------------------------------------------------------------------------------------

/** A column of names the parties step reads: kept in `cached`, never a field of the row. */
const party = (key: string, header: string) => computed({ key, header, type: 'text', width: 30 });

const PRACTICES: FirmSheetLayout = {
  id: 'practices',
  name: 'Pratiche',
  headerRow: 2,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 10 }),
    party('client', 'Cliente'),
    party('counterparty', 'Controparte'),
    party('counterpartyLawyer', 'Avvocato di controparte'),
    party('counterpartyLawyerPec', 'PEC avvocato controparte'),
    input({ key: 'responsible', field: 'responsibleMemberId', header: 'Responsabile', type: 'text', member: true }),
    input({ key: 'collaborator', field: 'collaboratorMemberId', header: 'Collaboratore', type: 'text', member: true }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 14, labels: LABELS.practiceStatus }),
    input({ key: 'outcome', header: 'Esito', type: 'text', width: 30 }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    // The template's formulas: the last quote of «Preventivi e parcelle», and the insolvency sheet's rows.
    computed({ key: 'quoteStatus', header: 'Preventivo', type: 'text' }),
    computed({ key: 'quoteAmountCents', header: 'Importo preventivo', type: 'cents' }),
    computed({ key: 'insolvencyProcedure', header: 'Procedura concorsuale', type: 'text' }),
  ],
};

const PROCEEDINGS: FirmSheetLayout = {
  id: 'proceedings',
  name: 'Procedimenti',
  headerRow: 2,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 12 }),
    input({ key: 'practice', field: 'practiceId', header: 'Pratica', type: 'text', required: true, width: 10 }),
    input({ key: 'type', header: 'Tipo', type: 'text', width: 28 }),
    input({ key: 'rite', header: 'Rito', type: 'text' }),
    input({ key: 'degree', header: 'Grado', type: 'text', width: 14 }),
    input({ key: 'clientRole', header: 'Ruolo del cliente', type: 'text', width: 18 }),
    input({ key: 'subject', header: 'Oggetto', type: 'text', width: 36 }),
    input({ key: 'section', header: 'Sezione', type: 'text', width: 14 }),
    input({ key: 'outcome', header: 'Esito', type: 'text', width: 30 }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    input({ key: 'court', header: 'Competenza', type: 'text', width: 28 }),
    party('judge', 'Giudice'),
    input({ key: 'docketNumber', header: 'RG', type: 'text', width: 16 }),
    input({ key: 'decisionNumber', header: 'N. provvedimento', type: 'text', width: 16 }),
    input({ key: 'valueCents', header: 'Valore', type: 'cents' }),
    input({ key: 'valueIndeterminable', header: 'Indeterminabile', type: 'boolean', width: 14 }),
    input({ key: 'costsAwardedCents', header: 'Spese liquidate', type: 'cents' }),
    // «Incassate» says yes or no where the app holds an amount: the plan turns it into `costsCollectedCents` (`firmPlan.ts`).
    input({ key: 'costsCollected', header: 'Incassate', type: 'text', width: 12, labels: YES_NO }),
    // Not in the file: the amount that «Incassate» stands for, in the words of the preview (`firmPlan.ts` sets it).
    input({ key: 'costsCollectedCents', header: 'Spese incassate', type: 'cents' }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 12, labels: LABELS.proceedingStatus }),
    input({ key: 'summerSuspension', header: 'Sospensione feriale', type: 'text', width: 12, labels: LABELS.summerSuspension }),
  ],
};

const EVENTS: FirmSheetLayout = {
  id: 'events',
  name: 'Eventi',
  headerRow: 2,
  columns: [
    input({ key: 'code', header: 'ID', type: 'text', required: true, width: 10 }),
    input({ key: 'proceeding', field: 'proceedingId', header: 'Procedimento', type: 'text', required: true, width: 12 }),
    input({ key: 'type', header: 'Tipo', type: 'text', required: true, width: 12, labels: LABELS.eventType }),
    input({ key: 'title', header: 'Atto / evento', type: 'text', required: true, width: 36 }),
    input({ key: 'date', header: 'Data', type: 'day' }),
    input({ key: 'time', header: 'Ora', type: 'time' }),
    input({ key: 'mode', header: 'Modalità', type: 'text', width: 24, labels: FIRM_LABELS.eventMode, aliases: ALIASES.eventMode }),
    input({ key: 'peremptory', header: 'Perentorio', type: 'boolean' }),
    input({ key: 'origin', field: 'originEventId', header: 'Calcolato da (ID evento)', type: 'text', width: 12 }),
    input({ key: 'rule', field: 'ruleCode', header: 'Regola', type: 'text', width: 20 }),
    input({ key: 'responsible', field: 'responsibleMemberId', header: 'Responsabile', type: 'text', member: true }),
    input({ key: 'noticeDays', header: 'Preavviso (gg)', type: 'integer', width: 12 }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 14, labels: LABELS.eventStatus }),
    input({ key: 'doneDate', header: 'Data ricevuta / deposito', type: 'day', width: 16 }),
    input({ key: 'recheckOn', header: 'Ricontrolla il', type: 'day' }),
    input({ key: 'hearingOutcome', header: 'Esito udienza', type: 'text', width: 30 }),
    // The firm keeps a note of what to check here as often as «Sì»: any other text reads as yes, and goes to the notes (`firmRows.ts`).
    input({ key: 'toVerify', header: 'Da verificare', type: 'boolean', freeText: true }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    input({ key: 'channel', header: 'Canale (deposito o PEC)', type: 'text', width: 24, labels: FIRM_LABELS.eventChannel, aliases: ALIASES.eventChannel }),
    // «Sì», «No» or «Anomalia»: the plan sets `receiptsComplete` and `receiptsAnomaly` from it (`firmRows.ts`).
    input({ key: 'receipts', header: 'Ricevute complete', type: 'text', width: 12, labels: FIRM_LABELS.receipts }),
    // Not in the file: what «Ricevute complete» says, as the two fields it sets (`firmRows.ts`).
    input({ key: 'receiptsComplete', header: 'Ricevute complete (sì o no)', type: 'boolean', width: 12 }),
    input({ key: 'receiptsAnomaly', header: 'Anomalia nelle ricevute', type: 'boolean', width: 12 }),
    input({ key: 'receiptsArchived', header: 'Ricevute archiviate', type: 'boolean', width: 12 }),
    input({ key: 'receiptsArchivedOn', header: 'Archiviate il', type: 'day', width: 14 }),
    input({ key: 'expectedAmountCents', header: 'Importo atteso (€)', type: 'cents' }),
    input({ key: 'paidAmountCents', header: 'Importo pagato (€)', type: 'cents' }),
    // What the template computes of the date: read for the cross-check only.
    computed({ key: 'effectiveDate', header: 'Data effettiva', type: 'day' }),
    computed({ key: 'dateCheck', header: 'Controllo calcolo', type: 'text' }),
  ],
};

const DIARY: FirmSheetLayout = {
  id: 'diary',
  name: 'Diario',
  headerRow: 2,
  columns: [
    input({ key: 'date', header: 'Data', type: 'day', required: true }),
    input({ key: 'practice', field: 'practiceId', header: 'Pratica', type: 'text', required: true, width: 10 }),
    // A name that is no person («Migrazione») is read as text, not as a member (`firmRows.ts`): the member step is the plan's.
    input({ key: 'author', field: 'authorMemberId', header: 'Autore', type: 'text', member: true }),
    input({ key: 'text', header: 'Testo', type: 'text', required: true, width: 60 }),
  ],
};

const ACCOUNTING: FirmSheetLayout = {
  id: 'accounting',
  name: 'Preventivi e parcelle',
  headerRow: 2,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 10 }),
    input({ key: 'practice', header: 'Pratica', type: 'text', required: true, width: 10 }),
    input({ key: 'proceeding', header: 'Procedimento', type: 'text', width: 12 }),
    input({ key: 'kind', header: 'Tipo', type: 'text', required: true, width: 12, labels: FIRM_LABELS.documentKind }),
    input({ key: 'date', header: 'Data', type: 'day' }),
    input({ key: 'description', header: 'Descrizione', type: 'text', width: 40 }),
    input({ key: 'amountCents', header: 'Importo totale (€)', type: 'cents' }),
    // The state is of the quote's list or of the fee note's, by the row's type: kept as the cell says, mapped by the plan.
    input({ key: 'status', header: 'Stato', type: 'text', width: 16 }),
    input({ key: 'invoiceNumber', header: 'N. fattura', type: 'text', width: 14 }),
    input({ key: 'dueOn', header: 'Entro il', type: 'day' }),
    input({ key: 'collectedCents', header: 'Incassato (€)', type: 'cents' }),
    input({ key: 'collectedOn', header: 'Data incasso', type: 'day' }),
    input({ key: 'responsible', field: 'responsibleMemberId', header: 'Responsabile', type: 'text', member: true }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
  ],
};

const INSOLVENCY: FirmSheetLayout = {
  id: 'insolvency',
  name: 'Fallimenti e passivo',
  headerRow: 2,
  columns: [
    input({ key: 'proceeding', header: 'Procedimento', type: 'text', required: true, width: 12 }),
    party('debtor', 'Debitore'),
    input({ key: 'procedureType', header: 'Tipo di procedura', type: 'text', width: 24 }),
    party('trustee', 'Curatore'),
    party('trusteePec', 'PEC curatore'),
    input({ key: 'rank', header: 'Rango', type: 'text', width: 30 }),
    input({ key: 'claimStatus', header: 'Stato della domanda', type: 'text', width: 18, labels: FIRM_LABELS.claim }),
    // The proceeding has no responsible of its own: read to be compared with the practice's, never written.
    computed({ key: 'responsibleName', header: 'Responsabile', type: 'text' }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
  ],
};

const RULES: FirmSheetLayout = {
  id: 'rules',
  name: 'Regole',
  headerRow: 3,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 22 }),
    input({ key: 'description', header: 'Descrizione', type: 'text', required: true, width: 44 }),
    input({ key: 'reference', header: 'Riferimento', type: 'text', width: 30 }),
    input({ key: 'direction', header: 'Direzione', type: 'text', required: true, width: 12, labels: FIRM_LABELS.ruleDirection }),
    input({ key: 'quantity', header: 'Quantità', type: 'integer', required: true }),
    input({ key: 'unit', header: 'Unità', type: 'text', required: true, width: 10, labels: FIRM_LABELS.ruleUnit }),
    input({ key: 'summerSuspension', header: 'Sospensione feriale', type: 'boolean', width: 12 }),
    input({ key: 'holidayPolicy', header: 'Se cade di festivo', type: 'text', width: 30, labels: FIRM_LABELS.holidayPolicy, aliases: ALIASES.holidayPolicy }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    // An import never validates a rule: «Validata» is read to say so in the preview, never written.
    computed({ key: 'validated', header: 'Validata', type: 'boolean', width: 10 }),
  ],
};

const HOLIDAYS: FirmSheetLayout = {
  id: 'holidays',
  name: 'Festività',
  headerRow: 3,
  columns: [input({ key: 'date', header: 'Data', type: 'day', required: true }), input({ key: 'label', header: 'Festività', type: 'text', required: true, width: 30 })],
};

/** The party columns: declared `computed` so that the reader keeps them out of a row's fields (see above), and written all the same by the export. */
export const PARTY_KEYS: ReadonlySet<string> = new Set(['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec', 'judge', 'debtor', 'trustee', 'trusteePec']);
/** The columns of the template that are no formula though the layout reads them as computed: the parties, and a rule's «Validata», which the export writes. */
export const WRITTEN_ALL: ReadonlySet<string> = new Set([...PARTY_KEYS, 'validated']);

/** The sheet of the lists is read by its own reader (a column per list, `LIST_COLUMNS`): it has no columns of this kind. */
const LISTS: FirmSheetLayout = { id: 'lists', name: 'Liste', headerRow: 1, columns: [] };

/** Every sheet of the format, in the order the workbook has them. */
export const FIRM_SHEETS: readonly FirmSheetLayout[] = [PRACTICES, PROCEEDINGS, EVENTS, DIARY, ACCOUNTING, INSOLVENCY, RULES, HOLIDAYS, LISTS];

export const firmSheetOf = (id: FirmSheetId): FirmSheetLayout => FIRM_SHEETS.find((sheet) => sheet.id === id) as FirmSheetLayout;

/** The columns of «Liste» the app reads: the header, and the list of the app it is. «Ambito del tipo» is the area of the types beside it. */
export const LIST_COLUMNS: readonly { header: string; list: 'courts' | 'proceeding_types' | 'rites' | 'client_roles' }[] = [
  { header: 'Competenza', list: 'courts' },
  { header: 'Tipo procedimento', list: 'proceeding_types' },
  { header: 'Rito', list: 'rites' },
  { header: 'Ruolo del cliente', list: 'client_roles' },
];
export const TYPE_AREA_HEADER = 'Ambito del tipo';

// --- Telling the two formats apart ----------------------------------------------------------------------------------------------

const norm = (cell: { value: unknown } | undefined): string => (cell && typeof cell.value === 'string' ? normaliseHeader(cell.value) : '');

/** The normalised header texts of one row of a sheet of the workbook, by the sheet's name (case and spacing apart). */
function headerRow(workbook: RawWorkbook, sheet: string, line: number): Set<string> | null {
  const found = workbook.sheets.find((candidate) => fold(candidate.name) === fold(sheet));
  if (!found) return null;
  const row = found.rows.find((candidate) => candidate.line === line);
  return new Set([...(row?.cells.values() ?? [])].map((cell) => norm(cell)).filter((text) => text !== ''));
}

/** What the firm's format must have to be recognised: the sheets and, in row 2, the headers (spec §1). */
const SIGNATURE: readonly { sheet: string; headers: readonly string[] }[] = [
  { sheet: 'Pratiche', headers: ['Codice'] },
  { sheet: 'Procedimenti', headers: ['Pratica'] },
  { sheet: 'Eventi', headers: ['ID', 'Atto / evento'] },
];

export type Recognised =
  | { format: 'firm' | 'lexcraft' }
  /** Both shapes at once, or none of LexCraft's sheets: the file is not a format the app reads. */
  | { format: 'both' | 'neither' };

/**
 * The format of a workbook, from its header rows and never from its name (spec §1). The firm's: sheets Pratiche, Procedimenti and
 * Eventi whose row 2 holds «Codice», «Pratica», «ID» and «Atto / evento». LexCraft's: its sheet Pratiche has «Codice» in row 1; a
 * workbook with some other sheet of LexCraft's layout and no sign of the firm's is read as LexCraft's too (an old export of one sheet).
 * Both, or none of either: a refusal for the caller to say.
 */
export function recogniseFormat(workbook: RawWorkbook, lexcraftSheetNames: readonly string[]): Recognised {
  const firm = SIGNATURE.every(({ sheet, headers }) => {
    const row = headerRow(workbook, sheet, 2);
    return row !== null && headers.every((header) => row.has(normaliseHeader(header)));
  });
  const lexcraftPractices = headerRow(workbook, 'Pratiche', 1)?.has(normaliseHeader('Codice')) === true;
  if (firm && lexcraftPractices) return { format: 'both' };
  if (firm) return { format: 'firm' };
  if (lexcraftPractices) return { format: 'lexcraft' };
  const known = new Set(lexcraftSheetNames.map(fold));
  return workbook.sheets.some((sheet) => known.has(fold(sheet.name))) ? { format: 'lexcraft' } : { format: 'neither' };
}
