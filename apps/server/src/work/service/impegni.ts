import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { taskFields, closed } from '../../tasks/fields';
import { dayOfMonth, RECURRENCE_RULE_VALUES } from '../../tasks/recurrence';
import { TaskRecurrenceFrom } from '../../lib/db';
import { completeTask, createTask, getTask, serializeTask, trashTask, updateTaskIn } from '../../tasks/tasks';
import * as v from '../validation';
import { inWork, todayRome } from './common';
import { createEventSchema, doneSchema, getEvent, heldSchema, insertEvent, markDone, markHeld, trashEvent, updateEventIn, updateEventSchema } from './events';
import { createEventTask } from './linkedTasks';
import { liveProceeding, viewEvent, reloadEvent } from './read';
import { dateToDay } from '../../lingo/studyDays';
import { effectiveDay } from '../alarms';

/**
 * The impegno (proposal, docs/superpowers/specs/2026-12-04-agenda-impegni-design.md): one commitment, whether a task, a
 * hearing, a term or a check, entered and edited the same way. It is the `Task` row; a hearing, a term or a check is a task
 * whose event is linked by `Task.workEventId` and flagged `Task.isEventTask` (the task that IS the event, as against the
 * tasks an event generated from the firm's templates). The date of such a task is the event's effective date, kept by
 * `linkedTasks.ts`; its priority, labels, description and assignee are the task's own. A hearing is born at P1.
 *
 * Creation, edit, completion and trash are each one transaction: the event and its task are written together, so a failure
 * leaves both as they were. The impegno's responsible is a name of the firm's list: the event's for a hearing, a term or a
 * check, the task's own for a plain task. Only a check repeats (`events.ts`, `repeatCheck`): a hearing is the court's, a term
 * runs once from the act that starts it.
 *
 * A title may name a client: no message here repeats one.
 */

export const IMPEGNO_KINDS = ['task', 'hearing', 'deadline', 'check'] as const;
export const EVENT_KINDS = ['hearing', 'deadline', 'check'] as const;

const title = v.shortText.refine((value) => value.trim().length > 0, { message: 'Il titolo è obbligatorio.' });
const description = z.string().max(10_000).nullable();
const priority = z.number().int().min(1).max(4);
const labels = z.array(z.string().min(1).max(50)).max(20);
const assigneeId = z.string().min(1).max(64).nullable();
const responsible = v.shortText.nullable();
const recurrence = closed(RECURRENCE_RULE_VALUES, 'Ripetizione non prevista.').nullable();
const recurrenceFrom = z.nativeEnum(TaskRecurrenceFrom, { error: 'Valore non previsto.' });

// A plain task is validated by the very fields `POST /api/tasks` uses (`tasks/fields.ts`): one task model, two doors.
const taskImpegnoSchema = z.object({ kind: z.literal('task'), ...taskFields, responsible }).partial().required({ kind: true, title: true }).strict();
const eventImpegnoSchema = z
  .object({
    kind: z.enum(EVENT_KINDS, { error: 'Tipo di impegno non previsto.' }),
    title,
    practice: v.practiceCode.optional(),
    proceeding: v.proceedingCode.optional(),
    // What the event adds (`createEventSchema`'s own fields: date, time, origin, rule, mode, peremptory, noticeDays…).
    event: z.record(z.string(), z.unknown()).optional(),
    description: description.optional(),
    priority: priority.optional(),
    labels: labels.optional(),
    assigneeId: assigneeId.optional(),
    responsible: responsible.optional(),
    recurrence: recurrence.optional(),
    recurrenceFrom: recurrenceFrom.optional(),
  })
  .strict();

export const createImpegnoSchema = z.union([taskImpegnoSchema, eventImpegnoSchema], { error: 'Tipo di impegno non previsto.' });
export type CreateImpegnoInput = z.infer<typeof createImpegnoSchema>;
type EventImpegnoInput = z.infer<typeof eventImpegnoSchema>;

/** The priority a kind is born with when the client names none: a hearing is P1 (Luca, 4 Dec 2026); a peremptory term too. */
export function defaultPriority(kind: string, peremptory: boolean): number {
  return kind === 'hearing' || peremptory ? 1 : 4;
}

const NO_REPEAT: Record<string, string> = {
  hearing: 'Un’udienza non si ripete: la fissa il giudice. Per una nuova udienza, crearla o fissare la prossima quando questa è tenuta.',
  deadline: 'Un termine non si ripete: si calcola una volta dall’atto che lo fa decorrere. Per un controllo periodico usare una verifica.',
};

/** Hearings and terms refuse a repetition, with the reason (the web does not offer it for them); a check takes it. */
function assertRepeats(kind: string, rule: string | null | undefined): void {
  if (rule && NO_REPEAT[kind]) throw new AppError(400, NO_REPEAT[kind]);
}

/** The task of a plain impegno, or the pair of an event impegno. */
export async function createImpegno(userId: string, input: CreateImpegnoInput) {
  if (input.kind === 'task') {
    const { kind: _kind, ...rest } = input;
    const task = await createTask(userId, rest as never);
    return { task: serializeTask(task), event: null };
  }
  return createEventImpegno(userId, input);
}

async function createEventImpegno(userId: string, input: EventImpegnoInput) {
  if (input.proceeding === undefined && input.practice === undefined) throw new AppError(400, 'Indicare il procedimento (o la pratica che ne ha uno solo).');
  assertRepeats(input.kind, input.recurrence);

  return inWork(userId, async (tx, registerId) => {
    let proceeding;
    if (input.proceeding !== undefined) {
      proceeding = await liveProceeding(tx, registerId, input.proceeding);
      if (input.practice !== undefined && proceeding.practice.code !== input.practice) throw new AppError(400, 'Il procedimento non è di questa pratica.');
    } else {
      const own = await tx.workProceeding.findMany({ where: { registerId, deletedAt: null, practice: { code: input.practice, deletedAt: null } }, include: { practice: true }, take: 2 });
      if (own.length === 0) throw new AppError(404, 'Questa pratica non ha procedimenti.');
      if (own.length > 1) throw new AppError(400, 'La pratica ha più procedimenti: indicare quale.');
      proceeding = own[0];
    }
    const eventInput = createEventSchema.parse({ ...input.event, proceeding: proceeding.code, title: input.title, type: input.kind, ...(input.responsible === undefined ? {} : { responsible: input.responsible }) });
    const row = await insertEvent(tx, registerId, proceeding, eventInput);
    const first = effectiveDay(row);
    if (input.recurrence && first === null) throw new AppError(400, 'Una verifica che si ripete ha bisogno di una data.');
    const task = await createEventTask(tx, userId, row, proceeding.practice.dossierId, {
      title: input.title,
      description: input.description ?? null,
      priority: input.priority ?? defaultPriority(input.kind, row.peremptory),
      labels: input.labels ?? [],
      assigneeId: input.assigneeId ?? null,
      ...(input.recurrence
        ? { recurrence: input.recurrence, recurrenceFrom: input.recurrenceFrom ?? 'pianificata', recurrenceDay: first === null ? null : dayOfMonth(first) }
        : {}),
    });
    return { task: serializeTask(task as never), event: await viewEvent(tx, await reloadEvent(tx, row.id), todayRome()) };
  });
}

export const updateImpegnoSchema = z
  .object({
    description: description.optional(),
    priority: priority.optional(),
    labels: labels.optional(),
    assigneeId: assigneeId.optional(),
    responsible: responsible.optional(),
    title: title.optional(),
    plannedDate: v.day.nullable().optional(),
    plannedTime: v.time.nullable().optional(),
    dueDate: v.day.nullable().optional(),
    dueTime: v.time.nullable().optional(),
    dossierId: z.string().min(1).max(64).nullable().optional(),
    dossierItemId: taskFields.dossierItemId.optional(),
    parentId: taskFields.parentId.optional(),
    origin: taskFields.origin.optional(),
    recurrence: recurrence.optional(),
    recurrenceFrom: recurrenceFrom.optional(),
    // The event's fields (`updateEventSchema`, with its `version`): date, rule, origin, time, mode, peremptory…
    event: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/** The event task of the impegno, or null for a plain task; the event's code, type and version with it. */
async function linkOf(userId: string, taskId: string) {
  const found = await inWork(userId, (tx) => tx.task.findFirst({ where: { id: taskId, userId }, include: { workEvent: true } }));
  if (!found) throw new AppError(404, 'Compito non trovato.');
  return found.isEventTask && found.workEvent ? { code: found.workEvent.code, type: found.workEvent.type, version: found.workEvent.version } : null;
}

/**
 * One edit, one transaction: the event's fields (they move the date) and the task's own. A failure anywhere leaves both as they
 * were. For a hearing, a term or a check the date, the dossier and the due date are the event's (a task date sent for it is a
 * 409); the title, the responsible and the date go to the event, the priority, labels, description and repetition to its task.
 * Returns the impegno.
 */
export async function updateImpegno(userId: string, id: string, input: z.infer<typeof updateImpegnoSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const found = await tx.task.findFirst({ where: { id, userId, deletedAt: null }, include: { workEvent: true } });
    if (!found) throw new AppError(404, 'Compito non trovato.');
    const event = found.isEventTask ? found.workEvent : null;
    const { event: eventInput, plannedDate, plannedTime, dueDate, dueTime, dossierId, responsible: who, recurrence: rule, ...own } = input;

    if (!event) {
      if (eventInput !== undefined) throw new AppError(400, 'Un compito semplice non ha dati di evento.');
      const task = await updateTaskIn(tx as never, userId, id, { ...own, ...(who === undefined ? {} : { responsible: who }), ...(rule === undefined ? {} : { recurrence: rule }), ...(plannedDate === undefined ? {} : { plannedDate }), ...(plannedTime === undefined ? {} : { plannedTime }), ...(dueDate === undefined ? {} : { dueDate }), ...(dueTime === undefined ? {} : { dueTime }), ...(dossierId === undefined ? {} : { dossierId }) } as never);
      return { task: serializeTask(task), event: null };
    }

    if (plannedDate !== undefined || plannedTime !== undefined || dueDate !== undefined || dueTime !== undefined) {
      throw new AppError(409, 'La data di un’udienza, di un termine o di una verifica è quella dell’evento: cambiarla nell’evento.');
    }
    if ((dossierId !== undefined && dossierId !== found.dossierId) || own.dossierItemId !== undefined || own.parentId !== undefined || own.origin !== undefined) {
      throw new AppError(409, 'La pratica di un’udienza, di un termine o di una verifica è quella del suo procedimento.');
    }
    assertRepeats(event.type, rule);
    if (rule && !found.plannedDate) throw new AppError(400, 'Una verifica che si ripete ha bisogno di una data.');

    // The event: its own fields and the ones the impegno names for it (title, responsible), one write at the version read.
    const patch: Record<string, unknown> = { ...(own.title === undefined ? {} : { title: own.title }), ...(who === undefined ? {} : { responsible: who }), ...eventInput };
    let view = null;
    if (Object.keys(patch).some((key) => key !== 'version')) {
      view = await updateEventIn(tx, userId, registerId, event.code, updateEventSchema.parse({ version: event.version, ...patch }));
    }
    // The task: what it keeps of its own. The date and the dossier are never written here (the event's `syncLinkedDueDates`).
    const data: Record<string, unknown> = {};
    for (const key of ['title', 'description', 'priority', 'labels', 'assigneeId', 'recurrenceFrom'] as const) if (own[key] !== undefined) data[key] = own[key];
    if (rule !== undefined) {
      data.recurrence = rule;
      data.recurrenceDay = rule && found.plannedDate ? dayOfMonth(dateToDay(found.plannedDate)) : null;
    }
    const task = Object.keys(data).length > 0 ? await tx.task.update({ where: { id }, data: data as never }) : await tx.task.findUniqueOrThrow({ where: { id } });
    return { task: serializeTask(task as never), event: view ?? (await viewEvent(tx, await reloadEvent(tx, event.id), todayRome())) };
  });
}

/** A task completes as ever; a term or check is marked done, a hearing held (its outcome is asked as the event asks it): the event closes its own task. */
export async function completeImpegno(userId: string, id: string, input: { plannedDate?: string | null; forever?: boolean; event?: Record<string, unknown> }) {
  const link = await linkOf(userId, id);
  if (!link) {
    const result = await completeTask(userId, id, input.plannedDate ?? undefined, new Date(), input.forever ?? false);
    return { ...result, task: serializeTask(result.task) };
  }
  const closed = link.type === 'hearing'
    ? await markHeld(userId, link.code, heldSchema.parse({ version: link.version, ...input.event }))
    : await markDone(userId, link.code, doneSchema.parse({ version: link.version, status: 'done', date: todayRome(), ...input.event }));
  return { task: serializeTask(await getTask(userId, id)), event: closed };
}

/** To the trash: the event, and its task with it (one transaction, in `trashEvent`). */
export async function trashImpegno(userId: string, id: string) {
  const link = await linkOf(userId, id);
  if (link) {
    await trashEvent(userId, link.code, link.version);
    return { id, deletedAt: new Date().toISOString(), event: link.code };
  }
  const result = await trashTask(userId, id);
  return { id, deletedAt: result.deletedAt, event: null };
}

/** An impegno read: its task, and its event for a hearing, a term or a check. */
export async function readImpegno(userId: string, id: string) {
  const link = await linkOf(userId, id);
  const task = await getTask(userId, id);
  return { task: serializeTask(task), event: link ? await getEvent(userId, link.code) : null };
}
