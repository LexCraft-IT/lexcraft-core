import { z } from 'zod';
import type { WorkRule } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { computeTerm } from '../terms/engine';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, todayRome, type WorkTx } from './common';
import { computedEventsWhere, holidaysOf, loadHolidays, MARK_TEXT, recomputeEvents } from './computation';
import { assertAssignable, loadPeople, selfOf } from './people';
import { serializeRule } from './serialize';

/**
 * The firm's term rules (spec §2.5, §4.6): CRUD, validation and the preview. Rules are the firm's, whatever the
 * register: their change log rows go in the main register's.
 */

/** The settings that decide a date. A change to one of them unvalidates a validated rule (spec §4.6) and recomputes. */
export const COMPUTING_SETTINGS = ['direction', 'quantity', 'unit', 'summerSuspension', 'holidayPolicy', 'saturdayIsHoliday', 'followsPostponement'] as const;
/** Of those, the ones an existing date depends on: a change of the last one moves nothing already computed. */
const DATE_SETTINGS = COMPUTING_SETTINGS.filter((field) => field !== 'followsPostponement');

const settings = {
  description: v.shortText.min(1, { message: 'La descrizione è obbligatoria.' }),
  reference: v.shortText.nullable(),
  direction: v.closed(v.RULE_DIRECTIONS, 'Direzione non prevista.'),
  quantity: z.number().int({ message: 'La quantità è un numero intero.' }).min(0, { message: 'La quantità non può essere negativa.' }).max(3650, { message: 'La quantità è troppo grande.' }),
  unit: v.closed(v.RULE_UNITS, 'Unità non prevista.'),
  summerSuspension: z.boolean(),
  holidayPolicy: v.closed(v.HOLIDAY_POLICIES, 'Regola per i giorni festivi non prevista.'),
  saturdayIsHoliday: z.boolean(),
  followsPostponement: z.boolean(),
  notes: v.longText.nullable(),
};

export const createRuleSchema = z
  .object({ code: v.ruleCode, ...settings, reference: settings.reference.optional(), notes: settings.notes.optional() })
  .strict();
export const updateRuleSchema = z.object({ ...settings, version: v.version }).partial().required({ version: true }).strict();
export const validateRuleSchema = z.object({ version: v.version, validatedByMemberId: v.uuid.optional() }).strict();
/** The version of a DELETE (in the query) or of a restore (in the body). */
export const versionQuerySchema = z.object({ version: z.coerce.number().int().min(1, { message: 'Versione non valida.' }) });
export const previewSchema = z.object({
  origin: v.day,
  suspension: z.enum(['yes', 'no', 'not_stated'], { error: 'Sospensione non prevista.' }).default('not_stated'),
  court: v.name.optional(),
  time: v.time.optional(),
  pec: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

const BACKWARD_MONTHS = 'Un termine a ritroso si conta solo in giorni.';

function assertCoherent(rule: { direction: string; unit: string }): void {
  if (rule.direction === 'backward' && rule.unit !== 'days') throw new AppError(400, BACKWARD_MONTHS);
}

async function liveRule(tx: WorkTx, code: string): Promise<WorkRule> {
  const row = await tx.workRule.findFirst({ where: { code, deletedAt: null } });
  if (!row) throw new AppError(404, 'Regola non trovata.');
  return row;
}

export function listRules(userId: string, trashed = false) {
  return inWork(userId, async (tx) => {
    const people = await loadPeople(tx);
    return (await tx.workRule.findMany({ where: { deletedAt: trashed ? { not: null } : null }, orderBy: { code: 'asc' } })).map((row) => serializeRule(row, people));
  });
}

export function getRule(userId: string, code: string) {
  return inWork(userId, async (tx) => serializeRule(await liveRule(tx, code), await loadPeople(tx)));
}

export function createRule(userId: string, input: z.infer<typeof createRuleSchema>) {
  return inWork(userId, (tx, registerId) => createRuleIn(tx, registerId, input, 'firm'));
}

/** `createRule` inside the caller's transaction; `origin` says where the rule comes from (`firm`, or `imported`). */
export async function createRuleIn(tx: WorkTx, registerId: string, input: z.infer<typeof createRuleSchema>, origin: 'firm' | 'imported') {
  assertCoherent(input);
  if (await tx.workRule.findUnique({ where: { code: input.code }, select: { id: true } })) throw new AppError(409, 'Esiste già una regola con questo codice.');
  // A rule a firm adds computes at once and says so: it starts unvalidated (spec §4.6).
  const row = await tx.workRule.create({ data: { ...input, reference: input.reference ?? null, notes: input.notes ?? null, origin } });
  await logChanges(tx, registerId, 'rule', row.code, null, { ...input, origin });
  return serializeRule(row, await loadPeople(tx));
}

export function updateRule(userId: string, code: string, input: z.infer<typeof updateRuleSchema>) {
  return inWork(userId, (tx, registerId) => updateRuleIn(tx, userId, registerId, code, input));
}

/** `updateRule` inside the caller's transaction. */
export async function updateRuleIn(tx: WorkTx, userId: string, registerId: string, code: string, input: z.infer<typeof updateRuleSchema>) {
  const row = await liveRule(tx, code);
  assertVersion(row.version, input.version);
  const { version: _version, ...patch } = input;
  const diff = changedFields(row, patch);
  assertCoherent({ direction: String(diff.direction ?? row.direction), unit: String(diff.unit ?? row.unit) });
  if (Object.keys(diff).length === 0) return serializeRule(row, await loadPeople(tx));
  // A rule changed after validation goes back to unvalidated, and its events' marks with it (spec §4.6).
  const unvalidate = row.validatedAt !== null && COMPUTING_SETTINGS.some((field) => field in diff);
  const data = unvalidate ? { ...diff, validatedAt: null, validatedBy: null, validatedByMemberId: null } : diff;
  assertUpdated((await tx.workRule.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
  await logChanges(tx, registerId, 'rule', row.code, row, data);
  if (DATE_SETTINGS.some((field) => field in diff)) await recomputeEvents(tx, await computedEventsWhere(tx, userId, { ruleCode: row.code }));
  return serializeRule(await tx.workRule.findUniqueOrThrow({ where: { id: row.id } }), await loadPeople(tx));
}

/** A rule goes to the trash while no event, live or in the trash (it may come back), is computed by it. */
export function trashRule(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveRule(tx, code);
    assertVersion(row.version, version);
    if (await tx.workEvent.count({ where: { ruleCode: code, register: { userId } } }) > 0) {
      throw new AppError(409, 'Alcuni eventi, anche nel cestino, si calcolano con questa regola: cambiarli o eliminarli prima di eliminarla.');
    }
    const deletedAt = new Date();
    assertUpdated((await tx.workRule.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'rule', code, row, { deletedAt });
    return { code, version: row.version + 1 };
  });
}

export function restoreRule(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workRule.findFirst({ where: { code, deletedAt: { not: null } } });
    if (!row) throw new AppError(404, 'Regola non trovata.');
    assertVersion(row.version, version);
    assertUpdated((await tx.workRule.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'rule', code, row, { deletedAt: null });
    await recomputeEvents(tx, await computedEventsWhere(tx, userId, { ruleCode: code }));
    return serializeRule(await tx.workRule.findUniqueOrThrow({ where: { id: row.id } }), await loadPeople(tx));
  });
}

/**
 * The lawyer validates a rule: `validatedAt` and the member who did it (the session's, unless another is named), and a
 * diary entry on every practice that has an event computed by it (spec §4.6; spec 2026-12-03 §3.3). The text column
 * is emptied: it is the catalogue's own mark, and the rule is now the firm's to answer for.
 *
 * The diary's line does not say who: its author is the member, and the page shows it. A name written in the text would
 * stay there under the member's old name if he were renamed, where the pseudonymiser, which replaces the names the
 * firm has now, would not find it.
 */
export function validateRule(userId: string, code: string, input: z.infer<typeof validateRuleSchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const row = await liveRule(tx, code);
    assertVersion(row.version, input.version);
    await assertAssignable(tx, input.validatedByMemberId, null);
    const memberId = input.validatedByMemberId ?? selfOf(selfMemberId);
    const validatedAt = new Date();
    const data = { validatedAt, validatedByMemberId: memberId, validatedBy: null };
    assertUpdated((await tx.workRule.updateMany({ where: { id: row.id, version: row.version }, data: { ...data, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'rule', code, row, data);
    const events = await tx.workEvent.findMany({
      where: { ruleCode: code, deletedAt: null, register: { userId }, proceeding: { deletedAt: null, practice: { deletedAt: null } } },
      select: { proceeding: { select: { practice: { select: { id: true, code: true, registerId: true } } } } },
    });
    const practices = new Map(events.map((event) => [event.proceeding.practice.id, event.proceeding.practice]));
    const today = todayRome();
    for (const practice of practices.values()) {
      const entry = await tx.workDiaryEntry.create({
        data: { registerId: practice.registerId, practiceId: practice.id, date: today, authorMemberId: memberId, text: `Regola ${code} validata.`, kind: 'rule_validation' },
      });
      await logChanges(tx, practice.registerId, 'diary', practice.code, null, { date: entry.date, authorMemberId: entry.authorMemberId, text: entry.text, kind: entry.kind });
    }
    return { rule: serializeRule(await tx.workRule.findUniqueOrThrow({ where: { id: row.id } }), await loadPeople(tx)), practices: practices.size };
  });
}

/** The date a rule would give for an origin day, with the marks, or why it cannot. */
export function previewRule(userId: string, code: string, query: z.infer<typeof previewSchema>) {
  return inWork(userId, async (tx) => {
    const rule = await liveRule(tx, code);
    const result = computeTerm({
      originDay: query.origin,
      rule: {
        code: rule.code,
        direction: rule.direction as 'forward' | 'backward',
        quantity: rule.quantity,
        unit: rule.unit as 'days' | 'months' | 'years',
        summerSuspension: rule.summerSuspension,
        holidayPolicy: rule.holidayPolicy as 'extend' | 'anticipate',
        saturdayIsHoliday: rule.saturdayIsHoliday,
      },
      suspension: query.suspension === 'not_stated' ? null : query.suspension,
      extraHolidays: holidaysOf(await loadHolidays(tx), query.court ?? null),
      viaPec: query.pec === 'true',
      originTime: query.time,
    });
    if (!result.ok) return { ok: false as const, refused: result.refused };
    const marks: string[] = [...result.marks];
    if (rule.validatedAt === null) marks.push('rule-unvalidated');
    return { ok: true as const, day: result.day, marks: marks.map((mark) => ({ code: mark, text: MARK_TEXT[mark] ?? mark })) };
  });
}
