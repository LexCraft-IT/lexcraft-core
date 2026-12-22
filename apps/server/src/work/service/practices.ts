import { z } from 'zod';
import type { Prisma } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { codeWasGiven, nextPracticeCode } from '../codes';
import { chunks } from '../chunks';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, STALE_COPY, type WorkTx } from './common';
import { computedEventsWhere, recomputeEvents } from './computation';
import { searchNameOf } from '../names';
import { ensureOwnTasks } from '../ownTasks';
import { syncEventTasksOf } from './linkedTasks';
import { areasByType } from './lists';
import { NO_PARTY_NAMES, partyNames, restorePartiesWith, trashPartiesWith } from './parties';
import { assertAssignable, loadPeople } from './people';
import { assertOriginsRestorable, livePractice, practiceNames } from './read';
import { serializePractice } from './serialize';
import { restoreSubjectsOf } from './subjects';

/**
 * Practices (spec §2.2): one per work dossier per register, with the firm's data. A practice hangs on a dossier of kind
 * `lavoro` of the same user, which it creates when it is not given one. The dossier keeps its sources, notes and
 * highlights; the practice adds what only the desktop app holds.
 *
 * Who answers for it is a member of the firm (spec 2026-12-03 §3.3): `responsibleMemberId`, `collaboratorMemberId`.
 * The names once written there as text are no longer written nor read: the members step turned them into members.
 * Its visibility is data (§3.5, G-667): stored, served and filterable, never enforced.
 *
 * Its client, its counterparty and the counterparty's lawyer are parties (`parties.ts`, spec 2026-12-03 §2.3): the
 * text once written on the practice is no longer written nor read (a body that carries it is 400), and an answer names
 * the first client and the first counterparty, for the lists.
 */

const fields = {
  responsibleMemberId: v.uuid.nullable(),
  collaboratorMemberId: v.uuid.nullable(),
  visibility: v.closed(v.VISIBILITIES, 'Visibilità non prevista.'),
  groupId: v.uuid.nullable(),
  status: v.closed(v.PRACTICE_STATUSES, 'Stato non previsto.'),
  outcome: v.longText.nullable(),
  quoteStatus: v.closed(v.QUOTE_STATUSES, 'Stato del preventivo non previsto.').nullable(),
  quoteAmountCents: v.cents.nullable(),
  // What was agreed for this matter, an hour (spec 2026-12-07 §3): it comes before a member's own rate.
  hourlyRateCents: v.hourlyRate.nullable(),
  // How it is billed (spec 2026-12-13 §2.3); null: as the firm bills.
  billingMode: v.closed(v.BILLING_MODES, 'Modo di fatturazione non previsto.').nullable(),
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
  member: v.uuid.optional(),
  scope: v.closed(v.SCOPES, 'Ambito non previsto.').default('firm'),
  visibility: v.closed(v.VISIBILITIES, 'Visibilità non prevista.').optional(),
  area: v.closed(v.AREAS, 'Area non prevista.').optional(),
  text: v.name.optional(),
  trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false'),
});

/**
 * The visibility a write leaves a practice with: `group` names a live group, anything else names none (the group is
 * emptied when the visibility leaves `group`). The table's CHECK holds the same.
 */
async function visibilityOf(tx: WorkTx, current: { visibility: string; groupId: string | null }, patch: { visibility?: string; groupId?: string | null }) {
  const visibility = patch.visibility ?? current.visibility;
  if (visibility !== 'group') {
    if (patch.groupId !== undefined && patch.groupId !== null) throw new AppError(400, 'Il gruppo si indica solo con la visibilità «Il mio gruppo».');
    return { visibility, groupId: null };
  }
  const groupId = patch.groupId !== undefined ? patch.groupId : current.groupId;
  if (groupId === null) throw new AppError(400, 'Con la visibilità «Il mio gruppo» va indicato il gruppo.');
  if (groupId !== current.groupId && !(await tx.workGroup.findFirst({ where: { id: groupId, deletedAt: null }, select: { id: true } }))) {
    throw new AppError(400, 'Il gruppo indicato non esiste.');
  }
  return { visibility, groupId };
}

export async function listPractices(userId: string, query: z.infer<typeof practiceQuerySchema>) {
  return inWork(userId, async (tx, registerId, selfMemberId) => {
    const where: Prisma.WorkPracticeWhereInput = { registerId, deletedAt: query.trashed === 'true' ? { not: null } : null };
    const and: Prisma.WorkPracticeWhereInput[] = [];
    if (query.status) where.status = query.status;
    if (query.visibility) where.visibility = query.visibility;
    if (query.member) and.push({ OR: [{ responsibleMemberId: query.member }, { collaboratorMemberId: query.member }] });
    // «I miei»: the practices the session's member answers for, as responsible or collaborator.
    if (query.scope === 'mine') and.push(selfMemberId === null ? { id: { in: [] } } : { OR: [{ responsibleMemberId: selfMemberId }, { collaboratorMemberId: selfMemberId }] });
    if (query.text) {
      // The code, the dossier's name, or one of its parties by name, as the address book's search reads a name.
      const name = searchNameOf(query.text);
      const named = { OR: [{ searchName: { contains: name } }, { aliases: { some: { deletedAt: null, searchName: { contains: name } } } }] };
      // A practice in the trash has its parties there with it.
      const parties = { some: { deletedAt: query.trashed === 'true' ? { not: null } : null, subject: named } };
      // What the database can say, which may be too much, and `withText` below reads again:
      // - SQLite takes `%` and `_` in a `contains` as wildcards, and Prisma does not escape them: «_» would find every
      //   practice. The search's names have neither on either side (`searchNameOf`). A code has neither, so a text
      //   with one is no code. A dossier's name may have one: it is asked for the pieces of the text between them.
      // - A practice in the trash is asked for any party in the trash, the ones that left it before it went included.
      const pieces = query.text.split(/[%_]+/).filter((piece) => piece !== '');
      const or: Prisma.WorkPracticeWhereInput[] = [];
      if (!WILDCARD.test(query.text)) or.push({ code: { contains: query.text } });
      if (pieces.length > 0) or.push({ dossier: { AND: pieces.map((piece) => ({ name: { contains: piece } })) } });
      if (name !== '') or.push({ parties });
      and.push(or.length > 0 ? { OR: or } : { id: { in: [] } });
    }
    if (query.area) {
      const types = [...(await areasByType(tx))].filter(([, area]) => area === query.area).map(([type]) => type);
      and.push({ proceedings: { some: { deletedAt: null, type: { in: types } } } });
    }
    if (and.length) where.AND = and;
    const people = await loadPeople(tx);
    const found = await tx.workPractice.findMany({ where, orderBy: { code: 'asc' } });
    const names = await partyNames(tx, found);
    const rows = query.text ? await withText(tx, found, query.text) : found;
    const titles = await practiceNames(tx, rows);
    return rows.map((row) => serializePractice(row, people, names.get(row.id) ?? NO_PARTY_NAMES, titles.get(row.dossierId) ?? null));
  });
}

/** What SQLite's LIKE reads as «anything»: Prisma's `contains` does not escape them. */
const WILDCARD = /[%_]/;

/**
 * Of the practices the text filter found, the ones that have the text: in their code, in their dossier's name as it is
 * written, or in the name of a party that is theirs now (of a live practice a live party, of one in the trash a party
 * that went there with it, as `partyNames` reads them). The query finds a little too much (see `listPractices`); what
 * is found is few rows, read again here.
 */
async function withText<T extends { id: string; code: string; dossierId: string; deletedAt: Date | null }>(tx: WorkTx, rows: T[], text: string): Promise<T[]> {
  if (rows.length === 0) return rows;
  const name = searchNameOf(text);
  const instant = new Map(rows.map((row) => [row.id, row.deletedAt?.getTime() ?? null]));
  const byParty = new Set<string>();
  if (name !== '') {
    const named = { OR: [{ searchName: { contains: name } }, { aliases: { some: { deletedAt: null, searchName: { contains: name } } } }] };
    for (const part of chunks(rows.map((row) => row.id))) {
      for (const party of await tx.workParty.findMany({ where: { practiceId: { in: part }, subject: named }, select: { practiceId: true, deletedAt: true } })) {
        if ((party.deletedAt?.getTime() ?? null) === instant.get(party.practiceId)) byParty.add(party.practiceId);
      }
    }
  }
  const dossiers = new Map<string, string>();
  for (const part of chunks(rows.map((row) => row.dossierId))) {
    for (const dossier of await tx.dossier.findMany({ where: { id: { in: part } }, select: { id: true, name: true } })) dossiers.set(dossier.id, dossier.name);
  }
  const wanted = text.toLowerCase();
  const has = (value: string): boolean => value.toLowerCase().includes(wanted);
  return rows.filter((row) => byParty.has(row.id) || has(row.code) || has(dossiers.get(row.dossierId) ?? ''));
}

/** A practice as its card answers it: with who answers for it, and its first client and counterparty by name. */
async function answer(tx: WorkTx, row: Parameters<typeof serializePractice>[0]) {
  return serializePractice(row, await loadPeople(tx), (await partyNames(tx, [row])).get(row.id) ?? NO_PARTY_NAMES, (await practiceNames(tx, [row])).get(row.dossierId) ?? null);
}

export function getPractice(userId: string, code: string) {
  return inWork(userId, async (tx, registerId) => answer(tx, await livePractice(tx, registerId, code)));
}

export function createPractice(userId: string, input: z.infer<typeof createPracticeSchema>) {
  return inWork(userId, (tx, registerId) => createPracticeIn(tx, userId, registerId, input));
}

/** `createPractice` inside the caller's transaction (the import writes everything in one). */
export async function createPracticeIn(tx: WorkTx, userId: string, registerId: string, input: z.infer<typeof createPracticeSchema>) {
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
  await assertAssignable(tx, rest.responsibleMemberId, null);
  await assertAssignable(tx, rest.collaboratorMemberId, null);
  const written = { ...rest, ...(await visibilityOf(tx, { visibility: 'firm', groupId: null }, rest)) };
  const data = { ...written, registerId, dossierId: dossierIdOfPractice, code };
  const row = await tx.workPractice.create({ data });
  await logChanges(tx, registerId, 'practice', code, null, { ...written, dossierId: dossierIdOfPractice, code });
  return answer(tx, row);
}

export function updatePractice(userId: string, code: string, input: z.infer<typeof updatePracticeSchema>) {
  return inWork(userId, (tx, registerId) => updatePracticeIn(tx, registerId, code, input));
}

/** `updatePractice` inside the caller's transaction. */
export async function updatePracticeIn(tx: WorkTx, registerId: string, code: string, input: z.infer<typeof updatePracticeSchema>) {
  const row = await livePractice(tx, registerId, code);
  assertVersion(row.version, input.version);
  const { version: _version, ...sent } = input;
  await assertAssignable(tx, sent.responsibleMemberId, row.responsibleMemberId);
  await assertAssignable(tx, sent.collaboratorMemberId, row.collaboratorMemberId);
  const patch = sent.visibility === undefined && sent.groupId === undefined ? sent : { ...sent, ...(await visibilityOf(tx, row, sent)) };
  const diff = changedFields(row, patch);
  if (Object.keys(diff).length === 0) return answer(tx, row);
  assertUpdated((await tx.workPractice.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
  await logChanges(tx, registerId, 'practice', code, row, diff);
  return answer(tx, await tx.workPractice.findUniqueOrThrow({ where: { id: row.id } }));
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
 * A practice goes to the trash with what hangs on it: its proceedings, their events, its diary and its parties, all
 * marked with the same instant, so that restoring the practice brings back exactly those (and not what was trashed
 * before).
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
      const events = await tx.workEvent.findMany({ where: { proceedingId: proceeding.id, deletedAt: null }, select: { id: true, code: true } });
      await tx.workEvent.updateMany({ where: { proceedingId: proceeding.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
      // Each event's own task goes with it (the impegno).
      await syncEventTasksOf(tx, events.map((event) => event.id), deletedAt);
      for (const event of events) await logChanges(tx, registerId, 'event', event.code, { deletedAt: null }, { deletedAt }, deletedAt);
      await logChanges(tx, registerId, 'proceeding', proceeding.code, { deletedAt: null }, { deletedAt }, deletedAt);
    }
    await tx.workProceeding.updateMany({ where: { practiceId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    const entries = await tx.workDiaryEntry.findMany({ where: { practiceId: row.id, deletedAt: null }, select: { id: true } });
    await tx.workDiaryEntry.updateMany({ where: { practiceId: row.id, deletedAt: null }, data: { deletedAt, version: { increment: 1 } } });
    for (let n = 0; n < entries.length; n += 1) await logChanges(tx, registerId, 'diary', code, { deletedAt: null }, { deletedAt }, deletedAt);
    // Its parties, the proceedings' ones included: the subjects they named are free from now on.
    await trashPartiesWith(tx, registerId, { practiceId: row.id }, code, deletedAt);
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
    // Its group may have gone to the trash while it was away. It comes back to its own people, the narrowest
    // visibility: never to a group that is no longer one, and never wider than it was.
    const groupGone = row.groupId !== null && !(await tx.workGroup.findFirst({ where: { id: row.groupId, deletedAt: null }, select: { id: true } }));
    const back = groupGone ? { deletedAt: null, visibility: 'own', groupId: null } : { deletedAt: null };
    assertUpdated((await tx.workPractice.updateMany({ where: { id: row.id, version: row.version }, data: { ...back, version: { increment: 1 } } })).count);
    await logChanges(tx, registerId, 'practice', code, row, back);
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
    await restorePartiesWith(tx, registerId, { practiceId: row.id }, code, at);
    // Its fee documents were never in the trash with it (they are read through their practice): the subject one names
    // as its recipient was free to go there meanwhile, and comes back with the practice as a party's does.
    const recipients = await tx.workFeeDocument.findMany({ where: { practiceId: row.id, deletedAt: null, recipientSubjectId: { not: null } }, select: { recipientSubjectId: true } });
    await restoreSubjectsOf(tx, registerId, recipients.map((document) => document.recipientSubjectId as string));
    await syncEventTasksOf(tx, coming.map((event) => event.id), null);
    await ensureOwnTasks(tx, coming.map((event) => event.id));
    // The dates may have moved while it was away (a holiday, a rule): they are brought up to date.
    await recomputeEvents(tx, await computedEventsWhere(tx, userId, { proceeding: { practiceId: row.id } }));
    return answer(tx, await tx.workPractice.findUniqueOrThrow({ where: { id: row.id } }));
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
