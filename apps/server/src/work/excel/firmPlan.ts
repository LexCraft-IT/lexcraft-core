import { searchNameOf } from '../names';
import type { WorkTx } from '../service/common';
import { createQuoteSchema, updateQuoteSchema } from '../service/quotes';
import * as v from '../validation';
import { FIRM_LABELS, firmSheetOf, type FirmSheetLayout } from './firmLayout';
import { loadPartyBook, partiesOf, type PartyBook, type PartySpec } from './firmParties';
import { fold, sheetOf, type Column } from './layout';
import {
  MAX_OPS,
  Reporter,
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
  type Change,
  type Choices,
  type MemberBook,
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
  const [quotes, documents, collections, insolvencies] = await Promise.all([
    tx.workQuote.findMany({ where: { registerId }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true } } } }),
    tx.workFeeDocument.findMany({ where: { registerId }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true } } } }),
    tx.workCollection.findMany({ where: { registerId, deletedAt: null, feeDocumentId: { not: null } }, select: { id: true, feeDocumentId: true, date: true, amountCents: true } }),
    tx.workInsolvency.findMany({ where: { registerId }, include: { proceeding: { select: { code: true } } } }),
  ]);
  const collectionsOf = new Map<string, { id: string; date: string; amountCents: number }[]>();
  for (const row of collections) collectionsOf.set(row.feeDocumentId as string, [...(collectionsOf.get(row.feeDocumentId as string) ?? []), { id: row.id, date: row.date, amountCents: row.amountCents }]);
  return {
    quotes: new Map(quotes.map((row) => [row.number, row])),
    documents: new Map(documents.map((row) => [row.number, row])),
    collections: collectionsOf,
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
      reporter.add(row, 'invalid', [`La pratica ${practice} non esiste (né nell'app né nel file).`]);
      continue;
    }
    const proceeding = typeof row.values.proceeding === 'string' ? row.values.proceeding : null;
    if (proceeding !== null && proceedings.get(proceeding) !== practice) {
      reporter.add(row, 'invalid', [`Il procedimento ${proceeding} non è della pratica ${practice}.`]);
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
    if (app.practice.code !== practice) return void reporter.add(row, 'conflict', [`Nell'app il preventivo è della pratica ${app.practice.code}: non si sposta.`]);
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
  const invoiceNumber = typeof row.values.invoiceNumber === 'string' && row.values.invoiceNumber.trim() !== '' ? row.values.invoiceNumber.trim() : null;
  const date = typeof row.values.date === 'string' ? row.values.date : null;
  const wanted: Record<string, unknown> = {};
  if ('description' in row.values) wanted.reason = row.values.description;
  for (const key of ['amountCents', 'dueOn', 'notes', 'responsibleMemberId'] as const) if (key in row.values) wanted[key] = row.values[key];
  if ('proceeding' in row.values) wanted.proceeding = proceeding;
  if ('invoiceNumber' in row.values) wanted.invoiceNumber = invoiceNumber;
  const label = (key: string, value: unknown) => (key === 'status' && typeof value === 'string' ? (FIRM_LABELS.fee as Record<string, string>)[value] : null);

  if (app) {
    if (app.deletedAt !== null) return void reporter.add(row, 'conflict', [TRASHED]);
    if (app.practice.code !== practice) return void reporter.add(row, 'conflict', [`Nell'app il documento è della pratica ${app.practice.code}: non si sposta.`]);
    const held = accounting.collections.get(app.id) ?? [];
    const heldSum = held.reduce((sum, entry) => sum + entry.amountCents, 0);
    const current: Record<string, unknown> = { reason: app.reason, amountCents: app.amountCents, dueOn: app.dueOn, notes: app.notes, responsibleMemberId: app.responsibleMemberId, proceeding: app.proceeding?.code ?? null, invoiceNumber: app.invoiceNumber };
    const patch: Record<string, unknown> = {};
    const shown: Record<string, { before: unknown; after: unknown }> = {};
    for (const [key, value] of Object.entries(wanted)) {
      if (same(value, current[key])) continue;
      patch[key] = value;
      shown[key] = { before: current[key], after: value };
    }
    // An issued note keeps its amount and its reason: they change in the app, by reopening it.
    if (app.status !== 'draft' && ('amountCents' in patch || 'reason' in patch)) {
      return void reporter.add(row, 'conflict', ["Il documento è emesso: l'importo e la descrizione si cambiano nell'app."]);
    }
    let move: 'draft' | 'issued' | 'cancelled' | undefined;
    if (fileState !== undefined && fileState !== app.status) {
      if (app.status === 'draft' && fileState === 'issued') move = fileState;
      else if (app.status === 'issued' && fileState === 'cancelled' && held.length === 0) move = fileState;
      else return void reporter.add(row, 'conflict', [`Nell'app il documento è ${app.status === 'draft' ? 'una bozza' : app.status === 'issued' ? 'emesso' : 'annullato'}: lo stato si cambia nell'app.`]);
    }
    if (collection !== null && held.length > 1 && heldSum !== collection.cents) {
      return void reporter.add(row, 'conflict', ["Nell'app ci sono più incassi su questo documento: si cambiano nell'app."]);
    }
    const collectionChanges = collection !== null && !(held.length === 1 ? held[0].amountCents === collection.cents && held[0].date === collection.day : heldSum === collection.cents && held.length > 0);
    const waiting = row.people !== undefined;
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
  const input: Record<string, unknown> = { proceeding: wanted.proceeding ?? null, reason: wanted.reason ?? null, amountCents: wanted.amountCents ?? null, invoiceNumber, dueOn: wanted.dueOn ?? null, responsibleMemberId: wanted.responsibleMemberId ?? null, notes: wanted.notes ?? null };
  if (typeof input.amountCents === 'number' && !(v.money.safeParse(input.amountCents).success)) return void reporter.add(row, 'invalid', ["Importo totale (€): l'importo è troppo grande."]);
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
      reporter.add(row, 'invalid', [`Il procedimento ${proceeding} non esiste (né nell'app né nel file).`]);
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
    const extra = partiesOf({
      book, practice, proceeding, specs: INSOLVENCY_PARTIES, columns: layout.columns, line: row.line, sheet: 'insolvency',
      cell: (key) => row.cached[key]?.value,
      has: (key) => sheet.found.index.has(key),
    });
    // The proceeding has no responsible of its own: a name that is not the practice's is said, never written.
    const written = row.cached.responsibleName?.value;
    const notes = [...extra.notes];
    if (typeof written === 'string' && written.trim() !== '') {
      const found = state.members.find(written);
      const practiceRow = state.practices.get(practice);
      if ('id' in found && practiceRow?.responsibleMemberId && found.id !== practiceRow.responsibleMemberId) notes.push("Il responsabile è diverso da quello della pratica: l'importazione non lo scrive.");
    }
    const changes = [...changesOf(layout, shown, state.members, () => null), ...extra.changes];
    const created = appLive === undefined && Object.values(whole).some((value) => value !== null);
    if (Object.keys(patch).length === 0 && !created && extra.ops.length === 0) {
      reporter.add(row, 'unchanged', [], [], notes);
      continue;
    }
    const outcome = appLive === undefined ? 'create' : 'update';
    reporter.add(row, extra.ops.length > 0 || Object.keys(patch).length > 0 || created ? outcome : 'unchanged', [], changes, notes);
    if (Object.keys(patch).length > 0 || created) ops.push({ sheet: 'insolvency', line: row.line, kind: 'insolvency', proceeding, input: whole });
    ops.push(...extra.ops);
  }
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
    people: [...ledger].map(([key, entry]) => ({ key, name: entry.name, rows: entry.rows, sheets: [...entry.sheets].sort(), reason: reasonOf(entry.name, book) })).sort((a, b) => (a.key < b.key ? -1 : 1)),
    subjects: book.questions,
  };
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
      return { ...made, problems: [] };
    },
  });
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
  if (ops.length > MAX_OPS) blocking.push(`L'importazione scriverebbe ${ops.length} righe: il massimo per volta è ${MAX_OPS}. Dividere il file e importarlo in più volte.`);
  const eventCodes = (read.sheets.events?.rows ?? []).flatMap((row) => (row.code !== null && numberedRefusal('event', row.code) === null ? [row.code] : []));
  return { eventCodes, reports, ops, ignored: read.ignored, blocking, choices: choicesOf(ledger, book) };
}
