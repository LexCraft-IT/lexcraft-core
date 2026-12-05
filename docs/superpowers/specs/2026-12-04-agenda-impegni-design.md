# The unified Agenda: one «impegno» (proposal, draft)

Status: **proposal for Alfred and Guglielmo, not merged.** Everything here is a draft they decide on; the
two draft pull requests (core, web) only make it concrete enough to try on the local bench.

Luca's brief: Todoist's primitives, with what legal work needs; «one criterion for entering commitments,
whether tasks, hearings or terms»; an agenda «as smart as possible».

## 1. What exists today (read from the code, 4 Dec 2026)

- A **task** (`Task`, `tasks/tasks.ts`): priority 1–4, labels, planned and due date, recurrence, dossier,
  assignee. Edited through `/api/tasks`.
- An **event** (`WorkEvent`, `work/service/events.ts`): hearing, term or check of a proceeding, with the rule
  engine (`work/terms/`), the date computed from an origin event, the preview (`GET /work/rules/:code/preview`),
  the states, the register's log. Edited through `/api/work/events`.
- They already meet in `Task.workEventId` (local schema only): tasks **generated** by an event from the firm's
  templates (G-643). Their due date is the event's effective date, kept by `service/linkedTasks.ts`; the task
  routes refuse to change it (`tasks/linkedTaskGuard.ts`).
- `/api/tasks` does not expose `workEventId`, so the web cannot tell a task from an event's task; it shows
  tasks and events as two kinds of row, created in two forms (the web merged them into one window on 4 Dec,
  `TaskDialog`, but still saves through two services).

## 2. Model: the impegno is the `Task`

One user-facing type, **impegno**; no new table.

| | task | hearing | deadline (term) | check |
|---|---|---|---|---|
| row | `Task` | `Task` + `WorkEvent` | `Task` + `WorkEvent` | `Task` + `WorkEvent` |
| kind | no event | `event.type = hearing` | `deadline` | `check` |

- Kind is **derived** from the linked event, never stored twice.
- Same attributes for all: title, description, **priority**, **labels**, date, **recurrence**, practice
  (`dossierId`), **assignee** (`Task.assigneeId`). A hearing is born at **P1**; priority stays editable on the
  task row, so it is never an event field.
- The event keeps what is legal: type, proceeding, rule, origin, computed date, override, peremptory, states,
  notice days, receipts. None of it is copied into the task.
- **New local column `Task.isEventTask`** (boolean, default false; work fragment, `class: non-personal;
  mirror: yes`): the one task that *is* the event, as against the tasks the event *generated*. Both link by
  `workEventId`; without a flag they cannot be told apart. Exactly one event task per event.
- The event task's `plannedDate` and `dueDate` are the event's effective date and stay so through the existing
  `syncLinkedDueDates`; the guard keeps refusing a due date change from the task side. A hearing or term does
  not repeat (as today: a due date never repeats); recurrence is for plain tasks.
- **Responsible** (round 3, decided with Luca): a name of the firm's list `persons`, the one the Registro and the Agenda
  filter by. `WorkEvent.responsible` was already that (free text, `mirror: never`); the task gets the same, a new local
  column `Task.responsible` (`class: personal; mirror: never`, one migration, `ALTER TABLE … ADD COLUMN`). For a hearing,
  a term or a check the responsible is the **event's** (one place, the register reads it); for a plain task it is the
  task's. `Task.assigneeId` (an account) is untouched: the desktop app has one account, the firm's people are names.
- **Repetition**: only a **check** repeats. A hearing is fixed by the court; a term is computed once from the act that
  starts it (a rule over an origin event), repeating it has no legal meaning. The core refuses a rule for a hearing or a
  term **with the reason** (400), and the interface does not offer it for them (a line read as «ogni settimana» on a
  hearing says why it is not applied). A repeating check keeps its rule on its own task (`Task.recurrence`, as a plain
  task); marking it done creates the next check on the date the planner's own rule gives (`nextOccurrence`), with the same
  title, responsible, priority and labels, in the same transaction, and the rule moves to the new check's task (the closed
  one stops repeating, or reopening it would double the series). The event keeps its own «Verifica» states; `recheckEvent`
  (the check's «new date» or «close») is untouched.

## 3. Migration

- One local migration: `ALTER TABLE task ADD COLUMN is_event_task` (SQLite, default 0). Nothing to rewrite.
- **Backfill** (round 3): at every start of the local mode (`local/main.ts`, before the server answers) every event
  that has no event task gets one (`work/service/backfill.ts`), in one transaction: the practice's dossier, the event's
  effective date, P1 for a hearing or a peremptory term and P4 otherwise, closed with its event (on its done date, else
  when it was last written), in the trash with it. It writes nothing when every event has its task, so the second start
  writes nothing. And an event made after, through any door (`POST /work/events` included, not only the impegno's), gets
  its task in the same transaction: events made before and after behave alike. The reading side no longer needs to merge.

## 4. API (core, local mode only)

- **`/api/tasks` and the task in every answer** carry `work_event_id` and `is_event_task` (core `serializeTask`;
  online `Task` has no such column, so the fields are absent there). The event itself is read where it is read
  today (`/api/work/events`); the web matches them by `workEventId`.
- **`POST /api/work/impegni`** — one entry point. `{ kind: task | hearing | deadline | check, title, priority?, labels?,
  description?, practice?, proceeding?, date? | { origin, rule }, time?, plannedDate?, recurrence?, assigneeId? }`.
  A `task` is `createTask`. The others need a proceeding (or a practice with one proceeding), create the event
  through `insertEvent` (hand date or computed by a rule, exactly as `POST /work/events`) and the event task in
  the **same transaction**, priority 1 for a hearing. The date preview is the existing `rules/:code/preview`.
- **`PATCH /api/work/impegni/:id`** — one edit. Task fields go to `updateTask`; event fields (`title`, `date`,
  `rule`, `origin`, `manualOverride`, `time`, `peremptory`) to `updateEvent`; both with their version, the answer is
  the impegno. The date comes only from the event side, as today.
- **`POST /api/work/impegni/:id/complete`**: a plain task completes as today; a term or check is marked done
  (`markDone`); a hearing is marked held (`markHeld`), asking the outcome the event already asks for.
- **`DELETE /api/work/impegni/:id`**: trash the task and its event together; restore likewise (the existing
  trash rules of events and tasks, in one transaction).
- Reads stay on `/api/tasks` (Oggi, Settimana, Mese are views over tasks and the events without an event task).

**In the draft pull requests** (round 2, 4 Dec evening): `POST`, `GET`, `PATCH`, `complete` and `DELETE /api/work/impegni`
exist in the core with tests (`tests/work/impegni.test.ts`).

- **One door for the plain task too**: `kind: 'task'` is validated by the very fields `POST /api/tasks` uses
  (`tasks/fields.ts`, shared), so deadline, repetition and origin go through; the MCP will have one model.
- **The event task follows its event, in the event's transaction** (`syncEventTask`): closed and reopened with it, in the
  trash and out of it with it; a postponed hearing hands the task to the new one, a held one with a next hearing gives
  that one its own. So complete and trash of an impegno are the event's own transactional services: the earlier
  «one write after the other» limit is gone for those two. Edit is still two writes (event, then task), event first.
- **Round 3** (4 Dec, night): **`PATCH /work/impegni/:id` is one transaction** (`updateEventIn` + the task's own
  fields in the same `inWork`; a stale event version leaves the task as it was), **`GET /work/impegni?from&to`** and the
  month view carry the open tasks of the interval (planned, else due, date; never an event's own task), **`?undated=true`**
  lists the open top-level tasks with no date at all (Oggi's «Senza data»: a task entered with no date stays so), the
  **responsible**, the **repeating check** and the **backfill** above. The plain task's edit accepts every field
  `PUT /api/tasks` does plus `responsible`, so the web's sheet saves through the impegno where Work is.
- **The event answers `impegno`** `{ id, priority, labels, recurrence, recurrenceFrom }`, and `openTasks` no longer counts its own task among the
  tasks it generated («1 compito collegato» was the doubling). The web hides the task that IS an event from the lists.

## 5. MCP (a third, separate pull request, in lexcraft-mcp)

A third draft, `LexCraft-IT/lexcraft-mcp` (see its own note, `docs/superpowers/specs/2026-12-04-mcp-impegni-design.md`).
Two facts to decide first, said plainly: **`/api/work` exists only in the desktop app's local mode** (404 online), so the
hosted MCP server cannot reach it unless the MCP runs against a local core; and the delegated-route allowlist
(`oauth/delegatedRoutes.ts`) knows only GET and POST and states that «nothing here updates or moves»: `modifica` is the
first update and needs PATCH there (a security decision). Originally: today there are **no task tools** («wave 2», `routes/tasks.ts`). Proposed: the delegated routes of core add the
four calls above; the MCP server exposes `crea_impegno`, `modifica_impegno`, `completa_impegno`,
`elimina_impegno`, `elenca_impegni`, with the same field names as the interface, so the connected AI creates
and reorganises tasks, hearings and terms with the model the app uses. LexCraft is the bin: deletion is the
trash, restorable for 30 days. A client's name may be in a title: no message repeats one. Not in this draft.

## 6. Interface (web)

- One entry point («Aggiungi»): a plain task, or hearing / term / check; the practice, the proceeding and the
  rule date preview come from the same window as today's `AgendaEventPane`, now saving through
  `/api/work/impegni`. One edit window for all.
- Views: **Oggi, Settimana, Mese**. The **Lista d'ingresso** is removed from the tabs («una duplicazione che non
  serve»): a task without a date is a task of Oggi's «Senza data» group.
- A row shows kind (a small word for hearing / term), priority, labels, practice, responsible, date.
- **In the draft** (round 2, after Luca tried the bench: «ancora vedo aggiungi un compito»): the old entries are gone. One
  entry, «Nuovo impegno», at the top of Oggi, Settimana and Mese, and at the top of the Quadro of a practice (the key «c»
  opens the same one in a window). The kind is a row of segments (Compito · Udienza · Termine · Verifica) over the title;
  the fields of the kind appear under it, in the same box: practice, proceeding, the date by hand or by a rule with its
  preview, priority, labels (and, for a task, its dates, deadline, practice, repetition). Enter saves; a plain task is title
  and Enter. The line is read as an aid: a first word «udienza», «termine» / «scadenza», «verifica» / «controllo» picks the
  kind, a date and `p1`–`p4` fill the day and the priority, `#pratica` names the practice; a segment chosen by hand wins.
  Enter with a field missing says which and puts the focus there. One window for an impegno: a row or a tick on the task
  of a hearing, term or check opens the event's sheet, which now edits the priority and labels too. Online, Learn and the
  Forum keep the planner's field as it was (`/api/work` does not exist there).
- **Round 3**: the responsible is a field of every kind (a list of the firm's people); a check offers «Si ripete» (a
  hearing and a term do not: a line read as «ogni settimana» on them is not applied, and says why); the month lists the
  open tasks of each day with the events (a day chosen shows both, the tasks with tick and sheet); Oggi lists the tasks
  with no date under «Senza data»; the sheet of a task saves through `PATCH /work/impegni/:id`.
- **Not yet done**: the edit of the event's own title in the Registro does not follow into its task's title (the impegno's
  edit writes both); the month shows open tasks only, not the closed ones; no recurrence on the month's tasks beyond the
  planner's own.

## 7. Open questions for Alfred and Guglielmo

1. **The flag**: is `Task.isEventTask` acceptable as a local column, or should the link carry a role?
2. **Backfill** of existing events into event tasks: now, later, or never (the reading side merges)?
3. **Responsible**: the task's assignee, the event's text, or both kept in step?
4. **Default priority** of terms (P1 only for peremptory?) and of checks.
5. **Inbox**: where do tasks with no date and no practice live once the Lista d'ingresso is gone?
6. **Online**: this is local mode only; the online planner keeps its tasks as they are.

## 8. Risks

- The one transaction crosses the task and the work client; both are the same database in local mode
  (`work/db.ts`), as `createEventTasks` already does.
- A privacy line: titles and descriptions may name a client; no error or log repeats them (as in the task
  routes). Nothing here goes into an export.
- Rule 23 is untouched: nothing here changes how highlights are anchored.
