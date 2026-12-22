import type { WorkEvent, WorkPractice, WorkProceeding } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { WorkTx } from './common';
import { eventTasksByEvent, openTasksByEvent } from './linkedTasks';
import { loadPeople, type People } from './people';
import { serializeEvent } from './serialize';

/** An event with the rows its answer names: its proceeding and practice, and its origin's code. */
export type LoadedEvent = WorkEvent & { proceeding: WorkProceeding & { practice: WorkPractice }; originEvent: { code: string } | null };

export const EVENT_INCLUDE = { proceeding: { include: { practice: true } }, originEvent: { select: { code: true } } } as const;

/**
 * The events as the page reads them: each with its alarm, its marks, whether its rule is validated, who answers for it
 * and its open tasks. `people` is the firm's members and groups, when the caller has read them already.
 */
export async function viewEvents(tx: WorkTx, rows: readonly LoadedEvent[], today: string, known?: People) {
  const codes = [...new Set(rows.map((row) => row.ruleCode).filter((code): code is string => code !== null))];
  const rules = new Map((codes.length ? await tx.workRule.findMany({ where: { code: { in: codes } }, select: { code: true, validatedAt: true } }) : []).map((rule) => [rule.code, rule]));
  const people = known ?? (await loadPeople(tx));
  const ids = rows.map((row) => row.id);
  const tasks = await openTasksByEvent(tx, ids, people);
  const own = await eventTasksByEvent(tx, ids);
  return rows.map((row) =>
    serializeEvent(row, {
      proceedingCode: row.proceeding.code,
      practice: row.proceeding.practice,
      originCode: row.originEvent?.code ?? null,
      rule: row.ruleCode === null ? null : (rules.get(row.ruleCode) ?? null),
      today,
      people,
      openTasks: tasks.get(row.id) ?? [],
      impegno: own.get(row.id) ?? null,
    }),
  );
}

export async function viewEvent(tx: WorkTx, row: LoadedEvent, today: string) {
  return (await viewEvents(tx, [row], today))[0];
}

/**
 * The name of each practice: its dossier's, as the lawyer wrote it when the practice was opened or renamed (spec §8.1).
 * Read by id alone: the caller passes practices of the user's own register, whose dossiers were checked as the user's
 * when the practice was made (`createPracticeIn`). A dossier no longer there gives no name.
 */
export async function practiceNames(tx: WorkTx, practices: ReadonlyArray<{ dossierId: string }>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const part of chunks([...new Set(practices.map((practice) => practice.dossierId))])) {
    for (const dossier of await tx.dossier.findMany({ where: { id: { in: part } }, select: { id: true, name: true } })) names.set(dossier.id, dossier.name);
  }
  return names;
}

/** The practice of a code, live (404 otherwise). */
export async function livePractice(tx: WorkTx, registerId: string, code: string) {
  const row = await tx.workPractice.findFirst({ where: { registerId, code, deletedAt: null } });
  if (!row) throw new AppError(404, 'Pratica non trovata.');
  return row;
}

/** The proceeding of a code in a live practice (404 otherwise). */
export async function liveProceeding(tx: WorkTx, registerId: string, code: string) {
  const row = await tx.workProceeding.findFirst({ where: { registerId, code, deletedAt: null, practice: { deletedAt: null } }, include: { practice: true } });
  if (!row) throw new AppError(404, 'Procedimento non trovato.');
  return row;
}

/** The event of a code in a live proceeding and practice (404 otherwise), with what its answer names. */
export async function liveEvent(tx: WorkTx, registerId: string, code: string): Promise<LoadedEvent> {
  const row = await tx.workEvent.findFirst({
    where: { registerId, code, deletedAt: null, proceeding: { deletedAt: null, practice: { deletedAt: null } } },
    include: EVENT_INCLUDE,
  });
  if (!row) throw new AppError(404, 'Evento non trovato.');
  return row;
}

export async function reloadEvent(tx: WorkTx, id: string): Promise<LoadedEvent> {
  return tx.workEvent.findUniqueOrThrow({ where: { id }, include: EVENT_INCLUDE });
}

export const ORIGIN_IN_TRASH_COPY = "L'evento di partenza è nel cestino: ripristinarlo prima.";

/**
 * Events about to come back from the trash may be computed from an origin that is still in the trash and is not coming
 * back with them: refused (409), since the date would be lost. `restoring` holds the ids that come back together.
 */
export async function assertOriginsRestorable(tx: WorkTx, events: ReadonlyArray<{ originEventId: string | null }>, restoring: ReadonlySet<string>): Promise<void> {
  const ids = [...new Set(events.map((event) => event.originEventId).filter((id): id is string => id !== null && !restoring.has(id)))];
  if (ids.length === 0) return;
  // Counted in pieces: a `count` with a long `in` is one Prisma does not split (`../chunks`).
  for (const part of chunks(ids)) {
    if ((await tx.workEvent.count({ where: { id: { in: part }, deletedAt: { not: null } } })) > 0) throw new AppError(409, ORIGIN_IN_TRASH_COPY);
  }
}
