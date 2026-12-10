import { z } from 'zod';
import type { WorkDocumentTemplate, WorkDocumentTemplateVersion } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { chunks } from '../chunks';
import type { DocumentTemplate, DocumentTemplateDetail } from '../contract';
import { cleanFolder } from '../documents/files';
import { readBody, sizeOf, usesOf, type TemplateBody } from '../templates/body';
import { recordTemplate } from '../templates/record';
import * as v from '../validation';
import { assertUpdated, assertVersion, changedFields, inWork, logChanges, type WorkTx } from './common';
import { loadPeople, memberRef } from './people';

/**
 * The firm's document templates (B4, spec docs/superpowers/specs/2026-12-10-work-document-templates-design.md §4.5, §9,
 * §10): written in the app's editor, kept as a tree of our own (`../templates/body.ts`) in the encrypted database. Local
 * only, as all of Work. Firm-wide, as the lists: a template belongs to no register.
 *
 * - **A change of the text is a version**; a change of the name, the folder or the letterhead is not. A number is never
 *   given twice, and the last `KEPT` versions are kept.
 * - **A template's words never leave it**: it may be an old act with the names taken out, or almost. The change log says
 *   that its name, its folder or its text changed, never what they say, and no message repeats one.
 * - Each save and each removal is a typed event (`../templates/record.ts`), after its transaction.
 */

const NOT_FOUND = 'Modello non trovato.';
/** How many versions of a template are kept. */
export const KEPT = 50;
const CHANGED = '(modificato)';

const folder = z
  .string()
  .max(2000, { message: 'La cartella è troppo lunga.' })
  .transform((raw, ctx) => {
    const cleaned = cleanFolder(raw);
    if (cleaned === null) ctx.addIssue({ code: 'custom', message: 'Cartella non valida: al più quattro livelli di 1-60 caratteri, 200 in tutto.' });
    return cleaned ?? '';
  });
const fields = {
  name: z.string().trim().min(1, { message: 'Il nome del modello è obbligatorio.' }).max(120, { message: 'Il nome del modello supera 120 caratteri.' }).refine((value) => !value.includes('\0'), { message: 'Il testo contiene un carattere non valido.' }),
  description: v.optionalText(300),
  folder,
  letterhead: z.boolean(),
  // Checked by `readBody`, which also answers 422 past a bound.
  body: z.unknown().refine((value) => value !== undefined && value !== null, { message: 'Manca il testo del modello.' }),
};
export const createTemplateSchema = z.object(fields).partial({ description: true, folder: true, letterhead: true }).strict();
export const updateTemplateSchema = z.object({ ...fields, version: v.version }).partial().required({ version: true }).strict();
export const templatesQuerySchema = z.object({ trashed: z.enum(['true', 'false'], { error: 'Valore non previsto.' }).default('false') });
export const templateQuerySchema = z.object({ number: z.coerce.number().int().min(1, { message: 'Versione non valida.' }).max(1_000_000).optional() });

type Version = WorkDocumentTemplateVersion;
/** A stored text is one `readBody` let through: it is read as it is. */
const bodyOf = (version: Version): TemplateBody => version.body as unknown as TemplateBody;

const serialize = (row: WorkDocumentTemplate, current: Version): DocumentTemplate => ({
  id: row.id,
  origin: 'firm',
  version: row.version,
  name: row.name,
  description: row.description,
  folder: row.folder,
  letterhead: row.letterhead,
  currentVersion: current.number,
  ...usesOf(bodyOf(current)),
  approvedOn: null,
  copiedFrom: row.copiedFrom,
  updatedAt: row.updatedAt.toISOString(),
  deletedAt: row.deletedAt?.toISOString() ?? null,
});

async function liveTemplate(tx: WorkTx, id: string): Promise<WorkDocumentTemplate> {
  const row = await tx.workDocumentTemplate.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw new AppError(404, NOT_FOUND);
  return row;
}
const currentOf = (tx: WorkTx, templateId: string): Promise<Version> => tx.workDocumentTemplateVersion.findFirstOrThrow({ where: { templateId }, orderBy: { number: 'desc' } });

/** A template with its text: the current version's, or `number`'s. */
async function detail(tx: WorkTx, row: WorkDocumentTemplate, number?: number): Promise<DocumentTemplateDetail> {
  const current = await currentOf(tx, row.id);
  const shown = number === undefined || number === current.number ? current : await tx.workDocumentTemplateVersion.findFirst({ where: { templateId: row.id, number } });
  if (!shown) throw new AppError(400, 'Il modello non ha questa versione.');
  const versions = await tx.workDocumentTemplateVersion.findMany({ where: { templateId: row.id }, orderBy: { number: 'desc' }, select: { number: true, memberId: true, createdAt: true } });
  const people = await loadPeople(tx);
  return {
    ...serialize(row, current),
    body: bodyOf(shown),
    versions: versions.map((version) => ({ number: version.number, addedBy: memberRef(people, version.memberId), createdAt: version.createdAt.toISOString() })),
    source: null,
  };
}

/** The change log's row: what changed, never its words. */
async function logTemplate(tx: WorkTx, registerId: string, before: Record<string, unknown> | null, after: Record<string, unknown>): Promise<void> {
  const now = { ...after };
  const was = before === null ? null : { ...before };
  for (const key of ['name', 'description', 'folder']) {
    if (!(key in now)) continue;
    now[key] = now[key] === null || now[key] === '' ? now[key] : CHANGED;
    if (was) was[key] = null;
  }
  await logChanges(tx, registerId, 'document-template', '', was, now);
}

export function listTemplates(userId: string, query: z.infer<typeof templatesQuerySchema>): Promise<DocumentTemplate[]> {
  return inWork(userId, async (tx) => {
    const rows = await tx.workDocumentTemplate.findMany({ where: { deletedAt: query.trashed === 'true' ? { not: null } : null }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    const current = new Map<string, Version>();
    for (const part of chunks(rows.map((row) => row.id))) {
      const numbers = await tx.workDocumentTemplateVersion.groupBy({ by: ['templateId'], where: { templateId: { in: part } }, _max: { number: true } });
      // One text at a time: only the current one of each, never every version's.
      for (const { templateId, _max } of numbers) current.set(templateId, await tx.workDocumentTemplateVersion.findFirstOrThrow({ where: { templateId, number: _max.number ?? 0 } }));
    }
    return rows.flatMap((row) => {
      const version = current.get(row.id);
      return version ? [serialize(row, version)] : [];
    });
  });
}

export function getTemplate(userId: string, id: string, number?: number): Promise<DocumentTemplateDetail> {
  return inWork(userId, async (tx) => detail(tx, await liveTemplate(tx, id), number));
}

const recordSave = (userId: string, saved: DocumentTemplateDetail, body: TemplateBody, how: 'new' | 'copy' | 'version') =>
  recordTemplate(userId, 'template_saved', { how, copiedFrom: how === 'copy' ? saved.copiedFrom : null, ...sizeOf(body), asks: saved.asks.length, fields: saved.fields, letterhead: saved.letterhead });

/** A live template's current text, for the one that uses it. */
export async function firmText(tx: WorkTx, id: string) {
  const row = await liveTemplate(tx, id);
  const current = await currentOf(tx, row.id);
  return { id: row.id, name: row.name, folder: row.folder, letterhead: row.letterhead, copiedFrom: row.copiedFrom, number: current.number, body: bodyOf(current) };
}

/** `copy`: the template is a copy, of one of the app's (its key) or of one of the firm's. */
export async function createTemplate(userId: string, input: z.infer<typeof createTemplateSchema>, copy?: { copiedFrom: string | null }): Promise<DocumentTemplateDetail> {
  const body = readBody(input.body);
  const saved = await inWork(userId, async (tx, registerId, selfMemberId) => {
    const data = { name: input.name, description: input.description ?? null, folder: input.folder ?? '', letterhead: input.letterhead ?? false, copiedFrom: copy?.copiedFrom ?? null };
    const row = await tx.workDocumentTemplate.create({ data });
    await tx.workDocumentTemplateVersion.create({ data: { templateId: row.id, number: 1, body: body as object, memberId: selfMemberId } });
    await logTemplate(tx, registerId, null, { ...data, textVersion: 1 });
    return detail(tx, row);
  });
  await recordSave(userId, saved, body, copy ? 'copy' : 'new');
  return saved;
}

export async function updateTemplate(userId: string, id: string, input: z.infer<typeof updateTemplateSchema>): Promise<DocumentTemplateDetail> {
  const body = input.body === undefined ? null : readBody(input.body);
  const { saved, wrote } = await inWork(userId, async (tx, registerId, selfMemberId) => {
    const row = await liveTemplate(tx, id);
    assertVersion(row.version, input.version);
    const diff = changedFields(row, { name: input.name, description: input.description, folder: input.folder, letterhead: input.letterhead });
    const current = await currentOf(tx, row.id);
    // The same text saved again is no version.
    const text = body !== null && JSON.stringify(body) !== JSON.stringify(bodyOf(current)) ? body : null;
    if (text === null && Object.keys(diff).length === 0) return { saved: await detail(tx, row), wrote: false };
    assertUpdated((await tx.workDocumentTemplate.updateMany({ where: { id: row.id, version: row.version }, data: { ...diff, version: { increment: 1 } } })).count);
    const number = current.number + 1;
    if (text !== null) {
      await tx.workDocumentTemplateVersion.create({ data: { templateId: row.id, number, body: text as object, memberId: selfMemberId } });
      await tx.workDocumentTemplateVersion.deleteMany({ where: { templateId: row.id, number: { lte: number - KEPT } } });
    }
    await logTemplate(tx, registerId, { ...row, textVersion: current.number }, { ...diff, ...(text === null ? {} : { textVersion: number }) });
    return { saved: await detail(tx, await liveTemplate(tx, id)), wrote: text !== null };
  });
  if (wrote && body !== null) await recordSave(userId, saved, body, 'version');
  return saved;
}

export async function trashTemplate(userId: string, id: string, version: number): Promise<{ id: string; version: number }> {
  const answer = await inWork(userId, async (tx, registerId) => {
    const row = await liveTemplate(tx, id);
    assertVersion(row.version, version);
    const deletedAt = new Date();
    assertUpdated((await tx.workDocumentTemplate.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt, version: { increment: 1 } } })).count);
    await logTemplate(tx, registerId, { deletedAt: null }, { deletedAt });
    return { id: row.id, version: row.version + 1 };
  });
  await recordTemplate(userId, 'template_removed', { how: 'trashed' });
  return answer;
}

export async function restoreTemplate(userId: string, id: string, version: number): Promise<DocumentTemplateDetail> {
  const answer = await inWork(userId, async (tx, registerId) => {
    const row = await tx.workDocumentTemplate.findFirst({ where: { id, deletedAt: { not: null } } });
    if (!row) throw new AppError(404, NOT_FOUND);
    assertVersion(row.version, version);
    assertUpdated((await tx.workDocumentTemplate.updateMany({ where: { id: row.id, version: row.version }, data: { deletedAt: null, version: { increment: 1 } } })).count);
    await logTemplate(tx, registerId, { deletedAt: row.deletedAt }, { deletedAt: null });
    return detail(tx, await liveTemplate(tx, id));
  });
  await recordTemplate(userId, 'template_removed', { how: 'restored' });
  return answer;
}

/** From the trash only. The documents made from it stay, and no longer say which template they came from. */
export async function deleteTemplateForGood(userId: string, id: string, version: number): Promise<void> {
  await inWork(userId, async (tx, registerId) => {
    const row = await tx.workDocumentTemplate.findFirst({ where: { id } });
    if (!row) throw new AppError(404, NOT_FOUND);
    if (row.deletedAt === null) throw new AppError(409, 'Il modello non è nel cestino: metterlo nel cestino prima di eliminarlo per sempre.', 'template_live');
    assertVersion(row.version, version);
    await tx.workDocumentVersion.updateMany({ where: { templateId: row.id }, data: { templateId: null, templateNumber: null } });
    assertUpdated((await tx.workDocumentTemplate.deleteMany({ where: { id: row.id, version: row.version } })).count);
    await logTemplate(tx, registerId, { deletedForGood: null }, { deletedForGood: 'true' });
  });
  await recordTemplate(userId, 'template_removed', { how: 'deleted' });
}
