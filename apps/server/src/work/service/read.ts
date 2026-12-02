import type { WorkEvent, WorkPractice, WorkProceeding } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import type { WorkTx } from './common';
import { serializeEvent } from './serialize';

/** An event with the rows its answer names: its proceeding and practice, and its origin's code. */
export type LoadedEvent = WorkEvent & { proceeding: WorkProceeding & { practice: WorkPractice }; originEvent: { code: string } | null };

export const EVENT_INCLUDE = { proceeding: { include: { practice: true } }, originEvent: { select: { code: true } } } as const;

/** The events as the page reads them: each with its alarm, its marks and whether its rule is validated. */
export async function viewEvents(tx: WorkTx, rows: readonly LoadedEvent[], today: string) {
  const codes = [...new Set(rows.map((row) => row.ruleCode).filter((code): code is string => code !== null))];
  const rules = new Map((codes.length ? await tx.workRule.findMany({ where: { code: { in: codes } }, select: { code: true, validatedAt: true } }) : []).map((rule) => [rule.code, rule]));
  return rows.map((row) =>
    serializeEvent(row, {
      proceedingCode: row.proceeding.code,
      practice: row.proceeding.practice,
      originCode: row.originEvent?.code ?? null,
      rule: row.ruleCode === null ? null : (rules.get(row.ruleCode) ?? null),
      today,
    }),
  );
}

export async function viewEvent(tx: WorkTx, row: LoadedEvent, today: string) {
  return (await viewEvents(tx, [row], today))[0];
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
