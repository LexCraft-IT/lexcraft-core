# Work (desktop app): the API, events, alerts, impegni, typed events, one-time steps

## The API: `/api/work`

The API of Work in three levels (spec §2, §7; `src/work/router.ts`, `/api/work`) is
mounted by `app.ts` only when `LEXCRAFT_MODE=local`, through `src/local/work.ts`, which
reaches the router with a loosely typed `require` (never an import: the online build
needs neither `src/work/` nor the local client; online the path answers 404,
`tests/work/online.test.ts`). Under `src/work/`: `codes.ts` (P-001, P-001-A, E-0001:
the highest ever given plus one, over live rows, trashed rows and the change log, so
a code is never reused), `registers.ts` (the main register, one per profile, made at
first use), `catalogueSeed.ts` (the catalogue's rules inserted if missing, never
overwritten), `service/` (one transaction per request: the row with `version` + 1, a
`WorkChange` row per field, the dates of dependent events recomputed; a write names
the `version` it read, another is a 409), `alarms.ts` (the legal alarms, a pure
function `alerts.ts` builds on), `views.ts`, `classes.ts` (`GET /classes`, read from the
fragment's class comments; the bundle carries that file as text). Rows go to the
trash with `deletedAt`, a practice with its proceedings, events and diary. A dossier
that has a practice, live or in the Work trash, is not deleted (409:
`src/trash/dossierGuard.ts` is the seam the local mode fills; nothing purges Work rows
yet).

### Events: dates, undated events

A computed event never loses its date: an operation that would leave one without
its origin, rule or proceeding (a restore out of order, a rule in the trash) is refused
with 409, and `recomputeEvents` throws instead of writing a null. An event may also have no date at all (T199, the firm's register has them): neither a hand
date nor a computation, `work_events_date_origin_check` forbids only both. It is open, raises the `no_date` alert («Senza data»,
named `E-0001.none.to_do.no_date`) and is in the week and the alarms views, after the dated ones, but in no day of the month
and in no interval of impegni; it has no time of day, no override, and no event is computed from it (nor may its date be
taken away while another is). Messages are fixed Italian text, never an echo of what was sent: a title or
a name may be a client's. A Work route test that needs the database is
`describe.skipIf(!onLocalFile)` (`tests/work/support.ts`); `npm run test:local` runs
`tests/work/` after `tests/local/`, and the server job runs its pure tests.

## Alerts and tasks of events

Alerts and tasks of events (spec §6, §2.8; `/alerts`, `/task-templates`, an event's
`task-proposals` and `tasks`). `work/alerts.ts` is the pure engine (the conditions, an
alert's name `E-0001.2027-03-10.to_do.due` = its `alertKey`, the merge across active
registers, the snooze limits); `service/alerts.ts` reads the rows and keeps the snoozes
and «shown» marks in `WorkAlertState`; the missed alerts are the raised ones never shown.
The receipt alerts apply to a telematic filing in its closing states on purpose. No
request names `now` (a client's clock would walk round the snooze limits): the server's
clock is `work/clock.ts`'s `workNow`, which only a test replaces. The sidecar's notice: `noticeJob.ts`
(started by `local/main.ts`, every 60 s and after each successful write the router
announces through `notifier.ts`) writes `LEXCRAFT_NOTIFY count=<n> text=<base64>` on
stdout, counts by kind from `notice.ts`, never a name, and nothing between 00:00 and
07:00 in Rome (the first notices of a day wait for the morning); tests inject the writer. A
task made from an event carries `Task.workEventId`; its `dueDate` is the event's
effective date, kept by `service/linkedTasks.ts` in the transaction of every write that
moves it, and `tasks/linkedTaskGuard.ts` is the seam through which, in local mode only,
the task routes refuse to change it, and refuse a recurrence on a linked task (409). The event's answers carry `openTasks` and
`taskWarnings`.

## The one-time steps (`src/work/upgrade/`)

`src/work/upgrade/`: `runUpgrades(tx,
{ userId, registerId }, enabled)` runs the enabled steps that `work_upgrades` does not record, in the caller's
transaction (whole or not at all), and answers each with its counts, never a name; the caller reports them
(`reportUpgrades`) once its transaction has committed. `members_from_names` makes the organisation and the members
and writes their ids, `subjects_from_names` makes the subjects and the parties (names equal ignoring case are one
subject; a lawyer of the same name with another PEC is another, since two can be merged and one cannot be split, and
a PEC is in the pseudonymiser's list only as a subject's `pec`). The local profile's username is a
constant that names nobody (`LOCAL_ACCOUNT_NAME`, held equal to `LOCAL_PROFILE.username`): it is never given as a
name, and an organisation or a self member made without a name to go by is «Studio» and «Titolare». A step never
throws on what a row holds, since its failure would fail every Work route, and never selects through a relation:
Prisma gives SQLite 999 bound values a statement and does not split the list of a relation's nested rows, which
failed at a thousand practices (P2029), nor an ordered or limited `findMany`, a `count` or a `notIn` with a long
`in`: those go through `chunks` of `src/work/chunks.ts`. It does split a plain `findMany` and the load of a to-one
`include` (`tests/work/views.test.ts` holds it at 1,100 proceedings).

### Which steps run

**Which steps run** is `ENABLED_UPGRADES` of
`upgrade/index.ts` (`tests/work/upgrades.test.ts`): all four, `members_from_names` (G-680, G-681),
`subjects_from_names`, `event_tasks_from_events` (below, the impegno) and `draft_fees_without_expenses` (K6: a
draft whose amount was written before the document's lines held the expenses too; it becomes the fee, a reduction
kept, only for drafts whose `updated_at` precedes the time `_lexcraft_migrations` records for the lines' migration,
so it never touches a draft written since, nor one it already set). A step goes in the list only in the pull request that stops the routes from writing the text
it reads, or what is written after it runs is never migrated. `upgrade/index.ts` and the steps open
no database of their own, so a test of the server job may load them; `upgrade/startup.ts` does, and a test loads it
only on the local file.

### When they run: the gate

The steps run once per launch behind a gate (`upgradeGate` of `startup.ts`): the answer to
the shell's session exchange starts them (`src/local/server.ts`), in a transaction of their own with half an hour
(`upgradeWork`; a request's has 30 s, and the file has one connection behind one lock), and every request that
reaches the app waits in `src/local/guards.ts`'s `whenReady`, while the page's files, the online status and the
sources' routes do not. A request waits 20 s at most, then gets 503 `work_upgrading` with `Retry-After` and is never
run afterwards (the web gives up at 30 s of its own); one whose client went away while it waited is not run either
(a write the lawyer saw fail must not happen later). The alert job and the practice folder start after the gate. Never before READY, which
the app's shell waits 30 s for before it kills the process, nor before the exchange, which it gives 10 s and which
uses the database; and not left to the page's first request, since a window started at login is hidden and the
alerts would wait on it. A step that fails leaves the file as it was and the gate open: every Work route answers 503
`work_upgrade_failed` until the next launch, the alert job does not start, the rest of the app works, and stderr gets
the kind of the error (`describeUnexpectedError`), never its message. Any change there runs
`tests/local/guards.test.ts`, `tests/local/serverGate.test.ts` (the real `buildLocalServer` with the gate held) and
`tests/work/upgradeStartup.test.ts`.

## The impegno: `/impegni`

The impegno (`docs/superpowers/specs/2026-12-04-agenda-impegni-design.md`, G-686; `service/impegni.ts`,
`/impegni`): one way in for a task, a hearing, a term or a check. It is the `Task` row; a hearing, a term or a check
is the task that IS the event (`Task.isEventTask`, local only, beside `workEventId`), as against the tasks an event
generated from the firm's templates. Every event has its own task, made in the transaction that makes the event
whichever door it comes through (`POST /events` too), and for the events made before by the one-time step
`event_tasks_from_events` (`upgrade/eventTasksFromEvents.ts`: read plainly, each task for the account whose register
holds the event). The task follows its event in the event's transaction (`linkedTasks.ts`: `syncLinkedDueDates`,
`syncEventTask`, `syncEventTasksOf`): its due and planned day and the day its repetition keeps, its title, closed
and reopened with it, in the trash and back with it, with its practice and its proceeding too. An event that comes
back without its task gets one again (`src/work/ownTasks.ts`, `ensureOwnTasks`: the planner empties its trash after
thirty days, an event stays restorable; a postponed hearing hands its task on and has none). The planner's own
routes leave to the event what is the event's (409, through `tasks/linkedTaskGuard.ts`'s `state`): no close, reopen,
trash or restore, no move, rename or new planned day, and it is nobody's parent; `POST /tasks/:taskId/assignee`
refuses it too.

### Who answers; repetition

**Who answers** is a member: a write takes
`responsibleMemberId`, an answer carries `responsible` as a `MemberRef`; for an event impegno it is the event's own
responsible, for a plain task `Task.workAssigneeMemberId` (with `assigneeId` when the member has an account). No
name is text. **Each write is one `inWork`** for a hearing, a term or a check (`updateEventIn`, `markDoneIn`,
`markHeldIn`, `trashEventIn`); a plain task's completion and trash are the planner's own transaction. The starting
priorities are one table (`src/work/priorities.ts`). Only a check repeats, and it goes on however it is closed
(`repeatCheck`, called by `writeEvent`). An event's answer carries
`impegno` (its own task's id, priority, labels, repetition), and `openTasks` lists only what it generated.

## Typed events (`WorkActivity`)

Typed events (`src/work/activity.ts`, `WorkActivity`, local only): the granularity rule of 7 December 2026. What the
app does on its own with the firm's data (the folder, the workbook) is recorded as a `type`, a `schemaVersion` and
`data` validated by a strict zod schema of counts, error codes and closed values, so a name, a path or a client's
text is refused rather than stored; `data` and `at` are `personal; confirm`. Recording never throws and never fails
the work it describes. A new type is a new entry of `ACTIVITY`; a change of its fields bumps its version.
The workbook's are `excel_exported`, `excel_import_previewed` and `excel_imported` (`excel/record.ts`): one for each
operation however it ends, `result` being `done`, `failed` or a name of the closed list `EXCEL_REFUSALS`
(`excel/refusals.ts`), which the page is answered too, as `error`. A new refusal of the workbook takes its name there.
The documents' are `document_imported`, `document_version_added`, `document_updated`, `document_trashed`,
`document_restored`, `document_deleted`, `document_opened`, `document_previewed` and `document_text_read`: an action of
`service/documents.ts` runs inside `recorded` (`documents/record.ts`), which records it after its transaction, however
it ends. `result` is `done`, `failed` or a name of `DOCUMENT_REFUSALS` (`documents/refusals.ts`); no document's id is in
one, since a document deleted for good leaves nothing to follow it by. A request whose fields are not valid never
reaches the service and is not recorded; nor are the lists.
`tests/work/activity.test.ts`, `tests/work/excelActivity.test.ts`, `tests/work/documentActivity.test.ts`.
