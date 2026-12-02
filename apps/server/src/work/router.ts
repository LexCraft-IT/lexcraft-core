import { Router, type Request, type Response } from 'express';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { setDossierDeleteGuard } from '../trash/dossierGuard';
import { hasNoNul } from '../lingo/noNul';
import { alarmEvents, actsView, alarmsView, areaParamSchema, areaView, dayQuerySchema, monthQuerySchema, monthView, personParamSchema, personView, practiceCard, weekView } from './views';
import { workClasses } from './classes';
import { listRegisters } from './registers';
import { inWork, todayRome } from './service/common';
import { createDiaryEntry, createDiarySchema, diaryQuerySchema, listDiary } from './service/diary';
import { createEvent, createEventSchema, doneSchema, eventQuerySchema, getEvent, heldSchema, listEvents, markDone, markHeld, paymentSchema, postponeHearing, postponeSchema, recheckEvent, recheckSchema, recordPayment, restoreEvent, trashEvent, updateEvent, updateEventSchema } from './service/events';
import { listHolidays, putHolidays, putHolidaysSchema } from './service/holidays';
import { listNameSchema, putList, putListSchema, readList } from './service/lists';
import { createPractice, createPracticeSchema, getPractice, guardDossierDelete, listPractices, practiceQuerySchema, restorePractice, trashPractice, updatePractice, updatePracticeSchema } from './service/practices';
import { createProceeding, createProceedingSchema, getProceeding, listProceedings, proceedingQuerySchema, restoreProceeding, trashProceeding, updateProceeding, updateProceedingSchema } from './service/proceedings';
import { createRule, createRuleSchema, versionQuerySchema, getRule, listRules, previewRule, previewSchema, restoreRule, trashRule, updateRule, updateRuleSchema, validateRule, validateRuleSchema } from './service/rules';
import { serializeRegister } from './service/serialize';

/**
 * Work in three levels under `/api/work` (spec §7.2), mounted by `src/local/work.ts` only in the desktop app's local
 * mode: online the routes do not exist and answer 404. Every route is behind the local session. Bodies and queries are
 * validated with zod; messages are fixed Italian text that never repeats what was sent (a title or a name may be a
 * client's), and nothing here logs a value of a request.
 *
 * - A write names the `version` it read (in the body; for a DELETE, in the query) and answers with the row and its new
 *   version; another version is a 409 `version_conflict`.
 * - The codes travel in the path (`P-001`, `P-001-A`, `E-0001`), never internal ids; an id of a list item or a holiday
 *   is the one row-level id the page needs to name a version.
 * - Not here yet: the Excel link, the folder, the mirror, the alerts and the task templates (later pull requests); the
 *   registers' merge and archive (with the branches).
 */
const router = Router();
router.use(authenticate);
// A code with a NUL byte names nothing (and would be a 500 in the database).
for (const name of ['code', 'person', 'list']) {
  router.param(name, (_req, _res, next, value: string) => next(hasNoNul(value) ? undefined : new AppError(404, 'Non trovato.')));
}

/** The session's user: `authenticate` has set it. */
const who = (req: Request): string => (req.user as { id: string }).id;
const versionOf = (req: Request): number => versionQuerySchema.parse(req.query).version;
const created = (res: Response, body: unknown) => res.status(201).json(body);

// --- Status, classes, registers -----------------------------------------------------------------------------

router.get('/status', async (req, res) => {
  res.json(
    await inWork(who(req), async (tx, registerId) => {
      const today = todayRome();
      const registers = await listRegisters(tx, who(req));
      return {
        register: serializeRegister(registers.find((register) => register.id === registerId)!),
        branches: registers.filter((register) => register.kind === 'branch' && register.state === 'active').map(serializeRegister),
        // The workbook's link comes with the Excel engine; until then no register has one.
        link: { state: 'none' as const },
        alerts: (await alarmEvents(tx, registerId, today)).length,
        today,
      };
    }),
  );
});

router.get('/classes', (_req, res) => {
  res.json({ classes: workClasses() });
});

router.get('/registers', async (req, res) => {
  res.json({ registers: (await inWork(who(req), (tx) => listRegisters(tx, who(req)))).map(serializeRegister) });
});

// --- Practices ---------------------------------------------------------------------------------------------

router.get('/practices', async (req, res) => {
  res.json({ practices: await listPractices(who(req), practiceQuerySchema.parse(req.query)) });
});
router.post('/practices', async (req, res) => {
  created(res, await createPractice(who(req), createPracticeSchema.parse(req.body)));
});
router.get('/practices/:code', async (req, res) => {
  res.json(await getPractice(who(req), req.params.code));
});
router.patch('/practices/:code', async (req, res) => {
  res.json(await updatePractice(who(req), req.params.code, updatePracticeSchema.parse(req.body)));
});
router.delete('/practices/:code', async (req, res) => {
  res.json(await trashPractice(who(req), req.params.code, versionOf(req)));
});
router.post('/practices/:code/restore', async (req, res) => {
  res.json(await restorePractice(who(req), req.params.code, versionQuerySchema.parse(req.body).version));
});

// --- Proceedings -------------------------------------------------------------------------------------------

router.get('/proceedings', async (req, res) => {
  res.json({ proceedings: await listProceedings(who(req), proceedingQuerySchema.parse(req.query)) });
});
router.post('/proceedings', async (req, res) => {
  created(res, await createProceeding(who(req), createProceedingSchema.parse(req.body)));
});
router.get('/proceedings/:code', async (req, res) => {
  res.json(await getProceeding(who(req), req.params.code));
});
router.patch('/proceedings/:code', async (req, res) => {
  res.json(await updateProceeding(who(req), req.params.code, updateProceedingSchema.parse(req.body)));
});
router.delete('/proceedings/:code', async (req, res) => {
  res.json(await trashProceeding(who(req), req.params.code, versionOf(req)));
});
router.post('/proceedings/:code/restore', async (req, res) => {
  res.json(await restoreProceeding(who(req), req.params.code, versionQuerySchema.parse(req.body).version));
});

// --- Events and their actions --------------------------------------------------------------------------------

router.get('/events', async (req, res) => {
  res.json({ events: await listEvents(who(req), eventQuerySchema.parse(req.query)) });
});
router.post('/events', async (req, res) => {
  created(res, await createEvent(who(req), createEventSchema.parse(req.body)));
});
router.get('/events/:code', async (req, res) => {
  res.json(await getEvent(who(req), req.params.code));
});
router.patch('/events/:code', async (req, res) => {
  res.json(await updateEvent(who(req), req.params.code, updateEventSchema.parse(req.body)));
});
router.delete('/events/:code', async (req, res) => {
  res.json(await trashEvent(who(req), req.params.code, versionOf(req)));
});
router.post('/events/:code/restore', async (req, res) => {
  res.json(await restoreEvent(who(req), req.params.code, versionQuerySchema.parse(req.body).version));
});
router.post('/events/:code/done', async (req, res) => {
  res.json(await markDone(who(req), req.params.code, doneSchema.parse(req.body)));
});
router.post('/events/:code/held', async (req, res) => {
  res.json(await markHeld(who(req), req.params.code, heldSchema.parse(req.body)));
});
router.post('/events/:code/postpone', async (req, res) => {
  res.json(await postponeHearing(who(req), req.params.code, postponeSchema.parse(req.body)));
});
router.post('/events/:code/recheck', async (req, res) => {
  res.json(await recheckEvent(who(req), req.params.code, recheckSchema.parse(req.body)));
});
router.post('/events/:code/payment', async (req, res) => {
  res.json(await recordPayment(who(req), req.params.code, paymentSchema.parse(req.body)));
});

// --- Views -------------------------------------------------------------------------------------------------

router.get('/views/week', async (req, res) => {
  res.json(await weekView(who(req), dayQuerySchema.parse(req.query)));
});
router.get('/views/month', async (req, res) => {
  res.json(await monthView(who(req), monthQuerySchema.parse(req.query)));
});
router.get('/views/acts', async (req, res) => {
  res.json(await actsView(who(req), dayQuerySchema.parse(req.query)));
});
router.get('/views/alarms', async (req, res) => {
  res.json(await alarmsView(who(req), dayQuerySchema.parse(req.query)));
});
router.get('/views/practice/:code', async (req, res) => {
  res.json(await practiceCard(who(req), req.params.code, dayQuerySchema.parse(req.query)));
});
router.get('/views/person/:person', async (req, res) => {
  res.json(await personView(who(req), personParamSchema.parse(req.params.person), dayQuerySchema.parse(req.query)));
});
router.get('/views/area/:area', async (req, res) => {
  res.json(await areaView(who(req), areaParamSchema.parse(req.params.area), dayQuerySchema.parse(req.query)));
});

// --- Rules -------------------------------------------------------------------------------------------------

router.get('/rules', async (req, res) => {
  res.json({ rules: await listRules(who(req), req.query.trashed === 'true') });
});
router.post('/rules', async (req, res) => {
  created(res, await createRule(who(req), createRuleSchema.parse(req.body)));
});
router.get('/rules/:code', async (req, res) => {
  res.json(await getRule(who(req), req.params.code));
});
router.patch('/rules/:code', async (req, res) => {
  res.json(await updateRule(who(req), req.params.code, updateRuleSchema.parse(req.body)));
});
router.delete('/rules/:code', async (req, res) => {
  res.json(await trashRule(who(req), req.params.code, versionOf(req)));
});
router.post('/rules/:code/restore', async (req, res) => {
  res.json(await restoreRule(who(req), req.params.code, versionQuerySchema.parse(req.body).version));
});
router.post('/rules/:code/validate', async (req, res) => {
  res.json(await validateRule(who(req), req.params.code, validateRuleSchema.parse(req.body)));
});
router.get('/rules/:code/preview', async (req, res) => {
  res.json(await previewRule(who(req), req.params.code, previewSchema.parse(req.query)));
});

// --- Holidays, lists, diary ------------------------------------------------------------------------------------

router.get('/holidays', async (req, res) => {
  res.json({ holidays: await listHolidays(who(req)) });
});
router.put('/holidays', async (req, res) => {
  res.json({ holidays: await putHolidays(who(req), putHolidaysSchema.parse(req.body)) });
});
router.get('/lists/:list', async (req, res) => {
  res.json({ items: await readList(who(req), listNameSchema.parse(req.params.list)) });
});
router.put('/lists/:list', async (req, res) => {
  res.json({ items: await putList(who(req), listNameSchema.parse(req.params.list), putListSchema.parse(req.body)) });
});
router.get('/diary', async (req, res) => {
  res.json({ entries: await listDiary(who(req), diaryQuerySchema.parse(req.query).practice) });
});
router.post('/diary', async (req, res) => {
  created(res, await createDiaryEntry(who(req), createDiarySchema.parse(req.body)));
});

// A dossier with a live practice is not deleted from under it (src/trash/dossierGuard.ts).
setDossierDeleteGuard((tx, userId, dossierId) => guardDossierDelete(tx as never, userId, dossierId));

export { router as workRouter };
