import { Router, type NextFunction, type Request, type Response } from 'express';
import { isSwitchOn } from '../assistant/switches';
import * as lingoTracceController from '../controllers/lingoTracceController';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

// Mounted at /api/lingo/simulazioni. Read-only for now: the bank of traces the simulations will draw on, and the
// correction package a connected application's model corrects an essay with. Starting a simulation, the timer and
// the drafts come with their own routes. Behind the switch `lingo_traces`: off, every route answers 404 and the
// rows stay.
const router = Router();

router.use(authenticate);
router.use(async (_req: Request, _res: Response, next: NextFunction) => {
  next((await isSwitchOn('lingo_traces')) ? undefined : new AppError(404, 'Not found'));
});

// An id that is not a uuid names no trace (and a NUL byte in it would be a 500 in the database): 404, as for a
// trace that does not exist. It covers the detail and the correction.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
router.param('id', (_req, _res, next, value: string) => next(UUID.test(value) ? undefined : new AppError(404, 'Trace not found')));

router.get('/tracce', lingoTracceController.listTracce);
router.get('/tracce/:id', lingoTracceController.getTraccia);
// For a connected application only (the scope `lingo:traces:read`, two points): the guide, the trace and the key.
router.get('/tracce/:id/correzione', lingoTracceController.getCorrezione);

export default router;
