import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { PRACTICES_IN_APP } from './delegated';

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

/** The kind a new dossier takes when the body names none. */
export function defaultDossierKind(): 'lavoro' | 'studio' {
  return practicesInApp() ? 'studio' : 'lavoro';
}

const DOSSIER_PATH = /^\/dossiers\/([A-Za-z0-9_-]{1,64})(?:\/|$)/;
const MOVE_PATH = /^\/dossiers\/[A-Za-z0-9_-]{1,64}\/items\/[A-Za-z0-9_-]{1,64}\/move\/?$/;

async function isPractice(userId: string, dossierId: string): Promise<boolean> {
  const row = await prisma.dossier.findFirst({ where: { id: dossierId, userId }, select: { kind: true } });
  return row !== null && row.kind !== 'studio';
}

const notFound = (res: Response) => res.status(404).json({ detail: 'Dossier not found' });

/**
 * Mounted after `authenticate`, with no path, by `routes/dossiers.ts` (and again by `trash.ts`): `app.ts` mounts that
 * router on `/api` before `assistantProposals.ts`, `assistantPassages.ts` and `trash.ts`, so every request under
 * `/api/dossiers/:id` those routers serve has passed it first (`tests/practicesOnline.test.ts`). Online only.
 */
export async function practiceGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!practicesInApp() || !req.user) return next();
  const path = req.path.replace(/\/+$/, '');
  const body = (req.body ?? {}) as { kind?: unknown; targetDossierId?: unknown };
  // A kind the schema does not know is the route's 400, not this refusal.
  const asksForPractice = body.kind === 'lavoro';
  if (req.method === 'POST' && path === '/dossiers' && asksForPractice) {
    res.status(403).json({ detail: PRACTICES_IN_APP, error: 'practice_in_app' });
    return;
  }
  const dossierId = DOSSIER_PATH.exec(req.path)?.[1];
  if (!dossierId) return next();
  try {
    if (await isPractice(req.user.id, dossierId)) return void notFound(res);
    if (req.method === 'PUT' && path === `/dossiers/${dossierId}` && asksForPractice) {
      res.status(403).json({ detail: PRACTICES_IN_APP, error: 'practice_in_app' });
      return;
    }
    if (req.method === 'POST' && MOVE_PATH.test(req.path) && typeof body.targetDossierId === 'string'
      && (await isPractice(req.user.id, body.targetDossierId))) {
      return void notFound(res);
    }
  } catch (error) {
    console.error('practiceGate: could not read the dossier kind:', error instanceof Error ? error.message : error);
    res.status(503).json({ detail: 'Servizio temporaneamente non disponibile, riprova tra poco.' });
    return;
  }
  next();
}
