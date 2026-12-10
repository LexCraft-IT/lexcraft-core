import { z } from 'zod';
import type { WorkLetterhead } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import type { Letterhead } from '../contract';
import { imageMime, imageSize } from '../documents/files';
import { recordTemplate } from '../templates/record';
import * as v from '../validation';
import { assertUpdated, assertVersion, inWork, logChanges, type WorkTx } from './common';

/**
 * The firm's letterhead (spec 2026-12-10-work-document-templates-design §4.4): the lines above and below, a logo, and the
 * look every document made from a template has. One row per file, made by its first save; until then, the defaults. The
 * change log says that it changed, never what it says.
 */

export const MAX_LOGO_BYTES = 1024 * 1024;
const MAX_LOGO_PIXELS = 10_000_000;
export const LETTERHEAD_FONTS = ['Times New Roman', 'Garamond', 'Georgia', 'Arial', 'Calibri'] as const;

const line = z
  .object({ text: v.text(200).transform((value) => value.trim()), align: v.closed(['left', 'center', 'right'] as const, 'Allineamento non previsto.'), bold: z.boolean().default(false) })
  .strict();
const margin = z.number().int().min(10, { message: 'Un margine va da 10 a 50 millimetri.' }).max(50, { message: 'Un margine va da 10 a 50 millimetri.' });
export const letterheadSchema = z
  .object({
    /** 0 while it was never saved. */
    version: z.number().int().min(0, { message: 'Versione non valida.' }),
    above: z.array(line).max(6, { message: 'Le righe in alto sono al massimo sei.' }),
    below: z.array(line).max(4, { message: 'Le righe in basso sono al massimo quattro.' }),
    logoPlace: v.closed(['left', 'center', 'right'] as const, 'Posizione non prevista.'),
    pageNumbers: z.boolean(),
    font: v.closed(LETTERHEAD_FONTS, 'Carattere non previsto.'),
    size: z.number().int().min(10, { message: 'Il corpo va da 10 a 14.' }).max(14, { message: 'Il corpo va da 10 a 14.' }),
    spacing: v.closed(['single', 'oneAndHalf', 'double'] as const, 'Interlinea non prevista.'),
    margins: z.object({ top: margin, right: margin, bottom: margin, left: margin }).strict(),
  })
  .strict();
export const logoQuerySchema = z.object({ version: z.coerce.number().int().min(0, { message: 'Versione non valida.' }) });

const DEFAULTS: Letterhead = {
  version: 0,
  above: [],
  below: [],
  hasLogo: false,
  logoPlace: 'left',
  pageNumbers: false,
  font: 'Times New Roman',
  size: 12,
  spacing: 'oneAndHalf',
  margins: { top: 25, right: 25, bottom: 25, left: 25 },
};

const current = (tx: WorkTx): Promise<WorkLetterhead | null> => tx.workLetterhead.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

const serialize = (row: WorkLetterhead | null): Letterhead =>
  row === null
    ? DEFAULTS
    : {
        version: row.version,
        // Written by this file alone, through the schema above.
        above: row.above as unknown as Letterhead['above'],
        below: row.below as unknown as Letterhead['below'],
        hasLogo: row.logo !== null,
        logoPlace: row.logoPlace as Letterhead['logoPlace'],
        pageNumbers: row.pageNumbers,
        font: row.font,
        size: row.size,
        spacing: row.spacing as Letterhead['spacing'],
        margins: row.margins as unknown as Letterhead['margins'],
      };

/** The look of a document made now, with the logo's bytes. */
export async function currentLetterhead(tx: WorkTx): Promise<{ look: Letterhead; logo: Buffer | null }> {
  const row = await current(tx);
  return { look: serialize(row), logo: row?.logo ? Buffer.from(row.logo) : null };
}

export const getLetterhead = (userId: string): Promise<Letterhead> => inWork(userId, async (tx) => serialize(await current(tx)));

type Data = Partial<Pick<WorkLetterhead, 'logo' | 'logoType'>> & Omit<Letterhead, 'version' | 'hasLogo'>;

/** Writes the one row, made the first time; the version read is 0 until then. */
async function save(tx: WorkTx, registerId: string, version: number, data: Partial<Data>): Promise<Letterhead> {
  const row = await current(tx);
  assertVersion(row?.version ?? 0, version);
  const values = data as never;
  if (row === null) {
    const { version: _version, hasLogo: _hasLogo, ...defaults } = DEFAULTS;
    await tx.workLetterhead.create({ data: { ...defaults, ...(values as object) } as never });
  } else {
    assertUpdated((await tx.workLetterhead.updateMany({ where: { id: row.id, version: row.version }, data: { ...(values as object), version: { increment: 1 } } })).count);
  }
  await logChanges(tx, registerId, 'letterhead', '', { saved: null }, { saved: '(modificata)' });
  return serialize(await current(tx));
}

const told = async (userId: string, saved: Letterhead): Promise<Letterhead> => {
  await recordTemplate(userId, 'letterhead_saved', { logo: saved.hasLogo, above: saved.above.length, below: saved.below.length, font: saved.font as (typeof LETTERHEAD_FONTS)[number], size: saved.size, pageNumbers: saved.pageNumbers });
  return saved;
};

export async function putLetterhead(userId: string, { version, ...input }: z.infer<typeof letterheadSchema>): Promise<Letterhead> {
  return told(userId, await inWork(userId, (tx, registerId) => save(tx, registerId, version, input)));
}

/** A logo: a PNG or a JPEG by its own first bytes, whatever its name says. */
export async function putLogo(userId: string, version: number, file: Buffer | undefined): Promise<Letterhead> {
  if (!file || file.length === 0) throw new AppError(400, 'Manca il file del logo.');
  if (file.length > MAX_LOGO_BYTES) throw new AppError(413, 'Il logo supera 1 MB.');
  const type = imageMime(file);
  const size = imageSize(file);
  if ((type !== 'image/png' && type !== 'image/jpeg') || !size || size.width < 1 || size.height < 1) throw new AppError(422, "Il logo è un'immagine PNG o JPEG.");
  if (size.width * size.height > MAX_LOGO_PIXELS) throw new AppError(422, 'Il logo è troppo grande: al massimo 10 megapixel.');
  return told(userId, await inWork(userId, (tx, registerId) => save(tx, registerId, version, { logo: Uint8Array.from(file), logoType: type })));
}

export async function removeLogo(userId: string, version: number): Promise<Letterhead> {
  return told(userId, await inWork(userId, (tx, registerId) => save(tx, registerId, version, { logo: null, logoType: null })));
}

export function getLogo(userId: string): Promise<Buffer> {
  return inWork(userId, async (tx) => {
    const row = await current(tx);
    if (!row?.logo) throw new AppError(404, 'La carta intestata non ha un logo.');
    return Buffer.from(row.logo);
  });
}
