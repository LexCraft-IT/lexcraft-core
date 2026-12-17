import express, { Router, type Request, type Response } from 'express';

/** The web's header on every write (middleware/csrfGuard.ts). */
const WEB_HEADER = 'x-visualex-client';
/** What the lawyer types to confirm. */
export const WIPE_CONFIRM = 'CANCELLA';
/** One request at a time: the shell needs a moment to stop the server. */
export const WIPE_WINDOW_MS = 5000;
/**
 * The file, in the data folder, that lists what «Cancella anche le cartelle delle pratiche» may remove from the practices'
 * folder (`src/work/folder/wipeManifest.ts`): written before the line, read by the shell before it deletes the data.
 */
export const WIPE_MANIFEST_FILE = 'wipe-manifest.json';

/**
 * The line that tells the shell to delete this computer's data (spec 2026-12-17-desktop-wipe-local-data-design):
 * `LEXCRAFT_WIPE folders=<0|1>`. With `folders=1` the shell reads `WIPE_MANIFEST_FILE` for the practices' folder.
 */
export function wipeLine(folders: boolean): string {
  return `LEXCRAFT_WIPE folders=${folders ? 1 : 0}\n`;
}

export interface WipeOptions {
  /** Writes a line on stdout, for the shell. */
  write: (line: string) => void;
  /** Writes (with `folders`) or removes (without) the manifest, before the line. A failure refuses the request. */
  prepare?: (folders: boolean) => Promise<void>;
  now?: () => number;
}

/**
 * `POST /api/local/wipe` `{ confirm: "CANCELLA", folders: boolean }`, local mode only, behind the port's and the window's
 * guards (T201). The server deletes nothing: it writes the manifest, then tells the shell, which stops it, deletes the
 * data, the keys and, if asked, the files the manifest lists, and starts the app again. 202, 400 `bad_confirm`, 403
 * `csrf_refused` without the web's header, 429 `too_soon` within `WIPE_WINDOW_MS` of the last, 500 `wipe_not_ready`
 * when the manifest could not be written (no line then).
 */
export function wipeRoute({ write, prepare = () => Promise.resolve(), now = Date.now }: WipeOptions): Router {
  const router = Router();
  let last = Number.NEGATIVE_INFINITY;
  router.post('/api/local/wipe', express.json({ limit: '1kb' }), async (req: Request, res: Response) => {
    if (req.header(WEB_HEADER) !== 'web') return void res.status(403).json({ code: 'csrf_refused' });
    const body = (req.body ?? {}) as { confirm?: unknown; folders?: unknown };
    if (body.confirm !== WIPE_CONFIRM || typeof body.folders !== 'boolean') return void res.status(400).json({ code: 'bad_confirm' });
    const at = now();
    if (at - last < WIPE_WINDOW_MS) return void res.status(429).json({ code: 'too_soon' });
    last = at;
    try {
      await prepare(body.folders);
    } catch (error) {
      last = Number.NEGATIVE_INFINITY;
      process.stderr.write(`[lexcraft] wipe: the manifest was not written: ${error instanceof Error ? error.name : typeof error}\n`);
      return void res.status(500).json({ code: 'wipe_not_ready' });
    }
    write(wipeLine(body.folders));
    res.status(202).json({});
  });
  return router;
}
