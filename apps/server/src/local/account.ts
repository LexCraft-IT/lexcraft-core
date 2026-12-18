import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import type { SourcesMode, Switch } from './scrapers';

/** The web's header on every write (middleware/csrfGuard.ts). */
const WEB_HEADER = 'x-visualex-client';
/** A line for the shell at most this often per route: a double click asks once. */
export const ACCOUNT_WINDOW_MS = 2000;

/** The lines this module writes for the shell (spec 2026-12-17-desktop-connect-online-account-design). */
export const SIGN_OUT_LINE = 'LEXCRAFT_SIGN_OUT\n';
export const CHOOSE_LINE = 'LEXCRAFT_SOURCES_CHOOSE\n';
export const CLEAR_LINE = 'LEXCRAFT_SOURCES_CLEAR\n';

export interface AccountOptions {
  /** Whether this build has an online origin (an account to connect). */
  online: boolean;
  /** The lawyer's choices, read at each request. */
  choices: () => { sources: SourcesMode | null; glosse: Switch | null };
  /** Takes the lawyer's answer about the sources, as the shell's `sources-mode=` line does: resolves once kept. */
  setMode: (mode: SourcesMode) => Promise<void> | void;
  /** Writes a line on stdout, for the shell. */
  write: (line: string) => void;
  /** The local sources' data folder (the data folder's `sources/`). */
  sourcesDir: string;
  now?: () => number;
}

/** Bytes under `dir`, never following a link; 0 when it is not there. */
export async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  const pending = [dir];
  while (pending.length > 0) {
    const at = pending.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(at, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile()) total += (await fs.lstat(full).catch(() => ({ size: 0 }))).size;
    }
  }
  return total;
}

/**
 * The page's part in connecting the app to a LexCraft online account (T201, spec
 * 2026-12-17-desktop-connect-online-account-design), local mode only, behind the port's and the window's guards; every
 * write needs the web's header (403 `csrf_refused`):
 * - `GET /api/local/choices`: `{ sources: 'unset'|'local'|'online', glosse: 'unset'|'on'|'off' }`, what the lawyer chose;
 * - `POST /api/local/online/sign-out`: the shell signs out of LexCraft online only (`LEXCRAFT_SIGN_OUT`); the local
 *   profile and its practices are not touched. 409 `online_unavailable` in a build without an origin;
 * - `POST /api/local/sources/mode` `{ mode: 'local'|'online' }`: the lawyer's click, taken as the shell's `sources-mode=`
 *   line is (kept, announced, the shell starts or stops the scrapers), answered once kept. 400 `bad_mode`; 409
 *   `online_unavailable` for `online` in a build without an origin;
 * - `POST /api/local/sources/choose`: the shell opens «Fonti e dati…» (`LEXCRAFT_SOURCES_CHOOSE`);
 * - `GET /api/local/sources/space`: `{ bytes }`, the size of the local sources' data;
 * - `POST /api/local/sources/clear`: the shell stops the scrapers and removes that data (`LEXCRAFT_SOURCES_CLEAR`); only
 *   while the sources are read online (409 `sources_local`).
 * A line goes at most once per `ACCOUNT_WINDOW_MS` per route (429 `too_soon`).
 */
export function accountRoutes({ online, choices, setMode, write, sourcesDir, now = Date.now }: AccountOptions): Router {
  const router = Router();
  const last = new Map<string, number>();
  const once = (route: string, res: Response): boolean => {
    const at = now();
    if (at - (last.get(route) ?? Number.NEGATIVE_INFINITY) < ACCOUNT_WINDOW_MS) {
      res.status(429).json({ code: 'too_soon' });
      return false;
    }
    last.set(route, at);
    return true;
  };
  const fromPage = (req: Request, res: Response): boolean => {
    if (req.header(WEB_HEADER) === 'web') return true;
    res.status(403).json({ code: 'csrf_refused' });
    return false;
  };

  router.get('/api/local/choices', (_req, res) => {
    const { sources, glosse } = choices();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ sources: sources ?? 'unset', glosse: glosse ?? 'unset' });
  });
  router.post('/api/local/online/sign-out', (req, res) => {
    if (!fromPage(req, res)) return;
    if (!online) return void res.status(409).json({ code: 'online_unavailable' });
    if (!once('sign-out', res)) return;
    write(SIGN_OUT_LINE);
    res.status(202).json({});
  });
  router.post('/api/local/sources/mode', express.json({ limit: '1kb' }), async (req, res) => {
    if (!fromPage(req, res)) return;
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'local' && mode !== 'online') return void res.status(400).json({ code: 'bad_mode' });
    if (mode === 'online' && !online) return void res.status(409).json({ code: 'online_unavailable' });
    // Answered once kept: a «Rimuovi» right after must find the sources online.
    await setMode(mode);
    res.status(202).json({});
  });
  router.post('/api/local/sources/choose', (req, res) => {
    if (!fromPage(req, res)) return;
    if (!once('choose', res)) return;
    write(CHOOSE_LINE);
    res.status(202).json({});
  });
  router.get('/api/local/sources/space', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ bytes: await folderBytes(sourcesDir) });
  });
  router.post('/api/local/sources/clear', (req, res) => {
    if (!fromPage(req, res)) return;
    if (choices().sources !== 'online') return void res.status(409).json({ code: 'sources_local' });
    if (!once('clear', res)) return;
    write(CLEAR_LINE);
    res.status(202).json({});
  });
  return router;
}
