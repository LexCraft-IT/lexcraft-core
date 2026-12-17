import express, { Router, type Request, type Response } from 'express';
import { ROOT_ENTRIES } from '../work/folder/layout';
import { PREEXISTING_DIR } from '../work/folder/writer';

/** The web's header on every write (middleware/csrfGuard.ts). */
const WEB_HEADER = 'x-visualex-client';
/** What the lawyer types to confirm. */
export const WIPE_CONFIRM = 'CANCELLA';
/** One request at a time: the shell needs a moment to stop the server. */
export const WIPE_WINDOW_MS = 5000;

/**
 * What stays inside the entries: the lawyer's own files that were in the folder before LexCraft wrote over them, set
 * aside by the writer (`PREEXISTING_DIR`). They were never LexCraft's, so «Cancella anche le cartelle delle pratiche»
 * leaves them, and the root with them.
 */
export const WIPE_KEEP: readonly string[] = [PREEXISTING_DIR];

const list = (paths: readonly string[]): string => paths.map(encodeURIComponent).join(',');

/**
 * The line that tells the shell to delete this computer's data (spec 2026-12-17-desktop-wipe-local-data-design):
 * `LEXCRAFT_WIPE folders=<0|1> entries=<names> keep=<paths>`. The entries are what the folder writer owns at the
 * practices' folder's root; `keep` the paths below them that stay (`WIPE_KEEP`, relative to the root, `/`-separated).
 * Each is percent-encoded and the lists comma-separated, sent whatever `folders` says so the line has one shape.
 */
export function wipeLine(folders: boolean): string {
  return `LEXCRAFT_WIPE folders=${folders ? 1 : 0} entries=${list(ROOT_ENTRIES)} keep=${list(WIPE_KEEP)}\n`;
}

export interface WipeOptions {
  /** Writes a line on stdout, for the shell. */
  write: (line: string) => void;
  now?: () => number;
}

/**
 * `POST /api/local/wipe` `{ confirm: "CANCELLA", folders: boolean }`, local mode only, behind the port's and the window's
 * guards (T201). The server deletes nothing: it checks the request and tells the shell, which stops it, then deletes the
 * data, the keys and, if asked, the practices' folders, and starts the app again. 202, 400 `bad_confirm`, 403
 * `csrf_refused` without the web's header, 429 `too_soon` within `WIPE_WINDOW_MS` of the last.
 */
export function wipeRoute({ write, now = Date.now }: WipeOptions): Router {
  const router = Router();
  let last = Number.NEGATIVE_INFINITY;
  router.post('/api/local/wipe', express.json({ limit: '1kb' }), (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    const body = (req.body ?? {}) as { confirm?: unknown; folders?: unknown };
    if (body.confirm !== WIPE_CONFIRM || typeof body.folders !== 'boolean') return void res.status(400).json({ code: 'bad_confirm' });
    const at = now();
    if (at - last < WIPE_WINDOW_MS) return void res.status(429).json({ code: 'too_soon' });
    last = at;
    write(wipeLine(body.folders));
    res.status(202).json({});
  });
  return router;
}
