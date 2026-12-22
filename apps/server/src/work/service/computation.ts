import type { WorkEvent, WorkRule } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { computeTerm, type TermMark } from '../terms/engine';
import { logChanges, type WorkTx } from './common';
import { syncLinkedDueDates } from './linkedTasks';

/**
 * The term engine as the services use it (spec §4.6): what is stored of a computation, and the recomputation of the
 * events that depend on an origin, a rule, a proceeding's suspension or a holiday, in the caller's transaction, logging
 * each date that changed.
 *
 * Where the marks live: `computedBy` holds, as JSON, `{ engine, rule, ruleVersion, marks }`, the engine and rule
 * versions that gave `computedDate` and the engine's marks. The mark «regola non validata» is not stored: it is read
 * from the rule's validation every time, so a validation or a change of the rule shows at once (§4.6).
 */

/** The version of the engine's behaviour: changed whenever a computation can give another date. */
export const ENGINE_VERSION = 1;

export type ComputedBy = { engine: number; rule: string; ruleVersion: number; marks: TermMark[] };

export function readComputedBy(value: string | null): ComputedBy | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<ComputedBy>;
    if (typeof parsed.engine !== 'number' || typeof parsed.rule !== 'string' || typeof parsed.ruleVersion !== 'number' || !Array.isArray(parsed.marks)) return null;
    return { engine: parsed.engine, rule: parsed.rule, ruleVersion: parsed.ruleVersion, marks: parsed.marks as TermMark[] };
  } catch {
    return null;
  }
}

export const MARK_TEXT: Record<string, string> = {
  'suspension-not-stated': 'Il procedimento non dice se vale la sospensione feriale, che qui sposta la data: si mostra quella che scade prima',
  'pec-after-21': 'Ricevuta PEC dalle 21: il termine decorre dal giorno successivo',
  'saturday-moved': 'La data si è spostata per un sabato: verificare la regola',
  'rule-unvalidated': 'Regola non validata',
};

export type HolidayRow = { date: string; court: string };

/** The days a court does not work beyond the national holidays: its own, and the firm's holidays for every court. */
export function holidaysOf(holidays: readonly HolidayRow[], court: string | null): string[] {
  return holidays.filter((holiday) => holiday.court === '' || (court !== null && holiday.court === court)).map((holiday) => holiday.date);
}

export async function loadHolidays(tx: WorkTx): Promise<HolidayRow[]> {
  return tx.workHoliday.findMany({ where: { deletedAt: null }, select: { date: true, court: true } });
}

type Computed = { ok: true; day: string; computedBy: string } | { ok: false; refused: string };

export type ComputationInput = {
  origin: Pick<WorkEvent, 'date' | 'channel' | 'receivedAtTime'>;
  rule: WorkRule;
  proceeding: { summerSuspension: string | null; court: string | null };
  holidays: readonly HolidayRow[];
};

/** The engine's answer for an event: the day and what to store with it, or why the date cannot be computed. */
export function computeEventDate({ origin, rule, proceeding, holidays }: ComputationInput): Computed {
  if (origin.date === null) return { ok: false, refused: "L'evento di partenza non ha una data scritta a mano." };
  const result = computeTerm({
    originDay: origin.date,
    rule: {
      code: rule.code,
      direction: rule.direction as 'forward' | 'backward',
      quantity: rule.quantity,
      unit: rule.unit as 'days' | 'months' | 'years',
      summerSuspension: rule.summerSuspension,
      holidayPolicy: rule.holidayPolicy as 'extend' | 'anticipate',
      saturdayIsHoliday: rule.saturdayIsHoliday,
    },
    suspension: proceeding.summerSuspension === 'yes' || proceeding.summerSuspension === 'no' ? proceeding.summerSuspension : null,
    extraHolidays: holidaysOf(holidays, proceeding.court),
    // A notification by PEC: the receipt's time can move the start to the next day (art. 147 c.p.c.).
    viaPec: origin.channel === 'pec',
    originTime: origin.receivedAtTime ?? undefined,
  });
  if (!result.ok) return { ok: false, refused: result.refused };
  const computedBy: ComputedBy = { engine: ENGINE_VERSION, rule: rule.code, ruleVersion: rule.version, marks: result.marks };
  return { ok: true, day: result.day, computedBy: JSON.stringify(computedBy) };
}

/** An operation that would leave a computed event without the origin, rule or proceeding its date comes from is refused. */
const LOST_INPUT_COPY = "Un evento calcolato perderebbe la regola o l'evento di partenza: l'operazione è annullata.";

/**
 * Recomputes these events, which must be computed ones, from their origins' present dates, their rules, their
 * proceedings and the holidays. A date that changed is written (version + 1) and logged. A missing input (an origin or
 * a rule in the trash or gone) or a refusal of the engine never nulls a stored date: it refuses the operation that
 * caused it (409, the transaction is undone). The same date with another `computedBy` is rewritten with no row for the
 * date; a change in the marks gets its own row. Returns the events that changed.
 */
export async function recomputeEvents(tx: WorkTx, events: readonly WorkEvent[]): Promise<WorkEvent[]> {
  const computed = events.filter((event) => event.originEventId !== null && event.ruleCode !== null && event.deletedAt === null);
  if (computed.length === 0) return [];
  const origins = new Map((await tx.workEvent.findMany({ where: { id: { in: [...new Set(computed.map((e) => e.originEventId as string))] } } })).map((e) => [e.id, e]));
  const rules = new Map((await tx.workRule.findMany({ where: { code: { in: [...new Set(computed.map((e) => e.ruleCode as string))] }, deletedAt: null } })).map((r) => [r.code, r]));
  const proceedings = new Map((await tx.workProceeding.findMany({ where: { id: { in: [...new Set(computed.map((e) => e.proceedingId))] } } })).map((p) => [p.id, p]));
  const holidays = await loadHolidays(tx);
  const out: WorkEvent[] = [];
  for (const event of computed) {
    const origin = origins.get(event.originEventId as string);
    const rule = rules.get(event.ruleCode as string);
    const proceeding = proceedings.get(event.proceedingId);
    if (!origin || origin.deletedAt !== null || !rule || !proceeding) throw new AppError(409, LOST_INPUT_COPY);
    const result = computeEventDate({ origin, rule, proceeding, holidays });
    if (!result.ok) throw new AppError(409, result.refused);
    const { day, computedBy } = result;
    if (day === event.computedDate && computedBy === event.computedBy) continue;
    const updated = await tx.workEvent.update({ where: { id: event.id }, data: { computedDate: day, computedBy, version: { increment: 1 } } });
    await logChanges(tx, event.registerId, 'event', event.code, { computedDate: event.computedDate, marks: readComputedBy(event.computedBy)?.marks ?? [] }, { computedDate: day, marks: readComputedBy(computedBy)?.marks ?? [] });
    out.push(updated);
  }
  // A task generated by an event is due on its date (spec §2.8): the dates that moved take their tasks with them.
  await syncLinkedDueDates(tx, out.map((event) => event.id));
  return out;
}

/** The live computed events of the profile that start from one of these events. */
export async function dependentsOf(tx: WorkTx, userId: string, originIds: readonly string[]): Promise<WorkEvent[]> {
  if (originIds.length === 0) return [];
  return tx.workEvent.findMany({ where: { originEventId: { in: [...originIds] }, deletedAt: null, register: { userId } }, orderBy: { code: 'asc' } });
}

/** The live computed events of the profile, for a change that can move any of them (a rule, a holiday, a suspension). */
export async function computedEventsWhere(tx: WorkTx, userId: string, where: Record<string, unknown>): Promise<WorkEvent[]> {
  return tx.workEvent.findMany({ where: { ...where, originEventId: { not: null }, deletedAt: null, register: { userId } }, orderBy: { code: 'asc' } });
}
