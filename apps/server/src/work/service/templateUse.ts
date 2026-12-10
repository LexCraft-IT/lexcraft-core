import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler';
import type { DocumentFromTemplate, DocumentTemplate, DocumentTemplateDetail, TemplateExport, TemplatePlaceFound, TemplatePreview } from '../contract';
import type { ActivityData } from '../activity';
import { cleanFileName, cleanFolder } from '../documents/files';
import { resultOf } from '../documents/refusals';
import { isWordDocument, WordPreviewError, wordPreview } from '../documents/wordPreview';
import { usesOf, type TemplateBody } from '../templates/body';
import { BUILTIN_KEY, BUILTIN_TEMPLATES, builtinTemplate, NOT_APPROVED, type BuiltinTemplate } from '../templates/builtin';
import { writeDocx } from '../templates/docx';
import { fieldLabel, TEMPLATE_FIELDS } from '../templates/fields';
import { fill, type Filled } from '../templates/fill';
import { placesOf } from '../templates/known';
import { recordTemplate } from '../templates/record';
import { readValues, type ReadValues } from '../templates/values';
import * as v from '../validation';
import { inWork, type WorkTx } from './common';
import { requireWorkStore, storeMadeDocument } from './documents';
import { createTemplate, firmText, getTemplate } from './documentTemplates';
import { currentLetterhead } from './letterhead';

/**
 * Using a template (spec 2026-12-10-work-document-templates-design §6, §7): the app's own templates, the preview, the
 * document made from one, a copy, an export. A preview writes nothing. What a question is answered is in the document
 * alone: not in a row, a log, an event or a refusal.
 */

const NOT_FOUND = 'Modello non trovato.';
export const templateId = (value: string): boolean => v.uuid.safeParse(value).success || BUILTIN_KEY.test(value);
export const isBuiltin = (id: string): boolean => BUILTIN_KEY.test(id);

const summaryOf = (template: BuiltinTemplate): DocumentTemplate => ({
  id: template.key,
  origin: 'lexcraft',
  version: template.number,
  name: template.name,
  description: template.description,
  folder: template.folder,
  letterhead: template.letterhead,
  currentVersion: template.number,
  ...usesOf(template.body),
  approvedOn: template.approvedOn,
  copiedFrom: null,
  updatedAt: null,
  deletedAt: null,
});
export const builtinSummaries = (): DocumentTemplate[] => BUILTIN_TEMPLATES.map(summaryOf);

export async function readTemplate(userId: string, id: string, number?: number): Promise<DocumentTemplateDetail> {
  if (!isBuiltin(id)) return getTemplate(userId, id, number);
  const template = builtinTemplate(id);
  if (!template) throw new AppError(404, NOT_FOUND);
  return { ...summaryOf(template), body: template.body, versions: [], source: template.source };
}

// --- A template in use ---------------------------------------------------------------------------------------------

const useFields = {
  practice: v.practiceCode,
  proceeding: v.proceedingCode.nullable().optional(),
  event: v.eventCode.nullable().optional(),
  signer: v.uuid.nullable().optional(),
  answers: z
    .array(z.object({ ask: z.string().max(200), value: v.text(4_000) }).strict())
    .max(50, { message: 'Troppe risposte.' })
    .optional(),
};
export const templateUseSchema = z.object(useFields).strict();
export const fromTemplateSchema = z
  .object({
    ...useFields,
    template: z.string().refine(templateId, { message: 'Modello non valido.' }),
    number: z.number().int().min(1, { message: 'Versione non valida.' }),
    name: v.text(2_000).optional(),
    folder: v.text(2_000).optional(),
    date: v.day.optional(),
  })
  .strict();
type Use = z.infer<typeof templateUseSchema>;

interface Text {
  id: string;
  name: string;
  folder: string;
  letterhead: boolean;
  number: number;
  body: TemplateBody;
  builtin: BuiltinTemplate | null;
  /** The words nobody approved yet (§7.2): one of the app's, or a copy of it whose text was not touched. */
  unapproved: boolean;
}

async function textOf(tx: WorkTx, id: string): Promise<Text> {
  if (!isBuiltin(id)) {
    const { copiedFrom, ...text } = await firmText(tx, id);
    const original = copiedFrom === null ? null : builtinTemplate(copiedFrom);
    return { ...text, builtin: null, unapproved: original !== null && original.approvedOn === null && JSON.stringify(original.body) === JSON.stringify(text.body) };
  }
  const builtin = builtinTemplate(id);
  if (!builtin) throw new AppError(404, NOT_FOUND);
  return { id, name: builtin.name, folder: builtin.folder, letterhead: builtin.letterhead, number: builtin.number, body: builtin.body, builtin, unapproved: builtin.approvedOn === null };
}

interface Merged {
  text: Text;
  read: ReadValues;
  filled: Filled;
  asks: string[];
  fields: string[];
}

/** `expected`: the version the page previewed, checked before anything else: its answers are to that version's questions. */
async function merge(tx: WorkTx, registerId: string, id: string, use: Use, expected?: number): Promise<Merged> {
  const text = await textOf(tx, id);
  if (expected !== undefined && text.number !== expected) throw new AppError(409, "Il modello è cambiato dopo l'anteprima: rivederla prima di creare il documento.", 'template_changed');
  const read = await readValues(tx, registerId, use);
  const { fields, asks } = usesOf(text.body);
  const labels = asks.map((ask) => ask.label);
  const answers = new Map<string, string>();
  for (const { ask, value } of use.answers ?? []) {
    if (!labels.includes(ask)) throw new AppError(400, 'Una risposta è a una domanda che il modello non fa.');
    answers.set(ask, value);
  }
  return { text, read, filled: fill(text.body, read.values, answers), asks: labels, fields };
}

/** The name proposed: the template's and the practice's code, never a client's name. */
const proposedName = (text: Text, practice: string): string => cleanFileName(`${[...text.name].slice(0, 200).join('')} ${practice}.docx`) ?? 'documento.docx';

/** A name the lawyer wrote, ending in `.docx` once; null when nothing is left of it. */
function wordName(written: string): string | null {
  const name = cleanFileName(written, Infinity);
  const bare = name?.toLowerCase().endsWith('.docx') ? name.slice(0, -5).trimEnd() : name;
  return bare ? `${bare}.docx` : null;
}

/** What both events say of a use (§11): names of our lists, yes or no, counts. */
function factsOf(id: string, merged: Merged | null, use: Use): Omit<ActivityData<'template_previewed'>, 'result' | 'ms'> {
  const missing = new Set(merged?.filled.missing.fields);
  return {
    // From the request where the merge did not get that far.
    template: builtinTemplate(id)?.key ?? 'firm',
    proceeding: merged ? Boolean(merged.read.place.proceeding) : Boolean(use.proceeding ?? use.event),
    eventType: (merged?.read.eventType ?? null) as 'hearing' | 'deadline' | 'check' | null,
    signer: Boolean(use.signer),
    filled: merged?.fields.filter((name) => !missing.has(name)) ?? [],
    missing: [...missing],
    asksAnswered: merged ? merged.asks.length - merged.filled.missing.asks.length : 0,
    asksLeft: merged?.filled.missing.asks.length ?? 0,
    clients: merged?.read.clients ?? 0,
    counterparties: merged?.read.counterparties ?? 0,
  };
}

/** `POST /document-templates/:id/preview`: nothing is written but its event. */
export async function previewTemplate(userId: string, id: string, use: Use): Promise<TemplatePreview> {
  const start = performance.now();
  const told = (merged: Merged | null, error?: unknown) =>
    recordTemplate(userId, 'template_previewed', { ...factsOf(id, merged, use), result: error === undefined ? 'done' : resultOf(error), ms: Math.round(performance.now() - start) });
  let merged: Merged;
  try {
    merged = await inWork(userId, (tx, registerId) => merge(tx, registerId, id, use));
  } catch (error) {
    await told(null, error);
    throw error;
  }
  await told(merged);
  const { text, read, filled, fields, asks } = merged;
  const given = new Map((use.answers ?? []).map((answer) => [answer.ask, answer.value]));
  return {
    number: text.number,
    fields: fields.map((name) => ({ name, label: fieldLabel(name), value: filled.missing.fields.includes(name) ? null : (read.values.get(name) ?? null) })),
    asks: asks.map((ask) => ({ ask, value: filled.missing.asks.includes(ask) ? null : (given.get(ask) ?? null) })),
    clients: read.clients,
    counterparties: read.counterparties,
    proposedName: proposedName(text, read.practice.code),
    folder: text.folder,
    approved: !text.unapproved,
    body: filled.body,
  };
}

/** `POST /documents/from-template`: a document of the practice, version 1, made as a Word file and stored as any other. */
export async function makeDocument(userId: string, input: z.infer<typeof fromTemplateSchema>): Promise<DocumentFromTemplate> {
  const start = performance.now();
  let merged: Merged | null = null;
  let changed = { name: false, folder: false };
  const told = (result: ActivityData<'document_generated'>['result'], bytes: number) =>
    recordTemplate(userId, 'document_generated', { ...factsOf(input.template, merged, input), result, bytes, nameChanged: changed.name, folderChanged: changed.folder, ms: Math.round(performance.now() - start) });
  try {
    requireWorkStore();
    const found = await inWork(userId, async (tx, registerId) => ({ merged: await merge(tx, registerId, input.template, input, input.number), look: await currentLetterhead(tx) }));
    merged = found.merged;
    const { text, read, filled } = merged;
    const proposed = proposedName(text, read.practice.code);
    const asked = input.name === undefined ? proposed : wordName(input.name);
    if (asked === null) throw new AppError(400, 'Il nome del documento è vuoto.');
    if ([...asked].length > 255) throw new AppError(400, 'Il nome supera 255 caratteri.');
    const folder = input.folder === undefined ? text.folder : cleanFolder(input.folder);
    if (folder === null) throw new AppError(400, 'Cartella non valida: al più quattro livelli di 1-60 caratteri, 200 in tutto.');
    changed = { name: asked !== proposed, folder: folder !== text.folder };
    const file = writeDocx({ body: filled.body, look: found.look.look, letterhead: text.letterhead, logo: found.look.logo, warning: text.unapproved ? NOT_APPROVED : null });
    // Read back as a file anybody sent: one that the app's own Word reader refuses is not kept.
    if (!isWordDocument(file)) throw new Error('the document made is not a Word file');
    try {
      wordPreview(file);
    } catch (error) {
      if (error instanceof WordPreviewError) throw new AppError(422, 'Il documento è troppo lungo: accorciare le risposte o il modello.', 'template_too_large');
      throw error;
    }
    const document = await storeMadeDocument(
      userId,
      { practice: input.practice, folder, name: asked, proceeding: read.place.proceeding, event: read.place.event, ...(input.date ? { date: input.date } : {}) },
      file,
      { templateId: text.builtin ? null : text.id, templateKey: text.builtin?.key ?? null, templateNumber: text.number },
    );
    await told('done', file.length);
    return { document, missing: filled.missing };
  } catch (error) {
    await told(error instanceof AppError && error.code === 'template_changed' ? 'template_changed' : resultOf(error), 0);
    throw error;
  }
}

// --- A copy, an export ---------------------------------------------------------------------------------------------

export const copySchema = z.object({ name: z.string().trim().min(1, { message: 'Il nome del modello è obbligatorio.' }).max(120, { message: 'Il nome del modello supera 120 caratteri.' }) }).strict();

/** «Copia e modifica»: one of the firm's, with the text the original has now. */
export async function copyTemplate(userId: string, id: string, input: z.infer<typeof copySchema>): Promise<DocumentTemplateDetail> {
  const source = await readTemplate(userId, id);
  return createTemplate(
    userId,
    { name: input.name, description: source.description, folder: source.folder, letterhead: source.letterhead, body: source.body },
    { copiedFrom: source.origin === 'lexcraft' ? source.id : source.copiedFrom },
  );
}

/**
 * `GET /document-templates/:id/export` (§7.4): the name, the description and the text, and nothing else of the firm. Refused
 * while any of it holds something this computer knows of a person or of the firm, with where it is, never what it says.
 */
export async function exportTemplate(userId: string, id: string): Promise<{ file: TemplateExport } | { places: TemplatePlaceFound[] }> {
  const template = await readTemplate(userId, id);
  const places = await inWork(userId, (tx) => placesOf(tx, template));
  const kinds = { name: 0, code: 0, contact: 0, address: 0 };
  for (const place of places) kinds[place.kind] += 1;
  await recordTemplate(userId, 'template_exported', { result: places.length === 0 ? 'done' : 'refused', template: template.origin === 'lexcraft' ? template.id : 'firm', ...kinds });
  if (places.length > 0) return { places };
  return { file: { format: 'lexcraft-template', formatVersion: 1, name: template.name, description: template.description, body: template.body } };
}

export const TEMPLATE_NAMES_PEOPLE = { detail: 'Il modello contiene dati di persone o dello studio: toglierli, o metterci un campo, prima di esportarlo.', error: 'template_names_people' } as const;
export const fieldList = () => TEMPLATE_FIELDS;
