import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { PRACTICES_IN_APP } from './delegated';
import { AppError } from './errorHandler';

/**
 * The practices stay in the desktop app (G-800, the owner's answer of 14 December 2026: «Sì, anche nel server»).
 * A dossier di lavoro holds a client's facts: online, the server sends none to the browser, as it sends none to a
 * connected application (T170, `delegated.ts`). The web hid them already; from here the server does too:
 * - the list names study dossiers only (`listDossiers`), and a new dossier is a study dossier (a body that asks
 *   for another kind is 403 `practice_in_app`; one that names none is `studio`);
 * - every route under `/dossiers/:id` answers a practice with its own 404, as for a dossier that is not there:
 *   its existence is not told either;
 * - a practice is no target (an entry moved, an entry restored, a dossier published, an act's file);
 * - the trash lists neither a practice nor the entries taken from one, so their titles stay on the server
 *   (`trash/trash.ts`, `hiddenTrashEntries`).
 * In the desktop app's local mode (`LEXCRAFT_MODE=local`) the practices are the app's own and nothing is filtered.
 * Nothing is deleted or rewritten: a practice made on the web before is still in the database, unread.
 */
export function practicesInApp(): boolean {
  return process.env.LEXCRAFT_MODE !== 'local';
}

/** The kinds of dossier this server reaches: a `where` to spread beside `{ id, userId }`. */
export function reachableDossiers(): { kind?: 'studio' } {
  return practicesInApp() ? { kind: 'studio' } : {};
}

/**
 * A task or an act filed under a dossier is that dossier's (G-800: «una pratica nascosta non arriva al browser in
 * nessuna forma»): online, only one filed under no dossier or under a study dossier is reachable. A `where` to spread
 * beside the rest; it brings its own `AND`, so it does not take the place of an `OR` already there.
 */
export function reachableFiled(): { AND?: [{ OR: [{ dossierId: null }, { dossier: { is: { kind: 'studio' } } }] }] } {
  return practicesInApp() ? { AND: [{ OR: [{ dossierId: null }, { dossier: { is: { kind: 'studio' } } }] }] } : {};
}

/**
 * The dossiers Work holds a practice on, trashed or not, for the desktop app's AI applications (T216): never listed to
 * them, whatever their kind says. Empty online and for anyone else.
 */
export async function practiceDossiersHidden(req: Request): Promise<{ id?: { notIn: string[] } }> {
  if (practicesInApp() || !req.delegation) return {};
  const held = await prisma.$queryRaw<Array<{ id: string }>>`SELECT DISTINCT "dossier_id" AS "id" FROM "work_practices"`;
  return held.length ? { id: { notIn: held.map((row) => row.id) } } : {};
}

/** The kind a new dossier takes when the body names none. */
export function defaultDossierKind(req?: Request): 'lavoro' | 'studio' {
  return practicesInApp() || req?.delegation ? 'studio' : 'lavoro';
}

// A dossier's id as Express routes it: the path matched without regard to case, the segment decoded (`%70` is `p`),
// whatever router serves it (`baseUrl` + `path`: a router mounted on `/dossiers/:id/items/:itemId` sees only the rest).
const DOSSIER_PATH = /^(?:\/api)?\/dossiers\/([^/]+)/i;

function dossierIdOf(req: Request): string | undefined {
  const segment = DOSSIER_PATH.exec(`${req.baseUrl}${req.path}`)?.[1];
  if (segment === undefined) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined; // a malformed escape: Express refuses the request itself (400)
  }
}

async function isPractice(userId: string, dossierId: string, channel = false): Promise<boolean> {
  const row = await prisma.dossier.findFirst({ where: { id: dossierId, userId }, select: { kind: true } });
  if (row === null) return false;
  if (row.kind !== 'studio') return true;
  // In the desktop app, for its AI applications (T216): a dossier Work holds a practice on, trashed or not, is a
  // practice whatever its kind says (the window can change a kind; a practice's facts must not follow it here).
  if (!channel) return false;
  const held = await prisma.$queryRaw<Array<{ one: number }>>`SELECT 1 AS "one" FROM "work_practices" WHERE "dossier_id" = ${dossierId} LIMIT 1`;
  return held.length > 0;
}

/**
 * Mounted after `authenticate`, with no path, by `routes/dossiers.ts`, which `app.ts` mounts on `/api` before every
 * other router with routes under `/api/dossiers/:id` (the assistant's proposals and passages, the trash), so each
 * request there has passed it first, under any spelling Express routes (`tests/practicesOnline.test.ts`). A practice
 * is the route's own 404. The kind a body asks for is refused by the controller (`createDossier`, `updateDossier`),
 * a practice as a target by the query that reads it (`reachableDossiers`). Online only.
 */
export async function practiceGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  // In the desktop app, for its AI applications on the study routes too (`channelDelegation`, T216): a practice is
  // Work's, reached through Work's routes, never through a dossier's.
  if ((!practicesInApp() && !req.delegation) || !req.user) return next();
  const dossierId = dossierIdOf(req);
  if (!dossierId) return next();
  try {
    if (await isPractice(req.user.id, dossierId, !practicesInApp() && Boolean(req.delegation))) {
      res.status(404).json({ detail: 'Dossier not found' });
      return;
    }
  } catch (error) {
    console.error('practiceGate: could not read the dossier kind:', error instanceof Error ? error.name : typeof error);
    res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
    return;
  }
  next();
}

/** The desktop app's AI applications: a practice is made with Work's tools, not as a dossier (T216). */
export const PRACTICES_IN_WORK = 'Le pratiche dei clienti si gestiscono con gli strumenti di Work: da qui solo dossier di studio.';

/** Online a body may not ask for a practice (G-800), nor an AI application of the desktop app: `POST` and `PUT /dossiers`. */
export function refusePracticeKind(kind: unknown, req?: Request): void {
  if (kind !== 'lavoro') return;
  if (practicesInApp()) throw new AppError(403, PRACTICES_IN_APP, 'practice_in_app');
  if (req?.delegation) throw new AppError(403, PRACTICES_IN_WORK, 'practice_in_app');
}
