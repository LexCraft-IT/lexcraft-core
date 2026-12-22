import crypto from 'node:crypto';
import { z } from 'zod';
import type { ActivityData } from '../activity';
import { whileBusy } from '../busy';
import { workNow } from '../clock';
import { inWork } from '../service/common';
import { effectiveDays, executePlan, ImportOpError, namedDirectly, stateFingerprint, type FirmApply, type NextCheck } from './applyOps';
import { firmApply, firmFingerprint, settlePeopleChoices, type Decisions } from './firmApply';
import { FIRM_FORMAT_NAME, PARTY_KEYS, firmSheetOf, recogniseFormat } from './firmLayout';
import { buildFirmPlan } from './firmPlan';
import { interpretFirmWorkbook } from './firmRows';
import { nameKey } from '../names';
import * as v from '../validation';
import { readChosenFile } from './importFile';
import { SHEETS } from './layout';
import { requestPick } from './pick';
import { buildPlan, italianDay, MAX_OPS, MAX_REPORTED, type Choices, type Outcome, type Plan, type SheetReport } from './plan';
import { readWorkbookBytes, refusalCode, WorkbookRefusal } from './read';
import { fieldsChanged, recordExcel, sheetCounts } from './record';
import { excelRefusal, resultOf } from './refusals';
import { interpretWorkbook, type ReadSheets } from './rows';

/**
 * The import with its preview (spec §5.10, §7.2). `POST /excel/import/preview` asks the shell for the file (`mode=open`,
 * never a path from the page), reads it once under the limits (`read.ts`), plans it against the register (`plan.ts`) and
 * holds the plan for fifteen minutes; `POST /excel/import/:previewId/apply` runs it in one transaction.
 *
 * - **One preview is held at a time**: a new preview replaces the old, whose id then answers 404, as does an expired or an
 *   unknown one, and an id that was applied (it is taken out of the store before anything is written).
 * - **The preview is a dry run.** After planning, the same operations are run in the same transaction and the transaction
 *   is rolled back: a refusal of the services (a computed date the engine cannot give, a rule that cannot compute) is found
 *   now and listed in `blocking`, and nothing is written. `canApply` is false while anything blocks.
 * - **The dates the import moves without the file saying so** (a holiday, a rule, a court or a suspension that changes) are
 *   found by the same dry run: the effective day of every live event is read before and after, and `indirectDates` lists the
 *   ones that changed and are not written by the plan (code, day before, day after: nothing else), as «N scadenze cambiano
 *   data».
 * - **A check that repeats gives the next one** when the file closes it, as in the app (G-721): the dry run finds it, the
 *   preview shows it (`nextChecks`, and a note on the row that closes it) and the result counts it apart from the rows of the
 *   file. The apply makes exactly those: another day, or a repetition changed since, is a 409 as for any other change.
 * - **One transaction, however many rows (T199).** The firm's own register is thousands of rows (a real one: 3,005 writes), and a cap of
 *   3,000 stopped it. The cap is lifted, not the guarantee: the apply stays ONE transaction, all or nothing. Splitting a plan into
 *   several would leave a register half imported on the failure of the second, with no way for the lawyer to tell which half. What a
 *   large plan costs is paid in three places, each bounded: **memory**: the plan is already held whole in memory for the fifteen minutes
 *   of the preview, so the transaction adds nothing to it; **duration**: the transaction's time limit is no longer the fixed 30 seconds
 *   of a request but grows with the plan (`transactionMs`: 30 s and 15 ms a write, at most ten minutes), against about 1.5 ms a write
 *   measured on a laptop (`tests/work/excelImportScale.test.ts`), so that a slow machine has an order of magnitude to spare; the single
 *   connection of the encrypted file is busy for that time, and every other request of Work is answered 503 `work_busy` «Importazione in corso: riprovare tra poco.» at once (`busy.ts`: the file's lock is a queue with no
 *   limit, in which a request would wait unanswered until the page gave up on it at 30 s and the write then committed all the same) (the page says
 *   «Importazione in corso…»); **rollback**: any failure, or the limit itself, rolls everything back and writes nothing. `MAX_OPS` (50,000)
 *   is only a bound against abuse, far above a firm's register: a plan beyond it is blocked, not cut. The preview's dry run has the same
 *   limit, from the same function, with the number of writes it can still only bound (`dryRunWrites`).
 * - **Apply never applies partially.** One transaction, through the services, every change log row `import`: a refusal
 *   anywhere rolls everything back and answers 409 naming the row. Before writing, the register's state is compared with the
 *   one the preview saw (every row of the sheets an import can touch, by id and version); a difference is a 409 and the
 *   preview is gone.
 * - **Nothing is deleted**: a row the file lacks is left alone. Conflicts and invalid rows are skipped and counted.
 * - The file itself is not read again at apply: the plan held is what the lawyer confirmed. The preview carries the
 *   SHA-256 of the file's bytes, so the page can show which file it was.
 */

export const PREVIEW_TTL_MS = 15 * 60_000;

/** What a transaction of an import is given before counting writes, what each write adds, and the most it may last. */
const TX_BASE_MS = 30_000;
const TX_PER_WRITE_MS = 15;
const TX_MAX_MS = 10 * 60_000;
/** What the import's own transactions wait for the connection: not the 20 s of the other requests, which must be answered before the page gives up. */
const IMPORT_MAX_WAIT_MS = 30_000;

/** The time limit of the transaction of an import of `writes` operations: 30 s and 15 ms each, at most ten minutes. */
export function transactionMs(writes: number): number {
  return Math.min(TX_MAX_MS, TX_BASE_MS + TX_PER_WRITE_MS * Math.max(0, writes));
}

/**
 * The writes a dry run may make, bounded before the plan is known: the plan is made inside the transaction (so that it and its fingerprint
 * are of one state), whose limit is fixed when it starts. A row is at most two writes of its own (an insolvency's row writes its practice
 * too), and each name of a party cell (the cells hold several, joined by «;») at most three: its subject, its party, the PEC it gives an
 * existing subject. So `2 + 3 × names` a row is a bound, not an estimate, and the limit it gives is only an upper limit: a dry run lasts
 * what the plan lasts.
 */
export function dryRunWrites(read: ReadSheets): number {
  let bound = 0;
  for (const sheet of Object.values(read.sheets)) {
    for (const row of sheet?.rows ?? []) {
      let names = 0;
      for (const [key, cell] of Object.entries(row.cached)) {
        if (PARTY_KEYS.has(key) && typeof cell.value === 'string' && cell.value.trim() !== '') names += cell.value.split(';').length;
      }
      bound += 2 + 3 * names;
    }
  }
  return Math.min(MAX_OPS, bound);
}

export const previewBodySchema = z.object({}).strict();

/**
 * The apply's body. An import of LexCraft's own format takes none. One of the firm's (spec 2026-12-17 §3, §4) takes the lawyer's
 * choices: for each name that is no member, to make one, to say which member it is, or to leave it empty; for each name that could be
 * several subjects of the address book, which one, or a new one. Every field is closed and every list bounded.
 */
export const applyBodySchema = z
  .object({
    people: z
      .array(
        z.discriminatedUnion('action', [
          z.object({ name: v.name, action: z.literal('create') }).strict(),
          z.object({ name: v.name, action: z.literal('member'), memberId: v.uuid }).strict(),
          z.object({ name: v.name, action: z.literal('leave') }).strict(),
        ]),
      )
      .max(500)
      .optional(),
    subjects: z.array(z.object({ key: z.string().min(1).max(400), subjectId: v.uuid.nullable() }).strict()).max(500).optional(),
  })
  .strict();
export type ApplyBody = z.infer<typeof applyBodySchema>;

type Held = { id: string; userId: string; shownAt: number; expiresAt: number; fingerprint: string; plan: Plan; nextChecks: NextCheck[]; canApply: boolean; format: 'lexcraft' | 'firm' };
let held: Held | null = null;

/** Forgets the held preview (a test, or a shutdown). */
export function clearHeldPreview(): void {
  held = null;
}

export const UNKNOWN_FORMAT_COPY = 'Il file non è né nel formato di LexCraft né in quello dello scadenzario dello studio.';
export const TOO_BIG_COPY = "Il file è troppo grande per un'importazione sola: dividerlo in più file.";

/**
 * Whether an error is the transaction running out of its time (`transactionMs`; Prisma's P2028, «expired transaction»): the import was
 * too much work for one. Not the other P2028, the wait to start one: that one is not the file's. Nothing was written: the
 * transaction is rolled back.
 */
export function isTransactionExpired(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'P2028' && typeof message === 'string' && /expired transaction|already closed|timeout for this transaction/i.test(message);
}

export const BLOCKED_COPY = "L'anteprima segnala problemi che impediscono l'importazione: correggere il file e rifare l'anteprima.";
export const STALE_PREVIEW_COPY = "I dati sono cambiati dopo l'anteprima: rifare l'anteprima.";

/** An event the import moves without the file naming its date: its code and the day it counts on, before and after. Nothing else. */
export type MovedDate = { code: string; before: string | null; after: string | null };

const zeroCounts = (): Record<Outcome, number> => ({ create: 0, update: 0, unchanged: 0, conflict: 0, invalid: 0 });

/** The preview's DryRunDone: thrown inside the transaction to roll it back, carrying what was found. */
class DryRunDone extends Error {
  constructor(readonly fingerprint: string, readonly plan: Plan, readonly blocking: string[], readonly moved: MovedDate[], readonly nextChecks: NextCheck[]) {
    super('dry run');
  }
}

/** The next checks an import makes, as the preview and the result say them. */
function describeNextChecks(rows: readonly NextCheck[]) {
  return {
    count: rows.length,
    text: rows.length === 0 ? null : rows.length === 1 ? 'Una verifica ricorrente chiusa dal file crea la prossima.' : `${rows.length} verifiche ricorrenti chiuse dal file creano ciascuna la prossima.`,
    truncated: rows.length > MAX_REPORTED,
    rows: rows.slice(0, MAX_REPORTED).map(({ after, code, title, date }) => ({ after, code, title, date })),
  };
}

/** Says the next check on the row that closes the one before it. */
function noteNextChecks(plan: Plan, nextChecks: readonly NextCheck[]): void {
  const rows = new Map((plan.reports.find((report) => report.id === 'events')?.rows ?? []).map((row) => [row.line, row]));
  for (const next of nextChecks) {
    rows.get(next.line)?.notes.push(`Verifica ricorrente: chiudendola si crea la prossima, ${next.code}${next.date === null ? '' : `, per il ${italianDay(next.date)}`}.`);
  }
}

function describeOpError(error: ImportOpError): string {
  const sheet = SHEETS.find((candidate) => candidate.id === error.sheet)?.name ?? firmSheetOf(error.sheet as never)?.name ?? error.sheet;
  return `${sheet}, riga ${error.line}${error.code ? ` (${error.code})` : ''}: ${error.reason}`;
}

export async function previewImport(userId: string) {
  // The wait for the dialog is not the operation's time: the clock starts once a file is chosen.
  const seen: Seen = { chosenAt: null, bytes: 0 };
  const ms = () => (seen.chosenAt === null ? 0 : Math.round(performance.now() - seen.chosenAt));
  try {
    const { answer, plan } = await previewChosen(userId, seen);
    await recordExcel(userId, 'excel_import_previewed', {
      result: 'done',
      preview: answer.previewId,
      canApply: answer.canApply,
      bytes: seen.bytes,
      sheets: sheetCounts(plan),
      unreadableSheets: plan.reports.filter((report) => report.error !== null).length,
      ignoredSheets: plan.ignored.length,
      warnings: plan.reports.reduce((sum, report) => sum + report.warnings.length, 0),
      blocking: answer.blocking.length,
      fieldsChanged: fieldsChanged(plan.ops),
      indirectDates: answer.indirectDates.count,
      nextChecks: answer.nextChecks.count,
      ms: ms(),
    });
    return answer;
  } catch (error) {
    await recordExcel(userId, 'excel_import_previewed', { result: resultOf(error), preview: null, canApply: false, bytes: seen.bytes, sheets: {}, unreadableSheets: 0, ignoredSheets: 0, warnings: 0, blocking: 0, fieldsChanged: {}, indirectDates: 0, nextChecks: 0, ms: ms() });
    throw error;
  }
}

type Seen = { chosenAt: number | null; bytes: number };

async function previewChosen(userId: string, seen: Seen) {
  const target = await requestPick({ mode: 'open', name: 'LexCraft-registro.xlsx', ext: 'xlsx', cancelled: 'Importazione annullata.' });
  seen.chosenAt = performance.now();
  const bytes = readChosenFile(target);
  seen.bytes = bytes.length;
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  let sheets;
  let format: 'lexcraft' | 'firm' = 'lexcraft';
  try {
    const raw = readWorkbookBytes(bytes);
    // By the header rows, never by the name of the file (spec §1).
    const recognised = recogniseFormat(raw, SHEETS.filter((sheet) => !sheet.readOnly).map((sheet) => sheet.name));
    if (recognised.format === 'both') throw excelRefusal('excel_unknown_format', UNKNOWN_FORMAT_COPY);
    format = recognised.format === 'firm' ? 'firm' : 'lexcraft';
    sheets = format === 'firm' ? interpretFirmWorkbook(raw) : interpretWorkbook(raw);
  } catch (error) {
    if (error instanceof WorkbookRefusal) throw excelRefusal(refusalCode(error.message), error.message);
    throw error;
  }
  if (Object.keys(sheets.sheets).length === 0) {
    throw excelRefusal('excel_no_known_sheet', `Nessun foglio riconosciuto: la cartella di lavoro deve avere almeno uno tra ${SHEETS.filter((sheet) => !sheet.readOnly).map((sheet) => sheet.name).join(', ')}.`);
  }

  // The register and the catalogue are made at first use, committed (as every request of Work does), so that the dry run below,
  // which is rolled back, does not make rows with ids of their own that the apply would then find different.
  await inWork(userId, async () => undefined);
  let outcome: DryRunDone;
  try {
    await whileBusy(() => inWork(userId, async (tx, registerId) => {
      const fingerprint = format === 'firm' ? await firmFingerprint(tx, registerId) : await stateFingerprint(tx, registerId);
      const plan = format === 'firm' ? await buildFirmPlan(tx, registerId, sheets) : await buildPlan(tx, registerId, sheets);
      const blocking = [...plan.blocking];
      let moved: MovedDate[] = [];
      let nextChecks: NextCheck[] = [];
      if (blocking.length === 0) {
        try {
          const before = await effectiveDays(tx, registerId);
          ({ nextChecks } = await executePlan(tx, userId, registerId, plan, format === 'firm' ? firmApply({ people: new Map(), subjects: new Map(), dryRun: true }, namesOf(plan.choices)) : undefined));
          noteNextChecks(plan, nextChecks);
          // The dates the import moves without the file saying so: a holiday, a rule, a court or a suspension that changes.
          const named = namedDirectly(plan);
          for (const [code, after] of await effectiveDays(tx, registerId)) {
            if (named.has(code) || !before.has(code) || before.get(code) === after) continue;
            moved.push({ code, before: before.get(code) ?? null, after });
          }
          moved = moved.sort((a, b) => (a.code < b.code ? -1 : 1));
        } catch (error) {
          if (error instanceof ImportOpError) blocking.push(describeOpError(error));
          else throw error;
        }
      }
      // Always rolled back: the preview writes nothing.
      throw new DryRunDone(fingerprint, plan, blocking, moved, nextChecks);
    }, { timeout: transactionMs(dryRunWrites(sheets)), maxWait: IMPORT_MAX_WAIT_MS }));
    throw new Error('the dry run did not roll back');
  } catch (error) {
    if (isTransactionExpired(error)) throw excelRefusal('excel_import_too_big', TOO_BIG_COPY);
    if (!(error instanceof DryRunDone)) throw error;
    outcome = error;
  }

  const id = crypto.randomUUID();
  const expiresAt = workNow().getTime() + PREVIEW_TTL_MS;
  const canApply = outcome.blocking.length === 0;
  held = { id, userId, shownAt: workNow().getTime(), expiresAt, fingerprint: outcome.fingerprint, plan: outcome.plan, nextChecks: outcome.nextChecks, canApply, format };
  const totals = zeroCounts();
  for (const report of outcome.plan.reports) for (const key of Object.keys(totals) as Outcome[]) totals[key] += report.counts[key];
  const answer = {
    previewId: id,
    expiresAt: new Date(expiresAt).toISOString(),
    file: { sha256, bytes: bytes.length },
    format: format === 'firm' ? { id: 'firm' as const, name: FIRM_FORMAT_NAME } : { id: 'lexcraft' as const, name: 'LexCraft' },
    // What a firm's workbook leaves to the lawyer: sent back, chosen, with the apply (`applyBodySchema`).
    choices: outcome.plan.choices ?? { people: [], subjects: [] },
    canApply,
    blocking: outcome.blocking,
    ignoredSheets: outcome.plan.ignored,
    totals,
    indirectDates: {
      count: outcome.moved.length,
      text: outcome.moved.length === 0 ? null : `${outcome.moved.length} ${outcome.moved.length === 1 ? 'scadenza cambia data' : 'scadenze cambiano data'} per effetto dell'importazione.`,
      truncated: outcome.moved.length > MAX_REPORTED,
      rows: outcome.moved.slice(0, MAX_REPORTED),
    },
    nextChecks: describeNextChecks(outcome.nextChecks),
    sheets: outcome.plan.reports satisfies SheetReport[],
  };
  return { answer, plan: outcome.plan };
}

const NOT_FOUND = 'Anteprima non trovata o scaduta: rifarla.';

export async function applyImport(userId: string, previewId: string, body: ApplyBody = {}) {
  const started = performance.now();
  // The preview of this id and this user, if it is the one held: what the event can say of it, whatever the apply answers.
  const shown = held && held.id === previewId && held.userId === userId ? held : null;
  const heldMs = shown ? Math.min(Math.max(0, workNow().getTime() - shown.shownAt), 86_400_000) : 0;
  const record = (data: Omit<ActivityData<'excel_imported'>, 'preview' | 'heldMs' | 'ms'>) =>
    recordExcel(userId, 'excel_imported', { ...data, preview: shown?.id ?? null, heldMs, ms: Math.round(performance.now() - started) });
  try {
    const answer = await applyHeld(userId, previewId, body);
    await record({ result: 'done', created: answer.created, updated: answer.updated, unchanged: answer.unchanged, ...answer.skipped, nextChecks: answer.nextChecks.count });
    return answer;
  } catch (error) {
    await record({ result: resultOf(error), created: 0, updated: 0, unchanged: 0, conflict: 0, invalid: 0, nextChecks: 0 });
    throw error;
  }
}

async function applyHeld(userId: string, previewId: string, body: ApplyBody) {
  const current = held;
  // Not the preview of this id and this user: nothing is touched, the owner's preview stays.
  if (!current || current.id !== previewId || current.userId !== userId) throw excelRefusal('excel_preview_gone', NOT_FOUND, 404);
  if (current.expiresAt <= workNow().getTime()) {
    held = null;
    throw excelRefusal('excel_preview_gone', NOT_FOUND, 404);
  }
  if (!current.canApply) {
    held = null;
    throw excelRefusal('excel_blocked', BLOCKED_COPY);
  }
  // The choices come first: a missing one leaves the preview where it is, for the page to ask again.
  const firm = current.format === 'firm' ? await firmApplyOf(userId, current.plan.choices, body) : undefined;
  // Taken out of the store: a second apply of the same preview, however fast, finds nothing.
  held = null;
  try {
    const counts = await whileBusy(() => inWork(userId, async (tx, registerId) => {
      const fingerprint = current.format === 'firm' ? await firmFingerprint(tx, registerId) : await stateFingerprint(tx, registerId);
      if (fingerprint !== current.fingerprint) throw excelRefusal('excel_preview_stale', STALE_PREVIEW_COPY);
      const done = await executePlan(tx, userId, registerId, current.plan, firm);
      // The repetition sits on the check's task, and its next day may count from today: neither is in the fingerprint. What was
      // not shown is not written.
      if (JSON.stringify(done.nextChecks) !== JSON.stringify(current.nextChecks)) throw excelRefusal('excel_preview_stale', STALE_PREVIEW_COPY);
      return done;
    }, { timeout: transactionMs(current.plan.ops.length), maxWait: IMPORT_MAX_WAIT_MS }));
    const totals = zeroCounts();
    for (const report of current.plan.reports) for (const key of Object.keys(totals) as Outcome[]) totals[key] += report.counts[key];
    return {
      applied: true as const,
      created: counts.created,
      updated: counts.updated,
      nextChecks: describeNextChecks(counts.nextChecks),
      unchanged: totals.unchanged,
      skipped: { conflict: totals.conflict, invalid: totals.invalid },
      sheets: current.plan.reports.map((report) => ({ id: report.id, name: report.name, ...report.counts })),
    };
  } catch (error) {
    if (error instanceof ImportOpError) throw excelRefusal('excel_row_refused', `Importazione annullata, non è stato scritto nulla. ${describeOpError(error)}`);
    if (isTransactionExpired(error)) throw excelRefusal('excel_import_too_big', TOO_BIG_COPY);
    throw error;
  }
}

// --- The choices of a firm's workbook ---------------------------------------------------------------------------------

const MISSING_CHOICES_COPY = 'Mancano delle scelte: per ogni nome che non è un membro dello studio e per ogni soggetto incerto va indicato che cosa fare.';
const INVALID_CHOICES_COPY = 'Una scelta non è ammessa: un nome composto o uguale a quello di una parte si assegna a un membro o si lascia vuoto.';

/** The spellings the preview gave to the names that are no member, by key: what a member made for one is called. */
function namesOf(choices: Choices | undefined): Map<string, string> {
  return new Map((choices?.people ?? []).map((entry) => [entry.key, entry.name]));
}

/**
 * The apply's body against what the preview left open: every name and every question answered, a name that is composite or a party's
 * never made a member by a click, and each choice held against what the apply would do with it (`settlePeopleChoices`: a member that
 * is gone, a short name that cannot be given). A refusal is a 409 (400 for a member that is not there) and the preview stays held:
 * everything that can be known before the apply runs is refused here, before the preview is taken out of the store.
 */
async function firmApplyOf(userId: string, choices: Choices | undefined, body: ApplyBody): Promise<FirmApply> {
  const people = new Map<string, Decisions['people'] extends ReadonlyMap<string, infer C> ? C : never>();
  for (const choice of body.people ?? []) {
    const { name, ...rest } = choice;
    people.set(nameKey(name), rest as never);
  }
  const subjects = new Map<string, { subjectId: string | null }>();
  for (const choice of body.subjects ?? []) subjects.set(choice.key, { subjectId: choice.subjectId });
  for (const entry of choices?.people ?? []) {
    const choice = people.get(entry.key);
    if (choice === undefined) throw excelRefusal('excel_choices_missing', MISSING_CHOICES_COPY);
    if (entry.reason !== null && choice.action === 'create') throw excelRefusal('excel_choices_invalid', INVALID_CHOICES_COPY);
  }
  for (const entry of choices?.subjects ?? []) {
    const choice = subjects.get(entry.key);
    if (choice === undefined) throw excelRefusal('excel_choices_missing', MISSING_CHOICES_COPY);
    if (choice.subjectId !== null && !entry.candidates.some((candidate) => candidate.id === choice.subjectId)) throw excelRefusal('excel_choices_invalid', INVALID_CHOICES_COPY);
  }
  const settled = (choices?.people.length ?? 0) === 0 ? new Map() : await inWork(userId, (tx) => settlePeopleChoices(tx, choices?.people ?? [], people));
  return firmApply({ people: settled, subjects, dryRun: false }, namesOf(choices));
}
