/**
 * The database of Work in three levels (spec docs/superpowers/specs/2026-11-28-work-three-levels-design.md §1): the
 * server's one client, the instance `src/lib/prisma.ts` builds in the desktop app's local mode, typed as the client
 * generated from the local schema (`npm run local:generate`), which alone knows the `Work*` models and
 * `Task.workEventId`.
 *
 * - Only local code reaches this module (`tests/local/workImports.test.ts`): `app.ts` and the online server never
 *   import it, and `tsconfig.json` leaves `src/work/` out, since the online type check runs without the local client.
 *   `tsconfig.work.json` type-checks it against that client (`tests/local/workTypes.test.ts`).
 * - Outside `LEXCRAFT_MODE=local` the module refuses to load: no online process can hold client data through it.
 */
import type { PrismaClient } from '../generated/prisma-local/client';
import { prisma } from '../lib/prisma';

if (process.env.LEXCRAFT_MODE !== 'local') {
  throw new Error('[work] Work in three levels exists only in the desktop app (LEXCRAFT_MODE=local): this module is never loaded online');
}

export type WorkDb = PrismaClient;

/** The local client: at run time the very object of `lib/prisma.ts`, so one connection and one lock. */
export const workDb = prisma as unknown as WorkDb;
