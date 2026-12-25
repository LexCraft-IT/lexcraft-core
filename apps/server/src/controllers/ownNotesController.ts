import { Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { hasNoNul } from '../lingo/noNul';
import { readQuery } from '../notes/matchWords';
import { readCursor, searchOwnNotes } from '../notes/searchOwnNotes';
import { inTurn } from '../notes/searchTurns';
import { boundedText, parseBody } from '../utils/bodyLimits';

const searchSchema = z.object({
  words: boundedText(200, 'parole').refine(hasNoNul, 'Carattere non ammesso').default(''),
  limit: z.number().int().min(1).max(50).default(30),
  cursor: z.string().max(100).optional(),
});

/**
 * POST /annotations/search: the caller's own notes and highlights (G-877). A POST although it changes nothing: the
 * words may name a client, and an address, with its query, is written in the ingress's log.
 */
export const searchNotes = async (req: Request, res: Response) => {
  if (!req.user) {
    throw new AppError(401, 'Not authenticated');
  }
  const { words, limit, cursor } = parseBody(searchSchema, req.body ?? {});
  const from = cursor === undefined ? null : readCursor(cursor);
  if (cursor !== undefined && !from) {
    throw new AppError(400, 'La pagina richiesta non è valida');
  }
  const query = readQuery(words);
  // Signs alone («?!») are words nobody wrote: nothing found, never the whole list.
  if (query.length === 0 && words.trim() !== '') {
    res.json({ items: [], next: null });
    return;
  }
  const userId = req.user.id;
  // One left by the web as the words change ends here, and gives its turn back.
  const gone = () => res.destroyed;
  const page = await inTurn(userId, async () => (gone() ? { items: [], next: null } : searchOwnNotes(userId, { query, limit, from, gone })));
  if (gone()) return;
  if (!page) {
    res.set('Retry-After', '1');
    throw new AppError(429, 'Troppe ricerche insieme nelle tue note: riprova tra poco.', 'busy');
  }
  res.json(page);
};
