import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { setDossierDeleteGuard } from '../trash/dossierGuard';
import { setLinkedTaskGuard } from '../tasks/linkedTaskGuard';
import { hasNoNul } from '../lingo/noNul';
import { actsView, alarmsView, areaParamSchema, areaView, dayQuerySchema, impegniInRange, memberView, monthQuerySchema, monthView, practiceCard, rangeQuerySchema, scopedDayQuerySchema, undatedImpegni, weekView } from './views';
import { workClasses } from './classes';
import { checkPasswordSchema, exportArchive, exportArchiveSchema } from './archive/export';
import { applyArchiveImport, applyArchiveSchema, previewArchiveImport, previewArchiveSchema } from './archive/import';
import { passwordProblem, proposePhrase, MIN_CHARACTERS, MIN_WORDS } from './archive/passwords';
import { exportSchema, exportWorkbook } from './excel/export';
import { exportFirmWorkbook, firmExportSchema } from './excel/firmExport';
import { applyBodySchema, applyImport, previewBodySchema, previewImport } from './excel/import';
import { listRegisters } from './registers';
import { announceWorkWrite } from './notifier';
import { folderJob, type FolderJob } from './folder/job';
import { EMPTY_REVIEW, REVIEW_ID } from './folder/review';
import { parseAlertId } from './alerts';
import { workNow } from './clock';
import { assertWorkUpgraded } from './upgrade/startup';
import { listAlerts, markMissedSeen, missedAlerts, noQuerySchema, ringingCount, seenSchema, snoozeAlert, snoozeSchema } from './service/alerts';
import { inWork, todayRome, type WorkTx } from './service/common';
import { createDiaryEntry, createDiarySchema, diaryQuerySchema, listDiary } from './service/diary';
import { balancesQuerySchema, balancesView, feesQuerySchema, feesView, practiceAccounts, toBillQuerySchema, toBillView } from './service/accounts';
import { collectionQuerySchema, createCollection, createCollectionSchema, listCollections, restoreCollection, trashCollection, updateCollection, updateCollectionSchema } from './service/collections';
import { recordTooLarge } from './documents/record';
import { CopyRefusal, annotatedCopy, annotatedCopySchema, commitDraft, commitDraftSchema, discardDraft, discardDraftQuerySchema, editing, editingContent, editingQuerySchema, holdDraft, holdDraftSchema, putDraft, putDraftSchema } from './service/documentDrafts';
import { MAX_DOCUMENT_BYTES, addDocumentVersion, contentQuerySchema, deleteDocumentForGood, documentContent, documentPreview, documentQuerySchema, documentsSummary, documentText, textQuerySchema, versionUploadSchema, getDocument, importDocument, importDocumentSchema, listDocuments, requireWorkStore, restoreDocument, trashDocument, updateDocument, updateDocumentSchema } from './service/documents';
import { createEntry, createEntrySchema, entryQuerySchema, hoursQuerySchema, hoursView, listEntries, restoreEntry, trashEntry, updateEntry, updateEntrySchema } from './service/entries';
import { createEvent, createEventSchema, doneSchema, eventQuerySchema, getEvent, heldSchema, listEvents, markDone, markHeld, paymentSchema, postponeHearing, postponeSchema, recheckEvent, recheckSchema, recordPayment, restoreEvent, trashEvent, updateEvent, updateEventSchema } from './service/events';
import { assigneeSchema, assigneesQuerySchema, createEventTasks, createTasksSchema, listTaskAssignees, listTemplates, putTemplates, putTemplatesSchema, setTaskAssignee, taskProposals } from './service/eventTasks';
import { completeImpegno, completeImpegnoSchema, createImpegno, createImpegnoSchema, readImpegno, trashImpegno, updateImpegno, updateImpegnoSchema } from './service/impegni';
import { createTemplate, createTemplateSchema, deleteTemplateForGood, listTemplates as listDocumentTemplates, restoreTemplate, templateQuerySchema, templatesQuerySchema, trashTemplate, updateTemplate, updateTemplateSchema } from './service/documentTemplates';
import { getLetterhead, getLogo, letterheadSchema, logoQuerySchema, MAX_LOGO_BYTES, putLetterhead, putLogo, removeLogo } from './service/letterhead';
import { TEMPLATE_FIELDS } from './templates/fields';
import { builtinSummaries, copySchema, copyTemplate, exportTemplate, fromTemplateSchema, isBuiltin, makeDocument, previewTemplate, readTemplate, TEMPLATE_NAMES_PEOPLE, templateId, templateUseSchema } from './service/templateUse';
import { getInsolvency, putInsolvency, putInsolvencySchema, trashInsolvency } from './service/insolvency';
import { createQuote, createQuoteSchema, getQuote, listQuotes, quoteQuerySchema, restoreQuote, trashQuote, updateQuote, updateQuoteSchema } from './service/quotes';
import { FEE_DOCUMENT_INCOMPLETE, cancelFeeDocument, createFeeDocument, createFeeDocumentSchema, feeDocumentQuerySchema, feeDocumentVersionSchema, getFeeDocument, issueFeeDocument, issueFeeDocumentSchema, listFeeDocuments, reopenFeeDocument, restoreFeeDocument, takeEntries, trashFeeDocument, updateFeeDocument, updateFeeDocumentSchema } from './service/feeDocuments';
import { listHolidays, putHolidays, putHolidaysSchema } from './service/holidays';
import { listNameSchema, putList, putListSchema, readList } from './service/lists';
import { claimMember, claimSchema, createMember, createMemberSchema, getOrganisation, listGroups, listMembers, memberQuerySchema, putGroups, putGroupsSchema, trashMember, updateMember, updateMemberSchema, updateOrganisation, updateOrganisationSchema } from './service/members';
import { createParty, createPartySchema, listParties, orderParties, orderPartiesSchema, trashParty, updateParty, updatePartySchema } from './service/parties';
import { createSubject, createSubjectSchema, getSubject, listDuplicates, listSubjects, mergeSubject, mergeSubjectSchema, restoreSubject, subjectQuerySchema, trashSubject, updateSubject, updateSubjectSchema } from './service/subjects';
import * as v from './validation';
import { createPractice, createPracticeSchema, getPractice, guardDossierDelete, listPractices, practiceQuerySchema, restorePractice, trashPractice, updatePractice, updatePracticeSchema } from './service/practices';
import { createProceeding, createProceedingSchema, getProceeding, listProceedings, proceedingQuerySchema, restoreProceeding, trashProceeding, updateProceeding, updateProceedingSchema } from './service/proceedings';
import { createRule, createRuleSchema, versionQuerySchema, getRule, listRules, previewRule, previewSchema, restoreRule, trashRule, updateRule, updateRuleSchema, validateRule, validateRuleSchema } from './service/rules';
import { serializeRegister } from './service/serialize';
import { sourceOfRequest } from './author';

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
 * - Alerts (`/alerts`, spec §6) are read from every active register; the page snoozes by an alert's id and marks the
 *   missed ones as shown, all on the server's clock: no request names `now`.
 * - Tasks generated by events (spec §2.8): `/task-templates`, an event's `task-proposals` and `tasks`.
 * - The practice folder (spec §8): `/folder`, `/folder/rewrite`, and what its read-back left for the lawyer, answered by id
 *   (`/folder/review`, `…/conflicts/:id/resolve`, `…/invalid/:id/restore`, `…/deletions/:id/resolve`), never a path.
 * - Excel (spec §5.8, §5.10): `GET /excel`, `POST /excel/export` and `POST /excel/import/preview` then `.../:previewId/apply`,
 *   through the shell's file dialog (`excel/pick.ts`).
 * - «Esporta tutto» (`archive/`): `GET /archive` (a phrase and the rules), `POST /archive/password` (a password checked),
 *   `POST /archive/export` (the encrypted zip, through the shell's dialog), `POST /archive/import/preview` then
 *   `.../:previewId/apply` («Importa tutto», into an empty Work).
 * - Not here yet: the Excel link and the mirror (later pull requests); the registers' merge and archive (with the branches).
 */
const router = Router();
// First: a request the AI applications' channel let through writes with source `mcp` (spec 2026-12-08 §3).
router.use(sourceOfRequest);
router.use(authenticate);
// A one-time step that failed at this launch left the file as it was, for a build that expects it done: nothing of
// Work answers until the next launch has tried again (`upgrade/startup.ts`).
router.use((_req, _res, next) => {
  assertWorkUpgraded();
  next();
});
// After any write that was answered, the sidecar's alert job is told, so a new alert is noticed at once (spec §6.3).
router.use((req, res, next) => {
  // The folder's own rewrite writes files, not Work: it announces nothing.
  if (req.method !== 'GET' && req.method !== 'HEAD' && !req.path.startsWith('/folder')) {
    res.once('finish', () => {
      if (res.statusCode < 400) announceWorkWrite();
    });
  }
  next();
});
// A code with a NUL byte names nothing (and would be a 500 in the database).
for (const name of ['code', 'list']) {
  router.param(name, (_req, _res, next, value: string) => next(hasNoNul(value) ? undefined : new AppError(404, 'Non trovato.')));
}
// The id of a member, a task, a subject or a party is a uuid: anything else, a NUL byte included, names nothing (spec
// 2026-12-03 §6).
for (const name of ['memberId', 'taskId', 'subjectId', 'partyId', 'entryId', 'feeDocumentId', 'collectionId', 'documentId', 'quoteId']) {
  router.param(name, (_req, _res, next, value: string) => next(v.uuid.safeParse(value).success ? undefined : new AppError(404, 'Non trovato.')));
}

// A template's is a uuid, or the key of one that comes with the app.
router.param('templateId', (_req, _res, next, value: string) => next(templateId(value) ? undefined : new AppError(404, 'Non trovato.')));
/** One of the app's templates is read, copied and used, never changed. */
function firmOnly(req: Request, _res: Response, next: NextFunction): void {
  next(isBuiltin(req.params.templateId) ? new AppError(409, 'Questo modello fa parte di LexCraft e non si modifica: copiarlo, e modificare la copia.', 'template_builtin') : undefined);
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
        // The alerts ringing now: raised and not snoozed.
        alerts: await ringingCount(tx, who(req), workNow()),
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

// --- The practice folder (spec §8): the state of what the app writes, and a rewrite on request. No route takes a path:
// the folder is the one the shell gave at start-up (`LEXCRAFT_FOLDER_DIR`).

router.get('/folder', (_req, res) => {
  res.json(folderJob()?.state() ?? { enabled: false });
});
router.post('/folder/rewrite', async (_req, res) => {
  const job = folderJob();
  if (!job) throw new AppError(409, 'La cartella delle pratiche non è attiva.');
  res.json(await job.rewrite());
});

// What the read-back of the folder found and did not apply (spec §8.2, §8.4): conflicts, invalid files, deleted files, edits that
// were ignored. A finding is named by its id (a hash of its path and text: it stops naming anything once the file changes).
router.param('rid', (_req, _res, next, value: string) => next(REVIEW_ID.test(value) ? undefined : new AppError(404, 'Non trovato.')));
const activeFolder = (): FolderJob => {
  const job = folderJob();
  if (!job) throw new AppError(409, 'La cartella delle pratiche non è attiva.');
  return job;
};
const keepSchema = z.object({ keep: z.enum(['database', 'file'], { error: 'Scelta non prevista.' }) }).strict();
const deletionSchema = z.object({ action: z.enum(['trash', 'keep'], { error: 'Scelta non prevista.' }) }).strict();

router.get('/folder/review', (_req, res) => {
  const job = folderJob();
  res.json({ enabled: job !== null, ...(job ? job.review() : EMPTY_REVIEW) });
});
router.post('/folder/conflicts/:rid/resolve', async (req, res) => {
  const job = activeFolder();
  await job.resolveConflict(req.params.rid, keepSchema.parse(req.body).keep);
  res.json(job.review());
});
router.post('/folder/invalid/:rid/restore', async (req, res) => {
  const job = activeFolder();
  z.object({}).strict().parse(req.body ?? {});
  await job.restoreInvalid(req.params.rid);
  res.json(job.review());
});
router.post('/folder/deletions/:rid/resolve', async (req, res) => {
  const job = activeFolder();
  await job.resolveDeletion(req.params.rid, deletionSchema.parse(req.body).action);
  res.json(job.review());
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

// The impegno (docs/superpowers/specs/2026-12-04-agenda-impegni-design.md): a task, a hearing, a term or a check, one way in.
router.post('/impegni', async (req, res) => {
  created(res, await createImpegno(who(req), createImpegnoSchema.parse(req.body)));
});
router.get('/impegni', async (req, res) => {
  // `?undated=true`: the tasks with no date (Oggi's «Senza data»); else an interval, `?from=&to=`.
  if (req.query.undated === 'true') return void res.json(await undatedImpegni(who(req)));
  res.json(await impegniInRange(who(req), rangeQuerySchema.parse(req.query)));
});
router.get('/impegni/:taskId', async (req, res) => {
  res.json(await readImpegno(who(req), req.params.taskId));
});
router.patch('/impegni/:taskId', async (req, res) => {
  res.json(await updateImpegno(who(req), req.params.taskId, updateImpegnoSchema.parse(req.body)));
});
router.post('/impegni/:taskId/complete', async (req, res) => {
  res.json(await completeImpegno(who(req), req.params.taskId, completeImpegnoSchema.parse(req.body ?? {})));
});
router.delete('/impegni/:taskId', async (req, res) => {
  res.json(await trashImpegno(who(req), req.params.taskId));
});

router.get('/events/:code/task-proposals', async (req, res) => {
  res.json(await taskProposals(who(req), req.params.code));
});
router.post('/events/:code/tasks', async (req, res) => {
  created(res, await createEventTasks(who(req), req.params.code, createTasksSchema.parse(req.body)));
});
router.get('/tasks/assignees', async (req, res) => {
  res.json(await listTaskAssignees(who(req), assigneesQuerySchema.parse(req.query)));
});
router.post('/tasks/:taskId/assignee', async (req, res) => {
  res.json(await setTaskAssignee(who(req), req.params.taskId, assigneeSchema.parse(req.body)));
});
router.get('/task-templates', async (req, res) => {
  res.json({ templates: await listTemplates(who(req)) });
});
router.put('/task-templates', async (req, res) => {
  res.json({ templates: await putTemplates(who(req), putTemplatesSchema.parse(req.body)) });
});

// --- Alerts (spec §6) ------------------------------------------------------------------------------------------

router.get('/alerts', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await listAlerts(who(req), workNow()));
});
router.get('/alerts/missed', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await missedAlerts(who(req), workNow()));
});
router.post('/alerts/missed/seen', async (req, res) => {
  const { ids } = seenSchema.parse(req.body);
  res.json(await markMissedSeen(who(req), ids, workNow()));
});
router.post('/alerts/:id/snooze', async (req, res) => {
  if (!parseAlertId(req.params.id)) throw new AppError(404, 'Avviso non trovato.');
  const { until } = snoozeSchema.parse(req.body);
  res.json(await snoozeAlert(who(req), req.params.id, new Date(until), workNow()));
});

// --- Views -------------------------------------------------------------------------------------------------

router.get('/views/week', async (req, res) => {
  res.json(await weekView(who(req), scopedDayQuerySchema.parse(req.query)));
});
router.get('/views/month', async (req, res) => {
  res.json(await monthView(who(req), monthQuerySchema.parse(req.query)));
});
router.get('/views/acts', async (req, res) => {
  res.json(await actsView(who(req), scopedDayQuerySchema.parse(req.query)));
});
router.get('/views/alarms', async (req, res) => {
  res.json(await alarmsView(who(req), scopedDayQuerySchema.parse(req.query)));
});
router.get('/views/practice/:code', async (req, res) => {
  res.json(await practiceCard(who(req), req.params.code, dayQuerySchema.parse(req.query)));
});
router.get('/views/person/:memberId', async (req, res) => {
  res.json(await memberView(who(req), req.params.memberId, dayQuerySchema.parse(req.query)));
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

// --- The address book and the parties (spec 2026-12-03 §2, §6) ---------------------------------------------------
// Everything here is personal: a subject is addressed by its id, in the path, and no answer of these routes is ever
// mirrored or handed to the local MCP server.

router.get('/subjects', async (req, res) => {
  res.json(await listSubjects(who(req), subjectQuerySchema.parse(req.query)));
});
// Before `/subjects/:subjectId`: «duplicates» is not an id.
router.get('/subjects/duplicates', async (req, res) => {
  res.json({ pairs: await listDuplicates(who(req)) });
});
router.post('/subjects', async (req, res) => {
  created(res, await createSubject(who(req), createSubjectSchema.parse(req.body)));
});
router.get('/subjects/:subjectId', async (req, res) => {
  res.json(await getSubject(who(req), req.params.subjectId));
});
router.patch('/subjects/:subjectId', async (req, res) => {
  res.json(await updateSubject(who(req), req.params.subjectId, updateSubjectSchema.parse(req.body)));
});
router.delete('/subjects/:subjectId', async (req, res) => {
  res.json(await trashSubject(who(req), req.params.subjectId, versionOf(req)));
});
router.post('/subjects/:subjectId/restore', async (req, res) => {
  res.json(await restoreSubject(who(req), req.params.subjectId, versionQuerySchema.parse(req.body).version));
});
router.post('/subjects/:subjectId/merge', async (req, res) => {
  res.json(await mergeSubject(who(req), req.params.subjectId, mergeSubjectSchema.parse(req.body)));
});
router.get('/practices/:code/parties', async (req, res) => {
  res.json(await listParties(who(req), req.params.code));
});
router.post('/practices/:code/parties', async (req, res) => {
  created(res, await createParty(who(req), req.params.code, createPartySchema.parse(req.body)));
});
router.put('/practices/:code/parties/order', async (req, res) => {
  res.json(await orderParties(who(req), req.params.code, orderPartiesSchema.parse(req.body)));
});
router.patch('/parties/:partyId', async (req, res) => {
  res.json(await updateParty(who(req), req.params.partyId, updatePartySchema.parse(req.body)));
});
router.delete('/parties/:partyId', async (req, res) => {
  res.json(await trashParty(who(req), req.params.partyId, versionOf(req)));
});

// --- Time and expenses (spec 2026-12-07 §2, §8) ------------------------------------------------------------------
// What a firm did for a client, and for how much: local only, never mirrored, not among the local MCP server's routes.

router.get('/entries', async (req, res) => {
  res.json(await listEntries(who(req), entryQuerySchema.parse(req.query)));
});
router.post('/entries', async (req, res) => {
  created(res, await createEntry(who(req), createEntrySchema.parse(req.body)));
});
router.patch('/entries/:entryId', async (req, res) => {
  res.json(await updateEntry(who(req), req.params.entryId, updateEntrySchema.parse(req.body)));
});
router.delete('/entries/:entryId', async (req, res) => {
  res.json(await trashEntry(who(req), req.params.entryId, versionOf(req)));
});
router.post('/entries/:entryId/restore', async (req, res) => {
  res.json(await restoreEntry(who(req), req.params.entryId, versionQuerySchema.parse(req.body).version));
});
router.get('/views/hours', async (req, res) => {
  res.json(await hoursView(who(req), hoursQuerySchema.parse(req.query)));
});

// --- Fee documents, collections and the totals (spec 2026-12-07 §4–§6, §8) ----------------------------------------
// Records only (G-687): no fiscal number; no money moves through LexCraft. A document may say the day it is due by
// (T199, the firm's «Entro il»), which raises nothing of its own.

router.get('/fee-documents', async (req, res) => {
  res.json(await listFeeDocuments(who(req), feeDocumentQuerySchema.parse(req.query)));
});
router.post('/fee-documents', async (req, res) => {
  created(res, await createFeeDocument(who(req), createFeeDocumentSchema.parse(req.body)));
});
router.get('/fee-documents/:feeDocumentId', async (req, res) => {
  res.json(await getFeeDocument(who(req), req.params.feeDocumentId));
});
router.patch('/fee-documents/:feeDocumentId', async (req, res) => {
  res.json(await updateFeeDocument(who(req), req.params.feeDocumentId, updateFeeDocumentSchema.parse(req.body)));
});
router.post('/fee-documents/:feeDocumentId/take', async (req, res) => {
  res.json(await takeEntries(who(req), req.params.feeDocumentId, feeDocumentVersionSchema.parse(req.body)));
});
router.post('/fee-documents/:feeDocumentId/issue', async (req, res) => {
  const issued = await issueFeeDocument(who(req), req.params.feeDocumentId, issueFeeDocumentSchema.parse(req.body));
  // With something missing nothing was written: the refusal says what, by name (spec §4.2).
  if ('missing' in issued && !('id' in issued)) return void res.status(409).json({ ...FEE_DOCUMENT_INCOMPLETE, missing: issued.missing });
  res.json(issued);
});
router.post('/fee-documents/:feeDocumentId/reopen', async (req, res) => {
  res.json(await reopenFeeDocument(who(req), req.params.feeDocumentId, feeDocumentVersionSchema.parse(req.body)));
});
router.post('/fee-documents/:feeDocumentId/cancel', async (req, res) => {
  res.json(await cancelFeeDocument(who(req), req.params.feeDocumentId, feeDocumentVersionSchema.parse(req.body)));
});
router.delete('/fee-documents/:feeDocumentId', async (req, res) => {
  res.json(await trashFeeDocument(who(req), req.params.feeDocumentId, versionOf(req)));
});
router.post('/fee-documents/:feeDocumentId/restore', async (req, res) => {
  res.json(await restoreFeeDocument(who(req), req.params.feeDocumentId, versionQuerySchema.parse(req.body).version));
});
// --- Quotes and an insolvency proceeding's data (spec 2026-12-17-work-firm-workbook-format-design §2.5, §2.6) -----

router.get('/quotes', async (req, res) => {
  res.json(await listQuotes(who(req), quoteQuerySchema.parse(req.query)));
});
router.post('/quotes', async (req, res) => {
  created(res, await createQuote(who(req), createQuoteSchema.parse(req.body)));
});
router.get('/quotes/:quoteId', async (req, res) => {
  res.json(await getQuote(who(req), req.params.quoteId));
});
router.patch('/quotes/:quoteId', async (req, res) => {
  res.json(await updateQuote(who(req), req.params.quoteId, updateQuoteSchema.parse(req.body)));
});
router.delete('/quotes/:quoteId', async (req, res) => {
  res.json(await trashQuote(who(req), req.params.quoteId, versionOf(req)));
});
router.post('/quotes/:quoteId/restore', async (req, res) => {
  res.json(await restoreQuote(who(req), req.params.quoteId, versionQuerySchema.parse(req.body).version));
});
router.get('/proceedings/:code/insolvency', async (req, res) => {
  res.json({ insolvency: await getInsolvency(who(req), req.params.code) });
});
router.put('/proceedings/:code/insolvency', async (req, res) => {
  res.json(await putInsolvency(who(req), req.params.code, putInsolvencySchema.parse(req.body)));
});
router.delete('/proceedings/:code/insolvency', async (req, res) => {
  res.json(await trashInsolvency(who(req), req.params.code, versionOf(req)));
});
router.get('/collections', async (req, res) => {
  res.json(await listCollections(who(req), collectionQuerySchema.parse(req.query)));
});
router.post('/collections', async (req, res) => {
  created(res, await createCollection(who(req), createCollectionSchema.parse(req.body)));
});
router.patch('/collections/:collectionId', async (req, res) => {
  res.json(await updateCollection(who(req), req.params.collectionId, updateCollectionSchema.parse(req.body)));
});
router.delete('/collections/:collectionId', async (req, res) => {
  res.json(await trashCollection(who(req), req.params.collectionId, versionOf(req)));
});
router.post('/collections/:collectionId/restore', async (req, res) => {
  res.json(await restoreCollection(who(req), req.params.collectionId, versionQuerySchema.parse(req.body).version));
});
router.get('/practices/:code/accounts', async (req, res) => {
  res.json(await practiceAccounts(who(req), req.params.code));
});
router.get('/views/to-bill', async (req, res) => {
  res.json(await toBillView(who(req), toBillQuerySchema.parse(req.query)));
});
router.get('/views/fees', async (req, res) => {
  res.json(await feesView(who(req), feesQuerySchema.parse(req.query)));
});

// What each recipient was asked and paid (spec 2026-12-13 §4).
router.get('/views/balances', async (req, res) => {
  res.json(await balancesView(who(req), balancesQuerySchema.parse(req.query)));
});

// --- A practice's documents (spec 2026-12-07-work-documents-design §6) --------------------------------------------

/** The multipart of an import: one file, a few short text fields, nothing written to the disk unencrypted. */
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 8, fieldSize: 4096, parts: 9 },
  // UTF-8 file names: an accented Italian name otherwise arrives as latin1.
  defParamCharset: 'utf8',
});
const TOO_LARGE = { detail: 'Il file supera 100 MB.', error: 'document_too_large' } as const;

/** 503 before the body is read when the store is not there; 413 before it is read when it is declared too large. */
function beforeUpload(req: Request, res: Response, next: NextFunction): void {
  try {
    requireWorkStore();
  } catch (error) {
    return next(error);
  }
  const declared = Number(req.headers['content-length']);
  // Answered after its event is recorded, which never throws.
  // A draft's save (PUT) is no import and no new version, and is recorded nowhere (editor spec §2.1): only answered.
  const tooLarge = () => (req.method === 'PUT' ? void res.status(413).json(TOO_LARGE) : void recordTooLarge(who(req), req.params.documentId !== undefined, declared).then(() => res.status(413).json(TOO_LARGE)));
  if (Number.isFinite(declared) && declared > MAX_DOCUMENT_BYTES + 64 * 1024) {
    res.set('Connection', 'close');
    tooLarge();
    return;
  }
  documentUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return tooLarge();
    // Never the field's name nor its text: a multipart part is the caller's.
    res.status(400).json({ detail: 'Caricamento non valido: un solo file, nel campo «file», e i campi del documento.' });
  });
}

router.get('/documents', async (req, res) => {
  res.json(await listDocuments(who(req), documentQuerySchema.parse(req.query)));
});
router.post('/documents', beforeUpload, async (req, res) => {
  created(res, await importDocument(who(req), importDocumentSchema.parse(req.body ?? {}), req.file));
});
router.get('/documents/:documentId', async (req, res) => {
  res.json(await getDocument(who(req), req.params.documentId));
});
router.patch('/documents/:documentId', async (req, res) => {
  res.json(await updateDocument(who(req), req.params.documentId, updateDocumentSchema.parse(req.body)));
});
router.delete('/documents/:documentId', async (req, res) => {
  res.json(await trashDocument(who(req), req.params.documentId, versionOf(req)));
});
router.post('/documents/:documentId/versions', beforeUpload, async (req, res) => {
  created(res, await addDocumentVersion(who(req), req.params.documentId, versionUploadSchema.parse(req.body ?? {}), req.file));
});
router.delete('/documents/:documentId/permanent', async (req, res) => {
  await deleteDocumentForGood(who(req), req.params.documentId, versionOf(req));
  res.status(204).end();
});
/** A Word file as HTML (spec §8.3): answered as data, never as a page; the page shows it in a sandboxed frame. */
router.get('/documents/:documentId/preview', async (req, res) => {
  const { number } = contentQuerySchema.parse(req.query);
  res.set('Cache-Control', 'no-store');
  res.json(await documentPreview(who(req), req.params.documentId, number));
});
/** A document's text, a part at a time: what the lawyer's AI application reads, and the only way it has (G-716). */
router.get('/documents/:documentId/text', async (req, res) => {
  const query = textQuerySchema.parse(req.query);
  res.set('Cache-Control', 'no-store');
  res.json(await documentText(who(req), req.params.documentId, query));
});
router.get('/practices/:code/documents/summary', async (req, res) => {
  res.json(await documentsSummary(who(req), req.params.code));
});
router.post('/documents/:documentId/restore', async (req, res) => {
  res.json(await restoreDocument(who(req), req.params.documentId, versionQuerySchema.parse(req.body).version));
});
/** A file's bytes as a download, never as something the window would draw or run. */
function sendDownload(res: Response, name: string, content: Buffer): void {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.attachment(name);
  res.type('application/octet-stream');
  res.send(content);
}
/**
 * A document's file, always as a download (spec §2, «Risks first»): the app's pages and this server share an origin,
 * so nothing a client sent is ever answered as something the window would draw or run.
 */
router.get('/documents/:documentId/content', async (req, res) => {
  const { number } = contentQuerySchema.parse(req.query);
  const { name, content } = await documentContent(who(req), req.params.documentId, number);
  sendDownload(res, name, content);
});

// --- The document editor: what it opens, the draft, the annotated copy (editor spec 2026-12-14 §8) -----------------------

/**
 * A refusal that names a copy answers it as a fourth key beside `detail` and `error` (`document_original`: the copy of the
 * original, or null; `document_copy_trashed`: the one in the trash). The copy's id and its version number, never a name.
 */
function copyRefusal(error: unknown, res: Response): boolean {
  if (!(error instanceof CopyRefusal)) return false;
  res.status(error.statusCode).json({ detail: error.message, error: error.code, copy: error.copy });
  return true;
}

router.get('/documents/:documentId/editing', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await editing(who(req), req.params.documentId, editingQuerySchema.parse(req.query).session));
});
router.get('/documents/:documentId/editing/content', async (req, res) => {
  const { name, content } = await editingContent(who(req), req.params.documentId);
  sendDownload(res, name, content);
});
router.put('/documents/:documentId/draft', beforeUpload, async (req, res) => {
  try {
    res.json(await putDraft(who(req), req.params.documentId, putDraftSchema.parse(req.body ?? {}), req.file));
  } catch (error) {
    if (!copyRefusal(error, res)) throw error;
  }
});
router.post('/documents/:documentId/draft/hold', async (req, res) => {
  res.json(await holdDraft(who(req), req.params.documentId, holdDraftSchema.parse(req.body)));
});
router.post('/documents/:documentId/draft/commit', async (req, res) => {
  try {
    created(res, await commitDraft(who(req), req.params.documentId, commitDraftSchema.parse(req.body)));
  } catch (error) {
    if (!copyRefusal(error, res)) throw error;
  }
});
router.delete('/documents/:documentId/draft', async (req, res) => {
  await discardDraft(who(req), req.params.documentId, discardDraftQuerySchema.parse(req.query).session);
  res.status(204).end();
});
router.post('/documents/:documentId/annotated-copy', async (req, res) => {
  try {
    const { document, created: made } = await annotatedCopy(who(req), req.params.documentId, annotatedCopySchema.parse(req.body).number);
    res.status(made ? 201 : 200).json(document);
  } catch (error) {
    if (!copyRefusal(error, res)) throw error;
  }
});

// --- Document templates and the letterhead (spec 2026-12-10-work-document-templates-design §10) ---------------------

router.get('/document-templates', async (req, res) => {
  const query = templatesQuerySchema.parse(req.query);
  const firm = await listDocumentTemplates(who(req), query);
  // The app's first, and never in the trash.
  res.json({ templates: query.trashed === 'true' ? firm : [...builtinSummaries(), ...firm] });
});
router.post('/document-templates', async (req, res) => {
  created(res, await createTemplate(who(req), createTemplateSchema.parse(req.body)));
});
// Before the routes of an id.
router.get('/document-templates/fields', (_req, res) => {
  res.json({ fields: TEMPLATE_FIELDS });
});
router.get('/document-templates/:templateId', async (req, res) => {
  res.json(await readTemplate(who(req), req.params.templateId, templateQuerySchema.parse(req.query).number));
});
router.patch('/document-templates/:templateId', firmOnly, async (req, res) => {
  res.json(await updateTemplate(who(req), req.params.templateId, updateTemplateSchema.parse(req.body)));
});
router.delete('/document-templates/:templateId', firmOnly, async (req, res) => {
  res.json(await trashTemplate(who(req), req.params.templateId, versionOf(req)));
});
router.post('/document-templates/:templateId/restore', firmOnly, async (req, res) => {
  res.json(await restoreTemplate(who(req), req.params.templateId, versionQuerySchema.parse(req.body).version));
});
router.delete('/document-templates/:templateId/permanent', firmOnly, async (req, res) => {
  await deleteTemplateForGood(who(req), req.params.templateId, versionOf(req));
  res.status(204).end();
});

router.post('/document-templates/:templateId/copy', async (req, res) => {
  created(res, await copyTemplate(who(req), req.params.templateId, copySchema.parse(req.body)));
});
/** Writes nothing: a POST because what a question is answered never travels in an address. */
router.post('/document-templates/:templateId/preview', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await previewTemplate(who(req), req.params.templateId, templateUseSchema.parse(req.body)));
});
router.get('/document-templates/:templateId/export', async (req, res) => {
  const answer = await exportTemplate(who(req), req.params.templateId);
  if ('places' in answer) return void res.status(409).json({ ...TEMPLATE_NAMES_PEOPLE, places: answer.places });
  res.set('Cache-Control', 'no-store');
  res.json(answer.file);
});
router.post('/documents/from-template', async (req, res) => {
  created(res, await makeDocument(who(req), fromTemplateSchema.parse(req.body)));
});

const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LOGO_BYTES, files: 1, fields: 0, parts: 1 } });
function beforeLogo(req: Request, res: Response, next: NextFunction): void {
  logoUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return void res.status(413).json({ detail: 'Il logo supera 1 MB.' });
    res.status(400).json({ detail: 'Caricamento non valido: un solo file, nel campo «file».' });
  });
}
router.get('/letterhead', async (req, res) => {
  res.json(await getLetterhead(who(req)));
});
router.put('/letterhead', async (req, res) => {
  res.json(await putLetterhead(who(req), letterheadSchema.parse(req.body)));
});
/** The logo's bytes, as every file of Work: never something the window would draw by itself. */
router.get('/letterhead/logo', async (req, res) => {
  const logo = await getLogo(who(req));
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.attachment('logo');
  res.type('application/octet-stream');
  res.send(logo);
});
router.put('/letterhead/logo', beforeLogo, async (req, res) => {
  res.json(await putLogo(who(req), logoQuerySchema.parse(req.query).version, req.file?.buffer));
});
router.delete('/letterhead/logo', async (req, res) => {
  res.json(await removeLogo(who(req), logoQuerySchema.parse(req.query).version));
});

// --- The firm: organisation, members, groups (spec 2026-12-03 §3, §6) --------------------------------------------

router.get('/org', async (req, res) => {
  res.json(await getOrganisation(who(req)));
});
router.patch('/org', async (req, res) => {
  res.json(await updateOrganisation(who(req), updateOrganisationSchema.parse(req.body)));
});
router.get('/members', async (req, res) => {
  res.json({ members: await listMembers(who(req), memberQuerySchema.parse(req.query)) });
});
router.post('/members', async (req, res) => {
  created(res, await createMember(who(req), createMemberSchema.parse(req.body)));
});
router.patch('/members/:memberId', async (req, res) => {
  res.json(await updateMember(who(req), req.params.memberId, updateMemberSchema.parse(req.body)));
});
router.delete('/members/:memberId', async (req, res) => {
  res.json(await trashMember(who(req), req.params.memberId, versionOf(req)));
});
router.post('/members/:memberId/claim', async (req, res) => {
  res.json(await claimMember(who(req), req.params.memberId, claimSchema.parse(req.body)));
});
router.get('/groups', async (req, res) => {
  res.json({ groups: await listGroups(who(req)) });
});
router.put('/groups', async (req, res) => {
  res.json({ groups: await putGroups(who(req), putGroupsSchema.parse(req.body)) });
});

// --- Holidays, lists, diary ------------------------------------------------------------------------------------

router.get('/holidays', async (req, res) => {
  res.json({ holidays: await listHolidays(who(req)) });
});
router.put('/holidays', async (req, res) => {
  res.json({ holidays: await putHolidays(who(req), putHolidaysSchema.parse(req.body)) });
});
// The «persons» list is gone: the members are the list (spec 2026-12-03 §1). Its name names nothing now.
router.param('list', (_req, _res, next, value: string) => next(value === 'persons' ? new AppError(404, 'Non trovato.') : undefined));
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

// --- Excel (spec §5.8, §5.10) -------------------------------------------------------------------------------------

// What the page may ask of the workbook: whether it is linked, and an export. The file is chosen by the shell's own dialog
// (`excel/pick.ts`), never named by the page: a body with any key but `includeLog`, a query string, a path, is a 400.
router.get('/excel', (req, res) => {
  noQuerySchema.parse(req.query);
  res.json({ linked: false, export: true, import: true });
});
router.post('/excel/export', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await exportWorkbook(who(req), exportSchema.parse(req.body ?? {})));
});
// The export into the firm's own template (spec 2026-12-17-work-firm-workbook-format-design §6): the template and the file to save are
// chosen with the shell's dialog, the body holds no path (`changeTemplate` asks for another template) and the answer is the report.
router.post('/excel/firm/export', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await exportFirmWorkbook(who(req), firmExportSchema.parse(req.body ?? {})));
});

// The import (spec §5.10): the preview asks the shell for the file and holds a plan; the apply runs it in one transaction.
router.post('/excel/import/preview', async (req, res) => {
  noQuerySchema.parse(req.query);
  previewBodySchema.parse(req.body ?? {});
  res.json(await previewImport(who(req)));
});
router.post('/excel/import/:previewId/apply', async (req, res) => {
  noQuerySchema.parse(req.query);
  const body = applyBodySchema.parse(req.body ?? {});
  if (!/^[0-9a-f-]{36}$/.test(req.params.previewId)) throw new AppError(404, 'Anteprima non trovata o scaduta: rifarla.');
  res.json(await applyImport(who(req), req.params.previewId, body));
});

// --- «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md) ------------------------------------------------

// A phrase to propose and the rules a password must meet; the check of a password typed (it is never stored, never logged);
// the export, which asks the shell for the place and answers what it wrote. The body never holds a path.
router.get('/archive', (req, res) => {
  noQuerySchema.parse(req.query);
  res.set('Cache-Control', 'no-store');
  res.json({ phrase: proposePhrase(), minCharacters: MIN_CHARACTERS, minWords: MIN_WORDS });
});
router.post('/archive/password', (req, res) => {
  noQuerySchema.parse(req.query);
  const problem = passwordProblem(checkPasswordSchema.parse(req.body ?? {}).password);
  res.json({ ok: problem === null, problem });
});
router.post('/archive/export', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await exportArchive(who(req), exportArchiveSchema.parse(req.body ?? {})));
});
// «Importa tutto»: the preview asks the shell for the archive and the password opens it; the apply writes it, only into
// an empty Work (`archive/import.ts`).
router.post('/archive/import/preview', async (req, res) => {
  noQuerySchema.parse(req.query);
  res.json(await previewArchiveImport(who(req), previewArchiveSchema.parse(req.body ?? {})));
});
router.post('/archive/import/:previewId/apply', async (req, res) => {
  noQuerySchema.parse(req.query);
  applyArchiveSchema.parse(req.body ?? {});
  if (!/^[0-9a-f-]{36}$/.test(req.params.previewId)) throw new AppError(404, 'Anteprima non trovata o scaduta: rifarla.');
  res.json(await applyArchiveImport(who(req), req.params.previewId));
});

// A dossier with a live practice is not deleted from under it (src/trash/dossierGuard.ts).
setDossierDeleteGuard((tx, userId, dossierId) => guardDossierDelete(tx as never, userId, dossierId));

// A task generated by an event is due on the event's date: the task routes refuse a change of it (src/tasks/linkedTaskGuard.ts).
setLinkedTaskGuard(async (tx, userId, taskId, change) => {
  const task = await (tx as unknown as WorkTx).task.findFirst({ where: { id: taskId, userId }, select: { isEventTask: true, workEvent: { select: { code: true } } } });
  if (!task?.workEvent) return;
  if (change.state !== undefined) {
    // The task that IS the event follows it (`linkedTasks.ts`): what is the event's is changed through the event, never by itself.
    if (!task.isEventTask) return;
    if (change.state === 'edit') throw new AppError(409, `Questo compito è l'evento ${task.workEvent.code}: titolo, date e pratica si cambiano dall'evento.`);
    if (change.state === 'parent') throw new AppError(409, `Questo compito è l'evento ${task.workEvent.code}: non ha sottocompiti. I compiti dell'evento si generano dall'evento.`);
    throw new AppError(409, `Questo compito è l'evento ${task.workEvent.code}: si chiude, si riapre e si elimina dall'evento.`);
  }
  if (change.dueDate !== undefined) throw new AppError(409, `La scadenza segue l'evento ${task.workEvent.code}.`);
  throw new AppError(409, `Un compito generato dall'evento ${task.workEvent.code} non si ripete: la scadenza segue l'evento.`);
});

export { router as workRouter };
