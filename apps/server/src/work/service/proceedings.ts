import { z } from 'zod';
import type { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import { codeWasGiven, nextProceedingCode } from '../codes';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { computedEventsWhere, recomputeEvents } from './computation';
import { ensureOwnTasks } from '../ownTasks';
import { syncEventTasksOf } from './linkedTasks';
import { areasByType } from './lists';
import { restorePartiesWith, trashPartiesWith } from './parties';
import { assertOriginsRestorable, liveProceeding, livePractice } from './read';
import { serializeProceeding } from './serialize';

/**
 * Proceedings (spec §2.3): the practice's code, a dash and a letter. `type`, `rite`, `degree`, `clientRole` and `court`
 * are values of the firm's lists, kept as written. A change of the court or of the summer suspension recomputes the
 * proceeding's computed events (spec §4.6).
 *
 * Its judge is a party of the proceeding (`parties.ts`, spec 2026-12-03 §2.3): the name once written here is no longer
 * written nor read, and a body that carries it is 400. The parties of a proceeding follow it into the trash and back.
 */

const fields = {
  type: v.shortText.nullable(),
  rite: v.shortText.nullable(),
  degree: v.shortText.nullable(),
  subject: v.longText.nullable(),
  clientRole: v.shortText.nullable(),
  court: v.shortText.nullable(),
  section: v.shortText.nullable(),
  docketNumber: v.shortText.nullable(),
  decisionNumber: v.shortText.nullable(),
  valueCents: v.cents.nullable(),
  valueIndeterminable: z.boolean(),
  costsAwardedCents: v.cents.nullable(),
  costsCollectedCents: v.cents.nullable(),
  status: v.closed(v.PROCEEDING_STATUSES, 'Stato non previsto.'),
  outcome: v.longText.nullable(),
  notes: v.longText.nullable(),
  summerSuspension: v.closed(['yes', 'no'], 'Sospensione feriale non prevista.').nullable(),
};

export const createProceedingSchema = z.object({ ...fields, practice: v.practiceCode }).partial().required({ practice: true }).strict();
export const updateProceedingSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const proceedingQuerySchema = z.object({
  practice: v.practiceCode.optional(),
  area: v.closed(v.AREAS, 'Area non prevista.').optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

export function listProceedings(userId: string, query: z.infer<typeof proceedingQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const where: Prisma.WorkProceedingWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null };
    if (query.practice) where.practice = { code: query.practice, deletedAt: null };
    else where.practice = { deletedAt: null };
    if (query.area) where.type = { in: [...(await areasByType(tx))].filter(([, area]) => area === query.area).map(([type]) => type) };
    const rows = await tx.workProceeding.findMany({ where, include: { practice: { select: { code: true } } }, orderBy: { code: 'asc' } });
    return rows.map((row) => serializeProceeding(row, row.practice.code));
  });
}

export function getProceeding(userId: string, code: string) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveProceeding(tx, registerId, code);
    return serializeProceeding(row, row.practice.code);
  });
}

export function createProceeding(userId: string, input: z.infer<typeof createProceedingSchema>) {
  return inWork(userId, (tx, registerId) => createProceedingIn(tx, registerId, input));
}

/**
 * `createProceeding` inside the caller's transaction. `wantedCode` is a code the caller brings (the import: the one in the
 * workbook): it must be the practice's code, a dash and letters, and never one that was given before.
 */
export async function createProceedingIn(tx: WorkTx, registerId: string, input: z.infer<typeof createProceedingSchema>, wantedCode?: string) {
  const { practice: practiceCode, ...rest } = input;
  const practice = await livePractice(tx, registerId, practiceCode);
  if (wantedCode !== undefined) {
    if (!wantedCode.startsWith(`${practice.code}-`) || !v.PROCEEDING_CODE.test(wantedCode)) throw new AppError(400, 'Il codice del procedimento non è quello della sua pratica.');
    if (await codeWasGiven(tx, registerId, 'proceeding', wantedCode)) throw new AppError(409, 'Questo codice è già stato usato.');
  }
  const code = wantedCode ?? (await nextProceedingCode(tx, registerId, practice.code));
  const row = await tx.workProceeding.create({ data: { ...rest, registerId, practiceId: practice.id, code } });
  await logChanges(tx, registerId, 'proceeding', code, null, { ...rest, code });
  return serializeProceeding(row, practice.code);
}

export function updateProceeding(userId: string, code: string, input: z.infer<typeof updateProceedingSchema>) {
  return inWork(userId, (tx, registerId) => updateProceedingIn(tx, userId, registerId, code, input));
}

/** `updateProceeding` inside the caller's transaction. */
export async function updateProceedingIn(tx: WorkTx, userId: string, registerId: string, code: string, input: z.infer<typeof updateProceedingSchema>) {
  const row = await liveProceeding(tx, registerId, code);
  assertVersion(row.version, input.version);
  const { version: _version, ...patch } = input;
  const diff = changedFields(row, patch);
  if (Object.keys(diff).length === 0) return serializeProceeding(row, row.practice.code);
  assertUpdated((await tx.workProceeding.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
  await logChanges(tx, registerId, 'proceeding', code, row, diff);
  // The suspension and the court decide the dates of its computed events (spec §4.4, §4.3).
  if ('summerSuspension' in diff || 'court' in diff) await recomputeEvents(tx, await computedEventsWhere(tx, userId, { proceedingId: row.id }));
  return serializeProceeding(await tx.workProceeding.findUniqueOrThrow({ where: { id: row.id } }), row.practice.code);
}

/** A proceeding goes to the trash with its events, unless an event of another proceeding is computed from one of them. */
export function trashProceeding(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await liveProceeding(tx, registerId, code);
    assertVersion(row.version, version);
    const events = await tx.workEvent.findMany({ where: { proceedingId: row.id, deletedAt: null }, select: { id: true, code: true } });
    // Counted in pieces: a `count` with a long `in` is one Prisma does not split (`../chunks`).
    let outside = 0;
    for (const part of chunks(events.map((event) => event.id))) outside += await tx.workEvent.count({ where: { originEventId: { in: part }, deletedAt: null, proceedingId: { not: row.id } } });
    if (outside > 0) throw new AppError(409, "Eventi di un altro procedimento si calcolano da questo: cambiarli prima di eliminarlo.");
    const deletedAt = new Date();
    assertUpdated((await tx.workProceeding.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'proceeding', code, row, { deletedAt });
    await tx.workEvent.updateMany({ where: { proceedingId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    for (const event of events) await logChanges(tx, registerId, 'event', event.code, { deletedAt: null }, { deletedAt }, deletedAt);
    await trashPartiesWith(tx, registerId, { proceedingId: row.id }, row.practice.code, deletedAt);
    await syncEventTasksOf(tx, events.map((event) => event.id), deletedAt);
    return { code, version: row.version + 1 };
  });
}

export function restoreProceeding(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workProceeding.findFirst({ where: { registerId, code, deletedAt: { not: null } }, include: { practice: true } });
    if (!row) throw new AppError(404, 'Procedimento non trovato.');
    if (row.practice.deletedAt !== null) throw new AppError(409, 'La pratica è nel cestino: ripristinare prima la pratica.');
    assertVersion(row.version, version);
    const at = row.deletedAt as Date;
    // An event that comes back may be computed from one of another proceeding that is still in the trash: refused.
    const coming = await tx.workEvent.findMany({ where: { proceedingId: row.id, deletedAt: at }, select: { id: true, originEventId: true } });
    await assertOriginsRestorable(tx, coming, new Set(coming.map((event) => event.id)));
    assertUpdated((await tx.workProceeding.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'proceeding', code, row, { deletedAt: null });
    const events = await tx.workEvent.findMany({ where: { proceedingId: row.id, deletedAt: at }, select: { code: true } });
    await tx.workEvent.updateMany({ where: { proceedingId: row.id, deletedAt: at }, data: { deletedAt: null, version: { increment: 1 } } });
    for (const event of events) await logChanges(tx, registerId, 'event', event.code, { deletedAt: at }, { deletedAt: null });
    await restorePartiesWith(tx, registerId, { proceedingId: row.id }, row.practice.code, at);
    await syncEventTasksOf(tx, coming.map((event) => event.id), null);
    await ensureOwnTasks(tx, coming.map((event) => event.id));
    await recomputeEvents(tx, await computedEventsWhere(tx, userId, { proceedingId: row.id }));
    return serializeProceeding(await tx.workProceeding.findUniqueOrThrow({ where: { id: row.id } }), row.practice.code);
  });
}
