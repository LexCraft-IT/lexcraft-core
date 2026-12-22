import { Request, Response } from 'express';
import { Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';
import { CONDIZIONI_PROVA } from '../lingo/condizioniProva';
import { GUIDA_CORREZIONE } from '../lingo/guidaCorrezione';
import { SESSIONI_SENZA_SCRITTO, origineOf } from '../lingo/tracciaOrigine';
import { AppError } from '../middleware/errorHandler';
import { lingoTracceQuerySchema } from '../schemas/lingo/tracciaQuery';

/**
 * What a candidate may see of a trace. An explicit `select`, not an `omit`:
 * `normeRiferimento`, `questioniForma` and `questioniSostanza` are the answer
 * key the correction compares an essay against, and a column added to the model
 * later must stay hidden until someone decides to show it.
 */
const SUMMARY_SELECT = {
  id: true,
  materia: true,
  tipoProva: true,
  sottoTipoAtto: true,
  titolo: true,
  fonteTraccia: true,
  difficolta: true,
  // Who published the text: read for `origine`, never answered as columns of their own.
  testoFonte: true,
  raccoltaNome: true,
  raccoltaUrl: true,
} satisfies Prisma.LingoTracciaSelect;

const DETAIL_SELECT = { ...SUMMARY_SELECT, testoTraccia: true } satisfies Prisma.LingoTracciaSelect;

/**
 * What only the correction package carries: the trace's text and the three key columns, in a `select` of their own
 * so that neither the list nor the detail can show the key by sharing this one.
 */
const CORRECTION_SELECT = {
  id: true,
  titolo: true,
  materia: true,
  tipoProva: true,
  sottoTipoAtto: true,
  fonteTraccia: true,
  testoFonte: true,
  raccoltaNome: true,
  raccoltaUrl: true,
  testoTraccia: true,
  normeRiferimento: true,
  questioniForma: true,
  questioniSostanza: true,
} satisfies Prisma.LingoTracciaSelect;

/** A key column is a JSON list of strings, empty until a lawyer has written it: anything else reads as empty. */
const stringList = (value: Prisma.JsonValue): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

// Newest session first ("sessione_2006" sorts after "sessione_2005"), then a stable order.
const ORDER: Prisma.LingoTracciaOrderByWithRelationInput[] = [
  { fonteTraccia: 'desc' },
  { materia: 'asc' },
  { tipoProva: 'asc' },
  { titolo: 'asc' },
  { id: 'asc' },
];

export const listTracce = async (req: Request, res: Response) => {
  const { materia, tipoProva, sottoTipoAtto, limit, offset } = lingoTracceQuerySchema.parse(req.query);
  const where: Prisma.LingoTracciaWhereInput = {
    attiva: true,
    ...(materia && { materia }),
    ...(tipoProva && { tipoProva }),
    ...(sottoTipoAtto && { sottoTipoAtto }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.lingoTraccia.findMany({ where, select: SUMMARY_SELECT, orderBy: ORDER, take: limit, skip: offset }),
    prisma.lingoTraccia.count({ where }),
  ]);

  res.json({
    items: items.map(({ testoFonte, raccoltaNome, raccoltaUrl, ...item }) => ({
      ...item,
      origine: origineOf(item.fonteTraccia, { testoFonte, raccoltaNome, raccoltaUrl }),
    })),
    total,
    limit,
    offset,
    sessioniSenzaScritto: SESSIONI_SENZA_SCRITTO,
  });
};

export const getTraccia = async (req: Request, res: Response) => {
  // An inactive trace answers exactly as one that does not exist.
  const traccia = await prisma.lingoTraccia.findFirst({
    where: { id: req.params.id, attiva: true },
    select: DETAIL_SELECT,
  });
  if (!traccia) throw new AppError(404, 'Trace not found');

  // The origin is derived from `fonteTraccia`, which stays in the answer, and from who published the text; the
  // conditions are the next test's.
  const { testoFonte, raccoltaNome, raccoltaUrl, ...rest } = traccia;
  res.json({ ...rest, origine: origineOf(traccia.fonteTraccia, { testoFonte, raccoltaNome, raccoltaUrl }), condizioni: CONDIZIONI_PROVA });
};

/**
 * `GET /tracce/:id/correzione`: the guide, the trace, its origin and what the bank knows of it, for a connected
 * application's model to correct an essay with. Delegated callers only: on the web the key stays hidden. The essay
 * never reaches this route and nothing about a correction is stored.
 */
export const getCorrezione = async (req: Request, res: Response) => {
  if (!req.delegation) throw new AppError(403, 'Solo un’applicazione collegata riceve la guida alla correzione.');

  // An inactive trace answers exactly as one that does not exist.
  const traccia = await prisma.lingoTraccia.findFirst({
    where: { id: req.params.id, attiva: true },
    select: CORRECTION_SELECT,
  });
  if (!traccia) throw new AppError(404, 'Trace not found');

  res.json({
    guida: GUIDA_CORREZIONE,
    traccia: {
      id: traccia.id,
      titolo: traccia.titolo,
      materia: traccia.materia,
      tipoProva: traccia.tipoProva,
      sottoTipoAtto: traccia.sottoTipoAtto,
      testo: traccia.testoTraccia,
    },
    origine: origineOf(traccia.fonteTraccia, traccia),
    chiave: {
      norme: stringList(traccia.normeRiferimento),
      questioniForma: stringList(traccia.questioniForma),
      questioniSostanza: stringList(traccia.questioniSostanza),
    },
  });
};
