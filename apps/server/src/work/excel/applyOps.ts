import crypto from 'node:crypto';
import { AppError } from '../../middleware/errorHandler';
import { writingFrom } from '../author';
import { chunks } from '../chunks';
import { effectiveDay } from '../alarms';
import { assertUpdated, logChanges, type WorkTx } from '../service/common';
import { computedEventsWhere, recomputeEvents } from '../service/computation';
import { createDiaryEntryIn } from '../service/diary';
import { createEventRowIn, createEventSchema, updateEventIn, writeEvent } from '../service/events';
import { createPracticeIn, updatePracticeIn } from '../service/practices';
import { createProceedingIn, updateProceedingIn } from '../service/proceedings';
import { syncEventTask } from '../service/linkedTasks';
import { liveEvent } from '../service/read';
import { createRuleIn, updateRuleIn } from '../service/rules';
import type { z } from 'zod';
import type { Op, Plan } from './plan';
import type { SheetId } from './layout';

/**
 * The apply of an import (spec §5.10): the operations of the plan, in its order, through the services' own write paths, in
 * the caller's transaction, so that a refusal anywhere rolls back everything and the register is as it was. Every change
 * log row has the source `import` (`writingFrom`), and a date that moves is recomputed by the services as for any
 * write. Nothing is ever deleted; a rule is created with the origin `imported` and unvalidated.
 *
 * `stateFingerprint` is what the preview holds to tell, at apply time, that the register changed since: every live and
 * trashed row of the sheets an import can touch, by id and version, hashed.
 */

/** A refusal in the middle of the operations, naming the row it came from. */
export class ImportOpError extends Error {
  constructor(
    readonly sheet: SheetId,
    readonly line: number,
    readonly code: string | null,
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'ImportOpError';
  }
}

export type Counts = { created: number; updated: number };

export async function stateFingerprint(tx: WorkTx, registerId: string): Promise<string> {
  const pick = { id: true, version: true, deletedAt: true } as const;
  const [practices, proceedings, events, diary, rules, holidays, lists, members] = await Promise.all([
    tx.workPractice.findMany({ where: { registerId }, select: pick }),
    tx.workProceeding.findMany({ where: { registerId }, select: pick }),
    tx.workEvent.findMany({ where: { registerId }, select: pick }),
    tx.workDiaryEntry.findMany({ where: { registerId }, select: pick }),
    tx.workRule.findMany({ select: pick }),
    tx.workHoliday.findMany({ select: pick }),
    tx.workListItem.findMany({ select: pick }),
    // The members the names were matched to: one who left, or was renamed, since the preview is a different import.
    tx.workMember.findMany({ select: pick }),
  ]);
  const lines = [['practice', practices], ['proceeding', proceedings], ['event', events], ['diary', diary], ['rule', rules], ['holiday', holidays], ['list', lists], ['member', members]].flatMap(([kind, rows]) =>
    (rows as { id: string; version: number; deletedAt: Date | null }[]).map((row) => `${kind as string}:${row.id}:${row.version}:${row.deletedAt === null ? 0 : 1}`),
  );
  return crypto.createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

/**
 * The day each live event counts on, by code: what the preview compares before and after its dry run to find the dates the
 * import moves without the file naming them (a holiday, a rule, a court or a suspension that changes).
 */
export async function effectiveDays(tx: WorkTx, registerId: string): Promise<Map<string, string | null>> {
  const rows = await tx.workEvent.findMany({ where: { registerId, deletedAt: null }, select: { code: true, date: true, manualOverride: true, computedDate: true } });
  return new Map(rows.map((row) => [row.code, effectiveDay(row)]));
}

/** The codes of the events whose own date, origin, rule or override the plan writes: their change is in their row of the report. */
export function namedDirectly(plan: Plan): Set<string> {
  const named = new Set<string>();
  for (const op of plan.ops) {
    if (op.kind !== 'event') continue;
    if (op.mode === 'create' || ['date', 'origin', 'rule', 'manualOverride'].some((key) => key in op.input) || op.manualOverride !== undefined) named.add(op.code);
  }
  return named;
}

/**
 * A state the file records for an event, written as it is (`writeEvent`, without the hearing's action). A postponed hearing's
 * own task is not closed by that write — it goes on to the new hearing (`postponeHearing`) — and a recorded postponement has no
 * new hearing, so the task is closed here: the impegno of an event the register holds as postponed is not open.
 */
async function writeRecordedState(tx: WorkTx, userId: string, registerId: string, code: string, status: string): Promise<void> {
  const row = await liveEvent(tx, registerId, code);
  await writeEvent(tx, userId, registerId, row, { status });
  if (status === 'postponed') await syncEventTask(tx, row.id, { closed: true });
}

const noLive = (what: string) => new AppError(409, `${what} non c'è più: rifare l'anteprima.`);

/** What the operations of one plan share: the courts whose events may move, and the next task position of each dossier. */
type Scope = { courts: Set<string>; positions: Map<string | null, number> };

async function run(tx: WorkTx, userId: string, registerId: string, op: Op, { courts, positions }: Scope): Promise<'created' | 'updated'> {
  switch (op.kind) {
    case 'rule': {
      if (op.mode === 'create') {
        await createRuleIn(tx, registerId, op.input as never, 'imported');
        return 'created';
      }
      const row = await tx.workRule.findFirst({ where: { code: op.code, deletedAt: null } });
      if (!row) throw noLive('La regola');
      await updateRuleIn(tx, userId, registerId, op.code, { ...op.input, version: row.version } as never);
      return 'updated';
    }
    case 'holiday': {
      if (op.mode === 'create') {
        const row = await tx.workHoliday.create({ data: { date: op.date, label: op.label, court: op.court } });
        await logChanges(tx, registerId, 'holiday', row.date, null, { date: row.date, label: row.label, court: row.court });
        courts.add(op.court);
        return 'created';
      }
      const row = await tx.workHoliday.findFirst({ where: { date: op.date, court: op.court, deletedAt: null } });
      if (!row) throw noLive('Il giorno festivo');
      assertUpdated((await tx.workHoliday.updateMany({ where: { id: row.id, version: row.version }, data: { label: op.label, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'holiday', row.date, row, { label: op.label });
      return 'updated';
    }
    case 'list': {
      if (op.mode === 'create') {
        const last = await tx.workListItem.findFirst({ where: { list: op.list, deletedAt: null }, orderBy: { position: 'desc' }, select: { position: true } });
        const position = op.position ?? (last ? last.position + 1 : 0);
        const extra = op.area ? { area: op.area } : {};
        const row = await tx.workListItem.create({ data: { list: op.list, value: op.value, position, extra } });
        await logChanges(tx, registerId, 'list', op.list, null, { value: row.value, position: row.position, extra: row.extra });
        return 'created';
      }
      const row = await tx.workListItem.findFirst({ where: { list: op.list, value: op.value, deletedAt: null } });
      if (!row) throw noLive('La voce');
      const data: Record<string, unknown> = {};
      if (op.position !== undefined) data.position = op.position;
      if (op.area !== undefined) data.extra = op.area ? { area: op.area } : {};
      assertUpdated((await tx.workListItem.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
      await logChanges(tx, registerId, 'list', op.list, row, data);
      return 'updated';
    }
    case 'practice': {
      if (op.mode === 'create') {
        await createPracticeIn(tx, userId, registerId, { ...op.input, code: op.code } as never);
        return 'created';
      }
      const row = await tx.workPractice.findFirst({ where: { registerId, code: op.code, deletedAt: null } });
      if (!row) throw noLive('La pratica');
      await updatePracticeIn(tx, registerId, op.code, { ...op.input, version: row.version } as never);
      return 'updated';
    }
    case 'proceeding': {
      if (op.mode === 'create') {
        await createProceedingIn(tx, registerId, { ...op.input, practice: op.practice } as never, op.code);
        return 'created';
      }
      const row = await tx.workProceeding.findFirst({ where: { registerId, code: op.code, deletedAt: null } });
      if (!row) throw noLive('Il procedimento');
      await updateProceedingIn(tx, userId, registerId, op.code, { ...op.input, version: row.version } as never);
      return 'updated';
    }
    case 'event': {
      if (op.mode === 'create') {
        // The same door as the page's: the event gets the task that IS it (the impegno) as any event does, and none is made here.
        const created = await createEventRowIn(tx, userId, registerId, { ...op.input, proceeding: op.proceeding } as z.infer<typeof createEventSchema>, op.code, positions);
        // What cannot be given at creation is a write of its own, as the page would do it: a day written by hand over a computed event…
        if (op.manualOverride) await updateEventIn(tx, userId, registerId, op.code, { manualOverride: op.manualOverride, version: created.version });
        // …and a state past to do: a fact the file records, written as it is (`writeEvent`, without the hearing's action).
        if (op.status) await writeRecordedState(tx, userId, registerId, op.code, op.status);
        return 'created';
      }
      if (Object.keys(op.input).length > 0) {
        const row = await liveEvent(tx, registerId, op.code);
        await updateEventIn(tx, userId, registerId, op.code, { ...op.input, version: row.version } as never);
      }
      if (op.status) await writeRecordedState(tx, userId, registerId, op.code, op.status);
      return 'updated';
    }
    case 'diary':
      await createDiaryEntryIn(tx, registerId, null, op.input as never);
      return 'created';
  }
}

/** Runs the plan's operations. A refusal is an `ImportOpError`; the caller rolls the transaction back. */
export async function executePlan(tx: WorkTx, userId: string, registerId: string, plan: Plan): Promise<Counts> {
  const counts: Counts = { created: 0, updated: 0 };
  const scope: Scope = { courts: new Set<string>(), positions: new Map() };
  await writingFrom('import', async () => {
    for (const op of plan.ops) {
      try {
        counts[(await run(tx, userId, registerId, op, scope)) === 'created' ? 'created' : 'updated'] += 1;
      } catch (error) {
        if (error instanceof AppError) throw new ImportOpError(op.sheet, op.line, 'code' in op ? op.code : null, error.message);
        throw error;
      }
    }
    // The firm's own holidays move the dates computed for the courts they name (spec §4.6).
    // A filter on a relation, ordered, is one Prisma does not split past 999 values (`../chunks`): the courts go in pieces, and a
    // holiday for every court (`''`) is every event.
    const { courts } = scope;
    if (courts.size > 0) {
      const wheres = courts.has('') ? [{}] : chunks([...courts]).map((part) => ({ proceeding: { court: { in: part } } }));
      for (const where of wheres) await recomputeEvents(tx, await computedEventsWhere(tx, userId, where));
    }
  });
  return counts;
}
