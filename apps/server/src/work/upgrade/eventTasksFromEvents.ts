import type { WorkTx } from '../service/common';
import { makeOwnTasks } from '../ownTasks';
import type { UpgradeContext, UpgradeCounts } from './common';

/**
 * The step `event_tasks_from_events` (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md §3): every event made
 * before the impegno existed gets the task that IS it (`Task.isEventTask`), so that the events made before and after
 * behave alike. An event made after gets its task in the transaction that makes it (`events.ts`, `impegni.ts`).
 *
 * What the task is, and whose, is `../ownTasks`: the same one an event gets when it comes back without its own. Every
 * event of the file is read plainly (never a list of ids: a register may hold thousands), in whatever account's
 * register, in the trash or not; one that has its task is left as it is, so a second run writes nothing.
 */
export async function eventTasksFromEvents(tx: WorkTx, _context: UpgradeContext & { at: Date }): Promise<UpgradeCounts> {
  const have = new Set((await tx.task.findMany({ where: { isEventTask: true, workEventId: { not: null } }, select: { workEventId: true } })).map((row) => row.workEventId as string));
  return makeOwnTasks(tx, (await tx.workEvent.findMany()).filter((event) => !have.has(event.id)));
}
