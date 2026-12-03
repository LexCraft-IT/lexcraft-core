import { Router, type NextFunction, type Request, type Response } from 'express';
import { isSwitchOn } from '../assistant/switches';
import * as lingoTracceController from '../controllers/lingoTracceController';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

// Mounted at /api/lingo/simulazioni. Read-only for now: the bank of traces the
// simulations will draw on. Starting a simulation, the timer and the drafts come
// with their own routes. Behind the switch `lingo_traces`: off, every route answers 404 and the rows stay.
const router = Router();

router.use(authenticate);
router.use(async (_req: Request, _res: Response, next: NextFunction) => {
  next((await isSwitchOn('lingo_traces')) ? undefined : new AppError(404, 'Not found'));
});

router.get('/tracce', lingoTracceController.listTracce);
router.get('/tracce/:id', lingoTracceController.getTraccia);

export default router;
