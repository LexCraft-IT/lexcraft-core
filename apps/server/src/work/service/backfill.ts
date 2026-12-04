import { isClosingState } from '../alarms';
import { inWork, type WorkTx } from './common';
import { createEventTask } from './linkedTasks';
import { EVENT_INCLUDE } from './read';

/**
 * Gives every event the task that IS it (`Task.isEventTask`, the impegno's other half), so that the events made before the
 * impegno existed and the ones made after behave alike. Idempotent: an event that has its task, in the trash or not, is left
 * as it is, so it runs at every start-up of the local mode and at a second start-up writes nothing.
 *
 * The task is what `createEventTask` makes (the practice's dossier, the event's effective date, P1 for a hearing or a
 * peremptory term, P4 otherwise), and it takes the state of its event: closed with it (on the day it was done, else when it
 * was last written), in the trash with it. Nothing is read from a title but its text, and nothing is logged.
 */
export async function backfillEventTasks(tx: WorkTx, userId: string): Promise<number> {
  const have = (await tx.task.findMany({ where: { isEventTask: true, workEventId: { not: null } }, select: { workEventId: true } })).map((row) => row.workEventId as string);
  const events = await tx.workEvent.findMany({ where: { id: { notIn: have } }, include: EVENT_INCLUDE, orderBy: { code: 'asc' } });
  let made = 0;
  for (const event of events) {
    const task = await createEventTask(tx, userId, event, event.proceeding.practice.dossierId, {
      title: event.title,
      description: null,
      priority: event.type === 'hearing' || event.peremptory ? 1 : 4,
      labels: [],
      assigneeId: null,
    });
    const closed = isClosingState(event.status);
    if (closed || event.deletedAt !== null) {
      await tx.task.update({
        where: { id: task.id },
        data: {
          ...(closed ? { completedAt: event.doneDate ? new Date(`${event.doneDate}T12:00:00.000Z`) : event.updatedAt } : {}),
          ...(event.deletedAt === null ? {} : { deletedAt: event.deletedAt }),
        },
      });
    }
    made += 1;
  }
  return made;
}

/** At start-up of the local mode, for the profile's register (`local/main.ts`). */
export function backfillForProfile(userId: string): Promise<number> {
  return inWork(userId, (tx) => backfillEventTasks(tx, userId));
}
