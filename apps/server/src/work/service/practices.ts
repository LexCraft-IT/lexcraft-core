import { z } from 'zod';
import type { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { codeWasGiven, nextPracticeCode } from '../codes';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, STALE_COPY, type WorkTx } from './common';
import { computedEventsWhere, recomputeEvents } from './computation';
import { areasByType } from './lists';
import { assertOriginsRestorable, livePractice } from './read';
import { serializePractice } from './serialize';

/**
 * Practices (spec §2.2): one per work dossier per register, with the firm's data. A practice hangs on a dossier of kind
 * `lavoro` of the same user, which it creates when it is not given one. The dossier keeps its sources, notes and
 * highlights; the practice adds what only the desktop app holds.
 */

const fields = {
  client: v.shortText.nullable(),
  counterparty: v.shortText.nullable(),
  counterpartyLawyer: v.shortText.nullable(),
  counterpartyLawyerPec: v.shortText.nullable(),
  responsible: v.shortText.nullable(),
  collaborator: v.shortText.nullable(),
  status: v.closed(v.PRACTICE_STATUSES, 'Stato non previsto.'),
  outcome: v.longText.nullable(),
  quoteStatus: v.closed(v.QUOTE_STATUSES, 'Stato del preventivo non previsto.').nullable(),
  quoteAmountCents: v.cents.nullable(),
  notes: v.longText.nullable(),
  insolvencyProcedure: z.boolean(),
};
const dossierId = z.string().min(1).max(64);

export const createPracticeSchema = z
  .object({ ...fields, code: v.practiceCode, dossierId, name: v.name })
  .partial()
  .strict()
  .refine((input) => !(input.dossierId !== undefined && input.name !== undefined), { message: 'Il nome si indica solo se il dossier va creato.' });
export const updatePracticeSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const practiceQuerySchema = z.object({
  status: v.closed(v.PRACTICE_STATUSES, 'Stato non previsto.').optional(),
  person: v.name.optional(),
  area: v.closed(v.AREAS, 'Area non prevista.').optional(),
  text: v.name.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

export async function listPractices(userId: string, query: z.infer<typeof practiceQuerySchema>) {
  return inWork(userId, async (tx, registerId) => {
    const where: Prisma.WorkPracticeWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null };
    const and: Prisma.WorkPracticeWhereInput[] = [];
    if (query.status) where.status = query.status;
    if (query.person) and.push({ OR: [{ responsible: query.person }, { collaborator: query.person }] });
    if (query.text) {
      and.push({ OR: [{ code: { contains: query.text } }, { client: { contains: query.text } }, { counterparty: { contains: query.text } }, { dossier: { name: { contains: query.text } } }] });
    }
    if (query.area) {
      const types = [...(await areasByType(tx))].filter(([, area]) => area === query.area).map(([type]) => type);
      and.push({ proceedings: { some: { deletedAt: null, type: { in: types } } } });
    }
    if (and.length) where.AND = and;
    return (await tx.workPractice.findMany({ where, orderBy: { code: 'asc' } })).map(serializePractice);
  });
}

export function getPractice(userId: string, code: string) {
  return inWork(userId, async (tx, registerId) => serializePractice(await livePractice(tx, registerId, code)));
}

export function createPractice(userId: string, input: z.infer<typeof createPracticeSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const { code: wantedCode, dossierId: givenDossier, name, ...rest } = input;
    let dossierIdOfPractice: string;
    if (givenDossier !== undefined) {
      const dossier = await tx.dossier.findFirst({ where: { id: givenDossier, userId }, select: { id: true, kind: true } });
      if (!dossier) throw new AppError(404, 'Dossier non trovato.');
      if (dossier.kind !== 'lavoro') throw new AppError(400, 'Una pratica si lega a un dossier di lavoro.');
      if (await tx.workPractice.findFirst({ where: { registerId, dossierId: dossier.id }, select: { id: true } })) {
        throw new AppError(409, 'Questo dossier ha già una pratica.');
      }
      dossierIdOfPractice = dossier.id;
    } else {
      dossierIdOfPractice = '';
    }
    if (wantedCode !== undefined && (await codeWasGiven(tx, registerId, 'practice', wantedCode))) {
      throw new AppError(409, 'Questo codice è già stato usato.');
    }
    const code = wantedCode ?? (await nextPracticeCode(tx, registerId));
    if (givenDossier === undefined) {
      // The dossier a practice creates is named as the lawyer says, or after the practice's code (never a client's name unasked).
      dossierIdOfPractice = (await tx.dossier.create({ data: { name: name ?? code, userId, kind: 'lavoro' }, select: { id: true } })).id;
    }
    const data = { ...rest, registerId, dossierId: dossierIdOfPractice, code };
    const row = await tx.workPractice.create({ data });
    await logChanges(tx, registerId, 'practice', code, null, { ...rest, dossierId: dossierIdOfPractice, code });
    return serializePractice(row);
  });
}

export function updatePractice(userId: string, code: string, input: z.infer<typeof updatePracticeSchema>) {
  return inWork(userId, async (tx, registerId) => {
    const row = await livePractice(tx, registerId, code);
    assertVersion(row.version, input.version);
    const { version: _version, ...patch } = input;
    const diff = changedFields(row, patch);
    if (Object.keys(diff).length === 0) return serializePractice(row);
    assertUpdated((await tx.workPractice.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'practice', code, row, diff);
    return serializePractice(await tx.workPractice.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * The practice's name is its dossier's: a rename from the practice folder (`titolo`, spec §8.1) writes the dossier, as the
 * dossier's own rename does, and logs it under the practice (field `title`). The name is a value of `validation.name`.
 */
export function renamePractice(userId: string, code: string, name: string, expected: string) {
  return inWork(userId, async (tx, registerId) => {
    const row = await livePractice(tx, registerId, code);
    const dossier = await tx.dossier.findFirst({ where: { id: row.dossierId, userId }, select: { name: true } });
    if (!dossier) throw new AppError(404, 'Dossier non trovato.');
    // The name the caller read: another one was written meanwhile, and the dossier has no version to say so.
    if (dossier.name !== expected) throw new AppError(409, STALE_COPY, 'version_conflict');
    if (dossier.name === name) return;
    await tx.dossier.update({ where: { id: row.dossierId }, data: { name } });
    await logChanges(tx, registerId, 'practice', code, { title: dossier.name }, { title: name });
  });
}

/**
 * A practice goes to the trash with what hangs on it: its proceedings, their events and its diary, all marked with the
 * same instant, so that restoring the practice brings back exactly those (and not what was trashed before).
 */
export function trashPractice(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await livePractice(tx, registerId, code);
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workPractice.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'practice', code, row, { deletedAt });
    const proceedings = await tx.workProceeding.findMany({ where: { practiceId: row.id, deletedAt: null }, select: { id: true, code: true } });
    for (const proceeding of proceedings) {
      const events = await tx.workEvent.findMany({ where: { proceedingId: proceeding.id, deletedAt: null }, select: { code: true } });
      await tx.workEvent.updateMany({ where: { proceedingId: proceeding.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
      for (const event of events) await logChanges(tx, registerId, 'event', event.code, { deletedAt: null }, { deletedAt }, deletedAt);
      await logChanges(tx, registerId, 'proceeding', proceeding.code, { deletedAt: null }, { deletedAt }, deletedAt);
    }
    await tx.workProceeding.updateMany({ where: { practiceId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    const entries = await tx.workDiaryEntry.findMany({ where: { practiceId: row.id, deletedAt: null }, select: { id: true } });
    await tx.workDiaryEntry.updateMany({ where: { practiceId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    for (let n = 0; n < entries.length; n += 1) await logChanges(tx, registerId, 'diary', code, { deletedAt: null }, { deletedAt }, deletedAt);
    return { code, version: row.version + 1 };
  });
}

export function restorePractice(userId: string, code: string, version: number) {
  return inWork(userId, async (tx, registerId) => {
    const row = await tx.workPractice.findFirst({ where: { registerId, code, deletedAt: { not: null } } });
    if (!row) throw new AppError(404, 'Pratica non trovata.');
    assertVersion(row.version, version);
    const at = row.deletedAt as Date;
    // Events that come back are computed from origins that come back with them, or from live ones: else refused.
    const coming = await tx.workEvent.findMany({ where: { deletedAt: at, proceeding: { practiceId: row.id } }, select: { id: true, originEventId: true } });
    await assertOriginsRestorable(tx, coming, new Set(coming.map((event) => event.id)));
    assertUpdated((await tx.workPractice.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'practice', code, row, { deletedAt: null });
    const proceedings = await tx.workProceeding.findMany({ where: { practiceId: row.id, deletedAt: at }, select: { id: true, code: true } });
    await tx.workProceeding.updateMany({ where: { practiceId: row.id, deletedAt: at }, data: { deletedAt: null, version: { increment: 1 } } });
    for (const proceeding of proceedings) {
      const events = await tx.workEvent.findMany({ where: { proceedingId: proceeding.id, deletedAt: at }, select: { code: true } });
      await tx.workEvent.updateMany({ where: { proceedingId: proceeding.id, deletedAt: at }, data: { deletedAt: null, version: { increment: 1 } } });
      for (const event of events) await logChanges(tx, registerId, 'event', event.code, { deletedAt: at }, { deletedAt: null });
      await logChanges(tx, registerId, 'proceeding', proceeding.code, { deletedAt: at }, { deletedAt: null });
    }
    const entries = await tx.workDiaryEntry.findMany({ where: { practiceId: row.id, deletedAt: at }, select: { id: true } });
    await tx.workDiaryEntry.updateMany({ where: { practiceId: row.id, deletedAt: at }, data: { deletedAt: null, version: { increment: 1 } } });
    for (let n = 0; n < entries.length; n += 1) await logChanges(tx, registerId, 'diary', code, { deletedAt: at }, { deletedAt: null });
    // The dates may have moved while it was away (a holiday, a rule): they are brought up to date.
    await recomputeEvents(tx, await computedEventsWhere(tx, userId, { proceeding: { practiceId: row.id } }));
    return serializePractice(await tx.workPractice.findUniqueOrThrow({ where: { id: row.id } }));
  });
}

/**
 * The trash's guard (`src/trash/dossierGuard.ts`): a dossier that has a practice, live or in the Work trash, is not
 * deleted (409). The practice holds the firm's deadlines, and deleting the dossier would take them with it for good, or
 * fail. Until there is an explicit «empty the Work trash», a practice in the Work trash is restored first.
 */
export async function guardDossierDelete(tx: WorkTx, userId: string, dossierId: string): Promise<void> {
  const practices = await tx.workPractice.findMany({ where: { dossierId, register: { userId } }, orderBy: { code: 'asc' } });
  if (practices.length === 0) return;
  const live = practices.filter((practice) => practice.deletedAt === null);
  if (live.length > 0) {
    throw new AppError(409, `Il dossier è la pratica ${live.map((practice) => practice.code).join(', ')} del Lavoro: elimina prima la pratica dal Lavoro, poi il dossier.`, 'dossier_has_practice');
  }
  throw new AppError(409, `La pratica ${practices.map((practice) => practice.code).join(', ')} è nel cestino del Lavoro e tiene ancora questo dossier: finché la pratica esiste, anche nel cestino, il dossier non si elimina.`, 'dossier_has_practice_in_trash');
}
