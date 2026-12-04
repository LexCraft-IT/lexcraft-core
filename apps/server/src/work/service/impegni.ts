import { z } from 'zod';
import { dayToDate } from '../../lingo/studyDays';
import { AppError } from '../../middleware/errorHandler';
import { taskFields } from '../../tasks/fields';
import { completeTask, createTask, getTask, serializeTask, trashTask, updateTask } from '../../tasks/tasks';
import { effectiveDay } from '../alarms';
import * as v from '../validation';
import { inWork, todayRome } from './common';
import { createEventSchema, doneSchema, heldSchema, insertEvent, markDone, markHeld, trashEvent, updateEvent, updateEventSchema } from './events';
import { liveProceeding, viewEvent, reloadEvent } from './read';

/**
 * The impegno (proposal, docs/superpowers/specs/2026-12-04-agenda-impegni-design.md): one commitment, whether a task, a
 * hearing, a term or a check, entered and edited the same way. It is the `Task` row; a hearing, a term or a check is a task
 * whose event is linked by `Task.workEventId` and flagged `Task.isEventTask` (the task that IS the event, as against the
 * tasks an event generated from the firm's templates). The date of such a task is the event's effective date, kept by
 * `linkedTasks.ts`; its priority, labels, description and assignee are the task's own. A hearing is born at P1.
 *
 * Creation is one transaction (the event and its task). Edit, completion and trash go through the services of tasks and
 * events one after the other, event first: a failure between the two leaves the event changed and the task as it was,
 * which a retry repairs (the draft's known limit; a transactional variant of each service is the step before merging).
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

// A plain task is validated by the very fields `POST /api/tasks` uses (`tasks/fields.ts`): one task model, two doors.
const taskImpegnoSchema = z.object({ kind: z.literal('task'), ...taskFields }).partial().required({ kind: true, title: true }).strict();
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
  })
  .strict();

export const createImpegnoSchema = z.union([taskImpegnoSchema, eventImpegnoSchema], { error: 'Tipo di impegno non previsto.' });
export type CreateImpegnoInput = z.infer<typeof createImpegnoSchema>;
type EventImpegnoInput = z.infer<typeof eventImpegnoSchema>;

/** The priority a kind is born with when the client names none: a hearing is P1 (Luca, 4 Dec 2026); a peremptory term too. */
export function defaultPriority(kind: string, peremptory: boolean): number {
  return kind === 'hearing' || peremptory ? 1 : 4;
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
    const eventInput = createEventSchema.parse({ ...input.event, proceeding: proceeding.code, title: input.title, type: input.kind });
    const row = await insertEvent(tx, registerId, proceeding, eventInput);
    const due = effectiveDay(row);
    const dossierId = proceeding.practice.dossierId;
    const last = await tx.task.aggregate({ where: { userId, dossierId, parentId: null, deletedAt: null }, _max: { position: true } });
    const task = await tx.task.create({
      data: {
        userId,
        dossierId,
        position: (last._max.position ?? -1) + 1,
        title: input.title,
        description: input.description ?? null,
        priority: input.priority ?? defaultPriority(input.kind, row.peremptory),
        labels: input.labels ?? [],
        assigneeId: input.assigneeId ?? null,
        plannedDate: due === null ? null : dayToDate(due),
        dueDate: due === null ? null : dayToDate(due),
        origin: 'lavoro',
        workEventId: row.id,
        isEventTask: true,
      },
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
    title: title.optional(),
    plannedDate: v.day.nullable().optional(),
    plannedTime: v.time.nullable().optional(),
    dossierId: z.string().min(1).max(64).nullable().optional(),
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

/** One edit: the event's fields first (they move the date), then the task's own. Returns the impegno. */
export async function updateImpegno(userId: string, id: string, input: z.infer<typeof updateImpegnoSchema>) {
  await getTask(userId, id);
  const link = await linkOf(userId, id);
  let event = null;
  if (input.event !== undefined) {
    if (!link) throw new AppError(400, 'Un compito semplice non ha dati di evento.');
    const patch = updateEventSchema.parse({ ...(input.title === undefined ? {} : { title: input.title }), ...input.event });
    event = await updateEvent(userId, link.code, patch);
  } else if (link && input.title !== undefined) {
    event = await updateEvent(userId, link.code, updateEventSchema.parse({ title: input.title, version: link.version }));
  }
  const { event: _event, plannedDate, plannedTime, ...own } = input;
  // An event task's date is the event's: a planned date sent for it is refused, as its due date always was (409 by the guard).
  const dateFields = link ? {} : { ...(plannedDate === undefined ? {} : { plannedDate }), ...(plannedTime === undefined ? {} : { plannedTime }) };
  if (link && (plannedDate !== undefined || plannedTime !== undefined)) throw new AppError(409, 'La data di un’udienza, di un termine o di una verifica è quella dell’evento: cambiarla nell’evento.');
  const task = await updateTask(userId, id, { ...own, ...dateFields } as never);
  return { task: serializeTask(task), event };
}

/** A task completes as ever; a term or check is marked done, a hearing held (its outcome is asked as the event asks it). */
export async function completeImpegno(userId: string, id: string, input: { plannedDate?: string | null; forever?: boolean; event?: Record<string, unknown> }) {
  const link = await linkOf(userId, id);
  if (!link) {
    const result = await completeTask(userId, id, input.plannedDate ?? undefined, new Date(), input.forever ?? false);
    return { ...result, task: serializeTask(result.task) };
  }
  const hearing = link.type === 'hearing';
  const closed = hearing
    ? await markHeld(userId, link.code, heldSchema.parse({ version: link.version, ...input.event }))
    : await markDone(userId, link.code, doneSchema.parse({ version: link.version, status: 'done', date: todayRome(), ...input.event }));
  const result = await completeTask(userId, id);
  return { task: serializeTask(result.task), event: closed };
}

/** To the trash: the task, and its event with it. */
export async function trashImpegno(userId: string, id: string) {
  const link = await linkOf(userId, id);
  if (link) await trashEvent(userId, link.code, link.version);
  const result = await trashTask(userId, id);
  return { id, deletedAt: result.deletedAt, event: link?.code ?? null };
}
