import { Request, Response } from 'express';
import { AnnotationType } from '../lib/db';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import { boundedText, parseBody } from '../utils/bodyLimits';
import { AppError } from '../middleware/errorHandler';
import { inMeasureKeySpace, requireMarkContext } from '../norms/markKeys';

// Validation schemas
const createAnnotationSchema = z.object({
  normaKey: boundedText(500, 'norma').min(1),
  content: boundedText(50_000, 'nota').min(1),
  annotationType: z.enum(['note', 'question', 'important', 'follow_up', 'summary']).default('note'),
  textContext: boundedText(500_000, 'contesto').optional(),
  position: z.number().int().min(0).optional().nullable(),
  bookmarkId: z.string().guid().optional().nullable(),
  // Beside a note anchored on a measure of an authority, required there and stored nowhere else (`norms/markKeys.ts`).
  contextBefore: z.string().nullish(),
  contextAfter: z.string().nullish(),
  textHash: z.string().nullish(),
});

/** A note is on words when it has both them and their place; on a measure one without the other is refused. */
function anchorOf(data: { textContext?: string | null; position?: number | null }): boolean {
  const [words, place] = [Boolean(data.textContext), typeof data.position === 'number'];
  if (words !== place) throw new AppError(400, 'Il passo e la sua posizione vanno insieme.');
  return words;
}

const updateAnnotationSchema = z.object({
  content: boundedText(50_000, 'nota').min(1).optional(),
  annotationType: z.enum(['note', 'question', 'important', 'follow_up', 'summary']).optional(),
  textContext: boundedText(500_000, 'contesto').optional().nullable(),
  position: z.number().int().min(0).optional().nullable(),
  contextBefore: z.string().nullish(),
  contextAfter: z.string().nullish(),
  textHash: z.string().nullish(),
});

// Create annotation
export const createAnnotation = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const data = parseBody(createAnnotationSchema, req.body);
  const context = requireMarkContext(data.normaKey, inMeasureKeySpace(data.normaKey) && anchorOf(data), data);

  // Check if bookmark exists and belongs to user (if bookmarkId provided)
  if (data.bookmarkId) {
    const bookmark = await prisma.bookmark.findFirst({
      where: {
        id: data.bookmarkId,
        userId: req.user.id,
      },
    });

    if (!bookmark) {
      throw new AppError(404, 'Bookmark not found');
    }
  }

  const annotation = await prisma.annotation.create({
    data: {
      normaKey: data.normaKey,
      content: data.content,
      annotationType: data.annotationType as AnnotationType,
      textContext: data.textContext,
      position: data.position,
      ...context,
      bookmarkId: data.bookmarkId || null,
      userId: req.user.id,
    },
  });

  res.status(201).json(annotation);
};

// Get annotations by normaKey (exact) or normaKeyPrefix (startsWith).
// The prefix form lets the client pull the article body + all brocardi
// sub-section annotations in one round trip instead of fanning out.
export const getAnnotations = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const normaKey = req.query.normaKey as string | undefined;
  const normaKeyPrefix = req.query.normaKeyPrefix as string | undefined;
  const annotationType = req.query.type as string | undefined;

  if (!normaKey && !normaKeyPrefix) {
    throw new AppError(400, 'normaKey or normaKeyPrefix query parameter is required');
  }

  const where: any = {
    userId: req.user.id,
    ...(normaKeyPrefix
      ? { normaKey: { startsWith: normaKeyPrefix } }
      : { normaKey }),
  };

  if (annotationType) {
    where.annotationType = annotationType;
  }

  const annotations = await prisma.annotation.findMany({
    where,
    orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
    // Include the original author so forum-imported notes keep their
    // AttributionChip across reloads (gotcha #21). originalAuthorId is null for
    // personal notes; SetNull leaves it null when the author is deleted.
    include: { originalAuthor: { select: { id: true, username: true } } },
  });

  res.json(annotations);
};

// Update annotation
export const updateAnnotation = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const { id } = req.params;
  const data = parseBody(updateAnnotationSchema, req.body);

  // Check if annotation exists and belongs to user
  const existingAnnotation = await prisma.annotation.findFirst({
    where: {
      id,
      userId: req.user.id,
    },
  });

  if (!existingAnnotation) {
    throw new AppError(404, 'Annotation not found');
  }

  // On a measure an anchor changes whole: the words, their place, their context.
  const moved = data.textContext !== undefined || data.position !== undefined;
  const context = moved && inMeasureKeySpace(existingAnnotation.normaKey)
    ? requireMarkContext(existingAnnotation.normaKey, anchorOf(data), data)
    : {};

  const annotation = await prisma.annotation.update({
    where: { id },
    data: {
      ...(data.content && { content: data.content }),
      ...(data.annotationType && { annotationType: data.annotationType as AnnotationType }),
      ...(data.textContext !== undefined && { textContext: data.textContext }),
      ...(data.position !== undefined && { position: data.position }),
      ...context,
    },
  });

  res.json(annotation);
};

// Delete annotation
export const deleteAnnotation = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }

  const { id } = req.params;

  // Check if annotation exists and belongs to user
  const existingAnnotation = await prisma.annotation.findFirst({
    where: {
      id,
      userId: req.user.id,
    },
  });

  if (!existingAnnotation) {
    throw new AppError(404, 'Annotation not found');
  }

  await prisma.annotation.delete({
    where: { id },
  });

  res.status(204).send();
};
