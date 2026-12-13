import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import { taskFields, closed } from '../../tasks/fields';
import { dayOfMonth, RECURRENCE_RULE_VALUES } from '../../tasks/recurrence';
import { TaskRecurrenceFrom } from '../../lib/db';
import { completeTask, createTaskIn, serializeTask, trashTask, updateTaskIn } from '../../tasks/tasks';
import type { MemberRef } from '../contract';
import { startingPriority } from '../priorities';
import * as v from '../validation';
import { inWork, todayRome, type WorkTx, STALE_COPY } from './common';
import { createEventSchema, doneSchema, heldSchema, insertEvent, markDoneIn, markHeldIn, trashEventIn, updateEventIn, updateEventSchema } from './events';
import { createEventTask } from './linkedTasks';
import { assertAssignable, loadPeople, memberRef } from './people';
import { liveEvent, livePractice, liveProceeding, viewEvent, reloadEvent } from './read';
import { dateToDay } from '../../lingo/studyDays';
import { effectiveDay } from '../alarms';

/**
 * The impegno (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md): one commitment, whether a task, a hearing, a
 * term or a check, entered and edited the same way. It is the `Task` row; a hearing, a term or a check is a task whose
 * event is linked by `Task.workEventId` and flagged `Task.isEventTask` (the task that IS the event, as against the tasks an
 * event generated from the firm's templates). The date of such a task is the event's effective date, kept by
 * `linkedTasks.ts`; its priority, labels, description and repetition are the task's own. Its starting priority is the
 * kind's (`../priorities`).
 *
 * **Who answers for it is a member of the firm** (spec 2026-12-03 §3.3), written as `responsibleMemberId` and answered as
 * a `MemberRef`: for a hearing, a term or a check the event's own responsible, one place, which the register and the views
 * read; for a plain task the member the task is given to (`Task.workAssigneeMemberId`, with the planner's `assigneeId`
 * when that member has an account). No name is written as text.
 *
 * **Each write is one transaction.** Creation, edit, completion and trash of a hearing, a term or a check write the event
 * and its task together, inside one `inWork`: a failure leaves both as they were. A plain task is the planner's own row:
 * its completion and its trash are the planner's (`tasks/tasks.ts`), each one transaction of its own.
 *
 * Only a check repeats (`events.ts`, `repeatCheck`): a hearing is the court's, a term runs once from the act that starts it.
 * A title may name a client: no message here repeats one.
 */

export const IMPEGNO_KINDS = ['task', 'hearing', 'deadline', 'check'] as const;
export const EVENT_KINDS = ['hearing', 'deadline', 'check'] as const;

const title = v.shortText.refine((value) => value.trim().length > 0, { message: 'Il titolo è obbligatorio.' });
const description = z.string().max(10_000).nullable();
const priority = z.number().int().min(1).max(4);
const labels = z.array(z.string().min(1).max(50)).max(20);
/** The member who answers for the impegno; null: nobody in particular. */
const responsibleMemberId = v.uuid.nullable();
const recurrence = closed(RECURRENCE_RULE_VALUES, 'Ripetizione non prevista.').nullable();
const recurrenceFrom = z.nativeEnum(TaskRecurrenceFrom, { error: 'Valore non previsto.' });

// A plain task is validated by the very fields `POST /api/tasks` uses (`tasks/fields.ts`): one task model, two doors.
// `practice` names the practice by its code, as an event impegno does: the task goes to its dossier (`dossierId`).
const taskImpegnoSchema = z
  .object({ kind: z.literal('task'), ...taskFields, responsibleMemberId, practice: v.practiceCode })
  .partial()
  .required({ kind: true, title: true })
  .strict();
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
    responsibleMemberId: responsibleMemberId.optional(),
    recurrence: recurrence.optional(),
    recurrenceFrom: recurrenceFrom.optional(),
  })
  .strict();

export const createImpegnoSchema = z.union([taskImpegnoSchema, eventImpegnoSchema], { error: 'Tipo di impegno non previsto.' });
export type CreateImpegnoInput = z.infer<typeof createImpegnoSchema>;
type EventImpegnoInput = z.infer<typeof eventImpegnoSchema>;

type TaskRow = Parameters<typeof serializeTask>[0];
type EventView = Awaited<ReturnType<typeof viewEvent>>;

/** An impegno as it is answered: its task, its event for a hearing, a term or a check, and who answers for it. */
async function answer(tx: WorkTx, task: TaskRow, event: EventView | null): Promise<{ task: ReturnType<typeof serializeTask>; event: EventView | null; responsible: MemberRef | null }> {
  const responsible = event ? event.responsible : memberRef(await loadPeople(tx), (task as { workAssigneeMemberId?: string | null }).workAssigneeMemberId ?? null);
  return { task: serializeTask(task), event, responsible };
}

/** Gives a plain task to a member of the firm: the local column, and the planner's own when the member has an account. */
async function assign(tx: WorkTx, taskId: string, memberId: string | null, current: string | null): Promise<TaskRow> {
  await assertAssignable(tx, memberId, current);
  const member = memberId === null ? null : await tx.workMember.findUnique({ where: { id: memberId }, select: { id: true, userId: true } });
  return (await tx.task.update({ where: { id: taskId }, data: { workAssigneeMemberId: member?.id ?? null, assigneeId: member?.userId ?? null } })) as never;
}

const NO_REPEAT: Record<string, string> = {
  hearing: 'Un’udienza non si ripete: la fissa il giudice. Per una nuova udienza, crearla o fissare la prossima quando questa è tenuta.',
  deadline: 'Un termine non si ripete: si calcola una volta dall’atto che lo fa decorrere. Per un controllo periodico usare una verifica.',
};

/** Hearings and terms refuse a repetition, with the reason (the web does not offer it for them); a check takes it. */
function assertRepeats(kind: string, rule: string | null | undefined): void {
  if (rule && NO_REPEAT[kind]) throw new AppError(400, NO_REPEAT[kind]);
}

/** The task of a plain impegno, or the pair of an event impegno: either way one transaction. */
export async function createImpegno(userId: string, input: CreateImpegnoInput) {
  if (input.kind !== 'task') return createEventImpegno(userId, input);
  const { kind: _kind, responsibleMemberId: who, practice, ...rest } = input;
  if (practice !== undefined && rest.dossierId !== undefined) throw new AppError(400, 'Indicare la pratica o il dossier, non entrambi.');
  return inWork(userId, async (tx, registerId) => {
    // A task of a practice is a task of its dossier, as the practice's page writes it.
    const dossierId = practice === undefined ? rest.dossierId : (await livePractice(tx, registerId, practice)).dossierId;
    const task = await createTaskIn(tx as never, userId, { ...rest, ...(dossierId === undefined ? {} : { dossierId }) } as never);
    return answer(tx, who ? await assign(tx, task.id, who, null) : task, null);
  });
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
    // Who answers for a hearing, a term or a check is the event's responsible: one place.
    const eventInput = createEventSchema.parse({ ...input.event, proceeding: proceeding.code, title: input.title, type: input.kind, ...(input.responsibleMemberId === undefined ? {} : { responsibleMemberId: input.responsibleMemberId }) });
    await assertAssignable(tx, eventInput.responsibleMemberId, null);
    const row = await insertEvent(tx, registerId, proceeding, eventInput);
    const first = effectiveDay(row);
    if (input.recurrence && first === null) throw new AppError(400, 'Una verifica che si ripete ha bisogno di una data.');
    const task = await createEventTask(tx, userId, row, proceeding.practice.dossierId, {
      title: input.title,
      description: input.description ?? null,
      priority: input.priority ?? startingPriority(input.kind, row.peremptory),
      labels: input.labels ?? [],
      assigneeId: null,
      ...(input.recurrence
        ? { recurrence: input.recurrence, recurrenceFrom: input.recurrenceFrom ?? 'pianificata', recurrenceDay: first === null ? null : dayOfMonth(first) }
        : {}),
    });
    return answer(tx, task as never, await viewEvent(tx, await reloadEvent(tx, row.id), todayRome()));
  });
}

export const updateImpegnoSchema = z
  .object({
    description: description.optional(),
    priority: priority.optional(),
    labels: labels.optional(),
    responsibleMemberId: responsibleMemberId.optional(),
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

/** What closes an impegno: for a task that repeats the day ticked, for a hearing or a term what the event asks (its outcome, its date). */
export const completeImpegnoSchema = z
  .object({ plannedDate: v.day.nullable().optional(), forever: z.boolean().optional(), event: z.record(z.string(), z.unknown()).optional() })
  .strict();

/** The session's task of an id, in the trash or not, with its event when the task IS one (404 otherwise). */
async function linked(tx: WorkTx, userId: string, taskId: string) {
  const task = await tx.task.findFirst({ where: { id: taskId, userId }, include: { workEvent: true } });
  if (!task) throw new AppError(404, 'Compito non trovato.');
  return { task, event: task.isEventTask && task.workEvent ? task.workEvent : null };
}

/**
 * One edit, one transaction: the event's fields (they move the date) and the task's own. A failure anywhere leaves both as they
 * were. For a hearing, a term or a check the date, the dossier and the due date are the event's (a task date sent for it is a
 * 409); the title, the responsible and the date go to the event, the priority, labels, description and repetition to its task.
 * Returns the impegno.
 */
export async function updateImpegno(userId: string, id: string, input: z.infer<typeof updateImpegnoSchema>, expect?: { assignee: string | null }) {
  return inWork(userId, async (tx, registerId) => {
    const { task: found, event } = await linked(tx, userId, id);
    if (found.deletedAt !== null) throw new AppError(404, 'Compito non trovato.');
    // A caller that read the task (the practice folder's read-back) writes only over the member it read: another one since is a 409.
    if (expect && (found.workAssigneeMemberId ?? null) !== expect.assignee) throw new AppError(409, STALE_COPY, 'version_conflict');
    const { event: eventInput, plannedDate, plannedTime, dueDate, dueTime, dossierId, responsibleMemberId: who, recurrence: rule, ...own } = input;

    if (!event) {
      if (eventInput !== undefined) throw new AppError(400, 'Un compito semplice non ha dati di evento.');
      const dates = { ...(plannedDate === undefined ? {} : { plannedDate }), ...(plannedTime === undefined ? {} : { plannedTime }), ...(dueDate === undefined ? {} : { dueDate }), ...(dueTime === undefined ? {} : { dueTime }) };
      const task = await updateTaskIn(tx as never, userId, id, { ...own, ...(rule === undefined ? {} : { recurrence: rule }), ...dates, ...(dossierId === undefined ? {} : { dossierId }) } as never);
      return answer(tx, who === undefined ? task : await assign(tx, id, who, found.workAssigneeMemberId), null);
    }

    if (plannedDate !== undefined || plannedTime !== undefined || dueDate !== undefined || dueTime !== undefined) {
      throw new AppError(409, 'La data di un’udienza, di un termine o di una verifica è quella dell’evento: cambiarla nell’evento.');
    }
    if ((dossierId !== undefined && dossierId !== found.dossierId) || own.dossierItemId !== undefined || own.parentId !== undefined || own.origin !== undefined) {
      throw new AppError(409, 'La pratica di un’udienza, di un termine o di una verifica è quella del suo procedimento.');
    }
    assertRepeats(event.type, rule);
    if (rule && !found.plannedDate) throw new AppError(400, 'Una verifica che si ripete ha bisogno di una data.');

    // The event: its own fields and the ones the impegno names for it (title, who answers), one write at the version read.
    // (What the impegno itself names wins over the same field under `event`: one title, the event's, which its task follows.)
    const patch: Record<string, unknown> = { ...eventInput, ...(own.title === undefined ? {} : { title: own.title }), ...(who === undefined ? {} : { responsibleMemberId: who }) };
    let view = null;
    if (Object.keys(patch).some((key) => key !== 'version')) {
      view = await updateEventIn(tx, userId, registerId, event.code, updateEventSchema.parse({ version: event.version, ...patch }));
    }
    // The task: what it keeps of its own. The date and the dossier are never written here (the event's `syncLinkedDueDates`).
    const data: Record<string, unknown> = {};
    for (const key of ['description', 'priority', 'labels', 'recurrenceFrom'] as const) if (own[key] !== undefined) data[key] = own[key];
    if (rule !== undefined) {
      // The day the repetition keeps is the event's as it is now: the edit above may have moved it.
      const planned = (await tx.task.findUniqueOrThrow({ where: { id }, select: { plannedDate: true } })).plannedDate;
      data.recurrence = rule;
      data.recurrenceDay = rule && planned ? dayOfMonth(dateToDay(planned)) : null;
    }
    const task = Object.keys(data).length > 0 ? await tx.task.update({ where: { id }, data: data as never }) : await tx.task.findUniqueOrThrow({ where: { id } });
    return answer(tx, task as never, view ?? (await viewEvent(tx, await reloadEvent(tx, event.id), todayRome())));
  });
}

/**
 * A term or a check is marked done, a hearing held (its outcome is asked as the event asks it), in one transaction with the
 * read of the version: the event closes its own task. A plain task completes as ever, in the planner's own transaction.
 */
export async function completeImpegno(userId: string, id: string, input: z.infer<typeof completeImpegnoSchema>) {
  const closed = await inWork(userId, async (tx, registerId) => {
    const { event } = await linked(tx, userId, id);
    if (!event) return null;
    const done = event.type === 'hearing'
      ? await markHeldIn(tx, userId, registerId, event.code, heldSchema.parse({ version: event.version, ...input.event }))
      : await markDoneIn(tx, userId, registerId, event.code, doneSchema.parse({ version: event.version, status: 'done', date: todayRome(), ...input.event }));
    const view = await viewEvent(tx, await liveEvent(tx, registerId, event.code), todayRome());
    return { ...(await answer(tx, (await tx.task.findUniqueOrThrow({ where: { id } })) as never, view)), event: done };
  });
  if (closed) return closed;
  if (input.event !== undefined) throw new AppError(400, 'Un compito semplice non ha dati di evento.');
  const result = await completeTask(userId, id, input.plannedDate ?? undefined, new Date(), input.forever ?? false);
  const responsible = await inWork(userId, async (tx) => (await answer(tx, result.task, null)).responsible);
  return { ...result, task: serializeTask(result.task), event: null, responsible };
}

/** To the trash: the event and its task with it, in one transaction with the read of the version; a plain task by the planner. */
export async function trashImpegno(userId: string, id: string) {
  const event = await inWork(userId, async (tx, registerId) => {
    const link = await linked(tx, userId, id);
    if (!link.event) return null;
    await trashEventIn(tx, registerId, link.event.code, link.event.version);
    return link.event.code;
  });
  if (event !== null) return { id, deletedAt: new Date().toISOString(), event };
  const result = await trashTask(userId, id);
  return { id, deletedAt: result.deletedAt, event: null };
}

/** An impegno read: its task, its event for a hearing, a term or a check, and who answers for it. */
export async function readImpegno(userId: string, id: string) {
  return inWork(userId, async (tx, registerId) => {
    const { task, event } = await linked(tx, userId, id);
    // An event in the trash is not read (its task says it is there): the same 404 its own route gives.
    return answer(tx, task as never, event ? await viewEvent(tx, await liveEvent(tx, registerId, event.code), todayRome()) : null);
  });
}
