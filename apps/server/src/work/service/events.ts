import { z } from 'zod';
import { nextOccurrence, type RecurrenceRule } from '../../tasks/recurrence';
import { dateToDay } from '../../lingo/studyDays';
import type { Prisma, WorkEvent, WorkProceeding } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { isClosingState } from '../alarms';
import { codeWasGiven, nextEventCode } from '../codes';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, todayRome, type WorkTx } from './common';
import { computeEventDate, dependentsOf, loadHolidays, recomputeEvents } from './computation';
import { createEventTask, eventTasksByEvent, moveOpenTasks, syncEventTask, syncLinkedDueDates } from './linkedTasks';
import { ensureOwnTasks } from '../ownTasks';
import { startingPriority } from '../priorities';
import { areasByType } from './lists';
import { assertAssignable } from './people';
import { assertOriginsRestorable, EVENT_INCLUDE, liveEvent, liveProceeding, reloadEvent, viewEvent, viewEvents, type LoadedEvent } from './read';

/**
 * Events (spec §2.4, §4.6): a hearing, a deadline or a check. Its date is written by hand, or computed from another
 * event's hand-written date by a rule, never both, and never from a computed one (spec §10); or it has neither, an event
 * «senza data» as the firm's own register has them (T199), which raises the «Senza data» alert until it is dated. An undated
 * event has no time of day either. Every write is one transaction: the row (version + 1), its change log and the
 * recomputation of the events that start from it.
 */

const fields = {
  title: v.shortText.refine((value) => value.trim().length > 0, { message: 'Il titolo è obbligatorio.' }),
  type: v.closed(v.EVENT_TYPES, 'Tipo di evento non previsto.'),
  time: v.time.nullable(),
  mode: v.closed(v.EVENT_MODES, 'Modalità non prevista.').nullable(),
  peremptory: z.boolean(),
  // The member who answers for the event; without one, the practice's responsible does (spec 2026-12-03 §3.3).
  responsibleMemberId: v.uuid.nullable(),
  noticeDays: z.number().int({ message: 'I giorni di preavviso sono un numero intero.' }).min(0, { message: 'I giorni di preavviso non possono essere negativi.' }).max(365, { message: 'Troppi giorni di preavviso.' }).nullable(),
  toVerify: z.boolean(),
  notes: v.longText.nullable(),
  channel: v.closed(v.EVENT_CHANNELS, 'Canale non previsto.').nullable(),
  receivedAtTime: v.time.nullable(),
  expectedAmountCents: v.cents.nullable(),
  paidAmountCents: v.cents.nullable(),
  recheckOn: v.day.nullable(),
  hearingOutcome: v.longText.nullable(),
  doneDate: v.day.nullable(),
  receiptsComplete: z.boolean(),
  receiptsAnomaly: z.boolean(),
  receiptsArchived: z.boolean(),
  receiptsArchivedOn: v.day.nullable(),
};

export const XOR_COPY = 'Un evento ha una data scritta a mano oppure si calcola da un altro evento con una regola: non entrambe.';
const COMPUTED_ORIGIN_COPY = 'Un termine non si calcola da un evento a sua volta calcolato: scrivere a mano la data di quello di partenza.';
const UNDATED_ORIGIN_COPY = 'Un termine non si calcola da un evento senza data: scrivere prima la data di quello di partenza.';
const UNDATED_ORIGIN_OF_OTHERS_COPY = 'Altri eventi si calcolano da questo: non può restare senza data.';
const RULE_PAIR_COPY = 'Un evento calcolato indica la regola e l’evento di partenza.';
const REPEAT_NEEDS_DATE_COPY = 'Una verifica che si ripete ha bisogno di una data.';
const TIME_COPY = "L'ora si indica solo con una data scritta a mano.";

export const createEventSchema = z
  .object({
    ...fields,
    proceeding: v.proceedingCode,
    date: v.day,
    origin: v.eventCode,
    rule: v.ruleCode,
    status: v.closed(['to_do', 'draft'], 'Stato non previsto.'),
  })
  .partial()
  .required({ proceeding: true, title: true, type: true })
  .strict()
  // Neither is an undated event (T199): only both is refused.
  .refine((input) => input.date === undefined || input.origin === undefined, { message: XOR_COPY })
  .refine((input) => (input.origin === undefined) === (input.rule === undefined), { message: RULE_PAIR_COPY })
  .refine((input) => input.time === undefined || input.time === null || input.date !== undefined, { message: TIME_COPY });

export const updateEventSchema = z
  .object({
    ...fields,
    date: v.day.nullable(),
    origin: v.eventCode.nullable(),
    rule: v.ruleCode.nullable(),
    manualOverride: v.day.nullable(),
    status: v.closed(['to_do', 'draft', 'done', 'filed', 'accepted', 'not_due'], 'Stato non previsto: «tenuta» e «rinviata» si impostano con le azioni.'),
    version: v.version,
  })
  .partial()
  .required({ version: true })
  .strict();

export const eventQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  proceeding: v.proceedingCode.optional(),
  status: v.closed(v.EVENT_STATUSES, 'Stato non previsto.').optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

type CreateEventInput = z.infer<typeof createEventSchema>;

/** What changes the date of the events that start from this one. */
const ORIGIN_FIELDS = ['date', 'channel', 'receivedAtTime'];
/** What changes the event's own effective date, and so the due date of the tasks it generated (spec §2.8). */
const DATE_FIELDS = ['date', 'manualOverride', 'computedDate'];

/** The rows an event's computation needs: its origin (hand-written date, same practice) and its rule. */
async function resolveComputation(tx: WorkTx, registerId: string, practiceId: string, originCode: string, ruleCode: string) {
  const origin = await tx.workEvent.findFirst({ where: { registerId, code: originCode, deletedAt: null, proceeding: { practiceId, deletedAt: null } } });
  if (!origin) throw new AppError(400, 'Evento di partenza non trovato in questa pratica.');
  if (origin.originEventId !== null) throw new AppError(400, COMPUTED_ORIGIN_COPY);
  if (origin.date === null) throw new AppError(400, UNDATED_ORIGIN_COPY);
  const rule = await tx.workRule.findFirst({ where: { code: ruleCode, deletedAt: null } });
  if (!rule) throw new AppError(400, 'Regola non trovata.');
  return { origin, rule };
}

function computeOrRefuse(input: Parameters<typeof computeEventDate>[0]): { day: string; computedBy: string } {
  const result = computeEventDate(input);
  if (!result.ok) throw new AppError(400, result.refused);
  return { day: result.day, computedBy: result.computedBy };
}

/** Writes a new event of the proceeding, hand-dated, computed or undated, and logs it. `wantedCode` is a code the caller brings (the import). */
export async function insertEvent(tx: WorkTx, registerId: string, proceeding: WorkProceeding, input: CreateEventInput, wantedCode?: string): Promise<LoadedEvent> {
  const { proceeding: _proceeding, origin: originCode, rule: ruleCode, date, ...rest } = input;
  if (wantedCode !== undefined) {
    if (!v.EVENT_CODE.test(wantedCode)) throw new AppError(400, 'Codice evento non valido (esempio: E-0001).');
    if (await codeWasGiven(tx, registerId, 'event', wantedCode)) throw new AppError(409, 'Questo codice è già stato usato.');
  }
  const code = wantedCode ?? (await nextEventCode(tx, registerId));
  const data: Prisma.WorkEventUncheckedCreateInput = { ...rest, registerId, proceedingId: proceeding.id, code };
  if (date !== undefined) {
    data.date = date;
  } else if (originCode !== undefined) {
    const { origin, rule } = await resolveComputation(tx, registerId, proceeding.practiceId, originCode as string, ruleCode as string);
    const computed = computeOrRefuse({ origin, rule, proceeding, holidays: await loadHolidays(tx) });
    Object.assign(data, { originEventId: origin.id, ruleCode: rule.code, computedDate: computed.day, computedBy: computed.computedBy });
  }
  const row = await tx.workEvent.create({ data });
  const { originEventId: _origin, ...logged } = data;
  await logChanges(tx, registerId, 'event', code, null, { ...logged, proceedingId: undefined, registerId: undefined, origin: originCode ?? null });
  return reloadEvent(tx, row.id);
}

export function createEvent(userId: string, input: CreateEventInput) {
  return inWork(userId, (tx, registerId) => createEventIn(tx, userId, registerId, input));
}

/**
 * `createEvent` inside the caller's transaction, answering the event as the page reads it. `wantedCode` is a code the caller
 * brings: it must be an event code and never one that was given before.
 */
export async function createEventIn(tx: WorkTx, userId: string, registerId: string, input: CreateEventInput, wantedCode?: string) {
  return viewEvent(tx, await createEventRowIn(tx, userId, registerId, input, wantedCode), todayRome());
}

/**
 * The write of `createEventIn` without the answer: the event made, with its own task (the impegno) as for any event. The import
 * makes thousands in one transaction and answers none of them, so it does not pay for the page's view of each (five queries
 * an event). `positions` is the caller's own count of the next task position of each dossier (`createEventTask`).
 */
export async function createEventRowIn(tx: WorkTx, userId: string, registerId: string, input: CreateEventInput, wantedCode?: string, positions?: Map<string | null, number>) {
  const proceeding = await liveProceeding(tx, registerId, input.proceeding);
  await assertAssignable(tx, input.responsibleMemberId, null);
  const row = await insertEvent(tx, registerId, proceeding, input, wantedCode);
  // Whichever door an event comes through, it has the task that IS it (the impegno): old and new events behave alike.
  await createEventTask(tx, userId, row, proceeding.practice.dossierId, { title: row.title, description: null, priority: startingPriority(row.type, row.peremptory), labels: [], assigneeId: null }, positions);
  return row;
}

export function listEvents(userId: string, query: z.infer<typeof eventQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const where: Prisma.WorkEventWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null };
    if (query.status) where.status = query.status;
    where.proceeding = { deletedAt: null, ...(query.proceeding ? { code: query.proceeding } : {}), practice: { deletedAt: null, ...(query.practice ? { code: query.practice } : {}) } };
    const rows = await tx.workEvent.findMany({ where, include: EVENT_INCLUDE, orderBy: { code: 'asc' } });
    return viewEvents(tx, rows, todayRome());
  });
}

export function getEvent(userId: string, code: string) {
  return inWork(userId, async (tx, registerId) => viewEvent(tx, await liveEvent(tx, registerId, code), todayRome()));
}

/**
 * What a write of an event says of the next check it made, and, for a caller that closes many checks in one transaction (the
 * import), where that check takes its code and its place from: `nextCode` gives a code never given before.
 */
export type NextCheckOut = { nextCheck?: string | null; nextCode?: () => Promise<string>; positions?: Map<string | null, number> };

/**
 * The one way an existing event is written: the fields that changed (version + 1, refused as 409 when the row moved), one
 * change log row each, and, when its date, channel or receipt time changed, the events that start from it recomputed; when
 * its effective date may have changed, the tasks it generated take the new due date, in the same transaction.
 * `origin` is the origin's code when `originEventId` is among the fields: the log names the code, not the id.
 */
export async function writeEvent(tx: WorkTx, userId: string, registerId: string, row: LoadedEvent, data: Record<string, unknown>, origin?: string | null, out?: NextCheckOut): Promise<LoadedEvent> {
  const diff = changedFields(row, data);
  if (Object.keys(diff).length === 0) return row;
  assertUpdated((await tx.workEvent.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } as Prisma.WorkEventUpdateManyMutationInput })).count);
  const { originEventId, ...loggedDiff } = diff;
  await logChanges(tx, registerId, 'event', row.code, { ...row, origin: row.originEvent?.code ?? null }, originEventId === undefined ? loggedDiff : { ...loggedDiff, origin: origin ?? null });
  if (DATE_FIELDS.some((field) => field in diff)) await syncLinkedDueDates(tx, [row.id]);
  // The title is the event's: its own task says the same.
  if ('title' in diff) await tx.task.updateMany({ where: { workEventId: row.id, isEventTask: true }, data: { title: String(diff.title) } });
  // The event's own task closes with it and opens with it; a postponed hearing hands it on to the new one (`postponeHearing`).
  if ('status' in diff && diff.status !== 'postponed') {
    const closing = isClosingState(String(diff.status));
    await syncEventTask(tx, row.id, { closed: closing });
    // Open again: a hearing that had been postponed handed its task on, so it gets one of its own.
    if (!closing) await ensureOwnTasks(tx, [row.id]);
    // A check that repeats gives the next one however it is closed (the route «done», a recheck, an edit of its state).
    if (closing && diff.status !== 'not_due' && !isClosingState(row.status)) {
      const next = await repeatCheck(tx, userId, registerId, row, typeof diff.doneDate === 'string' ? diff.doneDate : (row.doneDate ?? todayRome()), out);
      if (out) out.nextCheck = next;
    }
  }
  if (ORIGIN_FIELDS.some((field) => field in diff)) await recomputeEvents(tx, await dependentsOf(tx, userId, [row.id]));
  return reloadEvent(tx, row.id);
}

export function updateEvent(userId: string, code: string, input: z.infer<typeof updateEventSchema>) {
  return inWork(userId, (tx, registerId) => updateEventIn(tx, userId, registerId, code, input));
}

/** `updateEvent` inside a transaction the caller opened: the impegno's edit writes the event and its task in one. */
export async function updateEventIn(tx: WorkTx, userId: string, registerId: string, code: string, input: z.infer<typeof updateEventSchema>) {
  {
    const row = await liveEvent(tx, registerId, code);
    assertVersion(row.version, input.version);
    const { version: _version, origin: originInput, rule: ruleInput, ...patch } = input;
    await assertAssignable(tx, patch.responsibleMemberId, row.responsibleMemberId);
    const finalDate = patch.date !== undefined ? patch.date : row.date;
    const finalRule = ruleInput !== undefined ? ruleInput : row.ruleCode;
    const originCode = originInput !== undefined ? originInput : (row.originEvent?.code ?? null);
    if (originCode === row.code) throw new AppError(400, XOR_COPY);
    // Not both (a date and an origin); neither is an undated event. The rule goes with the origin.
    if (finalDate !== null && originCode !== null) throw new AppError(400, XOR_COPY);
    // (A rule on a hand-dated event asks for both ways of dating: said so.)
    if ((originCode === null) !== (finalRule === null)) throw new AppError(400, finalDate !== null ? XOR_COPY : RULE_PAIR_COPY);

    const data: Record<string, unknown> = { ...patch };
    let loggedOrigin: string | null = row.originEvent?.code ?? null;
    if (originCode === null) {
      // Hand-written: nothing computed is kept, and no override can stand without a computation.
      if (patch.manualOverride !== undefined && patch.manualOverride !== null) throw new AppError(400, 'Una data scritta a mano su un evento calcolato richiede che sia calcolato.');
      if (finalDate === null) {
        // Undated: no time of day, and no event may start from it.
        if ((patch.time !== undefined ? patch.time : row.time) !== null) throw new AppError(400, TIME_COPY);
        if (row.date !== null && await tx.workEvent.count({ where: { originEventId: row.id, deletedAt: null } }) > 0) throw new AppError(400, UNDATED_ORIGIN_OF_OTHERS_COPY);
        // A check that repeats gives the next one on a date: without one its series would end silently (`repeatCheck`).
        if (await tx.task.count({ where: { workEventId: row.id, isEventTask: true, deletedAt: null, recurrence: { not: null } } }) > 0) throw new AppError(400, REPEAT_NEEDS_DATE_COPY);
      }
      Object.assign(data, { originEventId: null, ruleCode: null, computedDate: null, computedBy: null, manualOverride: null });
    } else {
      if (await tx.workEvent.count({ where: { originEventId: row.id, deletedAt: null } }) > 0) throw new AppError(400, 'Altri eventi si calcolano da questo: non può essere calcolato a sua volta.');
      if (patch.time !== undefined && patch.time !== null) throw new AppError(400, TIME_COPY);
      const inputsChanged = originInput !== undefined || ruleInput !== undefined || row.originEventId === null;
      if (inputsChanged) {
        const { origin, rule } = await resolveComputation(tx, registerId, row.proceeding.practiceId, originCode, finalRule as string);
        const computed = computeOrRefuse({ origin, rule, proceeding: row.proceeding, holidays: await loadHolidays(tx) });
        Object.assign(data, { originEventId: origin.id, ruleCode: rule.code, computedDate: computed.day, computedBy: computed.computedBy, date: null, time: null });
        loggedOrigin = origin.code;
      }
    }
    const written = await writeEvent(tx, userId, registerId, row, data, loggedOrigin);
    return viewEvent(tx, written, todayRome());
  }
}

/** An event goes to the trash unless another live event is computed from it. */
export function trashEvent(userId: string, code: string, version: number) {
  return inWork(userId, (tx, registerId) => trashEventIn(tx, registerId, code, version));
}

/** `trashEvent` in a transaction that is already open: the impegno's trash is one write with it. */
export async function trashEventIn(tx: WorkTx, registerId: string, code: string, version: number) {
  const row = await liveEvent(tx, registerId, code);
  assertVersion(row.version, version);
  if (await tx.workEvent.count({ where: { originEventId: row.id, deletedAt: null } }) > 0) {
    throw new AppError(409, 'Altri eventi si calcolano da questo: eliminarli o cambiarli prima.');
  }
  const deletedAt = new Date();
  assertUpdated((await tx.workEvent.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
  await logChanges(tx, registerId, 'event', code, row, { deletedAt });
  await syncEventTask(tx, row.id, { trashed: true });
  return { code, version: row.version + 1 };
}

export function restoreEvent(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workEvent.findFirst({ where: { registerId, code, deletedAt: { not: null } }, include: EVENT_INCLUDE });
    if (!row) throw new AppError(404, 'Evento non trovato.');
    if (row.proceeding.deletedAt !== null || row.proceeding.practice.deletedAt !== null) throw new AppError(409, 'Il procedimento è nel cestino: ripristinare prima quello.');
    if (row.originEventId !== null) {
      await assertOriginsRestorable(tx, [row], new Set());
    }
    assertVersion(row.version, version);
    assertUpdated((await tx.workEvent.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'event', code, row, { deletedAt: null });
    await syncEventTask(tx, row.id, { trashed: false });
    // Long in the trash, the planner may have emptied its task away: it gets one again.
    await ensureOwnTasks(tx, [row.id]);
    await recomputeEvents(tx, [await tx.workEvent.findUniqueOrThrow({ where: { id: row.id } })]);
    return viewEvent(tx, await reloadEvent(tx, row.id), todayRome());
  });
}

// --- Actions (spec §7.2) --------------------------------------------------------------------------------------

export const doneSchema = z
  .object({ version: v.version, status: v.closed(['done', 'filed', 'accepted', 'not_due'], 'Stato non previsto.'), date: v.day.optional() })
  .strict()
  .refine((input) => input.status === 'not_due' || input.date !== undefined, { message: 'Indicare la data.' });
export const heldSchema = z
  .object({
    version: v.version,
    outcome: v.longText.optional(),
    nextHearing: z.object({ date: v.day, time: v.time.optional(), title: fields.title.optional(), mode: fields.mode.optional() }).strict().optional(),
  })
  .strict();
export const postponeSchema = z.object({ version: v.version, date: v.day, time: v.time.optional(), follow: z.array(v.eventCode).max(500).optional() }).strict();
export const recheckSchema = z
  .object({ version: v.version, recheckOn: v.day.optional(), close: z.literal(true).optional() })
  .strict()
  .refine((input) => (input.recheckOn !== undefined) !== (input.close !== undefined), { message: 'Indicare la nuova data oppure chiudere.' });
export const paymentSchema = z.object({ version: v.version, date: v.day, amount: v.cents.min(1, { message: "L'importo deve essere maggiore di zero." }), full: z.boolean() }).strict();

/** A closed event cannot take an action that closes or moves it again: reopen it first (409). */
function assertOpen(row: LoadedEvent): void {
  if (isClosingState(row.status)) throw new AppError(409, "L'evento è già chiuso: riaprirlo prima.");
}

export function markDone(userId: string, code: string, input: z.infer<typeof doneSchema>) {
  return inWork(userId, (tx, registerId) => markDoneIn(tx, userId, registerId, code, input));
}

/** `markDone` in a transaction that is already open: the impegno's completion is one write with it. */
export async function markDoneIn(tx: WorkTx, userId: string, registerId: string, code: string, input: z.infer<typeof doneSchema>) {
  const row = await liveEvent(tx, registerId, code);
  assertVersion(row.version, input.version);
  if (row.type === 'hearing' && input.status !== 'not_due') throw new AppError(400, 'Un’udienza si chiude come «tenuta» o «rinviata».');
  if (row.status === 'postponed' || row.status === 'held') throw new AppError(409, "L'evento è già chiuso: riaprirlo prima.");
  const out: { nextCheck?: string | null } = {};
  const closed = await writeEvent(tx, userId, registerId, row, { status: input.status, ...(input.date === undefined ? {} : { doneDate: input.date }) }, undefined, out);
  return { ...(await viewEvent(tx, closed, todayRome())), nextCheck: out.nextCheck ?? null };
}

/**
 * A check that repeats (the one kind of impegno that may: a hearing is the court's, a term runs once from the act that starts
 * it, a check is the lawyer's own periodic look): closed, it gives the next one. The rule sits on the check's own task
 * (`Task.recurrence`), the next date is the planner's (`nextOccurrence`), and the rule moves to the new check's task, so the
 * series has one open check at a time. Returns the new check's code.
 */
async function repeatCheck(tx: WorkTx, userId: string, registerId: string, row: LoadedEvent, doneOn: string, from: NextCheckOut = {}): Promise<string | null> {
  if (row.type !== 'check') return null;
  const own = await tx.task.findFirst({ where: { workEventId: row.id, isEventTask: true, deletedAt: null } });
  if (!own?.recurrence || !own.plannedDate) return null;
  const next = nextOccurrence(own.recurrence as RecurrenceRule, own.recurrenceFrom, dateToDay(own.plannedDate), doneOn, own.recurrenceDay ?? undefined);
  const created = await insertEvent(tx, registerId, row.proceeding, {
    proceeding: row.proceeding.code,
    type: 'check',
    title: row.title,
    date: next,
    ...(row.time === null ? {} : { time: row.time }),
    responsibleMemberId: row.responsibleMemberId,
    noticeDays: row.noticeDays,
  }, await from.nextCode?.());
  await createEventTask(tx, userId, created, row.proceeding.practice.dossierId, {
    title: created.title,
    description: own.description,
    priority: own.priority,
    labels: (own.labels ?? []) as string[],
    // Who answers is the event's responsible, one place: the task names nobody of its own.
    assigneeId: null,
    recurrence: own.recurrence,
    recurrenceFrom: own.recurrenceFrom,
    recurrenceDay: own.recurrenceDay,
  }, from.positions);
  // The series goes on in the new check: this one, closed, no longer repeats (reopened, it would double the series).
  await tx.task.update({ where: { id: own.id }, data: { recurrence: null } });
  return created.code;
}

/**
 * A hearing held. The outcome is required for a judicial hearing (spec §7.2): a proceeding whose type's area is
 * «judicial», or whose type has no area in the firm's list (an empty list must not make the rule vanish); only a type
 * the firm placed in another area is spared it. A next hearing may be created with it.
 */
export function markHeld(userId: string, code: string, input: z.infer<typeof heldSchema>) {
  return inWork(userId, (tx, registerId) => markHeldIn(tx, userId, registerId, code, input));
}

/** `markHeld` in a transaction that is already open: the impegno's completion is one write with it. */
export async function markHeldIn(tx: WorkTx, userId: string, registerId: string, code: string, input: z.infer<typeof heldSchema>) {
  const row = await liveEvent(tx, registerId, code);
  assertVersion(row.version, input.version);
  if (row.type !== 'hearing') throw new AppError(400, 'Solo un’udienza può essere tenuta.');
  assertOpen(row);
  const area = row.proceeding.type === null ? undefined : (await areasByType(tx)).get(row.proceeding.type);
  const outcome = input.outcome?.trim() ? input.outcome : null;
  if (outcome === null && (area === undefined || area === 'judicial')) throw new AppError(400, "Per un'udienza giudiziale serve l'esito.");
  const held = await writeEvent(tx, userId, registerId, row, { status: 'held', hearingOutcome: outcome ?? row.hearingOutcome });
  const today = todayRome();
  let next = null;
  if (input.nextHearing) {
    const { date, time, title, mode } = input.nextHearing;
    const created = await insertEvent(tx, registerId, row.proceeding, {
      proceeding: row.proceeding.code,
      type: 'hearing',
      title: title ?? row.title,
      date,
      ...(time === undefined ? {} : { time }),
      mode: mode === undefined ? (row.mode as CreateEventInput['mode']) : mode,
      // The next hearing is the same member's, whatever became of him since: a hearing does not lose who had it.
      responsibleMemberId: row.responsibleMemberId,
      noticeDays: row.noticeDays,
    });
    // The next hearing has a task of its own, as every event: with what the lawyer set on this one's, when it has one.
    const own = (await eventTasksByEvent(tx, [row.id])).get(row.id);
    const task = own ? await tx.task.findUniqueOrThrow({ where: { id: own.id } }) : null;
    await createEventTask(tx, userId, created, row.proceeding.practice.dossierId, {
      title: created.title,
      description: task?.description ?? null,
      priority: task?.priority ?? startingPriority(created.type, created.peremptory),
      labels: (task?.labels ?? []) as string[],
      assigneeId: null,
    });
    next = await viewEvent(tx, created, today);
  }
  return { event: await viewEvent(tx, held, today), nextHearing: next };
}

/**
 * A hearing postponed (spec §4.6): the old one becomes «Rinviata», a new hearing is created on the new date, and each
 * open event computed from the old one that is in the list moves to the new one and is recomputed. The list is, by
 * default, the events whose rule has `followsPostponement`; the client may send its own (`follow`), which the lawyer
 * chose after seeing the default. The open tasks of the old hearing move to the new one with its date (spec §2.8).
 */
export function postponeHearing(userId: string, code: string, input: z.infer<typeof postponeSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveEvent(tx, registerId, code);
    assertVersion(row.version, input.version);
    if (row.type !== 'hearing') throw new AppError(400, 'Solo un’udienza può essere rinviata.');
    assertOpen(row);
    const dependents = (await dependentsOf(tx, userId, [row.id])).filter((event) => !isClosingState(event.status));
    const rules = new Map((await tx.workRule.findMany({ where: { code: { in: dependents.map((event) => event.ruleCode as string) } } })).map((rule) => [rule.code, rule]));
    const dependentCodes = new Set(dependents.map((event) => event.code));
    if (input.follow?.some((followed) => !dependentCodes.has(followed))) throw new AppError(400, 'Un evento indicato non si calcola da questa udienza.');
    const follow = new Set(input.follow ?? dependents.filter((event) => rules.get(event.ruleCode as string)?.followsPostponement).map((event) => event.code));

    const old = await writeEvent(tx, userId, registerId, row, { status: 'postponed' });
    const created = await insertEvent(tx, registerId, row.proceeding, {
      proceeding: row.proceeding.code,
      type: 'hearing',
      title: row.title,
      date: input.date,
      ...(input.time === undefined ? {} : { time: input.time }),
      mode: row.mode as CreateEventInput['mode'],
      responsibleMemberId: row.responsibleMemberId,
      noticeDays: row.noticeDays,
      peremptory: row.peremptory,
      toVerify: row.toVerify,
    });
    // The tasks still to do follow the hearing to its new date; the done ones stay with the one they were for.
    await moveOpenTasks(tx, old.id, created.id);
    await syncLinkedDueDates(tx, [created.id]);
    // The hearing's own task went on to the new one; if it had none left, the new one gets its own.
    await ensureOwnTasks(tx, [created.id]);
    const moved: WorkEvent[] = [];
    for (const dependent of dependents.filter((event) => follow.has(event.code))) {
      const current = await tx.workEvent.findUniqueOrThrow({ where: { id: dependent.id } });
      assertUpdated((await tx.workEvent.updateMany({ where: { id: current.id, version: current.version }, data: { originEventId: created.id, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'event', current.code, { origin: row.code }, { origin: created.code });
      moved.push(await tx.workEvent.findUniqueOrThrow({ where: { id: current.id } }));
    }
    await recomputeEvents(tx, moved);
    const today = todayRome();
    return {
      event: await viewEvent(tx, old, today),
      nextHearing: await viewEvent(tx, created, today),
      relinked: moved.map((event) => event.code),
      notRelinked: dependents.filter((event) => !follow.has(event.code)).map((event) => event.code),
    };
  });
}

/** A check looked at again: a new date to look on, or closed. */
export function recheckEvent(userId: string, code: string, input: z.infer<typeof recheckSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveEvent(tx, registerId, code);
    assertVersion(row.version, input.version);
    if (row.type !== 'check') throw new AppError(400, 'Solo un monitoraggio si ricontrolla.');
    assertOpen(row);
    const data = input.close ? { status: 'done', doneDate: todayRome(), recheckOn: null } : { recheckOn: input.recheckOn };
    return viewEvent(tx, await writeEvent(tx, userId, registerId, row, data), todayRome());
  });
}

/** A payment on an instalment: the amount adds to what was paid; a full payment closes the event on its date. */
export function recordPayment(userId: string, code: string, input: z.infer<typeof paymentSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveEvent(tx, registerId, code);
    assertVersion(row.version, input.version);
    if (row.type !== 'deadline') throw new AppError(400, 'Un pagamento si registra su una scadenza.');
    assertOpen(row);
    const paid = (row.paidAmountCents ?? 0) + input.amount;
    const data = input.full ? { paidAmountCents: paid, status: 'done', doneDate: input.date } : { paidAmountCents: paid };
    return viewEvent(tx, await writeEvent(tx, userId, registerId, row, data), todayRome());
  });
}
