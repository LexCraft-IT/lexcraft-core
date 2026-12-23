import { Router } from 'express';

/** The web's header on every write (middleware/csrfGuard.ts). */
const WEB_HEADER = 'x-visualex-client';
/** Tells the shell to look for a new version now. It names no version and no address: those are the shell's own. */
export const CHECK_UPDATES_LINE = 'LEXCRAFT_UPDATES_CHECK\n';
export const UPDATES_WINDOW_MS = 2_000;

export interface UpdatesOptions {
  /** Whether this build of the app updates itself (`appUpdates`). */
  available: boolean;
  /** Writes a line on stdout, for the shell. */
  write: (line: string) => void;
  now?: () => number;
}

/** What the shell says at launch: `LEXCRAFT_APP_UPDATES=1` in a build that updates itself, absent in any other. */
export function appUpdates(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LEXCRAFT_APP_UPDATES === '1';
}

/**
 * «Cerca aggiornamenti» in «Impostazioni → Informazioni», the desktop app only, behind the window's guards and never on
 * the AI applications' channel: `POST /api/local/updates/check` writes one line for the shell, which looks, answers in
 * its own dialog and installs only on «Riavvia ora» there. 202; 403 `csrf_refused` without the web's header; 409
 * `updates_unavailable` in a build that does not update itself; 429 `too_soon` within two seconds of the last.
 */
export function updatesRoute({ available, write, now = Date.now }: UpdatesOptions): Router {
  const router = Router();
  let last = Number.NEGATIVE_INFINITY;
  router.post('/api/local/updates/check', (req, res) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    if (!available) return void res.status(409).json({ code: 'updates_unavailable' });
    const at = now();
    if (at - last < UPDATES_WINDOW_MS) return void res.status(429).json({ code: 'too_soon' });
    last = at;
    write(CHECK_UPDATES_LINE);
    res.status(202).json({});
  });
  return router;
}
