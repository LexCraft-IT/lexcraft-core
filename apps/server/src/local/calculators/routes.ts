import express, { Router, type Request, type Response } from 'express';
import type { Calculators } from './choice';
import type { CalculatorFiles } from './files';

const WEB_HEADER = 'x-visualex-client';
/** Tells the shell to show the calculators' folder in the file manager: a fixed folder, so the line names none. */
export const OPEN_FOLDER_LINE = 'LEXCRAFT_CALCULATORS_OPEN\n';
export const OPEN_WINDOW_MS = 2_000;

export interface CalculatorRoutesOptions {
  /** Null: this build carries no calculators. */
  calculators: Calculators | null;
  files: CalculatorFiles;
  write: (line: string) => void;
  now?: () => number;
}

/**
 * The page's part («Calcolatori per la tua IA», spec 2026-12-21-app-calculators-design §3, §4.1), behind the window's
 * guards and never on the AI applications' channel: an AI must not turn its own tools on.
 * - `GET /api/local/calculators`: `{ available: false }`, or the groups, the profiles, what is on, how many files are kept;
 * - `PUT /api/local/calculators` `{ profiles, groups, tools }`: 204, 400 when a name is not one of this version's;
 * - `POST /api/local/calculators/files/open`: the shell shows the folder. 202, 409 when the folder cannot be used;
 * - `DELETE /api/local/calculators/files`: deletes them now: `{ left }`, how many could not be.
 */
export function calculatorRoutes({ calculators, files, write, now = Date.now }: CalculatorRoutesOptions): Router {
  const router = Router();
  const base = '/api/local/calculators';
  let lastOpened = Number.NEGATIVE_INFINITY;
  const fromPage = (req: Request, res: Response): boolean => {
    if (req.header(WEB_HEADER) === 'web') return true;
    res.status(403).json({ code: 'csrf_refused' });
    return false;
  };
  router.get(base, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!calculators) return void res.json({ available: false });
    res.json({ available: true, ...(await calculators.view()), files: files.count() });
  });
  router.put(base, express.json({ limit: '32kb' }), async (req, res) => {
    if (!fromPage(req, res)) return;
    if (!calculators) return void res.status(409).json({ code: 'calculators_unavailable' });
    if (!(await calculators.choose(req.body))) return void res.status(400).json({ code: 'bad_choice' });
    res.status(204).end();
  });
  router.post(`${base}/files/open`, (req, res) => {
    if (!fromPage(req, res)) return;
    if (!files.ready()) return void res.status(409).json({ code: 'folder_unusable' });
    const at = now();
    if (at - lastOpened < OPEN_WINDOW_MS) return void res.status(429).json({ code: 'too_soon' });
    lastOpened = at;
    write(OPEN_FOLDER_LINE);
    res.status(202).json({});
  });
  router.delete(`${base}/files`, (req, res) => {
    if (!fromPage(req, res)) return;
    res.json({ left: files.clean(true) });
  });
  return router;
}

/** A calculator as the MCP process sees it: the page's words, and whether it is on now. */
export interface McpCalculator {
  name: string;
  title: string;
  line: string;
  group: string;
  on: boolean;
  writes: boolean;
  superseded: boolean;
}

/**
 * What the MCP process is told at each call (`CALCULATORS_PATH`): every calculator of the allow-list with its switch, so
 * that it can say one is there but off (G-872), and the folder the four that write a file are given. Without a folder of
 * the user's alone, or for a «Solo leggere» connection, those four are not named at all.
 */
export async function calculatorsForMcp(calculators: Calculators | null, files: CalculatorFiles, writes: boolean): Promise<{ tools: McpCalculator[]; folder: string | null }> {
  if (!calculators) return { tools: [], folder: null };
  const folder = writes ? files.ready() : null;
  const { groups } = await calculators.view();
  const tools = groups.flatMap((group) => group.tools.map(({ name, title, line, on, writesFile, superseded }) => ({ name, title, line, group: group.title, on, writes: writesFile, superseded })));
  return { tools: folder ? tools : tools.filter((tool) => !tool.writes), folder };
}
