/**
 * The content of a dossier item of type `provvedimento` (design
 * docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md §7): the identity of a measure
 * of an authority and what opens it at its source, never its text. The twin of
 * `schemas/decisionItem.ts`: imported items are untrusted, so unknown keys are refused.
 *
 * Only closed values are stored. The source's own title is not: it names the persons a measure
 * concerns («Ordinanza ingiunzione nei confronti di …»), and a dossier's content reaches the
 * pseudonymised mirror and the MCP client's dialogs. The portal's kind («Linee guida», «Parere
 * del Garante») is an open list and is left out too, until a reader needs it.
 *
 * `etichetta` is a convenience copy of the measure's citation: whatever the client sent, every
 * write stores the citation the server recomputes from the identity (`norms/measures.ts`), and
 * the item's `title` follows it, as for a decision (source convention D9).
 */
import { z } from 'zod';
import { AppError, issueMessage } from '../middleware/errorHandler';
import {
  AUTHORITIES, BOLLETTINO_PAGE, CONSOB_GENRES, CONSOB_KINDS, FIRST_YEAR, MAX_DOCWEB, citeMeasure, numberPattern,
} from '../norms/measures';

const ISO_DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/** A real day of the calendar, not after today in Rome: the citation spells the date. */
export function realDay(iso: string): boolean {
  if (!ISO_DAY.test(iso)) return false;
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  return iso <= today;
}

export const measureItemContentSchema = z
  .object({
    autorita: z.enum(AUTHORITIES),
    // CONSOB numbers each kind apart; the Garante has one register (checked per authority below)
    tipo: z.enum(CONSOB_KINDS).optional(),
    // absent for a document with no number (G-752, G-753): what opens it is then its identity
    numero: z.string().min(1).max(64).optional(),
    genere: z.enum(CONSOB_GENRES).optional(),
    data: z.string().regex(ISO_DAY),
    // What opens the document at its source: the Garante's web document number, the Bollettino's page.
    docweb: z.number().int().min(1).max(MAX_DOCWEB).optional(),
    pagina: z.string().max(200).regex(BOLLETTINO_PAGE).optional(),
    data_pubblicazione: z.string().regex(ISO_DAY).optional(),
    etichetta: z.string().trim().min(1).max(300),
    _dossierMeta: z.object({ important: z.boolean() }).strict().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (value.autorita === 'garante_privacy') {
      if (value.tipo !== undefined) issue('tipo', 'il Garante ha un solo registro: nessun tipo');
      if (value.pagina !== undefined || value.data_pubblicazione !== undefined || value.genere !== undefined) {
        issue('pagina', 'pagina, genere e data di pubblicazione solo per la Consob');
      }
      if (value.numero === undefined && value.docweb === undefined) issue('docweb', 'senza numero di registro serve il documento web');
    } else {
      if (value.docweb !== undefined) issue('docweb', 'il documento web è solo del Garante');
      if (value.pagina?.split('/').some((segment) => /^\.+$/.test(segment))) issue('pagina', 'pagina non valida');
      if (value.numero !== undefined) {
        if (value.tipo === undefined) issue('tipo', 'per la Consob serve il tipo di provvedimento');
        if (value.genere !== undefined) issue('genere', 'il genere vale solo per un documento senza numero');
      } else {
        if (value.tipo !== undefined) issue('tipo', 'il tipo va con il numero');
        if (value.genere === undefined || value.pagina === undefined) issue('pagina', 'senza numero servono la pagina del Bollettino e il genere');
      }
    }
    if (value.numero !== undefined && !numberPattern(value.autorita, value.tipo).test(value.numero)) issue('numero', 'numero non valido');
    if (!realDay(value.data)) issue('data', 'la data non è un giorno, o è nel futuro');
    else if (Number(value.data.slice(0, 4)) < FIRST_YEAR[value.autorita]) issue('data', `data dal ${FIRST_YEAR[value.autorita]}`);
    if (value.data_pubblicazione !== undefined && (!realDay(value.data_pubblicazione) || value.data_pubblicazione < value.data)) {
      issue('data_pubblicazione', 'la pubblicazione non può precedere il provvedimento');
    }
  });

export type MeasureItemContent = z.infer<typeof measureItemContentSchema>;

export function parseMeasureItemContent(content: unknown): MeasureItemContent {
  const parsed = measureItemContentSchema.safeParse(content);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'voce'}: ${issueMessage(i)}`).join('; ');
    throw new AppError(400, `Contenuto del provvedimento non valido: ${detail}`);
  }
  return withMeasureLabel(parsed.data);
}

/** The content with its `etichetta` recomputed: the copy never drifts from the identity (D9). */
export function withMeasureLabel(content: MeasureItemContent): MeasureItemContent {
  return { ...content, etichetta: citeMeasure(content) };
}

export type MeasureRebuild = { ok: true; entry: MeasureItemContent } | { ok: false; reason: string };

/**
 * A measure entry from someone else's data, rebuilt from closed values: unknown keys refused,
 * `etichetta` recomputed whatever arrives, the dossier star (`_dossierMeta`) left to the caller.
 */
export function rebuildMeasureEntry(raw: unknown): MeasureRebuild {
  const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (raw as { etichetta?: unknown }).etichetta == null
    ? { ...raw, etichetta: '-' }
    : raw;
  const parsed = measureItemContentSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path.join('.') || 'voce';
    return { ok: false, reason: `Provvedimento non valido (${field}: ${first ? issueMessage(first) : 'non accettato'})` };
  }
  const { _dossierMeta: _ignored, ...measure } = withMeasureLabel(parsed.data);
  return { ok: true, entry: measure };
}
