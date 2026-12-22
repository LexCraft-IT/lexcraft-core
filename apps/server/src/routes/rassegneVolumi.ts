import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { postLegalApi, SourceUnavailable } from '../norms/resolveReference';

/**
 * Mounted at /api/rassegne. The Massimario's volumes read as books (design 2026-12-12-massimario-volumes; G-749, the
 * owner on 12 December 2026: the MCP tool «Subito»), for a connected application: the MCP server never reaches the
 * Python API (D-037), so these three routes pass its three readings on, from the core's local store. Read-only; no
 * request leaves for the Massimario's portal. The web reads the same routes of the Python API directly, through the
 * ingress (`/fetch_rassegne*`).
 *
 * - `POST /volumi` `{}` → the volumes the store holds;
 * - `POST /indice` `{volume}` → a volume's index;
 * - `POST /capitolo` `{volume, sezione}` → the chapter that holds a section, whole.
 *
 * POST, so what is read never sits in an address, as on the Python API. Only the named numbers go up; anything else in
 * the body is refused. The answer is the Python API's, as it gives it. Nothing of what is read is logged; no reading
 * event is recorded (G-748, «No»).
 */
const router = Router();
// A backstop in the router itself, besides the app's write limiter and the delegated quota (which CodeQL cannot see):
// a hundred and twenty readings a minute from one address is far past any reader, and well under what would load the API.
router.use(rateLimit({
  windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
  message: { detail: 'Troppe richieste alle rassegne: riprova tra un minuto', error: 'troppe_richieste' },
}));
router.use(authenticate);

const NUMBER = /^[0-9]{1,9}$/;

function wholeNumber(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999_999_999) return value;
  if (typeof value === 'string' && NUMBER.test(value)) return Number(value);
  throw new AppError(400, `«${field}» va indicato con un numero intero`, 'richiesta_non_valida');
}

/** The body, an object holding only `fields`: a key the route does not read is refused, never passed on. */
function bodyOf(req: Request, fields: readonly string[]): Record<string, unknown> {
  const body: unknown = req.body ?? {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'Atteso un oggetto JSON', 'richiesta_non_valida');
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => !fields.includes(key))) {
    throw new AppError(400, `Campi ammessi: ${fields.length ? fields.join(', ') : 'nessuno'}`, 'richiesta_non_valida');
  }
  return record;
}

const UNAVAILABLE = 'Le rassegne del Massimario non sono disponibili al momento';

/** The Python API's answer, or the error a client can act on. Its 404 keeps its own reason. */
async function relay(path: string, body: Record<string, number>, missing: string): Promise<unknown> {
  let answer: { status: number; data: Record<string, unknown> };
  try {
    answer = await postLegalApi(path, body);
  } catch (error) {
    if (error instanceof SourceUnavailable) throw new AppError(503, error.copy ?? UNAVAILABLE, 'rassegne_non_disponibili');
    throw error;
  }
  if (answer.status === 200) return answer.data;
  if (answer.status === 404) throw new AppError(404, missing, typeof answer.data.detail === 'string' ? answer.data.detail : 'non_presente');
  // A 400 here is ours to have caught: the API reads what we checked. Anything else is the source's state.
  if (answer.status === 400) throw new AppError(400, 'Richiesta non valida', 'richiesta_non_valida');
  throw new AppError(503, UNAVAILABLE, 'rassegne_non_disponibili');
}

const wrap = (handler: (req: Request) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  handler(req).then((data) => res.json(data), next);
};

router.post('/volumi', wrap(async (req) => {
  bodyOf(req, []);
  return relay('/fetch_rassegne_volumi', {}, 'Nessun volume');
}));

router.post('/indice', wrap(async (req) => {
  const body = bodyOf(req, ['volume']);
  return relay('/fetch_rassegne_indice', { volume: wholeNumber(body, 'volume') }, 'Il volume non è tra quelli caricati');
}));

router.post('/capitolo', wrap(async (req) => {
  const body = bodyOf(req, ['volume', 'sezione']);
  return relay('/fetch_rassegne_capitolo', { volume: wholeNumber(body, 'volume'), sezione: wholeNumber(body, 'sezione') },
    'Il capitolo non è tra quelli caricati');
}));

export default router;
