/**
 * LexCraft's own workbook layout (spec §5.1, G-622): the sheets the app writes and, in the later stages, reads, each with
 * its header row and its Italian headers. Pure: no database, no file. The export writes it (`xlsx.ts`), and the import and
 * the linked workbook (the next two pull requests) find their columns with the same declaration.
 *
 * - **Columns are found by header text, never by letter** (`findColumns`), so a firm can move or add columns.
 * - **Two kinds of columns.** Input columns are the only ones the app may ever write into a linked workbook. Computed
 *   columns are the engine's results and the alarms: read only, used for the cross-check. A computed column is marked
 *   by its header: the text `COMPUTED_SUFFIX` after the name («Data effettiva (calcolato)»), which is part of the header
 *   text, so it survives whatever a spreadsheet program does to a sheet (a cell comment would need more parts in the
 *   archive and does not survive a copy of the column). A sheet that the app alone writes (the log) is `readOnly`: its
 *   headers carry no suffix, every column of it is computed.
 * - **Required.** A column is required when its header must be found for the layout to be understood (a missing one
 *   makes the link read-only, spec §5.1) and its value must be present on every row: the identity of a row (its code),
 *   the links to the rows above it, and the fields the model has no default for. A computed column is never required.
 * - **Derived from the data model.** `key` is the name the services' answers use (`serialize.ts`); `field` names the model
 *   field when it differs (a link to another row travels as that row's code). `tests/work/excelLayout.test.ts` checks
 *   that every field of the models is either a column or on the list of the fields the workbook leaves out.
 * - **Tasks are not in the workbook** (spec §2.8), and neither are the task templates: the task that IS an event (an
 *   impegno's own task) is the event's row, never a task row.
 * - **People are written by name.** The firm's members (a practice's responsible and collaborator, an event's
 *   responsible, a diary entry's author) are a column marked `member`: the file shows the member's name and an import
 *   (the next stage) matches a name to a live member of the firm, never creating one. The parties of a practice and of a
 *   proceeding (the client, the counterparty, a judge…) are a computed column «Parti»: one cell, «Cliente: name; Controparte:
 *   name», read only. The parties change in the app and nowhere else.
 * - **Text** is shown in Italian where the model keeps a fixed list (`labels`): «In decisione», not `in_decision`.
 */

/** The version of this layout. It goes in the workbook's properties and, later, in the link (`layoutVersion`). */
export const LAYOUT_VERSION = 1;

/** What a computed column's header ends with. */
export const COMPUTED_SUFFIX = ' (calcolato)';

/**
 * text; a civil day `YYYY-MM-DD` (a date serial in the file); a time `HH:MM` (a fraction of a day); an instant (a date and
 * time serial, Rome's wall clock); an integer; money in integer cents (euro in the file); a boolean.
 */
export type ColumnType = 'text' | 'day' | 'time' | 'datetime' | 'integer' | 'cents' | 'boolean';

export type Column = {
  /** The name in the services' answers and in the rows the writer takes. */
  key: string;
  /** The model field it is stored in, when that is not the key. */
  field?: string;
  /** The Italian header, without the suffix of a computed column. */
  header: string;
  type: ColumnType;
  kind: 'input' | 'computed';
  required: boolean;
  /** Width of the column in characters. */
  width: number;
  /** For a text column holding a fixed list of the model: the stored value and the Italian text shown for it. */
  labels?: Readonly<Record<string, string>>;
  /**
   * Other texts a file may write for a stored value of `labels`, read only (the firm's workbook says «In presenza» and
   * «Cartolare (art. 127-ter)»): by stored value, each a text as the cell shows it. Never written.
   */
  aliases?: Readonly<Record<string, readonly string[]>>;
  /** The column holds a member of the firm: `field` is the member's id, the cell shows the member's name. */
  member?: true;
  /** A column that shows a member's name without being written back (a rule's validator): the model field holding the member's id. */
  memberField?: string;
  /**
   * A yes-or-no column whose cell may hold a text of its own where the firm keeps a note of what to check («Da verificare»): any text
   * that is not yes or no reads as yes, and the text is kept apart (`ImportRow.freeText`) for the plan to put where it belongs. Read
   * only: the export writes «Sì» or «No».
   */
  freeText?: true;
};

export type SheetId = 'practices' | 'proceedings' | 'events' | 'diary' | 'rules' | 'holidays' | 'lists' | 'log';

export type SheetLayout = {
  id: SheetId;
  /** The sheet's name in the workbook. */
  name: string;
  /** The row that holds the headers (1-based). The rows of data follow it. */
  headerRow: 1;
  /** The keys that identify a row: its code, or the values that stand for one where the model has none. */
  identity: readonly string[];
  /** Written only when asked (the log, spec §5.4). */
  onRequest: boolean;
  /** Written by the app alone, never read back as input: every column is computed and no header has the suffix. */
  readOnly: boolean;
  columns: readonly Column[];
};

// --- The fixed lists, in Italian ----------------------------------------------------------------------------------

export const YES_NO = { yes: 'Sì', no: 'No' } as const;

export const LABELS = {
  practiceStatus: { active: 'Attiva', in_decision: 'In decisione', waiting: 'In attesa', suspended: 'Sospesa', closed: 'Chiusa' },
  quoteStatus: { to_do: 'Da fare', sent: 'Inviato', accepted: 'Accettato', rejected: 'Rifiutato', not_needed: 'Non necessario' },
  proceedingStatus: { open: 'Aperto', closed: 'Chiuso' },
  area: { judicial: 'Giudiziale', out_of_court: 'Stragiudiziale', enforcement: 'Esecuzioni', insolvency: 'Fallimenti' },
  summerSuspension: YES_NO,
  eventType: { hearing: 'Udienza', deadline: 'Scadenza', check: 'Monitoraggio' },
  eventStatus: { to_do: 'Da fare', draft: 'In bozza', done: 'Fatto', filed: 'Depositato', accepted: 'Accettato', held: 'Tenuta', postponed: 'Rinviata', not_due: 'Non dovuto' },
  eventMode: { in_person: 'In presenza', written: 'Cartolare', remote: 'Da remoto' },
  eventChannel: { telematic: 'Deposito telematico', pec: 'PEC', unep: 'Notifica UNEP', other: 'Altro' },
  ruleDirection: { forward: 'Avanti', backward: 'Indietro' },
  ruleUnit: { days: 'Giorni', months: 'Mesi', years: 'Anni' },
  holidayPolicy: { extend: 'Proroga', anticipate: 'Anticipa' },
  ruleOrigin: { lexcraft: 'Catalogo LexCraft', example: 'Esempio di studio', firm: 'Dello studio', imported: 'Importata' },
  diaryKind: { note: 'Nota', outcome: 'Esito', rule_validation: 'Validazione di una regola', reconciliation: 'Riconciliazione' },
  list: { courts: 'Uffici giudiziari', proceeding_types: 'Tipi di procedimento', rites: 'Riti', client_roles: 'Ruoli del cliente', hearing_modes: 'Modalità di udienza' },
  partyRole: {
    client: 'Cliente',
    counterparty: 'Controparte',
    counterparty_lawyer: 'Avvocato di controparte',
    co_counsel: 'Codifensore',
    domiciliary: 'Domiciliatario',
    judge: 'Giudice',
    expert: 'Consulente tecnico',
    third_party: 'Terzo',
    trustee: 'Curatore',
    other: 'Altro',
  },
  source: { app: 'App', workbook: 'Cartella di Excel', import: 'Importazione', merge: 'Unione', mcp: 'Assistente', folder: 'Cartella della pratica' },
} as const satisfies Record<string, Readonly<Record<string, string>>>;

// --- The columns -----------------------------------------------------------------------------------------------

type Spec = Pick<Column, 'key' | 'header' | 'type'> & Partial<Pick<Column, 'field' | 'required' | 'width' | 'labels' | 'aliases' | 'member' | 'memberField' | 'freeText'>>;

const WIDTH: Record<ColumnType, number> = { text: 24, day: 13, time: 8, datetime: 19, integer: 10, cents: 14, boolean: 10 };

export const input = (spec: Spec): Column => ({ kind: 'input', required: false, width: WIDTH[spec.type], ...spec });
export const computed = (spec: Spec): Column => ({ kind: 'computed', width: WIDTH[spec.type], ...spec, required: false });

/** The header cell's text: the column's name, and the suffix on a computed column of a sheet that is not read only. */
export function headerText(sheet: SheetLayout, column: Column): string {
  return column.kind === 'computed' && !sheet.readOnly ? `${column.header}${COMPUTED_SUFFIX}` : column.header;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A party as the «Parti» cell says it: «Cliente: name»; a role «other» says its own words when it has them, else «Altro». */
export const partyLine = (party: { role: string; label: string | null; name: string }): string => {
  const own = party.role === 'other' && party.label !== null ? oneLine(party.label) : '';
  return `${own === '' ? ((LABELS.partyRole as Record<string, string>)[party.role] ?? party.role) : own}: ${oneLine(party.name)}`;
};

/** The «Parti» cell: the parties in their order, each on `partyLine`, separated by «; ». Empty when there is none. */
export const partiesCell = (parties: readonly { role: string; label: string | null; name: string }[]): string | null => (parties.length === 0 ? null : parties.map(partyLine).join('; '));

const PRACTICES: SheetLayout = {
  id: 'practices',
  name: 'Pratiche',
  headerRow: 1,
  identity: ['code'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 10 }),
    // The parties are the app's: the cell is read only and an import leaves it alone (the address book is the app's).
    computed({ key: 'parties', header: 'Parti', type: 'text', width: 50 }),
    input({ key: 'responsible', field: 'responsibleMemberId', header: 'Responsabile', type: 'text', member: true }),
    input({ key: 'collaborator', field: 'collaboratorMemberId', header: 'Collaboratore', type: 'text', member: true }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 14, labels: LABELS.practiceStatus }),
    input({ key: 'outcome', header: 'Esito', type: 'text', width: 30 }),
    input({ key: 'quoteStatus', header: 'Stato del preventivo', type: 'text', width: 16, labels: LABELS.quoteStatus }),
    input({ key: 'quoteAmountCents', header: 'Importo del preventivo', type: 'cents' }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    input({ key: 'insolvencyProcedure', header: 'Procedura concorsuale', type: 'boolean', width: 12 }),
    computed({ key: 'nextDate', header: 'Prossima data', type: 'day' }),
    computed({ key: 'daysLeft', header: 'Giorni alla prossima data', type: 'integer', width: 14 }),
    computed({ key: 'alarm', header: 'Allarme', type: 'text', width: 26 }),
  ],
};

const PROCEEDINGS: SheetLayout = {
  id: 'proceedings',
  name: 'Procedimenti',
  headerRow: 1,
  identity: ['code'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 12 }),
    input({ key: 'practice', field: 'practiceId', header: 'Pratica', type: 'text', required: true, width: 10 }),
    input({ key: 'type', header: 'Tipo', type: 'text', width: 28 }),
    computed({ key: 'area', header: 'Area', type: 'text', width: 16, labels: LABELS.area }),
    input({ key: 'rite', header: 'Rito', type: 'text' }),
    input({ key: 'degree', header: 'Grado', type: 'text', width: 14 }),
    input({ key: 'subject', header: 'Oggetto', type: 'text', width: 36 }),
    input({ key: 'clientRole', header: 'Ruolo del cliente', type: 'text', width: 18 }),
    input({ key: 'court', header: 'Ufficio giudiziario', type: 'text', width: 28 }),
    input({ key: 'section', header: 'Sezione', type: 'text', width: 14 }),
    computed({ key: 'parties', header: 'Parti', type: 'text', width: 40 }),
    input({ key: 'docketNumber', header: 'Numero di ruolo', type: 'text', width: 16 }),
    input({ key: 'decisionNumber', header: 'Numero della decisione', type: 'text', width: 16 }),
    input({ key: 'valueCents', header: 'Valore', type: 'cents' }),
    input({ key: 'valueIndeterminable', header: 'Valore indeterminabile', type: 'boolean', width: 14 }),
    input({ key: 'costsAwardedCents', header: 'Spese liquidate', type: 'cents' }),
    input({ key: 'costsCollectedCents', header: 'Spese incassate', type: 'cents' }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 12, labels: LABELS.proceedingStatus }),
    input({ key: 'outcome', header: 'Esito', type: 'text', width: 30 }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    input({ key: 'summerSuspension', header: 'Sospensione feriale', type: 'text', width: 12, labels: LABELS.summerSuspension }),
  ],
};

const EVENTS: SheetLayout = {
  id: 'events',
  name: 'Eventi',
  headerRow: 1,
  identity: ['code'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 10 }),
    input({ key: 'proceeding', field: 'proceedingId', header: 'Procedimento', type: 'text', required: true, width: 12 }),
    computed({ key: 'practice', header: 'Pratica', type: 'text', width: 10 }),
    input({ key: 'type', header: 'Tipo', type: 'text', required: true, width: 12, labels: LABELS.eventType }),
    input({ key: 'title', header: 'Titolo', type: 'text', required: true, width: 36 }),
    input({ key: 'date', header: 'Data', type: 'day' }),
    input({ key: 'time', header: 'Ora', type: 'time' }),
    input({ key: 'origin', field: 'originEventId', header: 'Evento di partenza', type: 'text', width: 12 }),
    input({ key: 'rule', field: 'ruleCode', header: 'Regola', type: 'text', width: 20 }),
    input({ key: 'manualOverride', header: 'Data scritta a mano', type: 'day' }),
    computed({ key: 'computedDate', header: 'Data calcolata', type: 'day' }),
    computed({ key: 'effectiveDate', header: 'Data effettiva', type: 'day' }),
    computed({ key: 'daysLeft', header: 'Giorni residui', type: 'integer', width: 10 }),
    computed({ key: 'alarm', header: 'Allarme', type: 'text', width: 26 }),
    input({ key: 'mode', header: 'Modalità', type: 'text', width: 14, labels: LABELS.eventMode }),
    input({ key: 'peremptory', header: 'Perentorio', type: 'boolean' }),
    input({ key: 'responsible', field: 'responsibleMemberId', header: 'Responsabile', type: 'text', member: true }),
    input({ key: 'noticeDays', header: 'Giorni di preavviso', type: 'integer', width: 12 }),
    input({ key: 'toVerify', header: 'Da verificare', type: 'boolean' }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    input({ key: 'status', header: 'Stato', type: 'text', width: 14, labels: LABELS.eventStatus }),
    input({ key: 'doneDate', header: 'Data di deposito o ricezione', type: 'day', width: 16 }),
    input({ key: 'recheckOn', header: 'Da ricontrollare il', type: 'day' }),
    input({ key: 'hearingOutcome', header: 'Esito udienza', type: 'text', width: 30 }),
    input({ key: 'channel', header: 'Canale', type: 'text', width: 18, labels: LABELS.eventChannel }),
    input({ key: 'receiptsComplete', header: 'Ricevute complete', type: 'boolean', width: 12 }),
    input({ key: 'receiptsAnomaly', header: 'Anomalia nelle ricevute', type: 'boolean', width: 12 }),
    input({ key: 'receiptsArchived', header: 'Ricevute archiviate', type: 'boolean', width: 12 }),
    input({ key: 'receiptsArchivedOn', header: 'Ricevute archiviate il', type: 'day', width: 14 }),
    input({ key: 'receivedAtTime', header: 'Ricevuto alle', type: 'time', width: 10 }),
    input({ key: 'expectedAmountCents', header: 'Importo atteso', type: 'cents' }),
    input({ key: 'paidAmountCents', header: 'Importo pagato', type: 'cents' }),
  ],
};

const DIARY: SheetLayout = {
  id: 'diary',
  name: 'Diario',
  headerRow: 1,
  // The diary has no code (spec §2.5): a later stage decides how its rows are matched.
  identity: [],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'practice', field: 'practiceId', header: 'Pratica', type: 'text', required: true, width: 10 }),
    input({ key: 'date', header: 'Data', type: 'day', required: true }),
    input({ key: 'author', field: 'authorMemberId', header: 'Autore', type: 'text', member: true }),
    input({ key: 'text', header: 'Testo', type: 'text', required: true, width: 60 }),
    input({ key: 'kind', header: 'Tipo', type: 'text', width: 16, labels: LABELS.diaryKind }),
  ],
};

const RULES: SheetLayout = {
  id: 'rules',
  name: 'Regole',
  headerRow: 1,
  identity: ['code'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'code', header: 'Codice', type: 'text', required: true, width: 22 }),
    input({ key: 'description', header: 'Descrizione', type: 'text', required: true, width: 44 }),
    input({ key: 'reference', header: 'Riferimento', type: 'text', width: 30 }),
    input({ key: 'direction', header: 'Direzione', type: 'text', required: true, width: 12, labels: LABELS.ruleDirection }),
    input({ key: 'quantity', header: 'Quantità', type: 'integer', required: true }),
    input({ key: 'unit', header: 'Unità', type: 'text', required: true, width: 10, labels: LABELS.ruleUnit }),
    input({ key: 'summerSuspension', header: 'Sospensione feriale', type: 'boolean', width: 12 }),
    input({ key: 'holidayPolicy', header: 'Criterio per i festivi', type: 'text', width: 14, labels: LABELS.holidayPolicy }),
    input({ key: 'saturdayIsHoliday', header: 'Il sabato è festivo', type: 'boolean', width: 12 }),
    input({ key: 'followsPostponement', header: 'Segue il rinvio', type: 'boolean', width: 12 }),
    input({ key: 'notes', header: 'Note', type: 'text', width: 40 }),
    // An import never validates a rule, and never makes one the catalogue's: the validation is the lawyer's act in the
    // app and the origin is what the app knows of where a rule came from, so these four are read only.
    computed({ key: 'origin', header: 'Origine', type: 'text', width: 18, labels: LABELS.ruleOrigin }),
    computed({ key: 'validated', header: 'Validata', type: 'boolean', width: 10 }),
    computed({ key: 'validatedAt', header: 'Validata il', type: 'datetime' }),
    computed({ key: 'validatedBy', header: 'Validata da', type: 'text', memberField: 'validatedByMemberId' }),
  ],
};

const HOLIDAYS: SheetLayout = {
  id: 'holidays',
  name: 'Festivi',
  headerRow: 1,
  identity: ['date', 'court'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'date', header: 'Data', type: 'day', required: true }),
    input({ key: 'label', header: 'Descrizione', type: 'text', required: true, width: 30 }),
    input({ key: 'court', header: 'Ufficio giudiziario', type: 'text', width: 28 }),
  ],
};

const LISTS: SheetLayout = {
  id: 'lists',
  name: 'Elenchi',
  headerRow: 1,
  identity: ['list', 'value'],
  onRequest: false,
  readOnly: false,
  columns: [
    input({ key: 'list', header: 'Elenco', type: 'text', required: true, width: 22, labels: LABELS.list }),
    input({ key: 'value', header: 'Valore', type: 'text', required: true, width: 34 }),
    input({ key: 'position', header: 'Posizione', type: 'integer' }),
    input({ key: 'area', field: 'extra', header: 'Area', type: 'text', width: 16, labels: LABELS.area }),
  ],
};

const LOG: SheetLayout = {
  id: 'log',
  name: 'Registro',
  headerRow: 1,
  identity: [],
  onRequest: true,
  readOnly: true,
  columns: [
    computed({ key: 'at', header: 'Data e ora (Roma)', type: 'datetime' }),
    computed({ key: 'author', header: 'Autore', type: 'text' }),
    computed({ key: 'entity', header: 'Foglio', type: 'text', width: 16 }),
    computed({ key: 'code', header: 'Codice', type: 'text', width: 14 }),
    computed({ key: 'field', header: 'Campo', type: 'text', width: 24 }),
    computed({ key: 'before', header: 'Valore prima', type: 'text', width: 34 }),
    computed({ key: 'after', header: 'Valore dopo', type: 'text', width: 34 }),
    computed({ key: 'source', header: 'Origine', type: 'text', width: 18, labels: LABELS.source }),
  ],
};

/** Every sheet, in the order of the workbook. */
export const SHEETS: readonly SheetLayout[] = [PRACTICES, PROCEEDINGS, EVENTS, DIARY, RULES, HOLIDAYS, LISTS, LOG];

export const sheetOf = (id: SheetId): SheetLayout => SHEETS.find((sheet) => sheet.id === id)!;

/**
 * The fields of each model the workbook leaves out on purpose: the row's own identity and bookkeeping (the code stands for
 * the id, the log for the version and the dates), the link to a dossier (the workbook knows practices by code), the
 * engine's own record of how a date was computed, and what the app alone keeps (spec 2026-12-03-work-soggetti-members-design):
 * - the old text fields of the names (a practice's client, counterparty, counterparty's lawyer and its PEC, a
 *   proceeding's judge, and the written names of a responsible, a collaborator and a diary author), which the members
 *   and the parties replaced: the workbook shows the members by name and the parties in one read only column;
 * - who may see a practice (`visibility`, `groupId`) and the key it has in the web mirror (`mirrorId`), set in the app;
 * - the hourly rate agreed for a practice and how it is billed, which belong to the fees and not to this layout;
 * - the id of the member who validated a rule (the «Validata da» column shows the name, or the catalogue's own mark);
 * - the change log's author as a member's id: the log's «Autore» column shows the member's name.
 */
export const NOT_IN_WORKBOOK: Readonly<Record<'WorkPractice' | 'WorkProceeding' | 'WorkEvent' | 'WorkRule' | 'WorkHoliday' | 'WorkListItem' | 'WorkDiaryEntry' | 'WorkChange', readonly string[]>> = {
  WorkPractice: [
    'id', 'registerId', 'dossierId', 'version', 'createdAt', 'updatedAt', 'deletedAt',
    'client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec', 'responsible', 'collaborator',
    'visibility', 'groupId', 'mirrorId', 'hourlyRateCents', 'billingMode',
  ],
  WorkProceeding: ['id', 'registerId', 'version', 'createdAt', 'updatedAt', 'deletedAt', 'judge'],
  WorkEvent: ['id', 'registerId', 'computedBy', 'version', 'createdAt', 'updatedAt', 'deletedAt', 'responsible'],
  WorkRule: ['id', 'version', 'createdAt', 'updatedAt', 'deletedAt', 'validatedByMemberId'],
  WorkHoliday: ['id', 'version', 'createdAt', 'updatedAt', 'deletedAt'],
  WorkListItem: ['id', 'version', 'createdAt', 'updatedAt', 'deletedAt'],
  WorkDiaryEntry: ['id', 'registerId', 'version', 'createdAt', 'updatedAt', 'deletedAt', 'author'],
  WorkChange: ['id', 'registerId', 'version', 'createdAt', 'updatedAt', 'authorMemberId'],
};

/** The model each sheet is derived from (the log's rows are the change log's). */
export const MODEL_OF: Readonly<Partial<Record<SheetId, keyof typeof NOT_IN_WORKBOOK>>> = {
  practices: 'WorkPractice',
  proceedings: 'WorkProceeding',
  events: 'WorkEvent',
  diary: 'WorkDiaryEntry',
  rules: 'WorkRule',
  holidays: 'WorkHoliday',
  lists: 'WorkListItem',
  log: 'WorkChange',
};

// --- Labels ----------------------------------------------------------------------------------------------------

/** The Italian text shown for a stored value of a column; the value itself when the column has no list or the value is not on it. */
export function labelOf(column: Column, value: string): string {
  return column.labels?.[value] ?? value;
}

export const fold = (text: string): string => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');

/** The stored value for the text a cell shows: its label (any case), or the stored value itself; null when neither matches. */
export function valueOfLabel(column: Column, text: string): string | null {
  if (!column.labels) return text;
  const wanted = fold(text);
  for (const [value, label] of Object.entries(column.labels)) {
    if (fold(label) === wanted || fold(value) === wanted) return value;
  }
  for (const [value, texts] of Object.entries(column.aliases ?? {})) if (texts.some((text) => fold(text) === wanted)) return value;
  return null;
}

// --- Finding the columns by their header text --------------------------------------------------------------------

/** A header's text as compared: accents and case kept apart from spacing and width forms, the computed suffix dropped. */
export function normaliseHeader(text: string): string {
  const folded = fold(text);
  const suffix = fold(COMPUTED_SUFFIX);
  return folded.endsWith(suffix) ? folded.slice(0, folded.length - suffix.length).trimEnd() : folded;
}

export type FoundColumns = {
  /** The position (0-based) of each column found, by key. */
  index: Map<string, number>;
  /** Required columns with no header in the row: the layout is not understood (the link is read only). */
  missingRequired: Column[];
  /** Columns that are not required and have no header. */
  missingOptional: Column[];
  /** Header cells that name no column of the layout: a firm's own columns, left alone. */
  unknown: string[];
  /** Headers found more than once: the first is used, the sheet is ambiguous. */
  duplicates: string[];
};

/** The columns of a sheet in a row of header cells, found by text. An empty cell names nothing. */
export function findColumns(sheet: Pick<SheetLayout, 'columns'>, cells: readonly (string | null | undefined)[]): FoundColumns {
  const byHeader = new Map(sheet.columns.map((column) => [normaliseHeader(column.header), column]));
  const index = new Map<string, number>();
  const unknown: string[] = [];
  const duplicates: string[] = [];
  cells.forEach((cell, position) => {
    const text = (cell ?? '').trim();
    if (text === '') return;
    const column = byHeader.get(normaliseHeader(text));
    if (!column) {
      unknown.push(text);
    } else if (index.has(column.key)) {
      duplicates.push(column.header);
    } else {
      index.set(column.key, position);
    }
  });
  const missing = sheet.columns.filter((column) => !index.has(column.key));
  return {
    index,
    missingRequired: missing.filter((column) => column.required),
    missingOptional: missing.filter((column) => !column.required),
    unknown,
    duplicates,
  };
}

/** A sheet of the layout by the name written in a workbook (case and spacing apart). */
export function sheetByName(name: string): SheetLayout | undefined {
  return SHEETS.find((sheet) => fold(sheet.name) === fold(name));
}

// --- Serials ----------------------------------------------------------------------------------------------------

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
/** 1899-12-30: the origin that makes serial 61 the 1st of March 1900, as Excel counts from there on. */
const EPOCH = Date.UTC(1899, 11, 30);
/** Excel's 1900 calendar has a 29 February 1900 that never existed (serial 60): before 1 March 1900 its serials are one less. */
const FIRST_SERIAL_AFTER_PHANTOM_DAY = 61;

/** A civil day `YYYY-MM-DD` as a date serial (whole number of days), or null when it is not a day the calendar has. */
export function dayToSerial(day: string): number | null {
  const match = DAY.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, date));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== date || year < 1900) return null;
  const serial = Math.round((at.getTime() - EPOCH) / MS_PER_DAY);
  return serial < FIRST_SERIAL_AFTER_PHANTOM_DAY ? serial - 1 : serial;
}

/** A date serial (its fraction ignored) as a civil day, or null when it is out of the years 1900 to 2199. */
export function serialToDay(serial: number): string | null {
  if (!Number.isFinite(serial)) return null;
  const whole = Math.floor(serial);
  if (whole < 1 || whole === 60) return null;
  const at = new Date(EPOCH + (whole < FIRST_SERIAL_AFTER_PHANTOM_DAY ? whole + 1 : whole) * MS_PER_DAY);
  if (at.getUTCFullYear() > 2199) return null;
  return at.toISOString().slice(0, 10);
}

/** `HH:MM` as the fraction of a day a time cell holds, or null. */
export function timeToSerial(time: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? (Number(match[1]) * 60 + Number(match[2])) / 1440 : null;
}

/** The fraction of a day a time cell holds as `HH:MM` (to the nearest minute), or null. */
export function serialToTime(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const fraction = serial - Math.floor(serial);
  const minutes = Math.round(fraction * 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Cents as the euro a cell shows. Exact: a cent is a hundredth, and `x / 100` is the double nearest to it. */
export const centsToEuro = (cents: number): number => cents / 100;
export const euroToCents = (euro: number): number => Math.round(euro * 100);
