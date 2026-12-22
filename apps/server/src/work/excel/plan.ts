import { z } from 'zod';
import { givenCodes } from '../codes';
import { cleanName, nameKey } from '../names';
import type { WorkTx } from '../service/common';
import { createDiarySchema } from '../service/diary';
import { createEventSchema, updateEventSchema } from '../service/events';
import { createPracticeSchema, updatePracticeSchema } from '../service/practices';
import { createProceedingSchema, updateProceedingSchema } from '../service/proceedings';
import { COMPUTING_SETTINGS, createRuleSchema, updateRuleSchema } from '../service/rules';
import * as v from '../validation';
import { SHEETS, labelOf, sheetOf, type Column, type SheetId } from './layout';
import type { ImportRow, ReadId, ReadSheets, SheetRows } from './rows';

/**
 * The plan of an import (spec §5.10): what each row of the workbook would do to the register, decided before anything is
 * written, from the rows read (`rows.ts`) and the register as it is. The preview shows it; the apply runs its operations
 * in one transaction (`applyOps.ts`). Nothing here writes.
 *
 * Each row is one of:
 * - **create**: a code the register does not have;
 * - **update**: a code it has, with the fields that differ (before and after, shown in the layout's words);
 * - **unchanged**;
 * - **conflict**: the code appears twice in the sheet, the row is in the trash, the code was used before, or the row sits
 *   under another parent than the app's (a proceeding of another practice): never matched, never guessed;
 * - **invalid**: a cell that cannot be read, a field the model refuses, a link to a row that does not exist, or one of the
 *   pane's checks (spec §5.10): an event names a proceeding that exists or is created in the same import; a computed event
 *   has an origin and a rule and no date written by hand; the origin carries a date written by hand; the rule exists.
 *
 * Conflicts and invalid rows are skipped by the apply and listed; they never stop the others, and a row that depends on one
 * (an event of a skipped proceeding) is invalid in turn. A row without a code is invalid («senza codice»): never guessed.
 * A row of the file the register has no match for deletes nothing, and a row of the register the file lacks is left alone.
 * An import never validates a rule: it arrives unvalidated, and says so. Computed columns are never imported.
 *
 * **People and parties** (spec 2026-12-03-work-soggetti-members-design, decided 8 December). A member column (a practice's
 * responsible and collaborator, an event's responsible, a diary entry's author) holds a name, matched to a live member of
 * the firm by `nameKey` (the same name, case ignored) or by the member's short name: an unknown or ambiguous name, or a
 * member who left the firm, refuses the row with its reason, and an import never creates a member. An empty cell is none.
 * The parties are the app's: the old columns (Cliente, Controparte, Giudice…) are ignored, said in the sheet's `warnings`,
 * and «Parti (calcolato)» is a computed column like the others. The event's own task (the impegno) is made and kept by the
 * event's write, never by this plan: it has no row here.
 */

/** What the plan needs of a sheet's layout: LexCraft's own, or the firm's (`firmLayout.ts`). */
export type PlanLayout = { name: string; columns: readonly Column[] };

export type Outcome = 'create' | 'update' | 'unchanged' | 'conflict' | 'invalid';
export type Change = { field: string; before: string | null; after: string | null };
export type RowReport = { line: number; code: string | null; outcome: Outcome; reasons: string[]; notes: string[]; changes: Change[] };
/**
 * A reason a row is refused for: the text the row shows, or, where the text names a value of the file (a code, a name), that text with
 * the fixed `group` it is counted under in `SheetReport.refusedBy`. Grouping is by this key and never by cleaning the text: a code or a name
 * can be any characters, and no pattern finds every one of them.
 */
export type Refusal = string | { text: string; group: string };
/** A refusal that names a value of the file, counted under a fixed text of its own. */
export const about = (group: string, text: string): Refusal => ({ text, group });
const textOf = (reason: Refusal): string => (typeof reason === 'string' ? reason : reason.text);
const groupOf = (reason: Refusal): string => (typeof reason === 'string' ? reason : reason.group);
export type SheetReport = {
  id: ReadId;
  name: string;
  /** Why the sheet cannot be read at all, or null. */
  error: string | null;
  /** What the lawyer should know of the sheet that is not a row's: the columns the import leaves alone. */
  warnings: string[];
  counts: Record<Outcome, number>;
  /** The rows that do something or cannot: not the unchanged ones. At most `MAX_REPORTED`. */
  rows: RowReport[];
  truncated: boolean;
  /**
   * Why the rows that are skipped (invalid or in conflict) are, counted over ALL of them and not only the listed ones: the fixed text of
   * the reason, with no code and no name of the file in it (`groupedReason`), and how many rows it refuses. A row with two reasons is
   * counted under each. Most numerous first.
   */
  refusedBy: RefusedBy[];
  /**
   * Why rows were made other than the file says, counted over ALL the rows that are created or changed that way, not only the listed ones: a
   * fixed text and how many rows (the firm's computed events whose origin has no day, made undated: `plan.ts`, `restoreCalculation`). Not a
   * refusal: the rows are written, and each says so in its notes. Most numerous first.
   */
  adjustedBy: RefusedBy[];
};
export type RefusedBy = { reason: string; rows: number };

/** What the apply does, in the order it does it. `sheet` and `line` name the row, for a refusal midway. */
type Where = { sheet: ReadId; line: number };
export type Op = Where &
  (
    | { kind: 'rule'; mode: 'create' | 'update'; code: string; input: Record<string, unknown> }
    | { kind: 'holiday'; mode: 'create' | 'update'; date: string; court: string; label: string }
    | { kind: 'list'; mode: 'create' | 'update'; list: string; value: string; position?: number; area?: string | null }
    | { kind: 'practice'; mode: 'create' | 'update'; code: string; input: Record<string, unknown>; people?: PeopleNames }
    | { kind: 'proceeding'; mode: 'create' | 'update'; code: string; practice: string; input: Record<string, unknown> }
    | { kind: 'event'; mode: 'create' | 'update'; code: string; proceeding: string; input: Record<string, unknown>; manualOverride?: string | null; status?: string; people?: PeopleNames; writtenDay?: string | null }
    | { kind: 'diary'; practice: string; input: Record<string, unknown>; people?: PeopleNames }
    // The firm's format (`firmPlan.ts`): subjects of the address book, the parties of a practice or of a proceeding, quotes, fee
    // notes, an insolvency's own data.
    | { kind: 'subject'; mode: 'create'; ref: string; name: string; subjectKind: 'person' | 'organisation'; pec: string | null; /** A name more than one subject answers to: made only if the lawyer's choice says «a new one». */ ask?: { key: string } }
    | { kind: 'subject'; mode: 'pec'; id: string; pec: string }
    | { kind: 'party'; practice: string; proceeding: string | null; role: string; subject: SubjectRef }
    | { kind: 'quote'; mode: 'create' | 'update'; code: string; practice: string; input: Record<string, unknown>; people?: PeopleNames }
    | { kind: 'feeNote'; mode: 'create' | 'update'; code: string; practice: string; input: Record<string, unknown>; state: 'draft' | 'issued' | 'cancelled'; issuedOn: string | null; collection: { cents: number; day: string } | null; people?: PeopleNames }
    | { kind: 'insolvency'; proceeding: string; input: Record<string, unknown> }
    // What an insolvency row writes on its practice (spec §2.1, §2.6): the flag, and the responsible when the practice has none.
    | { kind: 'insolvencyPractice'; practice: string; input: Record<string, unknown>; people?: PeopleNames }
  );

/** The members a row names that the firm has none for, by the field they go in: the written names, which the apply's choices resolve. */
export type PeopleNames = Record<string, string>;
/** The subject a party is of: one of the address book, or one the same import makes (`ref`, the key of the `subject` operation). */
export type SubjectRef = { id: string } | { ref: string };

/**
 * What the firm's format adds to the row of a practice or of a proceeding (spec 2026-12-17 §3): the parties its cells name. Asked once
 * a row is known to be valid, for a row that is new as for one the register has, and answered with what the row would change
 * (`changes`), what the lawyer should know (`notes`), the operations that write it, and the reasons the row is refused for.
 */
export type RowHooks = {
  parties(row: ImportRow, at: { practice: string; proceeding: string | null; isNew: boolean }): { changes: Change[]; notes: string[]; ops: Op[]; problems: string[] };
};

/** `eventCodes`: every well-formed event code the file names, on a row that is skipped too: the app gives none of them to an event of its own. */
export type Plan = {
  eventCodes: string[];
  reports: SheetReport[];
  ops: Op[];
  ignored: string[];
  blocking: string[];
  /** The firm's format: what waits for the lawyer's choice (`firmPlan.ts`). */
  choices?: Choices;
};

/** What a firm's workbook leaves to the lawyer: the names that are no member, and the subjects a name could be (spec §3, §4). */
export type Choices = {
  people: { key: string; name: string; rows: number; sheets: string[]; reason: 'composite' | 'party' | null; /** What the page offers first (spec §4): none when there is a reason, since then the lawyer decides. */ suggested: 'create' | 'leave' | null }[];
  subjects: { key: string; name: string; rows: number; candidates: { id: string; name: string; pec: string | null; kind: string }[] }[];
};

export const MAX_REPORTED = 500;
/**
 * The writes one import may hold: a bound against abuse, far above any firm's register (a register of ten thousand events is thirty
 * thousand writes at most), not a measure of what one transaction can do. The apply is ONE transaction, all or nothing, whose time
 * grows with the plan (`transactionMs`, `import.ts`, which says why one transaction and what it costs): the bound keeps the plan held
 * in memory and the time one connection is busy within what a single import may ask. A plan with more is blocked, not cut.
 */
export const MAX_OPS = 50_000;

/** The blocking text for a plan of `count` writes, or null when it fits. */
export function tooManyOps(count: number): string | null {
  return count > MAX_OPS ? `L'importazione scriverebbe ${count} righe: il massimo per volta è ${MAX_OPS}. Dividere il file e importarlo in più volte.` : null;
}

/** The columns whose change moves a date or a state: an update of one is always in the preview, even past `MAX_REPORTED`. */
const ALWAYS_REPORTED = new Set(['Data', 'Evento di partenza', 'Regola', 'Data scritta a mano', 'Stato']);
/** The highest «Posizione» of a list value. */
export const MAX_POSITION = 100_000;

export const emptyCounts = (): Record<Outcome, number> => ({ create: 0, update: 0, unchanged: 0, conflict: 0, invalid: 0 });

// --- Showing a value in the layout's words -----------------------------------------------------------------------

export const euro = (cents: number): string => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
export const italianDay = (day: string): string => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

/** The key a column's value has among the model's fields: a member column is written as its member's id. */
export const keyOf = (column: Column): string => (column.member ? (column.field as string) : column.key);

/** A stored value as the lawyer reads it: a label for a fixed list, `Sì`/`No`, euro, a day as GG/MM/AAAA. Long text is cut. A member's id is the member's name. */
export function show(column: Column, value: unknown, book?: MemberBook): string | null {
  if (value === null || value === undefined) return null;
  if (column.member) return typeof value === 'string' ? (book?.nameOf(value) ?? null) : null;
  if (typeof value === 'boolean') return value ? 'Sì' : 'No';
  if (column.type === 'cents' && typeof value === 'number') return euro(value);
  if (column.type === 'day' && typeof value === 'string') return italianDay(value);
  const text = typeof value === 'string' ? labelOf(column, value) : String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);

/** The fields of a row that differ from what the app has: the patch (model values) and the changes (shown). */
export function diffRow(sheet: PlanLayout, row: ImportRow, current: (key: string) => unknown, skip: ReadonlySet<string>, book?: MemberBook): { patch: Record<string, unknown>; changes: Change[] } {
  const patch: Record<string, unknown> = {};
  const changes: Change[] = [];
  for (const column of sheet.columns) {
    const key = keyOf(column);
    if (column.kind !== 'input' || skip.has(column.key) || !(key in row.values)) continue;
    const wanted = row.values[key];
    const have = current(key);
    if (same(wanted, have)) continue;
    patch[key] = wanted;
    changes.push({ field: column.header, before: show(column, have, book), after: show(column, wanted, book) });
  }
  return { patch, changes };
}

/** What a new row would hold, column by column, in the layout's words: the input columns that have a value, `include` ones only. */
export function createdChanges(sheet: PlanLayout, input: Record<string, unknown>, include: (column: Column) => boolean, book?: MemberBook): Change[] {
  return sheet.columns.filter((column) => column.kind === 'input' && include(column) && input[keyOf(column)] != null).map((column) => ({ field: column.header, before: null, after: show(column, input[keyOf(column)], book) }));
}

/**
 * What names a new row of a sheet whose rows have no code (a holiday's day and court, a list and its value, a diary entry's
 * practice and day), in the layout's words: without it the preview would say only the line of the file.
 */
export function namedBy(sheet: PlanLayout, values: Record<string, unknown>): Change[] {
  return createdChanges(sheet, values, (column) => column.key in values);
}

/** The reasons a schema gives for a refusal, with the header of the column each is about. The messages are fixed text. */
export function reasonsOf(sheet: PlanLayout, error: z.ZodError): string[] {
  const out = error.issues.map((issue) => {
    const key = issue.path[0];
    const column = typeof key === 'string' ? sheet.columns.find((candidate) => candidate.key === key || candidate.field === key) : undefined;
    return column ? `${column.header}: ${issue.message}` : issue.message;
  });
  return [...new Set(out)];
}

/** The row's values without the nulls, for a row that is new: nothing is cleared that was never there. */
export const forCreate = (values: Record<string, unknown>, drop: ReadonlySet<string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== null && value !== undefined && !drop.has(key)));

// --- What the register holds ----------------------------------------------------------------------------------------

export async function loadState(tx: WorkTx, registerId: string, ledger: PeopleLedger | null = null) {
  const [rules, holidays, lists, practices, proceedings, events, diary, members] = await Promise.all([
    tx.workRule.findMany({}),
    tx.workHoliday.findMany({ where: { deletedAt: null } }),
    tx.workListItem.findMany({ where: { deletedAt: null } }),
    tx.workPractice.findMany({ where: { registerId } }),
    tx.workProceeding.findMany({ where: { registerId }, include: { practice: { select: { code: true } } } }),
    tx.workEvent.findMany({ where: { registerId }, include: { proceeding: { select: { code: true, practice: { select: { code: true } } } }, originEvent: { select: { code: true } } } }),
    tx.workDiaryEntry.findMany({ where: { registerId }, include: { practice: { select: { code: true } } } }),
    tx.workMember.findMany({ select: { id: true, name: true, shortName: true, state: true, deletedAt: true } }),
  ]);
  const given = {
    practice: new Set(await givenCodes(tx, registerId, 'practice')),
    proceeding: new Set(await givenCodes(tx, registerId, 'proceeding')),
    event: new Set(await givenCodes(tx, registerId, 'event')),
  };
  return {
    members: new MemberBook(members, ledger),
    rules: new Map(rules.map((row) => [row.code, row])),
    holidays: new Map(holidays.map((row) => [`${row.court}|${row.date}`, row])),
    lists: new Map(lists.map((row) => [`${row.list}|${row.value}`, row])),
    practices: new Map(practices.map((row) => [row.code, row])),
    proceedings: new Map(proceedings.map((row) => [row.code, row])),
    events: new Map(events.map((row) => [row.code, row])),
    diary: new Set(diary.filter((row) => row.deletedAt === null).map((row) => `${row.practice.code}|${row.date}|${row.text}`)),
    diaryTrashed: new Set(diary.filter((row) => row.deletedAt !== null).map((row) => `${row.practice.code}|${row.date}|${row.text}`)),
    given,
  };
}
export type State = Awaited<ReturnType<typeof loadState>>;

// --- The firm's members, by name ---------------------------------------------------------------------------------------

type MemberRow = { id: string; name: string; shortName: string | null; state: string; deletedAt: Date | null };
type Found = { id: string; state: string } | { problem: string; group: string } | { pending: string };

/**
 * The members of the firm as a workbook names them (spec 2026-12-03-work-soggetti-members-design §4): a written name is a
 * member's when it is the member's name or short name, case ignored (`nameKey`) and nothing more; only live members (not in
 * the trash) are looked for. Two members it could be, or none, is a refusal of the row: a name is never guessed and a member
 * is never made by an import.
 */
/**
 * The names a firm's workbook gives to members that the firm does not have (spec 2026-12-17 §4), by `nameKey`: the name as first
 * written, how many rows use it, and in which sheets. The preview lists them; the lawyer chooses for each.
 */
export type PeopleLedger = Map<string, { name: string; rows: number; sheets: Set<string>; /** Where the name is written: as who answers for a row (a responsible, a collaborator), or only as who wrote a diary entry. */ roles: Set<'responsible' | 'author'> }>;

export class MemberBook {
  private readonly live = new Map<string, MemberRow[]>();
  private readonly names = new Map<string, string>();

  /** With a ledger a name that is no member is not a refusal of the row: it is written in the ledger, and the row waits for a choice. */
  constructor(rows: readonly MemberRow[], readonly ledger: PeopleLedger | null = null) {
    for (const row of rows) {
      // The name of a member, trashed ones too: «before» of a change may name one.
      this.names.set(row.id, row.name);
      if (row.deletedAt !== null) continue;
      for (const key of new Set([nameKey(row.name), ...(row.shortName === null ? [] : [nameKey(row.shortName)])])) {
        if (key === '') continue;
        this.live.set(key, [...(this.live.get(key) ?? []), row]);
      }
    }
  }

  nameOf(id: string): string | null {
    return this.names.get(id) ?? null;
  }

  /** A name the firm has no member for, written in a row of this sheet: the lawyer is asked about it (the ledger counts the rows). */
  asked(name: string, sheet: string, role: 'responsible' | 'author'): void {
    const key = nameKey(name);
    const entry = this.ledger?.get(key) ?? { name, rows: 0, sheets: new Set<string>(), roles: new Set<'responsible' | 'author'>() };
    entry.rows += 1;
    entry.sheets.add(sheet);
    entry.roles.add(role);
    this.ledger?.set(key, entry);
  }

  find(text: string): Found {
    const matches = [...new Map((this.live.get(nameKey(text)) ?? []).map((row) => [row.id, row])).values()];
    const shown = Array.from(text.trim()).slice(0, 80).join('');
    if (matches.length === 0 && this.ledger !== null && shown.trim() !== '') return { pending: shown };
    if (matches.length === 0) return { problem: `«${shown}» non è un membro dello studio: l'importazione non crea membri.`, group: "Il nome non è un membro dello studio: l'importazione non crea membri." };
    if (matches.length > 1) return { problem: `«${shown}» corrisponde a più membri dello studio: scrivere il nome per esteso.`, group: 'Il nome corrisponde a più membri dello studio: scrivere il nome per esteso.' };
    return { id: matches[0].id, state: matches[0].state };
  }
}

/**
 * The member columns of a row, from names to ids, in place: `values.responsible` (a name) becomes `values.responsibleMemberId`
 * (an id, or null for an empty cell). Returns the reasons the row is refused for: a name that is no one, that is two, or a
 * member who left the firm and is not the one the row already has (`current`). A column the sheet does not have is not touched.
 */
export function resolveMembers(layout: PlanLayout, row: ImportRow, current: (field: string) => unknown, book: MemberBook): Refusal[] {
  const problems: Refusal[] = [];
  for (const column of layout.columns) {
    if (!column.member || !(column.key in row.values)) continue;
    const field = column.field as string;
    const written = row.values[column.key];
    delete row.values[column.key];
    // In the firm's format a name with no letter or digit («-», «/», a zero-width space) is no name, as for `cleanName`: an empty cell.
    if (written === null || written === undefined || (typeof written === 'string' && (written.trim() === '' || (book.ledger !== null && cleanName(written) === null)))) {
      row.values[field] = null;
      continue;
    }
    const found = book.find(String(written));
    if ('pending' in found) {
      // A name the firm has no member for: the row goes on without the field, and the choice made at the apply gives it its value.
      (row.people ??= {})[field] = found.pending;
      book.asked(found.pending, layout.name, field === 'authorMemberId' ? 'author' : 'responsible');
    } else if ('problem' in found) {
      problems.push(about(`${column.header}: ${found.group}`, `${column.header}: ${found.problem}`));
    } else if (found.state === 'left' && found.id !== current(field)) {
      problems.push(about(`${column.header}: un membro ha lasciato lo studio.`, `${column.header}: ${book.nameOf(found.id)} ha lasciato lo studio.`));
    } else {
      row.values[field] = found.id;
    }
  }
  return problems;
}

// --- Reporting ----------------------------------------------------------------------------------------------------

/** The most distinct reasons a sheet counts apart: the groups are fixed in the code, so a file cannot make more than a handful; past it, one for the rest. */
const MAX_REASONS = 100;
const OTHER_REASONS = 'Altri motivi.';

/** A map of fixed texts to counts as the report lists them: the most numerous first. */
const counted = (map: ReadonlyMap<string, number>): RefusedBy[] => [...map].map(([reason, rows]) => ({ reason, rows })).sort((a, b) => b.rows - a.rows || (a.reason < b.reason ? -1 : 1));

export class Reporter {
  readonly rows: RowReport[] = [];
  readonly counts = emptyCounts();
  private truncated = false;
  private readonly refused = new Map<string, number>();
  private readonly adjusted = new Map<string, number>();
  constructor(readonly sheet: SheetRows) {}

  add(row: ImportRow, outcome: Outcome, refusals: Refusal[] = [], changes: Change[] = [], notes: string[] = []): void {
    this.counts[outcome] += 1;
    const reasons = refusals.map(textOf);
    // Every refused row is counted by the groups of its reasons, listed or not.
    if (outcome === 'invalid' || outcome === 'conflict') {
      for (const group of new Set(refusals.map(groupOf))) {
        const key = this.refused.has(group) || this.refused.size < MAX_REASONS ? group : OTHER_REASONS;
        this.refused.set(key, (this.refused.get(key) ?? 0) + 1);
      }
    }
    if (row.adjusted !== undefined && (outcome === 'create' || outcome === 'update')) this.adjusted.set(row.adjusted, (this.adjusted.get(row.adjusted) ?? 0) + 1);
    // A row with nothing to do is not listed, unless it has something to say (the firm's parties the app has and the file does not).
    if (outcome === 'unchanged' && notes.length === 0) return;
    // An update that moves a date, an origin, a rule or a state is never left out of the list for want of room.
    const always = outcome === 'update' && changes.some((change) => ALWAYS_REPORTED.has(change.field));
    if (this.rows.length >= MAX_REPORTED && !always) {
      this.truncated = true;
      return;
    }
    this.rows.push({ line: row.line, code: row.code, outcome, reasons, notes, changes });
  }

  report(): SheetReport {
    const warnings: string[] = [];
    if (this.sheet.ignoredColumns.length > 0) warnings.push(`Colonne ignorate: ${this.sheet.ignoredColumns.join(', ')}. Le parti (cliente, controparte, giudice…) si gestiscono nell'app: l'importazione non le scrive.`);
    if (this.sheet.hidden) warnings.push('Il foglio è nascosto in Excel: i suoi dati vengono importati comunque.');
    return { id: this.sheet.id, name: this.sheet.name, error: this.sheet.error, warnings, counts: this.counts, rows: this.rows, truncated: this.truncated, refusedBy: counted(this.refused), adjustedBy: counted(this.adjusted) };
  }
}

export const NO_CODE = 'Riga senza codice: non viene importata.';
const TWICE = 'Il codice compare più volte nel foglio: nessuna delle righe viene importata.';
export const TRASHED = "La riga è nel cestino dell'app: ripristinarla prima.";
export const USED_BEFORE = 'Il codice è stato usato in passato: non si riusa.';

/** The rows with a code that is not alone in the sheet. */
export function duplicated(rows: readonly ImportRow[], keyOf: (row: ImportRow) => string | null): Set<string> {
  const seen = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key !== null) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, count]) => count > 1).map(([key]) => key));
}

/** The refusals every row shares: a cell that cannot be read, no code, a code twice. Null when the row goes on. */
export function commonRefusal(row: ImportRow, twice: ReadonlySet<string>, needsCode = true): { outcome: Outcome; reasons: Refusal[] } | null {
  if (row.problems.length > 0) return { outcome: 'invalid', reasons: row.problems };
  if (needsCode && row.code === null) return { outcome: 'invalid', reasons: [NO_CODE] };
  if (needsCode && row.code !== null && twice.has(row.code)) return { outcome: 'conflict', reasons: [TWICE] };
  return null;
}

const BACKWARD_MONTHS = 'Un termine a ritroso si conta solo in giorni.';

/**
 * A code the register numbers (P-001, P-001-A, E-0001): at most six digits after the prefix, so that the next code the app
 * gives, the highest plus one, is computed exactly (a longer run of digits is not a safe integer). An event's code is also
 * held to its format here, so one malformed row is a row refused and not an import stopped.
 */
export function numberedRefusal(kind: 'practice' | 'proceeding' | 'event', code: string): string | null {
  if (kind === 'event' && !v.EVENT_CODE.test(code)) return 'Codice evento non valido (esempio: E-0001).';
  if (/\d{7,}/.test(code)) return 'Il codice ha troppe cifre: al massimo sei dopo il prefisso.';
  return null;
}

// --- The plan -----------------------------------------------------------------------------------------------------

export async function buildPlan(tx: WorkTx, registerId: string, read: ReadSheets): Promise<Plan> {
  const state = await loadState(tx, registerId);
  const ops: Op[] = [];
  const reports: SheetReport[] = [];
  const blocking: string[] = [];
  const sheets = SHEETS.map((layout) => read.sheets[layout.id]).filter((sheet): sheet is SheetRows => sheet !== undefined);
  for (const sheet of sheets) if (sheet.error) blocking.push(`${sheet.name}: ${sheet.error}`);
  const readable = (id: SheetId): SheetRows | null => {
    const sheet = read.sheets[id];
    return sheet && !sheet.error ? sheet : null;
  };

  // What can be named by a later row: the register's live rows, and the ones this import creates.
  const rules = new Set([...state.rules].filter(([, row]) => row.deletedAt === null).map(([code]) => code));
  const practices = new Set([...state.practices].filter(([, row]) => row.deletedAt === null).map(([code]) => code));
  const proceedings = new Map([...state.proceedings].filter(([, row]) => row.deletedAt === null && row.practice).map(([code, row]) => [code, row.practice.code]));

  const done = (sheet: SheetRows | null, reporter: Reporter | null) => {
    if (sheet && reporter) reports.push(reporter.report());
  };

  // Rules, holidays, lists: the firm's, whatever the register.
  const rulesSheet = readable('rules');
  if (rulesSheet) {
    const reporter = new Reporter(rulesSheet);
    planRules(rulesSheet, reporter, state, ops, rules);
    done(rulesSheet, reporter);
  }
  const holidaysSheet = readable('holidays');
  if (holidaysSheet) {
    const reporter = new Reporter(holidaysSheet);
    planHolidays(holidaysSheet, reporter, state, ops);
    done(holidaysSheet, reporter);
  }
  const listsSheet = readable('lists');
  if (listsSheet) {
    const reporter = new Reporter(listsSheet);
    planLists(listsSheet, reporter, state, ops);
    done(listsSheet, reporter);
  }
  const practicesSheet = readable('practices');
  if (practicesSheet) {
    const reporter = new Reporter(practicesSheet);
    planPractices(practicesSheet, reporter, state, ops, practices);
    done(practicesSheet, reporter);
  }
  const proceedingsSheet = readable('proceedings');
  if (proceedingsSheet) {
    const reporter = new Reporter(proceedingsSheet);
    planProceedings(proceedingsSheet, reporter, state, ops, practices, proceedings);
    done(proceedingsSheet, reporter);
  }
  const eventsSheet = readable('events');
  if (eventsSheet) {
    const reporter = new Reporter(eventsSheet);
    planEvents(eventsSheet, reporter, state, ops, rules, proceedings);
    done(eventsSheet, reporter);
  }
  const diarySheet = readable('diary');
  if (diarySheet) {
    const reporter = new Reporter(diarySheet);
    planDiary(diarySheet, reporter, state, ops, practices);
    done(diarySheet, reporter);
  }
  // Sheets with a problem of their own are reported too, with no rows.
  for (const sheet of sheets) if (sheet.error) reports.push(new Reporter(sheet).report());
  reports.sort((a, b) => SHEETS.findIndex((layout) => layout.id === a.id) - SHEETS.findIndex((layout) => layout.id === b.id));
  const tooMany = tooManyOps(ops.length);
  if (tooMany !== null) blocking.push(tooMany);
  const eventCodes = (eventsSheet?.rows ?? []).flatMap((row) => (row.code !== null && numberedRefusal('event', row.code) === null ? [row.code] : []));
  return { eventCodes, reports, ops, ignored: read.ignored, blocking };
}

// --- Rules ---------------------------------------------------------------------------------------------------------

const RULE_FIELDS = new Set(['code']);
const RULE_DEFAULTS = { summerSuspension: false, holidayPolicy: 'extend', saturdayIsHoliday: false, followsPostponement: false };
const NOT_VALIDATED_NEW = "Nel file è segnata come validata: arriva non validata, la validazione si fa nell'app.";
const NOT_VALIDATED_KEPT = "Nel file è segnata come validata, ma la validazione si fa solo nell'app: resta non validata.";

export function planRules(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], available: Set<string>, layoutOverride?: PlanLayout): void {
  const layout = layoutOverride ?? sheetOf('rules');
  const twice = duplicated(sheet.rows, (row) => row.code);
  for (const row of sheet.rows) {
    const refusal = commonRefusal(row, twice);
    if (refusal) {
      reporter.add(row, refusal.outcome, refusal.reasons);
      continue;
    }
    const code = row.code as string;
    const app = state.rules.get(code);
    // «Validata» is a boolean in LexCraft's file and «Sì» in the firm's: either way an import never validates.
    const marked = row.cached.validated?.value;
    const markedValidated = marked === true || (typeof marked === 'string' && ['sì', 'si', 'vero', 'true'].includes(marked.trim().toLocaleLowerCase('it')));
    if (app) {
      if (app.deletedAt !== null) {
        reporter.add(row, 'conflict', [TRASHED]);
        continue;
      }
      const { patch, changes } = diffRow(layout, row, (key) => (app as Record<string, unknown>)[key], RULE_FIELDS);
      const notes: string[] = [];
      if (markedValidated && app.validatedAt === null) notes.push(NOT_VALIDATED_KEPT);
      if (Object.keys(patch).length === 0) {
        reporter.add(row, 'unchanged', [], [], notes);
        continue;
      }
      const parsed = updateRuleSchema.safeParse({ ...patch, version: 1 });
      const direction = String(patch.direction ?? app.direction);
      const unit = String(patch.unit ?? app.unit);
      if (!parsed.success) {
        reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
        continue;
      }
      if (direction === 'backward' && unit !== 'days') {
        reporter.add(row, 'invalid', [BACKWARD_MONTHS]);
        continue;
      }
      if (app.validatedAt !== null && COMPUTING_SETTINGS.some((field) => field in patch)) notes.push("Cambia un'impostazione che decide una data: torna non validata e le sue scadenze si ricalcolano.");
      reporter.add(row, 'update', [], changes, notes);
      ops.push({ sheet: 'rules', line: row.line, kind: 'rule', mode: 'update', code, input: patch });
      continue;
    }
    const input = { ...RULE_DEFAULTS, ...forCreate(row.values, RULE_FIELDS), code };
    const parsed = createRuleSchema.safeParse(input);
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    if (parsed.data.direction === 'backward' && parsed.data.unit !== 'days') {
      reporter.add(row, 'invalid', [BACKWARD_MONTHS]);
      continue;
    }
    available.add(code);
    reporter.add(row, 'create', [], layout.columns.filter((column) => column.kind === 'input' && row.values[column.key] != null && column.key !== 'code').map((column) => ({ field: column.header, before: null, after: show(column, row.values[column.key]) })), markedValidated ? [NOT_VALIDATED_NEW] : []);
    ops.push({ sheet: 'rules', line: row.line, kind: 'rule', mode: 'create', code, input: parsed.data });
  }
}

// --- Holidays and lists ----------------------------------------------------------------------------------------------

const holidaySchema = z.object({ date: v.day, label: v.shortText.min(1, { message: "L'etichetta è obbligatoria." }), court: v.text(200) });

export function planHolidays(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], layoutOverride?: PlanLayout): void {
  const layout = layoutOverride ?? sheetOf('holidays');
  const keyOf = (row: ImportRow): string | null => (typeof row.values.date === 'string' ? `${(row.values.court as string | null) ?? ''}|${row.values.date}` : null);
  const twice = duplicated(sheet.rows, keyOf);
  for (const row of sheet.rows) {
    if (row.problems.length > 0) {
      reporter.add(row, 'invalid', row.problems);
      continue;
    }
    const key = keyOf(row);
    if (key === null || typeof row.values.label !== 'string') {
      reporter.add(row, 'invalid', [`${key === null ? 'Data' : 'Descrizione'}: manca il valore.`]);
      continue;
    }
    if (twice.has(key)) {
      reporter.add(row, 'conflict', ['Il giorno compare più volte nel foglio per lo stesso ufficio: nessuna delle righe viene importata.']);
      continue;
    }
    const court = (row.values.court as string | null) ?? '';
    const parsed = holidaySchema.safeParse({ date: row.values.date, label: row.values.label, court });
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    const app = state.holidays.get(key);
    const label = layout.columns.find((column) => column.key === 'label') as Column;
    if (!app) {
      reporter.add(row, 'create', [], namedBy(layout, { date: parsed.data.date, label: parsed.data.label, court: court === '' ? null : court }));
      ops.push({ sheet: 'holidays', line: row.line, kind: 'holiday', mode: 'create', date: parsed.data.date, court, label: parsed.data.label });
    } else if (app.label !== parsed.data.label) {
      reporter.add(row, 'update', [], [{ field: label.header, before: app.label, after: parsed.data.label }]);
      ops.push({ sheet: 'holidays', line: row.line, kind: 'holiday', mode: 'update', date: parsed.data.date, court, label: parsed.data.label });
    } else reporter.add(row, 'unchanged');
  }
}

export function planLists(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], layoutOverride?: PlanLayout): void {
  const layout = layoutOverride ?? sheetOf('lists');
  const keyOf = (row: ImportRow): string | null => (typeof row.values.list === 'string' && typeof row.values.value === 'string' ? `${row.values.list}|${row.values.value.trim()}` : null);
  const twice = duplicated(sheet.rows, keyOf);
  const position = layout.columns.find((column) => column.key === 'position') as Column;
  const areaColumn = layout.columns.find((column) => column.key === 'area') as Column;
  for (const row of sheet.rows) {
    if (row.problems.length > 0) {
      reporter.add(row, 'invalid', row.problems);
      continue;
    }
    const key = keyOf(row);
    const list = row.values.list as string | undefined;
    const typed = row.values.value as string | undefined;
    if (key === null || list === undefined || typed === undefined) {
      reporter.add(row, 'invalid', ['Elenco e valore sono obbligatori.']);
      continue;
    }
    if (twice.has(key)) {
      reporter.add(row, 'conflict', ['Il valore compare più volte nello stesso elenco: nessuna delle righe viene importata.']);
      continue;
    }
    const checked = v.name.safeParse(typed);
    if (!checked.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, checked.error).map((reason) => `Valore: ${reason}`));
      continue;
    }
    // What is looked up and written is what was checked: trimmed, so «Mario Rossi » is «Mario Rossi», not its near-duplicate.
    const value = checked.data;
    const wantedPosition = row.values.position as number | null | undefined;
    const wantedArea = row.values.area as string | null | undefined;
    if (wantedPosition !== undefined && wantedPosition !== null && (wantedPosition < 0 || wantedPosition > MAX_POSITION)) {
      reporter.add(row, 'invalid', [wantedPosition < 0 ? 'Posizione: non può essere negativa.' : `Posizione: al massimo ${MAX_POSITION}.`]);
      continue;
    }
    if (wantedArea && list !== 'proceeding_types') {
      reporter.add(row, 'invalid', ["Area: si indica solo per i tipi di procedimento."]);
      continue;
    }
    const app = state.lists.get(`${list}|${value}`);
    if (!app) {
      const changes = namedBy(layout, { list, value });
      if (wantedPosition != null) changes.push({ field: position.header, before: null, after: String(wantedPosition) });
      if (wantedArea) changes.push({ field: areaColumn.header, before: null, after: show(areaColumn, wantedArea) });
      reporter.add(row, 'create', [], changes);
      ops.push({ sheet: 'lists', line: row.line, kind: 'list', mode: 'create', list, value, position: wantedPosition ?? undefined, area: wantedArea ?? null });
      continue;
    }
    const appArea = ((app.extra as { area?: unknown } | null)?.area as string | undefined) ?? null;
    const changes: Change[] = [];
    const op: Extract<Op, { kind: 'list' }> = { sheet: 'lists', line: row.line, kind: 'list', mode: 'update', list, value };
    if (wantedPosition != null && wantedPosition !== app.position) {
      changes.push({ field: position.header, before: String(app.position), after: String(wantedPosition) });
      op.position = wantedPosition;
    }
    if ('area' in row.values && (wantedArea ?? null) !== appArea) {
      changes.push({ field: areaColumn.header, before: show(areaColumn, appArea), after: show(areaColumn, wantedArea ?? null) });
      op.area = wantedArea ?? null;
    }
    if (changes.length === 0) reporter.add(row, 'unchanged');
    else {
      reporter.add(row, 'update', [], changes);
      ops.push(op);
    }
  }
}

// --- Practices and proceedings ------------------------------------------------------------------------------------------

const IDENTITY = new Set(['code']);

export function planPractices(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], available: Set<string>, layoutOverride?: PlanLayout, hooks?: RowHooks): void {
  const layout = layoutOverride ?? sheetOf('practices');
  const twice = duplicated(sheet.rows, (row) => row.code);
  for (const row of sheet.rows) {
    const refusal = commonRefusal(row, twice);
    if (refusal) {
      reporter.add(row, refusal.outcome, refusal.reasons);
      continue;
    }
    const code = row.code as string;
    const badCode = numberedRefusal('practice', code);
    if (badCode) {
      reporter.add(row, 'invalid', [badCode]);
      continue;
    }
    const app = state.practices.get(code);
    if (app && app.deletedAt !== null) {
      reporter.add(row, 'conflict', [TRASHED]);
      continue;
    }
    const unknownMember = resolveMembers(layout, row, (field) => (app as Record<string, unknown> | undefined)?.[field] ?? null, state.members);
    if (unknownMember.length > 0) {
      reporter.add(row, 'invalid', unknownMember);
      continue;
    }
    if (app) {
      const { patch, changes } = diffRow(layout, row, (key) => (app as Record<string, unknown>)[key], IDENTITY, state.members);
      const waiting = row.people !== undefined;
      // The row is valid before the hooks see it: a hook that registers what the row names (a subject the import makes) must not do it
      // for a row that is then refused, or a later row would point at what nobody creates.
      const parsed = updatePracticeSchema.safeParse({ ...patch, version: 1 });
      if (!parsed.success) {
        reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
        continue;
      }
      const extra = hooks?.parties(row, { practice: code, proceeding: null, isNew: false });
      if (extra && extra.problems.length > 0) {
        reporter.add(row, 'invalid', extra.problems);
        continue;
      }
      if (waiting) changes.push(...pendingChanges(layout, row, (field) => (app as Record<string, unknown>)[field], state.members));
      if (Object.keys(patch).length === 0 && !waiting && !extra?.ops.length) {
        reporter.add(row, 'unchanged', [], [], extra?.notes ?? []);
        continue;
      }
      reporter.add(row, 'update', [], [...changes, ...(extra?.changes ?? [])], extra?.notes ?? []);
      if (Object.keys(patch).length > 0 || waiting) ops.push({ sheet: 'practices', line: row.line, kind: 'practice', mode: 'update', code, input: patch, ...(waiting ? { people: row.people } : {}) });
      ops.push(...(extra?.ops ?? []));
      continue;
    }
    if (state.given.practice.has(code)) {
      reporter.add(row, 'conflict', [USED_BEFORE]);
      continue;
    }
    const input: Record<string, unknown> = { ...forCreate(row.values, IDENTITY), code };
    const parsed = createPracticeSchema.safeParse(input);
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    const extra = hooks?.parties(row, { practice: code, proceeding: null, isNew: true });
    if (extra && extra.problems.length > 0) {
      reporter.add(row, 'invalid', extra.problems);
      continue;
    }
    available.add(code);
    reporter.add(row, 'create', [], [...createdChanges(layout, input, (column) => column.key !== 'code', state.members), ...pendingChanges(layout, row, () => null, state.members), ...(extra?.changes ?? [])], extra?.notes ?? []);
    ops.push({ sheet: 'practices', line: row.line, kind: 'practice', mode: 'create', code, input: parsed.data, ...(row.people ? { people: row.people } : {}) });
    ops.push(...(extra?.ops ?? []));
  }
}

/** What a member column waiting for a choice would change, as the preview says it: the written name, and what the row has now. */
function pendingChanges(layout: PlanLayout, row: ImportRow, current: (field: string) => unknown, book: MemberBook): Change[] {
  const out: Change[] = [];
  for (const column of layout.columns) {
    const field = column.field as string;
    const written = column.member && row.people ? row.people[field] : undefined;
    if (written === undefined) continue;
    out.push({ field: column.header, before: show(column, current(field), book), after: `${written} (da scegliere)` });
  }
  return out;
}

const PROCEEDING_SKIP = new Set(['code', 'practice']);

export function planProceedings(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], practices: ReadonlySet<string>, available: Map<string, string>, layoutOverride?: PlanLayout, hooks?: RowHooks): void {
  const layout = layoutOverride ?? sheetOf('proceedings');
  const twice = duplicated(sheet.rows, (row) => row.code);
  for (const row of sheet.rows) {
    const refusal = commonRefusal(row, twice);
    if (refusal) {
      reporter.add(row, refusal.outcome, refusal.reasons);
      continue;
    }
    const code = row.code as string;
    const badCode = numberedRefusal('proceeding', code);
    if (badCode) {
      reporter.add(row, 'invalid', [badCode]);
      continue;
    }
    const practice = row.values.practice as string | undefined;
    if (practice === undefined) {
      reporter.add(row, 'invalid', ['Pratica: manca il valore.']);
      continue;
    }
    const app = state.proceedings.get(code);
    if (app) {
      if (app.deletedAt !== null) {
        reporter.add(row, 'conflict', [TRASHED]);
        continue;
      }
      if (app.practice.code !== practice) {
        reporter.add(row, 'conflict', [about("Nell'app il procedimento appartiene a un'altra pratica: non si sposta.", `Nell'app il procedimento appartiene alla pratica ${app.practice.code}: non si sposta.`)]);
        continue;
      }
      const { patch, changes } = diffRow(layout, row, (key) => (app as Record<string, unknown>)[key], PROCEEDING_SKIP);
      // Valid before the hooks see it (as for a practice).
      const parsed = updateProceedingSchema.safeParse({ ...patch, version: 1 });
      if (!parsed.success) {
        reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
        continue;
      }
      const extra = hooks?.parties(row, { practice, proceeding: code, isNew: false });
      if (extra && extra.problems.length > 0) {
        reporter.add(row, 'invalid', extra.problems);
        continue;
      }
      if (Object.keys(patch).length === 0 && !extra?.ops.length) {
        reporter.add(row, 'unchanged', [], [], extra?.notes ?? []);
        continue;
      }
      reporter.add(row, 'update', [], [...changes, ...(extra?.changes ?? [])], extra?.notes ?? []);
      if (Object.keys(patch).length > 0) ops.push({ sheet: 'proceedings', line: row.line, kind: 'proceeding', mode: 'update', code, practice, input: patch });
      ops.push(...(extra?.ops ?? []));
      continue;
    }
    if (!practices.has(practice)) {
      reporter.add(row, 'invalid', [about(NO_PRACTICE, `La pratica ${practice} non esiste (né nell'app né nel file).`)]);
      continue;
    }
    if (!v.PROCEEDING_CODE.test(code) || !code.startsWith(`${practice}-`)) {
      reporter.add(row, 'invalid', [about('Il codice non è quello di un procedimento della pratica.', `Il codice non è quello di un procedimento della pratica ${practice} (esempio: ${practice}-A).`)]);
      continue;
    }
    if (state.given.proceeding.has(code)) {
      reporter.add(row, 'conflict', [USED_BEFORE]);
      continue;
    }
    const input: Record<string, unknown> = { ...forCreate(row.values, PROCEEDING_SKIP), practice };
    const parsed = createProceedingSchema.safeParse(input);
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    const extra = hooks?.parties(row, { practice, proceeding: code, isNew: true });
    if (extra && extra.problems.length > 0) {
      reporter.add(row, 'invalid', extra.problems);
      continue;
    }
    available.set(code, practice);
    reporter.add(row, 'create', [], [...createdChanges(layout, input, (column) => !PROCEEDING_SKIP.has(column.key)), ...(extra?.changes ?? [])], extra?.notes ?? []);
    ops.push({ sheet: 'proceedings', line: row.line, kind: 'proceeding', mode: 'create', code, practice, input: parsed.data });
    ops.push(...(extra?.ops ?? []));
  }
}

// --- Events --------------------------------------------------------------------------------------------------------------

/** The longest title an event has (`v.shortText`). */
const TITLE_MAX = 300;

/**
 * The firm's «Atto / evento» may be longer than the title the app holds. Nothing is lost: the title is the text cut at the limit with
 * «…», and the whole text is appended to the notes as a paragraph «Atto / evento (testo intero): …», once (a second import finds it there
 * and changes nothing, as for «Da verificare»). A sheet without a «Note» column adds to the notes the app has.
 */
function keepLongTitle(row: ImportRow, appNotes: string | null): void {
  const title = row.values.title;
  if (typeof title !== 'string' || title.length <= TITLE_MAX) return;
  let cut = title.slice(0, TITLE_MAX - 1);
  // Never in the middle of a character made of two units.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  row.values.title = `${cut.trimEnd()}…`;
  const paragraph = `Atto / evento (testo intero): ${title}`;
  const notes = 'notes' in row.values ? ((row.values.notes as string | null) ?? null) : appNotes;
  if (notes !== null && notes.includes(paragraph)) return;
  row.values.notes = notes === null || notes.trim() === '' ? paragraph : `${notes}\n\n${paragraph}`;
}

/** The paragraph of an event's notes that keeps what the firm wrote in «Da verificare» when it is a text and not yes or no. */
export const verifyParagraph = (text: string): string => `Da verificare: ${text}`;

/**
 * The firm's «Da verificare» holds, as often as «Sì», a note of what to check (`Column.freeText`): the event is to verify, and the text is
 * not lost: it is appended to the event's notes as a paragraph «Da verificare: …», once. Where the notes the row would have already hold
 * the paragraph (a file imported before, or an export that wrote it) nothing is added, so that a second import changes nothing. A sheet
 * without a «Note» column leaves the app's notes as they are and adds to them.
 */
function keepVerifyText(row: ImportRow, appNotes: string | null): void {
  const text = row.freeText?.toVerify;
  if (text === undefined || text === '') return;
  const paragraph = verifyParagraph(text);
  const notes = 'notes' in row.values ? ((row.values.notes as string | null) ?? null) : appNotes;
  if (notes !== null && notes.includes(paragraph)) return;
  row.values.notes = notes === null || notes.trim() === '' ? paragraph : `${notes}\n\n${paragraph}`;
}

export const ADJUSTED_UNDATED_ORIGIN = "Calcolo da ripristinare: l'evento di partenza non ha una data scritta a mano. Creato senza data, da verificare.";
export const ADJUSTED_COMPUTED_ORIGIN = "Calcolo da ripristinare: l'evento di partenza è calcolato a sua volta. Creato senza data, da verificare.";

/**
 * The firm's format only: a computed event (an origin and a rule) whose origin has no day written by hand, or is computed itself, is a
 * computation neither the firm's template nor the app can make (the template shows «SENZA DATA»). It is not refused, nothing of the file is
 * lost: the event is made undated, with no origin and no rule, to verify, and its notes say what the computation was, once:
 * «Calcolo da ripristinare: dall'evento E-… con la regola …». A second import finds the paragraph there and changes nothing; once the origin
 * has a day the row is computed again as any other.
 */
function restoreCalculation(row: ImportRow, appNotes: string | null, why: string): void {
  const origin = row.values.origin as string;
  const rule = row.values.rule as string;
  row.adjusted = why;
  row.values.origin = null;
  row.values.rule = null;
  row.values.date = null;
  row.values.toVerify = true;
  delete row.writtenDay;
  const paragraph = `Calcolo da ripristinare: dall'evento ${origin} con la regola ${rule}.`;
  const notes = 'notes' in row.values ? ((row.values.notes as string | null) ?? null) : appNotes;
  if (notes !== null && notes.includes(paragraph)) return;
  row.values.notes = notes === null || notes.trim() === '' ? paragraph : `${notes}\n\n${paragraph}`;
}

export const ORIGIN_NOT_IMPORTED = "L'evento di partenza è tra le righe non importate.";
export const NO_PRACTICE = "La pratica non esiste (né nell'app né nel file).";
export const NO_PROCEEDING = "Il procedimento non esiste (né nell'app né nel file).";

/** What an event is once the import is done: where it sits and how its date is given. */
type EventFinal = { proceeding: string; date: string | null; origin: string | null; rule: string | null };

const EVENT_SKIP = new Set(['code', 'proceeding', 'date', 'origin', 'rule', 'manualOverride', 'status']);

/** The states an import takes as facts the register recorded, without the action that makes them (the hearing's own). */
const RECORDED_STATES: readonly string[] = ['held', 'postponed'];
const RECORDED_NOTE = "Stato importato senza l'azione dell'udienza: nessun nuovo evento, nessuna data cambiata, nessun compito.";
/** A check is no hearing: «held» only closes it, and one that repeats does give a new event, said by its own note. */
const recordedNotes = (status: string | undefined, type: unknown): string[] => (status !== undefined && RECORDED_STATES.includes(status) && !(type === 'check' && status === 'held') ? [RECORDED_NOTE] : []);

type EventCandidate = {
  row: ImportRow;
  code: string;
  mode: 'create' | 'update';
  final: EventFinal;
  changes: Change[];
  input: Record<string, unknown>;
  manualOverride?: string | null;
  /** The state to write after the event is made or changed, by a write of its own (every state but to do and draft). */
  status?: string;
  notes: string[];
  fallback: EventFinal | null;
  /** The firm's format: the members waiting for a choice, and the day written beside an origin and a rule (`ImportRow`). */
  people?: PeopleNames;
  writtenDay?: string | null;
};

export function planEvents(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], rules: ReadonlySet<string>, proceedings: ReadonlyMap<string, string>, layoutOverride?: PlanLayout): void {
  const layout = layoutOverride ?? sheetOf('events');
  const twice = duplicated(sheet.rows, (row) => row.code);
  const appFinal = (code: string): EventFinal | null => {
    const app = state.events.get(code);
    if (!app || app.deletedAt !== null) return null;
    return { proceeding: app.proceeding.code, date: app.date, origin: app.originEvent?.code ?? null, rule: app.ruleCode };
  };

  // The firm's format: how an origin stands in this import (the file's row, or the app's event): with a day written by hand, without one, or
  // computed itself. An origin that is nowhere stays what it is, a refusal.
  const fileRows = new Map<string, ImportRow>();
  for (const row of sheet.rows) if (row.code !== null && !twice.has(row.code)) fileRows.set(row.code, row);
  // As the file wrote them, before any row is changed: a chain of computed events reads the same whatever the order of its rows.
  const wroteComputed = new Set([...fileRows].filter(([, row]) => typeof row.values.origin === 'string').map(([code]) => code));
  const originStands = (code: string): 'dated' | 'undated' | 'computed' | 'missing' => {
    const written = fileRows.get(code);
    if (written !== undefined) {
      if (wroteComputed.has(code)) return 'computed';
      const day = 'date' in written.values ? written.values.date : (appFinal(code)?.date ?? null);
      return day === null || day === undefined ? 'undated' : 'dated';
    }
    const held = appFinal(code);
    if (held === null) return 'missing';
    return held.origin !== null ? 'computed' : held.date === null ? 'undated' : 'dated';
  };

  const candidates: EventCandidate[] = [];
  // Keyed by the row itself, never by its line: whatever a file says of its lines, a verdict belongs to the row it was made for.
  const settled = new Map<ImportRow, { outcome: Outcome; reasons: Refusal[] }>();
  const refuse = (row: ImportRow, outcome: Outcome, reasons: Refusal[]) => settled.set(row, { outcome, reasons });

  for (const row of sheet.rows) {
    const refusal = commonRefusal(row, twice);
    if (refusal) {
      refuse(row, refusal.outcome, refusal.reasons);
      continue;
    }
    const code = row.code as string;
    const badCode = numberedRefusal('event', code);
    if (badCode) {
      refuse(row, 'invalid', [badCode]);
      continue;
    }
    const app = state.events.get(code);
    const fileProceeding = row.values.proceeding as string | undefined;
    if (fileProceeding === undefined) {
      refuse(row, 'invalid', ['Procedimento: manca il valore.']);
      continue;
    }
    if (app && app.deletedAt !== null) {
      refuse(row, 'conflict', [TRASHED]);
      continue;
    }
    if (app && app.proceeding.code !== fileProceeding) {
      refuse(row, 'conflict', [about("Nell'app l'evento appartiene a un altro procedimento: non si sposta.", `Nell'app l'evento appartiene al procedimento ${app.proceeding.code}: non si sposta.`)]);
      continue;
    }
    if (!app && state.given.event.has(code)) {
      refuse(row, 'conflict', [USED_BEFORE]);
      continue;
    }
    const current = appFinal(code);
    const unknownMember = resolveMembers(layout, row, (field) => (app as Record<string, unknown> | undefined)?.[field] ?? null, state.members);
    if (unknownMember.length > 0) {
      refuse(row, 'invalid', unknownMember);
      continue;
    }
    if (layoutOverride !== undefined) keepLongTitle(row, app?.notes ?? null);
    keepVerifyText(row, app?.notes ?? null);
    if (layoutOverride !== undefined && typeof row.values.origin === 'string' && typeof row.values.rule === 'string') {
      const stands = originStands(row.values.origin);
      if (stands === 'undated') restoreCalculation(row, app?.notes ?? null, ADJUSTED_UNDATED_ORIGIN);
      else if (stands === 'computed') restoreCalculation(row, app?.notes ?? null, ADJUSTED_COMPUTED_ORIGIN);
    }
    const final: EventFinal = {
      proceeding: fileProceeding,
      date: 'date' in row.values ? ((row.values.date as string | null) ?? null) : (current?.date ?? null),
      origin: 'origin' in row.values ? ((row.values.origin as string | null) ?? null) : (current?.origin ?? null),
      rule: 'rule' in row.values ? ((row.values.rule as string | null) ?? null) : (current?.rule ?? null),
    };
    // Not both: an event with neither a date nor a computation is an undated one (T199), which the app raises as «Senza data».
    if (final.date !== null && final.origin !== null) {
      refuse(row, 'invalid', ['Un evento ha una data scritta a mano oppure si calcola da un altro evento con una regola: non entrambe.']);
      continue;
    }
    if ((final.origin === null) !== (final.rule === null)) {
      refuse(row, 'invalid', ["Un evento calcolato indica la regola e l'evento di partenza."]);
      continue;
    }
    // Without a «Data scritta a mano» column the file says nothing of it: on an event that is hand-dated it is nothing at all.
    const manual = 'manualOverride' in row.values ? ((row.values.manualOverride as string | null) ?? null) : final.origin === null ? null : (app?.manualOverride ?? null);
    if (final.origin === null && manual !== null) {
      refuse(row, 'invalid', ['Data scritta a mano: si indica solo su un evento calcolato.']);
      continue;
    }
    if (final.origin !== null && typeof row.values.time === 'string') {
      refuse(row, 'invalid', ["Ora: si indica solo con una data scritta a mano."]);
      continue;
    }
    // An undated event has no time of day either (the app's own rule): refused here, not at the write, which would undo the import.
    if (final.origin === null && final.date === null && ('time' in row.values ? row.values.time : (app?.time ?? null)) != null) {
      refuse(row, 'invalid', ["Ora: si indica solo con una data scritta a mano."]);
      continue;
    }

    if (app) {
      const { patch, changes } = diffRow(layout, row, (key) => (app as Record<string, unknown>)[key], EVENT_SKIP, state.members);
      const link = (key: 'date' | 'origin' | 'rule', now: string | null, was: string | null, header: string) => {
        if (now !== was) {
          patch[key] = now;
          const column = layout.columns.find((candidate) => candidate.key === key) as Column;
          changes.push({ field: header, before: show(column, was), after: show(column, now) });
        }
      };
      link('date', final.date, current?.date ?? null, 'Data');
      link('origin', final.origin, current?.origin ?? null, 'Evento di partenza');
      link('rule', final.rule, current?.rule ?? null, 'Regola');
      // The firm's format: a day written beside an origin and a rule is the computed date, or a day written by hand over it. Which one
      // is known when the date is computed: here it is judged against the app's computation as it stands.
      let writtenChange = false;
      if (row.writtenDay !== undefined && final.origin !== null && !('manualOverride' in row.values)) {
        const wanted = row.writtenDay !== null && row.writtenDay !== (app.computedDate ?? null) ? row.writtenDay : null;
        if (wanted !== (app.manualOverride ?? null)) {
          writtenChange = true;
          changes.push({ field: 'Data scritta a mano', before: app.manualOverride ? italianDay(app.manualOverride) : null, after: wanted ? italianDay(wanted) : null });
        }
      }
      if (row.people !== undefined) changes.push(...pendingChanges(layout, row, (field) => (app as Record<string, unknown>)[field], state.members));
      if ('manualOverride' in row.values && manual !== (app.manualOverride ?? null)) {
        patch.manualOverride = manual;
        const column = layout.columns.find((candidate) => candidate.key === 'manualOverride') as Column;
        changes.push({ field: column.header, before: show(column, app.manualOverride), after: show(column, manual) });
      }
      const fileStatus = typeof row.values.status === 'string' ? row.values.status : undefined;
      const statusChange = fileStatus !== undefined && fileStatus !== app.status ? fileStatus : undefined;
      if (statusChange !== undefined) {
        const column = layout.columns.find((candidate) => candidate.key === 'status') as Column;
        changes.push({ field: column.header, before: show(column, app.status), after: show(column, statusChange) });
      }
      if (Object.keys(patch).length === 0 && statusChange === undefined && !writtenChange && row.people === undefined) {
        settled.set(row, { outcome: 'unchanged', reasons: [] });
        continue;
      }
      // In the order of the columns, whichever way each was found.
      const order = (change: Change) => layout.columns.findIndex((column) => column.header === change.field);
      changes.sort((a, b) => order(a) - order(b));
      const parsed = updateEventSchema.safeParse({ ...patch, version: 1 });
      if (!parsed.success) {
        refuse(row, 'invalid', reasonsOf(layout, parsed.error));
        continue;
      }
      candidates.push({ row, code, mode: 'update', final, changes, input: patch, status: statusChange, notes: [...recordedNotes(statusChange, row.values.type ?? app.type), ...(row.adjusted ? [row.adjusted] : [])], fallback: current, people: row.people, writtenDay: row.writtenDay });
    } else {
      const base = forCreate(row.values, EVENT_SKIP);
      const input: Record<string, unknown> = { ...base, proceeding: fileProceeding };
      // To do and draft are the states an event is born in; any other is written after it is made, as a write of its own.
      const fileStatus = typeof row.values.status === 'string' ? row.values.status : undefined;
      const laterStatus = fileStatus !== undefined && fileStatus !== 'to_do' && fileStatus !== 'draft' ? fileStatus : undefined;
      if (fileStatus === 'draft') input.status = 'draft';
      if (final.origin !== null) Object.assign(input, { origin: final.origin, rule: final.rule });
      else if (final.date !== null) input.date = final.date;
      const parsed = createEventSchema.safeParse(input);
      if (!parsed.success) {
        refuse(row, 'invalid', reasonsOf(layout, parsed.error));
        continue;
      }
      const changes: Change[] = layout.columns
        .filter((column) => column.kind === 'input' && column.key !== 'code' && (input[keyOf(column)] != null || (column.key === 'manualOverride' && manual !== null)))
        .map((column) => ({ field: column.header, before: null, after: show(column, column.key === 'manualOverride' ? manual : input[keyOf(column)], state.members) }));
      if (laterStatus !== undefined) {
        const column = layout.columns.find((candidate) => candidate.key === 'status') as Column;
        changes.push({ field: column.header, before: null, after: show(column, laterStatus) });
      }
      if (row.people !== undefined) changes.push(...pendingChanges(layout, row, () => null, state.members));
      if (row.writtenDay) changes.push({ field: 'Data nel file', before: null, after: italianDay(row.writtenDay) });
      candidates.push({ row, code, mode: 'create', final, changes, input: parsed.data as Record<string, unknown>, manualOverride: manual ?? undefined, status: laterStatus, notes: [...recordedNotes(laterStatus, row.values.type), ...(row.adjusted ? [row.adjusted] : [])], fallback: null, people: row.people, writtenDay: row.writtenDay });
    }
  }

  // The pane's checks (spec §5.10), against what the register will hold: its own events, those of the file that stand.
  const states = new Map<string, EventFinal>();
  for (const code of state.events.keys()) {
    const live = appFinal(code);
    if (live) states.set(code, live);
  }
  for (const candidate of candidates) states.set(candidate.code, candidate.final);
  const practiceOf = (proceeding: string): string | undefined => proceedings.get(proceeding);
  const standing = new Set(candidates.map((candidate) => candidate.code));
  const failed = new Map<string, Refusal[]>();
  // The codes of the file's rows that are refused before the checks: an origin among them is not missing, it is not imported.
  const refusedCodes = new Set<string>();
  for (const [row, verdict] of settled) if (row.code !== null && (verdict.outcome === 'invalid' || verdict.outcome === 'conflict')) refusedCodes.add(row.code);
  for (let changed = true; changed; ) {
    changed = false;
    for (const candidate of candidates) {
      if (!standing.has(candidate.code)) continue;
      const { final } = candidate;
      const reasons: Refusal[] = [];
      const practice = practiceOf(final.proceeding);
      if (practice === undefined) reasons.push(about(NO_PROCEEDING, `Il procedimento ${final.proceeding} non esiste (né nell'app né nel file).`));
      if (final.rule !== null && !rules.has(final.rule)) reasons.push(about('La regola non esiste.', `La regola ${final.rule} non esiste.`));
      if (final.origin !== null) {
        const origin = states.get(final.origin);
        if (!origin) reasons.push(refusedCodes.has(final.origin) || failed.has(final.origin) ? ORIGIN_NOT_IMPORTED : about("L'evento di partenza non esiste.", `L'evento di partenza ${final.origin} non esiste.`));
        else if (origin.origin !== null) reasons.push(about("L'evento di partenza non ha una data scritta a mano: un termine non si calcola da uno calcolato.", `L'evento di partenza ${final.origin} non ha una data scritta a mano: un termine non si calcola da uno calcolato.`));
        else if (origin.date === null) reasons.push(about("L'evento di partenza non ha una data scritta a mano: è senza data.", `L'evento di partenza ${final.origin} non ha una data scritta a mano: è senza data.`));
        else if (practice !== undefined && practiceOf(origin.proceeding) !== undefined && practiceOf(origin.proceeding) !== practice) reasons.push(about("L'evento di partenza è di un'altra pratica.", `L'evento di partenza ${final.origin} è di un'altra pratica.`));
      }
      // An event that others compute from cannot be computed itself (`updateEventIn`): the app's own events that start from this one
      // and are not in the file stand as they are, and the row that would make it computed is refused, not the whole import.
      if (final.origin !== null) {
        for (const [code, other] of states) {
          if (other.origin === candidate.code && !standing.has(code)) {
            reasons.push('Altri eventi si calcolano da questo: non può essere calcolato a sua volta.');
            break;
          }
        }
      }
      // A date taken away from an event that others compute from: the app's own events that start from it and are not in the file
      // would be left without their origin's date (`updateEventIn` refuses), so the row that undates it is refused, not the import.
      if (final.origin === null && final.date === null) {
        for (const [code, other] of states) {
          if (other.origin === candidate.code && !standing.has(code)) {
            reasons.push('Altri eventi si calcolano da questo: non può restare senza data.');
            break;
          }
        }
      }
      if (reasons.length === 0) continue;
      standing.delete(candidate.code);
      failed.set(candidate.code, reasons);
      if (candidate.fallback) states.set(candidate.code, candidate.fallback);
      else states.delete(candidate.code);
      changed = true;
    }
  }

  // The order of the rows' own report is the file's; the order of the writes is the dates': by hand first, then computed.
  const verdicts = new Map<ImportRow, { outcome: Outcome; reasons: Refusal[]; changes: Change[]; notes: string[] }>();
  for (const [row, entry] of settled) verdicts.set(row, { outcome: entry.outcome, reasons: entry.reasons, changes: [], notes: [] });
  for (const candidate of candidates) {
    if (!standing.has(candidate.code)) verdicts.set(candidate.row, { outcome: 'invalid', reasons: failed.get(candidate.code) ?? [], changes: [], notes: [] });
    else verdicts.set(candidate.row, { outcome: candidate.mode, reasons: [], changes: candidate.changes, notes: candidate.notes });
  }
  for (const row of sheet.rows) {
    const verdict = verdicts.get(row);
    if (verdict) reporter.add(row, verdict.outcome, verdict.reasons, verdict.changes, verdict.notes);
  }
  const written = candidates.filter((candidate) => standing.has(candidate.code));
  for (const hand of [true, false]) {
    for (const candidate of written.filter((entry) => (entry.final.origin === null) === hand)) {
      ops.push({
        sheet: 'events', line: candidate.row.line, kind: 'event', mode: candidate.mode, code: candidate.code, proceeding: candidate.final.proceeding, input: candidate.input, manualOverride: candidate.manualOverride, status: candidate.status,
        ...(candidate.people ? { people: candidate.people } : {}),
        ...(candidate.writtenDay !== undefined ? { writtenDay: candidate.writtenDay } : {}),
      });
    }
  }
}

// --- Diary ------------------------------------------------------------------------------------------------------------------

/**
 * The diary has no code (spec §2.5), so an import only ever adds: an entry is the same as one the practice already has when
 * its practice, its day and its text are the same (the author does not count), and then it is left alone; one that is in
 * the trash is a conflict, never brought back. Nothing of the
 * diary is updated or deleted by an import. Its author is the member the file names (a name that is no member refuses the
 * row), or nobody: an entry the file gives no author is not put under the member who runs the import.
 */
export function planDiary(sheet: SheetRows, reporter: Reporter, state: State, ops: Op[], practices: ReadonlySet<string>, layoutOverride?: PlanLayout): void {
  const layout = layoutOverride ?? sheetOf('diary');
  const seen = new Set(state.diary);
  for (const row of sheet.rows) {
    if (row.problems.length > 0) {
      reporter.add(row, 'invalid', row.problems);
      continue;
    }
    const practice = row.values.practice as string | undefined;
    const date = row.values.date as string | undefined;
    const text = row.values.text as string | undefined;
    if (practice === undefined || date === undefined || text === undefined) {
      reporter.add(row, 'invalid', [`${practice === undefined ? 'Pratica' : date === undefined ? 'Data' : 'Testo'}: manca il valore.`]);
      continue;
    }
    if (!practices.has(practice)) {
      reporter.add(row, 'invalid', [about(NO_PRACTICE, `La pratica ${practice} non esiste (né nell'app né nel file).`)]);
      continue;
    }
    const key = `${practice}|${date}|${text}`;
    if (seen.has(key)) {
      reporter.add(row, 'unchanged');
      continue;
    }
    // An entry the practice had and put in the trash is not brought back by an old export: a conflict, as for the other sheets.
    if (state.diaryTrashed.has(key)) {
      reporter.add(row, 'conflict', ['La voce è nel cestino dell\'app: ripristinarla prima.']);
      continue;
    }
    // After the duplicates: an entry the practice already has is unchanged whoever wrote it, even a member who has left, so that
    // the export of a register imports into it as nothing to do.
    const unknownMember = resolveMembers(layout, row, () => null, state.members);
    if (unknownMember.length > 0) {
      reporter.add(row, 'invalid', unknownMember);
      continue;
    }
    const input: Record<string, unknown> = { practice, date, text };
    if (typeof row.values.kind === 'string') input.kind = row.values.kind;
    const parsed = createDiarySchema.safeParse(input);
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    const author = typeof row.values.authorMemberId === 'string' ? row.values.authorMemberId : null;
    seen.add(key);
    const changes = namedBy(layout, { practice, date, text });
    if (author !== null) changes.push({ field: 'Autore', before: null, after: state.members.nameOf(author) });
    if (row.people?.authorMemberId) changes.push({ field: 'Autore', before: null, after: `${row.people.authorMemberId} (da scegliere)` });
    reporter.add(row, 'create', [], changes);
    ops.push({ sheet: 'diary', line: row.line, kind: 'diary', practice, input: { ...parsed.data, authorMemberId: author }, ...(row.people ? { people: row.people } : {}) });
  }
}
