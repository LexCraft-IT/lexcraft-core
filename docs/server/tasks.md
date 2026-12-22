# The planner's tasks

## The model

**The planner's tasks** (Opus, wave 1; the task model answered in the owners' notes, answers
1–4, 7, 11, 13): `Task` (`tasks`, migration `20261025100001_planner_tasks`: a new table and two
enums, nothing else; CHECKs for priority 1–4, a time only with its date, a positive duration, no
self-parent). The owner's alone (`userId`); `assigneeId` stays null until sharing (wave 4) and no
route writes it, nor `durationMinutes`. `dossierId` null = the inbox; a subtask always sits in its
parent's dossier, and a task moved to another dossier takes its subtasks and loses their entries.
`dossierItemId` is an entry of the same dossier: `SET NULL` when the entry goes (trash included,
not restored with it) and cleared by `moveDossierItem`. Planned date and deadline are two
Europe/Rome civil days (`DATE`, through `dayToDate`/`dateToDay`) with an optional `TIME`
('HH:MM'); «today» is `romeDay`. The deadline is what the user wrote: nothing computes one (wave
2), and no wording may suggest it.

## Repetition

Repetition (`tasks/recurrence.ts`): a closed RRULE subset —
daily, working days (`FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR`, read as Monday–Friday minus the national
holidays of `tasks/italianHolidays.ts`: fixed dates, Easter Monday, 4 October from 2026), weekly,
monthly, yearly; it needs a planned date and refuses a deadline. Monthly and yearly keep their day
(`recurrenceDay`, the planned date's day when the user sets the rule, its origin or a new day; a
write leaving the rule and its origin unchanged, with a date where the kept day lands in its month —
the day, or the month's last when shorter: `landsOnDay`; for a yearly one, in the same month —, keeps
it, so the web's «Annulla», which puts a tick's `previousPlannedDate` back with a `PUT`, never turns a
31st into the 28th. The server cannot tell that from a user moving a 31st to 30 April meaning «the
30th from now on»: it keeps the 31st, and the 30th of a month of 31 days sets the 30th): a month without it takes its last day for that
occurrence only (31 January → 28 February → 31 March), and a yearly 29 February is the 28th in
common years and the 29th in leap years. Ticking a repeating task moves its planned date to the first occurrence after today
(`pianificata`) or one step from today (`completamento`) and leaves it open; `{ plannedDate }` in
the tick's body is the occurrence seen, required for a repeating task (400 without), a stale one
409, so a double tick never moves it twice. Any other tick closes the task and its open
subtasks at one instant, and reopening reopens what closed at that instant. `{ forever: true }`
(«Completa per sempre») closes a repeating task that way too, with its rule cleared and no next
occurrence; its origin and kept day stay stored, so `reopen { recurrence }` puts the rule back in
the same transaction and the series resumes from its kept day.

## Routes, trash, locks

Routes
(`routes/tasks.ts`, `/api/tasks`, session only — not in the delegated table): `GET
?view=today|upcoming|inbox|dossier|trash[&dossierId]` (`today`: planned or due today or before;
`upcoming`: planned or due today to +6; open tasks only; at most 1000, `truncated`), `GET`/`PUT
/:id`, `POST /`, `POST /:id/complete`, `/:id/reopen`, `POST /reorder { taskIds }` (one list at a
time — same dossier, same parent — else 400; one `UPDATE` with a `CASE`, which SQLite takes too, never a loop of updates inside the interactive transaction's 5 s), `DELETE /:id`
(to the trash: `deletedAt` on the task and its subtasks, swept after 30 days; a live subtask of a
swept parent stays, detached) and `POST
/:id/restore` (what went at that instant; a subtask whose parent is still there comes back on
its own). A task that changes list (dossier or parent) or comes back from the trash goes after the
last one of its list. A named parent is locked before it is read as live; a re-parenting takes a
per-user advisory lock first, so two at once cannot close a loop; a move between dossiers locks
both dossier rows before the task. `trashDossier` locks the dossier, then its tasks, before reading
the payload, so a write in flight lands in it and one that comes after finds no task; a dossier's
restore leaves alone a task of its payload that is live again elsewhere. A database error in the
dossier trash or a restore is logged by kind and code only (`quietly`): those queries carry names
and titles. Everything is scoped by `userId` in `tasks/tasks.ts`: another user's task, dossier,
entry or parent is a 404 (`tests/tasks.idor.test.ts`).

## A title may name a client; the export

**A title may name a client**: no message
repeats one, closed values answer without echoing, and the router's own error handler logs a
database error by kind and code only, never Prisma's message. `serializeTask` is the one answer
shape. The account export carries them as `data.tasks`: the user's own, the trashed ones too
(days 'YYYY-MM-DD', times 'HH:MM'), never `assigneeId` (another person's id from wave 4) — the
export's rule, no other person's id, name or text. They cascade with the account, and a task
assigned to a deleted account loses its assignee.
