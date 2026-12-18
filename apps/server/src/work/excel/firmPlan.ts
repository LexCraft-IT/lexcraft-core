import { cleanName, searchNameOf } from '../names';
import type { WorkTx } from '../service/common';
import type { z } from 'zod';
import { updateFeeDocumentSchema } from '../service/feeDocuments';
import { putInsolvencySchema } from '../service/insolvency';
import { createQuoteSchema, updateQuoteSchema } from '../service/quotes';
import { FIRM_LABELS, firmSheetOf, type FirmSheetLayout } from './firmLayout';
import { loadPartyBook, partiesOf, type PartyBook, type PartySpec } from './firmParties';
import { fold, sheetOf, type Column } from './layout';
import {
  NO_PRACTICE,
  NO_PROCEEDING,
  Reporter,
  about,
  TRASHED,
  commonRefusal,
  duplicated,
  forCreate,
  italianDay,
  loadState,
  numberedRefusal,
  planDiary,
  planEvents,
  planHolidays,
  planLists,
  planPractices,
  planProceedings,
  planRules,
  reasonsOf,
  resolveMembers,
  show,
  tooManyOps,
  type Change,
  type Choices,
  type MemberBook,
  type PeopleNames,
  type Op,
  type PeopleLedger,
  type Plan,
  type RowHooks,
  type SheetReport,
  type State,
} from './plan';
import type { ImportRow, ReadId, ReadSheets, SheetRows } from './rows';

/**
 * The plan of an import of the firm's workbook (spec 2026-12-17-work-firm-workbook-format-design §2, §3, §4, §5, §7). The sheets that
 * both formats have (rules, holidays, lists, practices, proceedings, events, the diary) go through the plan of `plan.ts` with the
 * firm's layout, which has them in the firm's headers and words; what only the firm's format has is planned here:
 *
 * - **the parties** of a practice, a proceeding and an insolvency, as subjects of the address book (`firmParties.ts`);
 * - **the firm's people**: a name that is no member is not a refusal of its row: the row waits for the lawyer's choice, which the
 *   apply carries (`Choices.people`); a composite name («Rossi & Bianchi») or one that is also a party's («Mario», when «Mario Rossi»
 *   is a client) is listed with its reason and is never created by a click;
 * - **«Preventivi e parcelle»**: a row of type «Preventivo» is a quote of the practice, one of type «Parcella» a fee note, with its
 *   collection (Incassato and Data incasso) and its state; the firm's code is the document's number when it is free;
 * - **«Fallimenti e passivo»**: the insolvency's own data, its debtor (the counterparty of the proceeding) and its curator (the
 *   trustee, with his PEC);
 * - **«Incassate»** of a proceeding says yes or no where the app holds an amount: «Sì» is the amount awarded; «No» or empty is none,
 *   except that a partial amount the app holds is not wiped by it (the file cannot say a part).
 *
 * Nothing here writes. Nothing deletes: a party the file no longer names is said, and kept.
 */

const PRACTICE_PARTIES: readonly PartySpec[] = [
  { key: 'client', role: 'client' },
  { key: 'counterparty', role: 'counterparty' },
  { key: 'counterpartyLawyer', role: 'counterparty_lawyer', pecKey: 'counterpartyLawyerPec' },
];
const PROCEEDING_PARTIES: readonly PartySpec[] = [{ key: 'judge', role: 'judge' }];
const INSOLVENCY_PARTIES: readonly PartySpec[] = [
  { key: 'debtor', role: 'counterparty' },
  { key: 'trustee', role: 'trustee', pecKey: 'trusteePec' },
];

const QUOTE_CODE = /^PP-\d{3,6}$/;

/** A text of the cell as a stored value of one of the firm's lists of states, or null when it is none of them. */
function valueOfState(labels: Readonly<Record<string, string>>, text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const wanted = fold(text);
  for (const [value, label] of Object.entries(labels)) if (fold(label) === wanted || fold(value) === wanted) return value;
  return null;
}

// --- What the register holds, for the sheets only the firm's format has ------------------------------------------------------

async function loadAccounting(tx: WorkTx, registerId: string) {
  const [quotes, documents, collections, insolvencies, entries] = await Promise.all([
    tx.workQuote.findMany({ where: { registerId }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true } } } }),
    tx.workFeeDocument.findMany({ where: { registerId }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true } } } }),
    tx.workCollection.findMany({ where: { registerId, deletedAt: null, feeDocumentId: { not: null } }, select: { id: true, feeDocumentId: true, date: true, amountCents: true } }),
    tx.workInsolvency.findMany({ where: { registerId }, include: { proceeding: { select: { code: true } } } }),
    // The documents that hold entries of their own: the app's, which the import does not state or amount (`ownsAmounts`).
    tx.workEntry.findMany({ where: { registerId, feeDocumentId: { not: null } }, select: { feeDocumentId: true } }),
  ]);
  const withEntries = new Set(entries.map((row) => row.feeDocumentId as string));
  const proformas = new Set(documents.flatMap((row) => (row.proformaId === null ? [] : [row.proformaId])));
  const collectionsOf = new Map<string, { id: string; date: string; amountCents: number }[]>();
  for (const row of collections) collectionsOf.set(row.feeDocumentId as string, [...(collectionsOf.get(row.feeDocumentId as string) ?? []), { id: row.id, date: row.date, amountCents: row.amountCents }]);
  return {
    quotes: new Map(quotes.map((row) => [row.number, row])),
    documents: new Map(documents.map((row) => [row.number, row])),
    collections: collectionsOf,
    withEntries,
    proformas,
    insolvencies: new Map(insolvencies.map((row) => [row.proceeding.code, row])),
  };
}
type Accounting = Awaited<ReturnType<typeof loadAccounting>>;

// --- «Incassate» -----------------------------------------------------------------------------------------------------------------

/**
 * «Incassate» says «Sì» or «No» where the model holds the amount collected: «Sì» is the amount awarded; «No» or empty is none, but
 * the app's own partial amount (less than the amount awarded) stays, since the cell cannot say a part and the export says «No» for it.
 */
function costsCollected(sheet: SheetRows, state: State): void {
  for (const row of sheet.rows) {
    const said = row.values.costsCollected;
    delete row.values.costsCollected;
    row.present.delete('costsCollected');
    const app = row.code === null ? undefined : state.proceedings.get(row.code);
    const awarded = 'costsAwardedCents' in row.values ? (row.values.costsAwardedCents as number | null) : (app?.costsAwardedCents ?? null);
    if (said === 'yes') {
      if (awarded === null || awarded <= 0) row.problems.push('Incassate: «Sì» senza le spese liquidate.');
      else row.values.costsCollectedCents = awarded;
    } else if (app && app.costsCollectedCents !== null && awarded !== null && awarded > 0 && app.costsCollectedCents >= awarded) {
      // The file says none where the app holds the whole amount.
      row.values.costsCollectedCents = null;
    }
  }
}

// --- Preventivi e parcelle -----------------------------------------------------------------------------------------------------

function planAccounting(
  sheet: SheetRows,
  reporter: Reporter,
  state: State,
  accounting: Accounting,
  ops: Op[],
  practices: ReadonlySet<string>,
  proceedings: ReadonlyMap<string, string>,
): void {
  const layout = firmSheetOf('accounting');
  const twice = duplicated(sheet.rows, (row) => row.code);
  for (const row of sheet.rows) {
    const refusal = commonRefusal(row, twice);
    if (refusal) {
      reporter.add(row, refusal.outcome, refusal.reasons);
      continue;
    }
    const code = row.code as string;
    const practice = row.values.practice as string | undefined;
    const kind = row.values.kind as string | undefined;
    if (practice === undefined || kind === undefined) {
      reporter.add(row, 'invalid', [`${practice === undefined ? 'Pratica' : 'Tipo'}: manca il valore.`]);
      continue;
    }
    if (!practices.has(practice)) {
      reporter.add(row, 'invalid', [about(NO_PRACTICE, `La pratica ${practice} non esiste (né nell'app né nel file).`)]);
      continue;
    }
    const proceeding = typeof row.values.proceeding === 'string' ? row.values.proceeding : null;
    if (proceeding !== null && proceedings.get(proceeding) !== practice) {
      reporter.add(row, 'invalid', [about('Il procedimento non è della pratica indicata.', `Il procedimento ${proceeding} non è della pratica ${practice}.`)]);
      continue;
    }
    const app = kind === 'quote' ? accounting.quotes.get(code) : accounting.documents.get(code);
    const unknownMember = resolveMembers(layout, row, (field) => (app as Record<string, unknown> | undefined)?.[field] ?? null, state.members);
    if (unknownMember.length > 0) {
      reporter.add(row, 'invalid', unknownMember);
      continue;
    }
    if (kind === 'quote') planQuote(row, reporter, layout, state, accounting, ops, code, practice, proceeding);
    else planFeeNote(row, reporter, layout, state, accounting, ops, code, practice, proceeding);
  }
}

const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);

/** A row's changes in the layout's words: each field with its before and after, as the preview shows them. */
function changesOf(layout: FirmSheetLayout, items: Record<string, { before: unknown; after: unknown }>, book: MemberBook, text: (key: string, value: unknown) => string | null): Change[] {
  return Object.entries(items).map(([key, { before, after }]) => {
    // A fee note's `reason` is the sheet's «Descrizione».
    const own = key === 'reason' ? 'description' : key;
    const col = layout.columns.find((candidate) => candidate.key === own || candidate.field === own) as Column;
    const shown = (value: unknown) => text(key, value) ?? show(col, value, book);
    return { field: col.header, before: shown(before), after: shown(after) };
  });
}

function planQuote(row: ImportRow, reporter: Reporter, layout: FirmSheetLayout, state: State, accounting: Accounting, ops: Op[], code: string, practice: string, proceeding: string | null): void {
  if (!QUOTE_CODE.test(code)) {
    reporter.add(row, 'invalid', ['Il codice di un preventivo si scrive PP-001.']);
    return;
  }
  const statusText = row.values.status;
  const status = typeof statusText === 'string' && statusText.trim() !== '' ? valueOfState(FIRM_LABELS.quote, statusText) : undefined;
  if (typeof statusText === 'string' && statusText.trim() !== '' && status === null) {
    reporter.add(row, 'invalid', ['Stato: valore non previsto per un preventivo.']);
    return;
  }
  const app = accounting.quotes.get(code);
  const wanted: Record<string, unknown> = {};
  for (const key of ['description', 'amountCents', 'date', 'dueOn', 'notes', 'responsibleMemberId'] as const) if (key in row.values) wanted[key] = row.values[key];
  if (row.values.proceeding !== undefined || 'proceeding' in row.values) wanted.proceeding = proceeding;
  if (typeof status === 'string') wanted.status = status;
  const label = (key: string, value: unknown) => (key === 'status' && typeof value === 'string' ? (FIRM_LABELS.quote as Record<string, string>)[value] : null);
  if (app) {
    if (app.deletedAt !== null) return void reporter.add(row, 'conflict', [TRASHED]);
    if (app.practice.code !== practice) return void reporter.add(row, 'conflict', [about("Nell'app il preventivo è di un'altra pratica: non si sposta.", `Nell'app il preventivo è della pratica ${app.practice.code}: non si sposta.`)]);
    const current: Record<string, unknown> = { ...app, proceeding: app.proceeding?.code ?? null };
    const patch: Record<string, unknown> = {};
    const shown: Record<string, { before: unknown; after: unknown }> = {};
    for (const [key, value] of Object.entries(wanted)) {
      if (same(value, current[key])) continue;
      patch[key] = value;
      shown[key] = { before: current[key], after: value };
    }
    const waiting = row.people !== undefined;
    if (Object.keys(patch).length === 0 && !waiting) return void reporter.add(row, 'unchanged');
    const parsed = updateQuoteSchema.safeParse({ ...patch, version: 1 });
    if (!parsed.success) return void reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
    const changes = changesOf(layout, shown, state.members, label);
    if (waiting) changes.push({ field: 'Responsabile', before: null, after: `${Object.values(row.people as Record<string, string>)[0]} (da scegliere)` });
    reporter.add(row, 'update', [], changes);
    ops.push({ sheet: 'accounting', line: row.line, kind: 'quote', mode: 'update', code, practice, input: patch, ...(waiting ? { people: row.people } : {}) });
    return;
  }
  if (accounting.documents.has(code)) return void reporter.add(row, 'conflict', ["Nell'app questo codice è di una parcella: non si cambia il tipo."]);
  const input = { ...forCreate(wanted, new Set()), practice, number: code };
  const parsed = createQuoteSchema.safeParse(input);
  if (!parsed.success) return void reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
  const { practice: _practice, number: _number, ...rest } = parsed.data;
  const created: Record<string, { before: unknown; after: unknown }> = {};
  for (const [key, value] of Object.entries(rest)) created[key] = { before: null, after: value };
  const changes = changesOf(layout, created, state.members, label);
  if (row.people) changes.push({ field: 'Responsabile', before: null, after: `${Object.values(row.people)[0]} (da scegliere)` });
  reporter.add(row, 'create', [], changes);
  ops.push({ sheet: 'accounting', line: row.line, kind: 'quote', mode: 'create', code, practice, input: rest, ...(row.people ? { people: row.people } : {}) });
}

const FEE_STATE: Record<string, 'draft' | 'issued' | 'cancelled'> = { draft: 'draft', issued: 'issued', part_collected: 'issued', collected: 'issued', cancelled: 'cancelled' };

/** The fields of a fee note the file writes, held to the schema of the app's own fee document: its widths and its trimming. */
const feeFieldsSchema = updateFeeDocumentSchema.omit({ version: true }).pick({ reason: true, amountCents: true, invoiceNumber: true, notes: true, proceeding: true, dueOn: true, responsibleMemberId: true });

/** A fee note's reasons, with the header of the sheet's column (the fee note's `reason` is «Descrizione»). */
function feeReasons(layout: FirmSheetLayout, error: z.ZodError): string[] {
  const out = error.issues.map((issue) => {
    const key = issue.path[0] === 'reason' ? 'description' : issue.path[0];
    const column = typeof key === 'string' ? layout.columns.find((candidate) => candidate.key === key || candidate.field === key) : undefined;
    return column ? `${column.header}: ${issue.message}` : issue.message;
  });
  return [...new Set(out)];
}

const NOT_THE_FILES = "Questo documento è stato fatto nell'app con voci, righe o acconti: si cambia nell'app.";
const CANCELLED_COPY = "Il documento è annullato: non si cambia da qui, si riapre nell'app.";
const NUMBER_KEPT = "Una parcella emessa ha il suo numero: si cambia nell'app.";

/**
 * Whether a fee note is the file's own kind of record: an amount the lawyer wrote, with no lines, no entries, no advance, no
 * proforma it follows or is followed by and nothing deducted. Only such a document is stated or amounted by the import; any other
 * was made in the app, where its lines and its advances say what it is worth (`feeNotes.ts` holds the same line at the write).
 */
function ownsAmounts(app: Accounting['documents'] extends Map<string, infer R> ? R : never, accounting: Accounting): boolean {
  return app.linesJson === null && app.deductionsJson === null && app.advance === false && app.proformaId === null && !accounting.withEntries.has(app.id) && !accounting.proformas.has(app.id);
}

const FIXED_STATES: ReadonlySet<string> = new Set(['issued', 'cancelled']);
const NO_AMOUNT = 'Importo totale (€): una parcella emessa o annullata ha un importo.';
const NO_DAY = 'Data: una parcella emessa o annullata ha la sua data.';

function planFeeNote(row: ImportRow, reporter: Reporter, layout: FirmSheetLayout, state: State, accounting: Accounting, ops: Op[], code: string, practice: string, proceeding: string | null): void {
  const statusText = row.values.status;
  const statusKey = typeof statusText === 'string' && statusText.trim() !== '' ? valueOfState(FIRM_LABELS.fee, statusText) : undefined;
  if (typeof statusText === 'string' && statusText.trim() !== '' && statusKey === null) {
    reporter.add(row, 'invalid', ['Stato: valore non previsto per una parcella.']);
    return;
  }
  const app = accounting.documents.get(code);
  const fileState = statusKey ? FEE_STATE[statusKey] : undefined;
  const collectedCents = typeof row.values.collectedCents === 'number' ? row.values.collectedCents : null;
  const collectedOn = typeof row.values.collectedOn === 'string' ? row.values.collectedOn : null;
  const finalState = fileState ?? ((app?.status as 'draft' | 'issued' | 'cancelled' | undefined) ?? 'draft');
  const notes: string[] = [];
  let collection: { cents: number; day: string } | null = null;
  if (collectedCents !== null && collectedCents > 0) {
    if (finalState !== 'issued') return void reporter.add(row, 'invalid', ['Incassato: si registra solo su una parcella emessa.']);
    if (collectedOn === null) return void reporter.add(row, 'invalid', ['Data incasso: manca il valore.']);
    collection = { cents: collectedCents, day: collectedOn };
  } else if (statusKey === 'collected' || statusKey === 'part_collected') {
    notes.push('La parcella è segnata come pagata, ma il file non dà un importo incassato: nessun incasso viene registrato.');
  }
  const date = typeof row.values.date === 'string' ? row.values.date : null;
  const asked: Record<string, unknown> = {};
  if ('description' in row.values) asked.reason = row.values.description;
  for (const key of ['amountCents', 'dueOn', 'notes', 'responsibleMemberId'] as const) if (key in row.values) asked[key] = row.values[key];
  if ('proceeding' in row.values) asked.proceeding = proceeding;
  if ('invoiceNumber' in row.values) asked.invoiceNumber = typeof row.values.invoiceNumber === 'string' && row.values.invoiceNumber.trim() !== '' ? row.values.invoiceNumber.trim() : null;
  // What the file says, as the app's own fee document would take it (width, trimming): a row it would refuse is invalid, with its reason.
  const checked = feeFieldsSchema.safeParse(asked);
  if (!checked.success) return void reporter.add(row, 'invalid', feeReasons(layout, checked.error));
  const wanted: Record<string, unknown> = checked.data;
  const invoiceNumber = (wanted.invoiceNumber as string | null | undefined) ?? null;
  const label = (key: string, value: unknown) => (key === 'status' && typeof value === 'string' ? (FIRM_LABELS.fee as Record<string, string>)[value] : null);

  if (app) {
    if (app.deletedAt !== null) return void reporter.add(row, 'conflict', [TRASHED]);
    if (app.practice.code !== practice) return void reporter.add(row, 'conflict', [about("Nell'app il documento è di un'altra pratica: non si sposta.", `Nell'app il documento è della pratica ${app.practice.code}: non si sposta.`)]);
    const held = accounting.collections.get(app.id) ?? [];
    const heldSum = held.reduce((sum, entry) => sum + entry.amountCents, 0);
    // The sheet's «Importo totale» is the document's total: for a note the file does not amount (made in the app, with lines of its own)
    // that is its total and not the fee that `amountCents` holds, so the export's own file reads back as it was written.
    const current: Record<string, unknown> = { reason: app.reason, amountCents: ownsAmounts(app, accounting) ? app.amountCents : (app.totalCents ?? app.amountCents), dueOn: app.dueOn, notes: app.notes, responsibleMemberId: app.responsibleMemberId, proceeding: app.proceeding?.code ?? null, invoiceNumber: app.invoiceNumber };
    const patch: Record<string, unknown> = {};
    const shown: Record<string, { before: unknown; after: unknown }> = {};
    for (const [key, value] of Object.entries(wanted)) {
      if (same(value, current[key])) continue;
      patch[key] = value;
      shown[key] = { before: current[key], after: value };
    }
    const waiting = row.people !== undefined;
    const moving = fileState !== undefined && fileState !== app.status;
    // A cancelled document is changed by no field of the import: the app forbids it, and only a reopening (to a draft) makes it live.
    if (app.status === 'cancelled') {
      if (moving) return void reporter.add(row, 'conflict', ["Nell'app il documento è annullato: lo stato si cambia nell'app."]);
      if (Object.keys(patch).length > 0 || waiting) return void reporter.add(row, 'conflict', [CANCELLED_COPY]);
    }
    // A document made in the app (entries, lines, an advance, a proforma) is stated and amounted there.
    if (!ownsAmounts(app, accounting) && (Object.keys(patch).length > 0 || waiting || moving)) return void reporter.add(row, 'conflict', [NOT_THE_FILES]);
    // An issued note keeps its amount and its reason: they change in the app, by reopening it.
    if (app.status !== 'draft' && ('amountCents' in patch || 'reason' in patch)) {
      return void reporter.add(row, 'conflict', ["Il documento è emesso: l'importo e la descrizione si cambiano nell'app."]);
    }
    // An issued invoice keeps its number, as the app's own update says.
    if (app.status === 'issued' && app.kind === 'invoice' && 'invoiceNumber' in patch && patch.invoiceNumber === null) return void reporter.add(row, 'conflict', [NUMBER_KEPT]);
    let move: 'draft' | 'issued' | 'cancelled' | undefined;
    if (moving) {
      if (app.status === 'draft' && fileState === 'issued') move = fileState;
      else if (app.status === 'issued' && fileState === 'cancelled' && held.length === 0) move = fileState;
      else return void reporter.add(row, 'conflict', [`Nell'app il documento è ${app.status === 'draft' ? 'una bozza' : app.status === 'issued' ? 'emesso' : 'annullato'}: lo stato si cambia nell'app.`]);
    }
    // A note issued has its amount and its day: what feesView counts (and a zero is no amount).
    if (move === 'issued') {
      const amount = 'amountCents' in patch ? (patch.amountCents as number | null) : app.amountCents;
      const refused = [...(amount === null || amount <= 0 ? [NO_AMOUNT] : []), ...(date === null ? [NO_DAY] : [])];
      if (refused.length > 0) return void reporter.add(row, 'invalid', refused);
    }
    if (collection !== null && held.length > 1 && heldSum !== collection.cents) {
      return void reporter.add(row, 'conflict', ["Nell'app ci sono più incassi su questo documento: si cambiano nell'app."]);
    }
    const collectionChanges = collection !== null && !(held.length === 1 ? held[0].amountCents === collection.cents && held[0].date === collection.day : heldSum === collection.cents && held.length > 0);
    if (collection === null && held.length > 0 && collectedCents === null) notes.push(`Nell'app risultano incassati ${(heldSum / 100).toFixed(2).replace('.', ',')} €, il file non ne indica.`);
    if (Object.keys(patch).length === 0 && move === undefined && !collectionChanges && !waiting) return void reporter.add(row, 'unchanged', [], [], notes);
    const changes = changesOf(layout, shown, state.members, label);
    if (move) changes.push({ field: 'Stato', before: statusLabel(app.status), after: statusLabel(move) });
    if (collectionChanges && collection) changes.push({ field: 'Incassato (€)', before: held.length === 0 ? null : `${(heldSum / 100).toFixed(2).replace('.', ',')} €`, after: `${(collection.cents / 100).toFixed(2).replace('.', ',')} € il ${italianDay(collection.day)}` });
    if (waiting) changes.push({ field: 'Responsabile', before: null, after: `${Object.values(row.people as Record<string, string>)[0]} (da scegliere)` });
    reporter.add(row, 'update', [], changes, notes);
    ops.push({
      sheet: 'accounting', line: row.line, kind: 'feeNote', mode: 'update', code, practice, input: patch, state: move ?? (app.status as 'draft' | 'issued' | 'cancelled'), issuedOn: date,
      collection: collectionChanges ? collection : null, ...(waiting ? { people: row.people } : {}),
    });
    return;
  }

  if (!QUOTE_CODE.test(code)) return void reporter.add(row, 'invalid', ['Il codice di una parcella si scrive PP-001.']);
  if (accounting.quotes.has(code)) return void reporter.add(row, 'conflict', ["Nell'app questo codice è di un preventivo: non si cambia il tipo."]);
  const input: Record<string, unknown> = { proceeding: wanted.proceeding ?? null, reason: wanted.reason ?? null, amountCents: wanted.amountCents ?? null, invoiceNumber, dueOn: wanted.dueOn ?? null, responsibleMemberId: wanted.responsibleMemberId ?? null, notes: wanted.notes ?? null };
  // A note that is issued or cancelled has its amount and its day: what feesView counts (and a zero is no amount).
  if (FIXED_STATES.has(finalState)) {
    const amount = input.amountCents as number | null;
    const refused = [...(amount === null || amount <= 0 ? [NO_AMOUNT] : []), ...(date === null ? [NO_DAY] : [])];
    if (refused.length > 0) return void reporter.add(row, 'invalid', refused);
  }
  const created: Record<string, { before: unknown; after: unknown }> = {};
  for (const [key, value] of Object.entries(input)) if (value !== null && value !== undefined) created[key] = { before: null, after: value };
  const changes = changesOf(layout, created, state.members, label);
  changes.push({ field: 'Stato', before: null, after: statusLabel(finalState) });
  if (collection) changes.push({ field: 'Incassato (€)', before: null, after: `${(collection.cents / 100).toFixed(2).replace('.', ',')} € il ${italianDay(collection.day)}` });
  if (row.people) changes.push({ field: 'Responsabile', before: null, after: `${Object.values(row.people)[0]} (da scegliere)` });
  reporter.add(row, 'create', [], changes, notes);
  ops.push({ sheet: 'accounting', line: row.line, kind: 'feeNote', mode: 'create', code, practice, input, state: finalState, issuedOn: date, collection, ...(row.people ? { people: row.people } : {}) });
}

const statusLabel = (status: string): string => (FIRM_LABELS.fee as Record<string, string>)[status] ?? status;

// --- Fallimenti e passivo ------------------------------------------------------------------------------------------------------------

function planInsolvency(
  sheet: SheetRows,
  reporter: Reporter,
  state: State,
  accounting: Accounting,
  book: PartyBook,
  ops: Op[],
  proceedings: ReadonlyMap<string, string>,
): void {
  const layout = firmSheetOf('insolvency');
  const twice = duplicated(sheet.rows, (row) => (typeof row.values.proceeding === 'string' ? row.values.proceeding : null));
  for (const row of sheet.rows) {
    if (row.problems.length > 0) {
      reporter.add(row, 'invalid', row.problems);
      continue;
    }
    const proceeding = row.values.proceeding as string | undefined;
    if (proceeding === undefined) {
      reporter.add(row, 'invalid', ['Procedimento: manca il valore.']);
      continue;
    }
    if (twice.has(proceeding)) {
      reporter.add(row, 'conflict', ['Il procedimento compare più volte nel foglio: nessuna delle righe viene importata.']);
      continue;
    }
    const practice = proceedings.get(proceeding);
    if (practice === undefined) {
      reporter.add(row, 'invalid', [about(NO_PROCEEDING, `Il procedimento ${proceeding} non esiste (né nell'app né nel file).`)]);
      continue;
    }
    const fields = ['procedureType', 'rank', 'claimStatus', 'notes'] as const;
    const app = accounting.insolvencies.get(proceeding);
    const appLive = app !== undefined && app.deletedAt === null ? app : undefined;
    const patch: Record<string, unknown> = {};
    const shown: Record<string, { before: unknown; after: unknown }> = {};
    const whole: Record<string, unknown> = {};
    for (const key of fields) {
      const have = appLive ? (appLive as Record<string, unknown>)[key] : null;
      const value = key in row.values ? row.values[key] : have;
      whole[key] = value ?? null;
      if (key in row.values && !same(value, have)) {
        patch[key] = value;
        shown[key] = { before: have, after: value };
      }
    }
    // What the insolvency service would take (its widths and its trimming), before anything is asked of the address book.
    const parsed = putInsolvencySchema.safeParse({ ...whole, version: 0 });
    if (!parsed.success) {
      reporter.add(row, 'invalid', reasonsOf(layout, parsed.error));
      continue;
    }
    for (const key of fields) {
      const value = (parsed.data as Record<string, unknown>)[key] ?? null;
      if (key in patch && same(value, appLive ? (appLive as Record<string, unknown>)[key] : null)) {
        delete patch[key];
        delete shown[key];
      } else if (key in patch) {
        patch[key] = value;
        shown[key].after = value;
      }
      whole[key] = value;
    }
    const extra = partiesOf({
      book, practice, proceeding, specs: INSOLVENCY_PARTIES, columns: layout.columns, line: row.line, sheet: 'insolvency',
      cell: (key) => row.cached[key]?.value,
      has: (key) => sheet.found.index.has(key),
    });
    if (extra.problems.length > 0) {
      reporter.add(row, 'invalid', extra.problems);
      continue;
    }
    const notes = [...extra.notes];
    const changes = [...changesOf(layout, shown, state.members, () => null), ...extra.changes];
    // The practice of an insolvency proceeding is one in an insolvency (spec §2.1), and has the sheet's responsible when it has none (§2.6).
    const onPractice = practiceWrite(row, layout, state, ops, practice, notes, changes);
    const created = appLive === undefined && Object.values(whole).some((value) => value !== null);
    const writes = Object.keys(patch).length > 0 || created;
    if (!writes && extra.ops.length === 0 && onPractice === null) {
      reporter.add(row, 'unchanged', [], [], notes);
      continue;
    }
    reporter.add(row, appLive === undefined ? 'create' : 'update', [], changes, notes);
    if (writes) ops.push({ sheet: 'insolvency', line: row.line, kind: 'insolvency', proceeding, input: whole });
    ops.push(...extra.ops);
    if (onPractice !== null) ops.push({ sheet: 'insolvency', line: row.line, kind: 'insolvencyPractice', practice, ...onPractice });
  }
}

/**
 * What an insolvency row writes on its practice, or null: `insolvencyProcedure` when it is not yet set, and the row's «Responsabile»
 * when the practice has none (after what the file's other sheets already write on it). A name that is not the practice's responsible is
 * only said; a name that is no member waits for the lawyer's choice like any other (`people`).
 */
function practiceWrite(
  row: ImportRow,
  layout: FirmSheetLayout,
  state: State,
  ops: readonly Op[],
  practice: string,
  notes: string[],
  changes: Change[],
): { input: Record<string, unknown>; people?: PeopleNames } | null {
  const input: Record<string, unknown> = {};
  const app = state.practices.get(practice);
  let flagged = app?.insolvencyProcedure === true;
  // What the plan already writes on this practice: the file's own row of it, or an earlier insolvency row.
  let responsible: string | null = app?.responsibleMemberId ?? null;
  let named = false;
  for (const op of ops) {
    if ((op.kind === 'practice' && op.code === practice) || (op.kind === 'insolvencyPractice' && op.practice === practice)) {
      if (op.input.insolvencyProcedure === true) flagged = true;
      if (op.input.responsibleMemberId !== undefined) responsible = op.input.responsibleMemberId as string | null;
      if (op.people?.responsibleMemberId !== undefined) named = true;
    }
  }
  if (!flagged) {
    input.insolvencyProcedure = true;
    changes.push({ field: 'Procedura concorsuale', before: 'No', after: 'Sì' });
  }
  let people: PeopleNames | undefined;
  const written = row.cached.responsibleName?.value;
  if (typeof written === 'string' && cleanName(written) !== null) {
    const found = state.members.find(written);
    const has = responsible !== null || named;
    if ('problem' in found) notes.push(`Il responsabile non si può scrivere sulla pratica: ${found.problem}`);
    else if ('pending' in found) {
      if (has) notes.push("Il responsabile è diverso da quello della pratica: l'importazione non lo scrive.");
      else {
        state.members.asked(found.pending, layout.name, 'responsible');
        people = { responsibleMemberId: found.pending };
        changes.push({ field: 'Responsabile della pratica', before: null, after: `${found.pending} (da scegliere)` });
      }
    } else if (!has) {
      if (found.state === 'left') notes.push(`Il responsabile ha lasciato lo studio: l'importazione non lo scrive sulla pratica.`);
      else {
        input.responsibleMemberId = found.id;
        changes.push({ field: 'Responsabile della pratica', before: null, after: state.members.nameOf(found.id) });
      }
    } else if (found.id !== responsible) notes.push("Il responsabile è diverso da quello della pratica: l'importazione non lo scrive.");
  }
  return Object.keys(input).length === 0 && people === undefined ? null : { input, ...(people ? { people } : {}) };
}

// --- The names the lawyer is asked about ----------------------------------------------------------------------------------------------

const CAPITAL = String.raw`\p{Lu}[\p{L}'.-]*`;
const COMPOSITE = new RegExp(String.raw`[&+/]|(?:^|\s)${CAPITAL}(?:\s+${CAPITAL})*\s+e\s+${CAPITAL}`, 'u');

/** What names the people no member answers to: why a name must not be made a member with a click (spec §4), or null. */
function reasonOf(name: string, book: PartyBook): 'composite' | 'party' | null {
  if (COMPOSITE.test(name)) return 'composite';
  const search = searchNameOf(name);
  return book.partyNames.has(search) || book.partyWords.has(search) ? 'party' : null;
}

function choicesOf(ledger: PeopleLedger, book: PartyBook): Choices {
  return {
    people: [...ledger]
      .map(([key, entry]) => {
        const reason = reasonOf(entry.name, book);
        // A name that is only ever the author of a diary entry is most likely someone who is not in the firm: left empty. One that answers for
        // a practice, a proceeding's event or a document is a person of the firm: created. Neither, when there is a reason: the lawyer decides.
        const suggested = reason !== null ? null : entry.roles.has('responsible') ? ('create' as const) : ('leave' as const);
        return { key, name: entry.name, rows: entry.rows, sheets: [...entry.sheets].sort(), reason, suggested };
      })
      .sort((a, b) => (a.key < b.key ? -1 : 1)),
    subjects: book.questions,
  };
}

/**
 * A practice whose «Responsabile» is empty in «Pratiche» while «Fallimenti e passivo» names one for it (a member it may be written
 * for, or a name that waits for the lawyer's choice) is not cleared by the practice's row: the insolvency row is where the file says who
 * answers for it (spec §2.6). Cleared and set back, the import would show two changes and log two on every run.
 */
function suppliedResponsibles(read: ReadSheets, state: State, proceedings: ReadonlyMap<string, string>): void {
  const insolvency = read.sheets.insolvency;
  const practices = read.sheets.practices;
  if (!insolvency || insolvency.error || !practices || practices.error) return;
  const filePractice = new Map((read.sheets.proceedings?.rows ?? []).flatMap((row) => (row.code !== null && typeof row.values.practice === 'string' ? [[row.code, row.values.practice] as const] : [])));
  const supplied = new Set<string>();
  for (const row of insolvency.rows) {
    const code = row.values.proceeding;
    const written = row.cached.responsibleName?.value;
    if (typeof code !== 'string' || typeof written !== 'string' || cleanName(written) === null) continue;
    const practice = proceedings.get(code) ?? filePractice.get(code);
    const found = state.members.find(written);
    if (practice !== undefined && ('pending' in found || ('id' in found && found.state !== 'left'))) supplied.add(practice);
  }
  for (const row of practices.rows) {
    const empty = row.values.responsible === null || row.values.responsible === undefined || (typeof row.values.responsible === 'string' && cleanName(row.values.responsible) === null);
    if (row.code !== null && supplied.has(row.code) && 'responsible' in row.values && empty) {
      delete row.values.responsible;
      row.present.delete('responsible');
    }
  }
}

// --- The plan ------------------------------------------------------------------------------------------------------------------------------

export async function buildFirmPlan(tx: WorkTx, registerId: string, read: ReadSheets): Promise<Plan> {
  const ledger: PeopleLedger = new Map();
  const state = await loadState(tx, registerId, ledger);
  const book = await loadPartyBook(tx, registerId);
  const accounting = await loadAccounting(tx, registerId);
  const ops: Op[] = [];
  const reports: SheetReport[] = [];
  const blocking: string[] = [];
  const sheets = (['rules', 'holidays', 'lists', 'practices', 'proceedings', 'events', 'diary', 'accounting', 'insolvency'] as const).map((id) => read.sheets[id]).filter((sheet): sheet is SheetRows => sheet !== undefined);
  for (const sheet of sheets) if (sheet.error) blocking.push(`${sheet.name}: ${sheet.error}`);
  const readable = (id: ReadId): SheetRows | null => {
    const sheet = read.sheets[id];
    return sheet && !sheet.error ? sheet : null;
  };

  const rules = new Set([...state.rules].filter(([, row]) => row.deletedAt === null).map(([code]) => code));
  const practices = new Set([...state.practices].filter(([, row]) => row.deletedAt === null).map(([code]) => code));
  const proceedings = new Map([...state.proceedings].filter(([, row]) => row.deletedAt === null && row.practice).map(([code, row]) => [code, row.practice.code]));

  const run = (id: ReadId, plan: (sheet: SheetRows, reporter: Reporter) => void) => {
    const sheet = readable(id);
    if (!sheet) return;
    const reporter = new Reporter(sheet);
    plan(sheet, reporter);
    reports.push(reporter.report());
  };

  run('rules', (sheet, reporter) => planRules(sheet, reporter, state, ops, rules, firmSheetOf('rules')));
  run('holidays', (sheet, reporter) => planHolidays(sheet, reporter, state, ops, firmSheetOf('holidays')));
  run('lists', (sheet, reporter) => planLists(sheet, reporter, state, ops, sheetOf('lists')));

  const partyHooks = (specs: readonly PartySpec[], sheetId: 'practices' | 'proceedings', sheet: SheetRows, layout: FirmSheetLayout): RowHooks => ({
    parties: (row, at) => {
      const made = partiesOf({
        book, practice: at.practice, proceeding: at.proceeding, specs, columns: layout.columns, line: row.line, sheet: sheetId,
        cell: (key) => row.cached[key]?.value,
        has: (key) => sheet.found.index.has(key),
      });
      return made;
    },
  });
  suppliedResponsibles(read, state, proceedings);
  run('practices', (sheet, reporter) => planPractices(sheet, reporter, state, ops, practices, firmSheetOf('practices'), partyHooks(PRACTICE_PARTIES, 'practices', sheet, firmSheetOf('practices'))));
  run('proceedings', (sheet, reporter) => {
    costsCollected(sheet, state);
    planProceedings(sheet, reporter, state, ops, practices, proceedings, firmSheetOf('proceedings'), partyHooks(PROCEEDING_PARTIES, 'proceedings', sheet, firmSheetOf('proceedings')));
  });
  run('events', (sheet, reporter) => planEvents(sheet, reporter, state, ops, rules, proceedings, firmSheetOf('events')));
  run('diary', (sheet, reporter) => planDiary(sheet, reporter, state, ops, practices, firmSheetOf('diary')));
  run('accounting', (sheet, reporter) => planAccounting(sheet, reporter, state, accounting, ops, practices, proceedings));
  run('insolvency', (sheet, reporter) => planInsolvency(sheet, reporter, state, accounting, book, ops, proceedings));

  for (const sheet of sheets) if (sheet.error) reports.push(new Reporter(sheet).report());
  const order = ['rules', 'holidays', 'lists', 'practices', 'proceedings', 'events', 'diary', 'accounting', 'insolvency'];
  reports.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const tooMany = tooManyOps(ops.length);
  if (tooMany !== null) blocking.push(tooMany);
  const eventCodes = (read.sheets.events?.rows ?? []).flatMap((row) => (row.code !== null && numberedRefusal('event', row.code) === null ? [row.code] : []));
  return { eventCodes, reports, ops, ignored: read.ignored, blocking, choices: choicesOf(ledger, book) };
}
