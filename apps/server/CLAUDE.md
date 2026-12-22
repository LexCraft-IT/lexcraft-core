# Server — apps/server

Loaded when Claude works in this folder; the root `CLAUDE.md` holds the repository-wide rules.

MERL-T integration across server and web (routes, gates, guards, surfaces, slice history): `docs/merlt/claude-notes.md`.

### Node backend (`apps/server`)

Express + Prisma. Auth, and the persistence for every user-owned slice.

- `src/forum/passageCheck.ts` — a decision's passage shared in the Forum, checked against the decision's current
  text (spec `docs/superpowers/specs/2026-12-21-decision-passages-design.md` §3.3, D7): `checkThreadPassage(id)` reads
  the decision through the Python API (`fetchDecision` in `assistant/entryText.ts`), looks for the quotation by the
  web panel's rule (`passageLands`, the twin of the web's `locatePassage`: keep them in step) and stores `present`,
  `gone` or `unread` with its time. Run after the commit of a passage glossa, never failing the write.
  `forum/views.ts` `isPassageWithheld` shows a decision's quotation away from the text only while the last check is
  `present` and at most seven days old (or an admin released it). Never throws, logs the outcome's kind only;
  `PASSAGE_CHECKS=off` makes it a no-op (the suite's `tests/setup.ts` sets it; `tests/forumDecisionPassages.test.ts`
  turns it on with nock), and so does the desktop app.
  `forum/passageSweep.ts` checks them again once a night (05:00-05:59 Rome time, a tick every twenty minutes,
  started by `index.ts`): the public passages never checked or checked longest ago first, one at a time, at most
  `PASSAGE_CHECKS_PER_NIGHT` (default 500), not those an admin released; counts only in the log, with how many are
  «behind» (checked more than six days ago, or never). With a budget B, past about 6×B public passages some go past
  the seven days before their turn and read «in verifica» (fail closed): raise the budget when «behind» grows. Five
  reads in a row without an answer stop the night, so a source that is down does not withhold the rest.
- `src/citex/` — the glosse and replies handed to citex (spec `docs/superpowers/specs/2026-12-17-citex-everywhere-design.md`
  §5; the Python API's `POST /citations_register` and `/citations_forget`, internal, never routed by the ingress).
  `community.ts`: `registerCitations(text)`, `forgetCitations(text)` (SHA-256 of the UTF-8 bytes in Node), 3 s each,
  never throwing, logging the outcome and never a text; `CITEX_COMMUNITY_CALLS=off` makes them no-ops (the suite's
  `tests/setup.ts` sets it, so no test reaches a real Python API; the two citex test files turn it on with a recorder); `CitationEffects` collects what a write wants and `flush()`
  asks **after the commit** (forgets first), never inside a transaction. Every path that writes or removes the body of
  a glossa or a reply goes through it: create (`articleDiscussionController`), edit and the author's deletion
  (`communityController`, `deleteOwnThreadIn`/`deleteOwnCommentIn` take the collector, so «remove my contributions»
  passes its own), moderation (`forumModerationController`: hide, show, a report's «hide», an administrator's empty),
  an appeal upheld (`forumCommunitiesController`). A glossa hidden takes its replies out of sight: all its texts are
  forgotten, and shown again the visible ones are registered (`communityTexts.ts`). The cache keeps an entry a year
  (the `citex` namespace's TTL). A forget that fails is retried in this process, after 1 s, 5 s and 30 s, then given up
  (`FORGET_BACKOFF`); one lost to a restart or to a Python API that stays down is made up
  the same night: `communitySweep.ts` sends, once a night (03:00-04:59 Rome time, a check every twenty minutes, started
  by `index.ts`), the SHA-256 of every public glossa body and reply (`PUBLIC_THREAD` and `PUBLIC_REPLY` in
  `communityTexts.ts`, the rule of the per-item functions as a filter) in one call, `complete: true`, to the Python
  API's `/citations_community_keep`, which deletes the entries of every other text: a lost forget lasts a day at most.
  The list is sent only whole (a database error midway sends nothing), is skipped with `CITEX_COMMUNITY_CALLS=off` and in
  the desktop app, and logs counts only. Two glosse with the same words share one entry: forgetting one
  forgets it for both until the other is edited or the one-off command is run again. A new write path on
  `article_threads` or `article_comments` must do the same (`tests/citexCommunity.test.ts`). `registerExisting.ts` is
  the one-off command for the texts written before: `node dist/citex/registerExisting.js`, one at a time, counts only.
- `src/lib/prisma.ts` — the one `PrismaClient`; every module under `src/`
  imports `prisma` from it. Each client owns a connection pool, and until
  September 2026 the server loaded eighteen, one per module — eighteen pools
  against Postgres' `max_connections`. `tests/prismaClient.test.ts` fails when
  a module under `src/` constructs another (the generated client in
  `src/generated/` is skipped); the test harness (`tests/setup.ts`,
  `tests/helpers.ts`, `tests/globalSetup.ts`) keeps its own clients on purpose.
- Prisma 7 (G-612). The client is generated by `npx prisma generate` into
  `src/generated/prisma` (not committed) and compiled with the rest of `src/`;
  every module imports `Prisma`, the enums and the model types from
  `src/lib/db.ts`, never from the generated folder. Postgres is reached through
  `@prisma/adapter-pg`: `src/lib/pgAdapter.ts` maps Prisma 5's URL parameters
  (`connection_limit`, `pool_timeout`, `schema`) onto node-postgres and keeps
  Prisma 5's pool size and timeouts, whose node-postgres defaults differ. The
  CLI reads the URL from `prisma.config.ts`, which loads `.env` itself (Prisma 7
  no longer does).
- The desktop app's local schema (G-612,
  `docs/superpowers/specs/2026-11-26-desktop-local-mode-design.md` §2):
  `prisma/local/schema.prisma` and `prisma/local/init.sql` are generated by
  `npm run local:schema` from `schema.prisma` and committed; never edit them by
  hand. `tests/local/schema.test.ts` fails when either is stale, so a change to
  `schema.prisma` runs `npm run local:schema` in the same pull request.
  `prisma/local/checks.sql` is hand-written: the SQLite twins of the CHECK
  constraints on the tables the local mode writes, which `tests/local/checks.test.ts`
  holds to the live Postgres ones (the `work_` tables of the fragment below have no
  Postgres twin: that test leaves them out, and holds each of their CHECKs to the
  local file). After a change to `schema.prisma`, `npm run
  local:schema` then `npm run local:migration -- <name>` writes
  `prisma/local/migrations/<timestamp>_<name>/migration.sql` (the diff from the
  last commit's local schema); the desktop app applies pending ones at start-up
  after an encrypted backup (`src/local/migrate.ts`), with foreign keys off around
  the transaction. The local client (`src/local/database.ts`) is built only in
  `LEXCRAFT_MODE=local`, by `src/lib/prisma.ts`, behind one lock on its single
  connection (spec §3). `npm test` generates the local client
  (`pretest`, into `src/generated/prisma-local`). `better-sqlite3` is
  `better-sqlite3-multiple-ciphers` (SQLite3MultipleCiphers) through
  `overrides`: a development dependency of the server, and the one the Prisma
  CLI's own `better-sqlite3` resolves to; the runtime image carries neither.
- The local-only tables of Work in three levels (G-630,
  `docs/superpowers/specs/2026-11-28-work-three-levels-design.md` §1-2, §11.1) are
  not in `schema.prisma`, which names no `Work*` model: they are the hand-written
  fragment `prisma/local/work.prisma`, in SQLite terms, which `scripts/local-schema.ts`
  appends to the schema it derives. Its header holds the directives that give server
  models what exists only locally, one per line before the first block:
  `/// back-relation <Model>.<field> <Type>` and `/// local-field <Model>.<field>
  <rest of the line>`; the derivation fails when the model is missing or already has
  the field, or when a `///` line of the header is not a directive
  (`tests/local/workFragment.test.ts`). `Task.workEventId` and its relation are such
  a local field: online `Task` has no such column. State lists are text with CHECKs
  in `checks.sql`, not Prisma enums; days are `YYYY-MM-DD`, times `HH:MM`, money
  integer cents. Every scalar field of the fragment, and of `Dossier`, `DossierItem`,
  `Task`, `Highlight` and `Annotation` in `schema.prisma`, carries a trailing doc
  comment `/// class: personal|pseudonymisable|non-personal; mirror:
  never|confirm|pseudonymise|yes` (spec §11.1: a personal field is `never` or
  `confirm`, free text is `pseudonymise`, the docket and decision numbers are
  `never`); `tests/local/workClasses.test.ts` fails on a field without one, so a new
  field of those models is classified in the same change. Code of this design lives
  under `src/work/`, reaches the database through `src/work/db.ts` (the local client
  of `lib/prisma.ts`, refusing to load outside `LEXCRAFT_MODE=local`), is excluded
  from `tsconfig.json` and type-checked against the local client by
  `tsconfig.work.json` (`npm run typecheck:work`, run by `tests/local/workTypes.test.ts`),
  and nothing outside `src/local/`, `src/work/` and the tests may import it
  (`tests/local/workImports.test.ts`). `tests/local/m1-init.sql` is the local schema
  as the first release made it, kept as it was, for the migration test of the `work_`
  tables (`tests/local/workMigration.test.ts`).
- The API of Work in three levels (spec §2, §7; `src/work/router.ts`, `/api/work`) is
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
  yet). A computed event never loses its date: an operation that would leave one without
  its origin, rule or proceeding (a restore out of order, a rule in the trash) is refused
  with 409, and `recomputeEvents` throws instead of writing a null. An event may also have no date at all (T199, the firm's register has them): neither a hand
  date nor a computation, `work_events_date_origin_check` forbids only both. It is open, raises the `no_date` alert («Senza data»,
  named `E-0001.none.to_do.no_date`) and is in the week and the alarms views, after the dated ones, but in no day of the month
  and in no interval of impegni; it has no time of day, no override, and no event is computed from it (nor may its date be
  taken away while another is). Messages are fixed Italian text, never an echo of what was sent: a title or
  a name may be a client's. A Work route test that needs the database is
  `describe.skipIf(!onLocalFile)` (`tests/work/support.ts`); `npm run test:local` runs
  `tests/work/` after `tests/local/`, and the server job runs its pure tests.
- Alerts and tasks of events (spec §6, §2.8; `/alerts`, `/task-templates`, an event's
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
- Subjects and the firm's members (G-663…G-668,
  `docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md`): the schema, the one-time steps and the routes
  (the two entries below). The fragment also holds `WorkSubject` (the address book: every field `personal; never`, the id included, no
  code, nothing unique) with `WorkSubjectAlias`, `WorkParty` (a subject in a practice or a proceeding, with a role and a
  side), `WorkOrganisation` (one row per file), `WorkMember` (`userId` unique: the member who holds the account is the
  self member; `claimPending` marks the one a step made up; `title`, `taxCode`, `vatNumber`, `bar`, `address`, `phone` and
  `pec` are what a lawyer signs with, G-725, checked as a subject's), `WorkGroup`, `WorkGroupMember` and `WorkUpgrade`; the links
  to a member on practices (`responsibleMemberId`, `collaboratorMemberId`), events, the diary, rules and the change
  log, all `onDelete: SetNull`; `WorkPractice.visibility`, `groupId` and `mirrorId`, stored and not enforced (G-667);
  and the local field `Task.workAssigneeMemberId`. Every id of a subject or a member, and every reference to a
  subject, a member or the organisation, is `personal; never`, which `tests/local/workClasses.test.ts` holds by name
  and by relation (the scalar of every relation to a subject, an alias, a party, a member or the organisation). A name
  names somebody: `cleanName` keeps only one with a letter or a digit («-», a zero-width space, a lone accent are no
  name: the pseudonymiser replaces the exact names, and such a one would match everywhere), and the CHECKs are what is
  left without the code (no NUL, not blank, not ASCII punctuation alone). A tax code is 16 capital letters and digits or
  11 digits. The text columns no
  route writes any more (a practice's client, counterparty, lawyer and PEC, responsible and collaborator; a
  proceeding's judge; an event's responsible) are what the steps read; they stay in the tables for one release. `src/work/names.ts` is how names are compared, pure:
  `nameKey` (the same name: trimmed, case ignored, nothing else), `searchNameOf` (lower case, no accents, titles set
  aside, `%` and `_` read as spaces), `kindOfName` (an organisation when the name ends in a company form). `src/work/upgrade/`: `runUpgrades(tx,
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
  `include` (`tests/work/views.test.ts` holds it at 1,100 proceedings). **Which steps run** is `ENABLED_UPGRADES` of
  `upgrade/index.ts` (`tests/work/upgrades.test.ts`): all four, `members_from_names` (G-680, G-681),
  `subjects_from_names`, `event_tasks_from_events` (below, the impegno) and `draft_fees_without_expenses` (K6: a
  draft whose amount was written before the document's lines held the expenses too; it becomes the fee, a reduction
  kept, only for drafts whose `updated_at` precedes the time `_lexcraft_migrations` records for the lines' migration,
  so it never touches a draft written since, nor one it already set). A step goes in the list only in the pull request that stops the routes from writing the text
  it reads, or what is written after it runs is never migrated. `upgrade/index.ts` and the steps open
  no database of their own, so a test of the server job may load them; `upgrade/startup.ts` does, and a test loads it
  only on the local file. The steps run once per launch behind a gate (`upgradeGate` of `startup.ts`): the answer to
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
- Subjects and parties in use (spec §2, §6, §7). `service/subjects.ts`: the address book, one table for the firm.
  A subject has no code and is addressed by its id (`/subjects/:subjectId`, a uuid guard; `/subjects/duplicates` is
  registered before it); its changes are logged as `subject` with an empty code, a party's as `party` with its
  practice's code, so the log's keys name nobody. Every answer of these routes is personal: none is mirrored, none is
  among the local MCP server's routes. The list is 50 a page by `searchName`, its cursor the last row's id (a name
  never travels in a URL but in `q`, which the lawyer types); `q` reads names and aliases as `searchNameOf` does,
  which reads `%` and `_` as spaces on both sides (SQLite takes them as wildcards in a `contains`, and Prisma does not
  escape them), and the practices' `text` filter reads what it found again (`withText`). A
  subject is in use while a live party of a live practice names it, in any register (409 `subject_in_use`); a merge
  moves every party of the merged subject, live or in the trash with its practice (its answer counts the session's
  register's), fills the other's empty fields, says what it left aside, keeps the names as aliases and trashes the merged one (`mergedIntoId`); a rename makes no alias
  (the old name is in the change log). `conflictsOf` is the warning «compare anche dall'altra parte»: the same subject,
  or a live one with the same tax code, on the other side (`ours` against `theirs`) in a live practice of the session's
  register; it never refuses. `service/parties.ts`: a subject with a role and a side in a practice or in one of its
  proceedings, per register; one subject, one role, once (409 `party_exists`, checked in the transaction: SQLite takes
  two empty proceedings as distinct); the side is the role's default unless the lawyer says (`DEFAULT_SIDE`); the
  parties follow their practice and their proceeding into the trash and back at the same instant
  (`trashPartiesWith`, `restorePartiesWith`), and a subject trashed meanwhile comes back with them. A practice's
  answer carries `parties: { client, counterparty }`, the names of its first client and counterparty (`partyNames`),
  for the app's own lists; its client, counterparty, lawyer and PEC, and a proceeding's judge, are no longer written
  nor answered, and a body that carries one is 400. The practices' `text` filter reads the parties' names.
- Time and expenses (`docs/superpowers/specs/2026-12-07-work-time-fees-design.md`, G-687…G-690; plan
  `docs/superpowers/plans/2026-12-07-work-time-fees.md`). The schema of the whole block (`WorkEntry`,
  `WorkFeeDocument`, `WorkCollection`, `hourlyRateCents` on a member and on a practice: two columns added, three
  tables made, no table rebuilt), the entries, the rates and the hours; then the fee documents, the collections and
  the totals. `service/entries.ts`: `/entries` (100 a page, the newest day first, the cursor
  an id), `/views/hours`. Records only (G-687): no tax, no page, no fiscal number, no payment deadline. What a time
  entry is worth is `src/work/money.ts`, pure: `timeValue` rounds half up to the cent, once, on the entry, in whole
  numbers, so a total is a sum of entries already rounded; `appliedRate` is the entry's own rate, else the
  practice's, else the member's (G-690), and a rate of zero is a rate. With no rate the entry counts its minutes and
  is worth nothing yet. `billing` (not billable, to bill, drafted, billed) is read from the entry's document, never
  stored; an entry on an issued document is neither changed nor trashed (409 `entry_billed`); a document in the trash
  holds nothing. An entry of a practice in the trash is neither listed nor counted (the queries ask for a live
  practice; nothing is written on the entries). Amounts, durations and dates are `personal; confirm`, the member
  `personal; never`, a description `pseudonymisable`: no message repeats one. An amount is `v.money`: at most one
  billion euro (10^11 cents), lower than Work's other amounts (`v.cents`) because these are summed by the database,
  and a sum past 2^53 is an error Prisma throws (P2023), which turns every page that totals them into a 500 (91 rows
  at `v.cents`' bound, measured through the routes; ninety thousand at this one); an hourly rate is `v.hourlyRate`.
  A zod refinement runs on fields that failed their own rule too: one that computes on a day checks `v.isDay` first,
  or a date that is not one becomes a 500 (`hoursQuerySchema`, `rangeQuerySchema`).
- The billable event (T169, `docs/superpowers/specs/2026-12-13-work-contabilita-design.md` §2, §3.1). An entry may be
  a **fixed fee** (`kind: 'fee'`): an amount, no minutes, no rate; it counts with the time (`Accounts.timeCents`, and
  `feesCents` for its part). An expense has a kind, `exempt` (advanced in the client's name, art. 15 d.P.R. 633/1972;
  the default, and how a row written before reads) or `taxable`. A practice has `billingMode`; the organisation holds
  the tax regime, the percentages a document starts from (basis points; the regime and the percentages are
  `personal; confirm`), the default billing mode and `timeTracking`. Its local migration rebuilds `work_entries` and
  `work_practices` **by hand**, from `init.sql`'s DDL: SQLite adds a column but not a CHECK, and the new kind needs one.
- The firm's own workbook (T199, `docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md` §5, plan
  `docs/superpowers/plans/2026-12-17-work-firm-workbook-format.md`). A **quote** is `WorkQuote` (`service/quotes.ts`,
  `/quotes`), apart from the fee documents so that no total of theirs meets it; numbered `PP-001` per register; after
  each write the practice's `quoteStatus` and `quoteAmountCents` become its latest live quote's. A fee document names a
  proceeding (by code), a due day and a responsible member, and may be **cancelled** (`POST …/cancel`): it keeps its
  lines and counts nowhere, its entries leave it, and only a reopen (to a draft) changes it. An insolvency proceeding's
  own data is `WorkInsolvency` (`service/insolvency.ts`, `/proceedings/:code/insolvency`, written whole by `PUT`). An
  event's channel may be `unep` or `other`, and `receiptsAnomaly` raises `receipt_anomaly` on a telematic filing or a
  PEC. A party's role may be `trustee` («Curatore»).
- A document's lines (T169, the same spec §3, §4; `src/work/taxLines.ts`, pure, held to mcp-legal-it's
  `fattura_avvocato` and `nota_spese` to the cent). `describe` in `service/feeDocuments.ts` computes a draft's lines
  from its entries (the fee is time and fixed fees, or the lawyer's `amountCents`; expenses are lines of their own) and
  the firm's settings, its own percentages first; **issuing writes** them (`linesJson`, `totalCents`, `netCents`, the
  regime and the percentages) and they are never recomputed. The withholding is a switch on each document (C3).
  `issuedCents` sums the totals, `outstandingCents` the nets less what came in; a document issued before the lines has
  one amount for both. An advance's document is asked by its net (`feeForNet`; 400 when the stamp's jump makes that
  net impossible). A draft deducts what is left of each issued advance of its practice, the oldest first, up to its
  fee; issued, it writes what it took (`deductionsJson`) and adds it to the advance's `settledCents`, kept on the
  proforma of an advance's pair so the pair is one advance; reopened, it gives back exactly that. An invoice that
  follows a proforma bills what the proforma deducted and takes nothing itself. 409 `advance_settled` on reopening an
  advance something deducted from. An issue may name the `totalCents` and `netCents` the page showed: 409
  `fee_document_changed` when the firm's settings or the advances moved them. `/views/balances`: by recipient.
- Fee documents, collections and the totals (the same spec, §4–§6; `service/feeDocuments.ts`, `collections.ts`,
  `accounts.ts`). `/fee-documents` (50 a page, the drafts first; `state` is read, so it filters a page's own rows and
  a page may be short while more follow), `/fee-documents/:id` with `take`, `issue`, `reopen`, `restore`;
  `/collections` (100 a page, with `totalCents` of all the filter finds); `/practices/:code/accounts`,
  `/views/to-bill`, `/views/fees`, and `accounts` in `/views/practice/:code`. A draft's amount follows its entries
  until the lawyer writes his own; **issuing writes** the amount on the document and the applied rate on each of its
  time entries, so neither moves again; reopened, it is a draft with what it was issued with. **On an issued document
  an entry follows no rate but its own** (`appliedRate`'s `billed`, in `money.ts`; the three places that value an
  entry pass it: `serializeEntry`, `describe`, `accounts.ts`): one that had no rate at the issue stays without one,
  worth nothing while issued and following the rates again once reopened. No zero is written for it: a zero is the
  lawyer's own, and would outlive the reopening. With something missing the issue writes nothing and answers 409
  `fee_document_incomplete` with `missing` (the one refusal with a third key: the route builds it, `AppError` carries
  no payload). **A write on an entry of a live draft is a write on the draft** (`touchDraft` in `entries.ts`): changed,
  trashed or made not billable, the entry gives its draft a new version, so that an issue naming the version a page
  read never writes an amount the lawyer did not see. What was collected and where a document stands (`state`) are
  read, never stored, from the documents and the collections alone (`standingOf` in `feeDocuments.ts`: what a
  `FeeDocumentRef` needs, so a page of entries reads no entry of the documents it names); `describe` adds the entries
  for a card and a list row. **A proforma and its invoice are two records of
  one request (G-689)**: the invoice starts as the proforma's copy, has no entries of its own (it reads the
  proforma's), counts what the proforma collected, and once it is issued the proforma is `invoiced` and is left out
  of `issuedCents` and of what is outstanding, in `accounts.ts` as in the months of `/views/fees`: a total that sums
  documents skips a proforma an issued invoice follows, or it counts the request twice. «Da fatturare» is what the
  entries are worth (to bill or on a draft); «Emesso» is what the issued documents say: two numbers, never
  reconciled. The totals are read in groups by the database (`groupBy` on practice, member, rate, minutes) with a
  relation filter for the live practices, never with a list of ids. The number is the practice's code and the
  highest `seq` of its documents plus one, the trash included: nothing deletes a document's row, so a number is never
  given twice. `drafts` (a practice's accounts, `/views/to-bill`) are the drafts that take entries: an invoice that
  follows a proforma is not offered. A recipient is a subject of the address book: one a live document of a live
  practice names is in use (409 `subject_in_use`; the refusal says what names it only when that is in the session's
  register), a merge moves the documents to the surviving subject, and a practice back from the trash brings its
  documents' recipients back, as a party's. No message repeats a reason, a note or a recipient; the log names a
  document and a collection by their practice's code, and holds each entry that joins or leaves a document and each
  rate the issue writes (`logChangesOf`, one write for many rows), the document by its number.
- A practice's documents (B2, `docs/superpowers/specs/2026-12-07-work-documents-design.md`, G-696…G-699; plan
  `docs/superpowers/plans/2026-12-08-work-documents.md`; `service/documents.ts`, `src/work/documents/`). Two local
  tables, `WorkDocument` and `WorkDocumentVersion`; **the bytes are in the encrypted store** (`documents/store.ts`,
  `<data folder>/work-files/`, `WORK_FILES_DIR` and `WORK_FILES_KEY`, the key derived from the database's in
  `src/local/main.ts` with a label of its own): one file per version named by its id, its own key wrapped in
  `wrappedKey`, the id as AAD. Never in the database, never in `PraticaFile` (G-665), never in the practice folder
  (G-697). A file is written **before** its rows and outside any transaction (the one connection is not held while
  100 MB are encrypted), and removed if the rows are not written; a download is read after its transaction too.
  **Always a download** (`router.ts`): `application/octet-stream`, `attachment`, `nosniff`, `sandbox` CSP, whatever
  the file is, since the app's pages share this server's origin. A name and a folder are labels
  (`documents/files.ts`: `cleanFileName`, `cleanFolder`); nothing on the disk is named after them. `type` is from the
  extension and is a label; `preview` is from the first bytes, at import (PDF, PNG, JPEG, GIF, WebP within 40
  megapixels; never SVG). `/documents` (100 a page, the newest date first; `type` filters the page's own rows).
  A new version is numbered after the highest the document ever had; a document is deleted for good only from the
  trash (rows first, files after); the change log never holds a document's name or folder (`logDocument`), since it
  has no key to find a deleted document's rows by. The orphans' sweep (`documents/sweep.ts`) runs once per launch
  after the one-time steps (`src/local/main.ts`) and removes a store file no version names, or a `.tmp`, older than
  a day.
  The Word preview (`documents/wordPreview.ts`, `GET /documents/:id/preview`) **builds** its HTML from its own tags
  around escaped text (paragraphs, headings, bold, italic, underline, lists, tables with spans); nothing of the
  file's markup is passed through, so there is nothing to filter. It reads the part in **one linear pass, tag by
  tag with `indexOf`**, never a regular expression over the body: unclosed tags made the first version quadratic
  and blind to its deadline (attack review). Bounds: 20 MB of file, 50 MB inflated
  (`zipEntry` of `src/pratica/docText.ts`, now taking a bound), 5 MB of HTML, a deadline. PDF and images are the
  page's to draw from `/content`.
  A document's text for the lawyer's AI application (G-716; `GET /documents/:id/text`, 50,000 characters a part) is
  **read in a worker thread** (`documents/text.ts`, `textWorker.ts`): a counterparty's file may hang a parser, and the
  server's thread serves the window. The thread gets one file and no environment (the store's key is in it), and is
  stopped after 30 s or 512 MB. `build:local` bundles it as `document-text.cjs` beside `main.cjs`; without that bundle
  (`tsx`, the tests) the text is read in place. In a bundle pdf.js cannot import its own worker: `textWorker.ts` hands
  it over. The AI applications' channel (`src/local/mcp.ts`) serves this route, the list and the card, never
  `/content`, `/preview`, Work's upload routes or the deletion for good. **A file comes in through it only by the
  lawyer's yes** (G-726; `src/local/mcpFiles.ts`, `mcpFilePath.ts`): the application names a path, the shell asks him in
  its own dialog with the real path, and only then is the file opened. The application is answered before the disk is
  looked at, and «not imported» is one answer whatever the reason (not there, never importable, a no, a silence): do
  not add a reason to it, nor a check of the disk before the 202. The event keeps the action, never the path.
- The document editor's drafts, versions and annotated copies (editor spec `docs/superpowers/specs/2026-12-14-work-document-editor-design.md`,
  G-794…G-797, PR 3; plan `docs/superpowers/plans/2026-12-14-work-document-editor-drafts.md`; `service/documentDrafts.ts`,
  `documents/recoverDrafts.ts`, `documents/limit.ts`). `WorkDocumentDraft`: **one draft per document**, whoever edits it
  (`@@unique([documentId])`), its file in the store under the row's id, **a new id at every save** (the new file first, the row
  moves in one transaction, the old file last); never mirrored, never logged, no event (a save is no change of the document).
  One editor at a time: `session` holds it for two minutes (`heldUntil`), renewed by a save and by `POST …/draft/hold`; another
  session opens it read-only (`Editing.heldBy`) and takes it only by a save after the hold expired; a save after it was taken is
  409 `document_held`. A commit re-seals the file under the new version's id with its facts and writes the version, the document's
  `version` and the draft's removal in one transaction, the draft's file after; if the document moved meanwhile the note begins
  «Da vN»; it is recorded as `document_version_added` and logged as a version is. `editorOf` (`documents/files.ts`) says which
  editor opens a version: a PDF by its first bytes, a Word file by its bytes or by `.docx/.doc/.odt/.rtf`, **never** `.p7m`, `.tsd`,
  `.m7m` or anything else (409 `document_not_editable`). **An original PDF is never written by the editor** (a PDF that is not an
  annotated copy, `madeBy` other than `annotations`: 409 `document_original`, the body naming its copy): `POST
  …/annotated-copy` makes a document of its own, `madeBy = annotations`, whose version 1 is the original version's exact bytes
  re-sealed (`source = copy`), unique by `(copyOfId, copyOfNumber, madeBy)`; a copy in the trash is 409 `document_copy_trashed`
  and never replaced. The two refusals that name a copy answer a fourth key, `copy`, built by the route (`CopyRefusal`). A document
  in the trash keeps its draft; `editing` refuses it (404); deleting it for good removes the draft's file with the versions'. At
  every launch, behind the one-time steps' gate and **before** the sweep, `recoverDrafts` turns every draft of a live document into a
  version (`editor-recovered`, «Salvata alla riapertura dell'app»); it leaves alone a draft saved again since it listed them (an editor opened
  meanwhile). The sweep counts a draft's id as named. The store flushes a file and its rename to the disk before the row is
  committed, since the old draft's file goes right after (`documents/store.ts`; `tests/local/draftsCrash.test.ts` kills the server
  amid the saves). «Esporta tutto» carries the drafts (`D-<n>-bozza.<ext>`, format version 2; an archive of version 1 is read as one
  with none), and a draft's file replaced while an export runs goes only when it ends (`archive/lock.ts`, `afterArchive`): every
  removal of a file by a draft's writes or a deletion for good passes there (`dropFile`). A session numbers its writes (`seq`,
  `documents/draftOrder.ts`) and a late one is 409 `document_draft_superseded`; a draft another session never named, or that a file of
  another kind is about to cover, becomes a version first (spec §2.6): no text is put aside unseen. `GET …/editing?session=` tells the editor's own hold from another's (a page reloaded). `actType` (PATCH, closed
  list) and the proceeding's value give `Editing.limit` (`documents/limit.ts`: 80,000 / 50,000 / 10,000 characters; applies below
  EUR 500,000, unknown with no proceeding, no value or an indeterminable one); nothing is ever blocked. Tests:
  `tests/work/documentDrafts.test.ts`.
- The impegno (`docs/superpowers/specs/2026-12-04-agenda-impegni-design.md`, G-686; `service/impegni.ts`,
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
  refuses it too. **Who answers** is a member: a write takes
  `responsibleMemberId`, an answer carries `responsible` as a `MemberRef`; for an event impegno it is the event's own
  responsible, for a plain task `Task.workAssigneeMemberId` (with `assigneeId` when the member has an account). No
  name is text. **Each write is one `inWork`** for a hearing, a term or a check (`updateEventIn`, `markDoneIn`,
  `markHeldIn`, `trashEventIn`); a plain task's completion and trash are the planner's own transaction. The starting
  priorities are one table (`src/work/priorities.ts`). Only a check repeats, and it goes on however it is closed
  (`repeatCheck`, called by `writeEvent`). An event's answer carries
  `impegno` (its own task's id, priority, labels, repetition), and `openTasks` lists only what it generated.
- The firm's members in use (spec §3, §6, §7; G-667: data only, nothing here grants or refuses anything).
  `service/members.ts`: `/org`, `/members`, `/members/:memberId/claim`, `/groups` (the whole set, as the lists). The
  self member holds the session's account: it stays the owner, never leaves, is never trashed (409 `self_member`), and
  the same holds for a member that holds any account of the file (`src/work/self.ts` puts an account's member back if
  anything else ever trashed it); a member a row names is not trashed, it leaves (409 `member_in_use`); a file the
  members step has not been through answers 409 `members_pending` there. The claim (`claimMember`) gives a member the
  account, makes it the owner and active, and moves what named the made-up self member: each practice, event, diary
  entry and rule with a change-log row in its own register, the log's own authors with a count (`changesTakenOver`),
  the tasks with the account in `assigneeId`. **Who writes**: `inWork` sets the session's member for the length of its
  transaction (`src/work/author.ts`, an `AsyncLocalStorage`) and `logChanges` reads it, so every change a request
  makes is the self member's and the services keep their calls; `inWork`'s callback gets the self member's id as its
  third argument; `src/work/self.ts` gives an account that opens Work after the step its own self member. A row
  without a code (a member, a group, the organisation) logs an empty `code`, never an id or a name. **People in the
  answers**: `service/people.ts` loads the firm's members and groups (`loadPeople`, two small reads) and the
  serializers answer a member as a `MemberRef` (a practice's `responsible` and `collaborator`, an event's `responsible`
  and `answeringMember`, a diary entry's `author` beside `authorText`, a rule's `validatedBy` beside
  `validatedByText`); a write takes the `*MemberId`, checked by `assertAssignable` (the member exists and has not left;
  one the row already names is kept). The text columns for people are no longer written by any route (a body that
  carries one is 400); two are still read, for what came as a written name: a diary entry's (`authorText`) and the
  catalogue's mark on a rule (`validatedByText`). No text the app writes names a member (a validation's diary line is
  «Regola X validata.», its author the member): a name in a text would outlive a change of the member's name. The
  `persons` list answers 404. A practice's `visibility` and `groupId` are stored, served and filterable, never
  enforced; a practice restored after its group went to the trash comes back as `own`. `scope=firm|mine` on the week,
  the month, the acts, the alarms and the practices is a way of looking, not a permission; an event is a member's when
  the member answers for it (its own responsible, or else the practice's), the rule of `/views/person/:memberId`. A
  task's assignee is a member (`Task.workAssigneeMemberId`, local only), the one who answers for the event unless he
  left, and the planner's own `assigneeId` takes the member's account when it has one (`POST /tasks/:taskId/assignee`;
  read back on an event's `openTasks` and with `GET /tasks/assignees`); that column is classed `personal; never` in
  `schema.prisma` for this reason, though online nothing writes it. `src/work/contract.ts` is
  the contract's types (B5), types only: its last lines hold the serializers to them at compile time, so a changed
  answer fails `npm run typecheck:work`. In the tests, `lawyer()` of `tests/work/support.ts` passes the gate of the
  members step at its first request, as the shell's exchange does in the app; `lawyer(name, { gate: false })` leaves
  the file before the step.
- A local migration that changes a table rebuilds it (SQLite adds a foreign key no other way) and copies only the
  columns the schema it was written from knew. Two written on two branches for the same table lose each other's
  columns. `tests/local/workMigration.test.ts` takes a file of the first release (`m1-init.sql`) through every
  migration shipped, in order, and holds the result to `init.sql` (tables, columns, indexes, foreign keys, CHECKs by
  rule), and holds each rebuilt table of the subjects' migration to its rows, value by value. The branch that merges
  second merges develop, deletes its own migration folder and runs `npm run local:migration -- <name>` again.
- Deleting a bookmark never deletes the notes and highlights linked to it (`bookmarkId`, `onDelete: SetNull` on both):
  they stay, unlinked. Deleting a folder deletes its subfolders, and leaves every bookmark in them without a folder
  (`tests/bookmarkDelete.test.ts`).
- The practice folder (spec §8, G-629; `src/work/folder/`), written by the app and read back (see «The read-back» below). On only when the shell passes `LEXCRAFT_FOLDER_DIR`
  (absolute, chosen with its native dialog like `LEXCRAFT_DATA_DIR`; `folderRootProblem` in `main.ts` refuses the
  filesystem root and anything that holds or sits in the data folder, `tests/local/folderRoot.test.ts`). `LEXCRAFT_FOLDER_NAMES=codes` names the practices' folders by code alone (default:
  code and short title): an environment flag, because the app keeps no settings table yet. `job.ts` writes at start-up and,
  debounced, after each Work write (`notifier.ts`), reached from `main.ts` through `localFolderJob()` in `src/local/work.ts`
  (loosely typed `require`, never an import); a failure is logged by error code only and never fails a Work write.
  `GET /api/work/folder` (state) and `POST /api/work/folder/rewrite`; no route takes a path (spec §5.8).
  `model.ts` is the plain data, `load.ts` reads it from the database (the only file here that does), `layout.ts` is a pure
  function from the model to the list of files (paths, names, keys), `keys.ts` the one table of front matter keys the files
  and the JSON Schemas of `_lexcraft/schema/` are both made from, `guide.ts` the text of `AGENTS.md`, `names.ts` the
  sanitising of every name that becomes a path (`safeName`) and the lock (`resolveInside`), `frontMatter.ts` the flat YAML
  (the `yaml` package, core schema, no custom tags; keys are Italian labels, computed ones `calcolato_*`, links wikilinks),
  `writer.ts` the atomic write. The writer touches only a file whose text changed, never writes over an editable file
  changed or removed outside (`heldBack`; a rewrite on request brings back the removed ones), keeps a practice's folder and
  a note's or source's name once written but only a name of the style in force (`pinsFrom`: with `codes` no title is ever
  carried over, and when the style changes the files nobody touched are moved to their new names), and takes the names from
  one table passed to `layoutFolder`, so files and wikilinks agree (a pinned name is never given to another item, in any
  case). It never reads, changes or replaces through a link at the file itself (`ELINK`) and checks the real path of the
  deepest existing folder before every `mkdir` (`EOUTSIDE`). `Fonti/` is the stored `article_text` byte for byte, `0o444`;
  one changed outside is put back and its copy kept in `_lexcraft/fonti-modificate/` (an update of the stored text keeps no
  copy: rule 23). A file of the app's own that was in a chosen folder before it (a vault's README) is copied to
  `_lexcraft/preesistenti/` first. The job also runs every 60 s, so a write that does not go through `/api/work` (a task, a
  dossier entry, an anchored note, the MCP server) reaches the folder within a minute. `WorkFolderFile` (local only) is the base the read-back
  compares with: path, content and fingerprint are personal and never mirrored. The files carry members and parties,
  never the old texts: `responsabile` and `collaboratore` (and an event's or a task's `responsabile`) are a member's
  name, the parties of a practice and of a proceeding are `calcolato_parti` («Cliente: name», read-only: parties
  change in the app only), and the task that IS an event (`Task.isEventTask`) is the event's file, never a task's.
  `AGENTS.md` and `README.md` say what the read-back (below) reads and applies. A trouble that stays the same (a failure, the same error codes) is told once
  in the log and as an event, not once a pass. Before a file is read or replaced its folder is checked to be the root's
  once links are resolved (`assertParentInside`), and an editable file is replaced only if its size and last change are
  still those read (spec §5.7). `folderRootProblem` compares real paths, case-folded on Windows and macOS. Every file of the folder is read through `safeRead.ts`'s
  `readRegular`: no link, no hard link, no FIFO or device, at most a bound read from the open handle (`ETOOBIG`). With
  `codes`, a source that has no citation (its name would be the title the lawyer typed) is `fonte-<id>`.
  The job starts after the one-time steps' gate, as the alert job does. Each pass that writes, puts back or fails is a
  typed event `folder_written` of `src/work/activity.ts` (below). The pure tests are
  `tests/work/folderLayout.test.ts` and `tests/work/folderMerge.test.ts`; the ones that write are `tests/work/folderWrite.test.ts`.
  The writer also never rewrites an editable file that says what the plan says in other words (`sameDocument`: quoting, key order,
  line ends, Obsidian's own keys), carries `tags`, `aliases` and `cssclasses` over a rewrite, writes no second file for an identity
  whose record sits at another path where a file still is, and, for a path the lawyer settled for the app (`force`), writes the plan
  over whatever is there after keeping that in `_lexcraft/versioni-sostituite/`.
- **What is in the trash leaves the practices** (G-727, `writer.ts`): the file of a practice, proceeding, event, task, note or
  source the plan has no more is renamed, never rewritten, to `_lexcraft/rimossi/<the path it had>` (`setAside`;
  `copia-<n>/` before the path when that name is taken), before the pass writes anything. Its `WorkFolderFile` row follows
  with its base, so an edit made by hand survives; the read-back does not read it there nor call it deleted. When the
  identity is live again `moveRecorded` moves the file to its place, edited or not, and a second pass at once reads the
  edit (applied, or a conflict). A file the app did not write stays where it is, and so does its practice's folder; an
  empty one goes. Nothing empties `rimossi/`: it is the lawyer's to delete, and plain text like the rest of the folder.
- **The read-back** (spec §8.2, §8.4, §8.5; `readback.ts`, `merge.ts`, `resolve.ts`, `review.ts`; PR 6). Every run of the folder job
  first scans, then applies, then writes, all under one lock with the answers to it. **Identity is the code in the file, not its
  path**: `codice` (practice, proceeding, event), `id` (task, note), `tipo` + `pratica` (diary, documents); a file moved or renamed,
  or a practice folder renamed as a whole, keeps its record (the record follows the new path and the writer puts the file back in
  its place); when the file at the recorded path is still there it is the file and only a second file with its code is refused (a copy); when it is gone and two or more files claim the code, all are refused and no deletion is proposed while a file stands for it; on macOS and Windows paths compare without regard to case, so a rename that changes only the case is no move. Front matter goes through `frontMatter.parseDocument` (YAML core
  schema, no tags, no aliases, no merge keys, 256 KiB, flat) and `keys.ts`; a file over 1 MiB is not read. **Three-way** (`merge.ts`):
  base = the text of `WorkFolderFile`, file = disk, ours = what the plan says now; a field changed only in the file is applied, one
  changed on both sides differently is a conflict, applied nowhere (the rest of the file is applied); a key missing from the file is
  no change, an empty value clears. **Applied through the services** (`updatePractice`, `updateProceeding`, `updateEvent` with the
  version read with the model, so a row that moved meanwhile is a `version_conflict` and waits for the next run; `renamePractice`
  for `titolo`; `updateTask`, `completeTask`, `reopenTask`; `service/notes.ts`; `createDiaryEntry`; `createEvent`), inside
  `withChangeSource('folder', …)`, so the `WorkChange` rows carry source `folder`. A file with nothing left to settle becomes the base
  (its text and fingerprint), after which the writer rewrites it from the database; one with a conflict or an invalid reason is left
  byte for byte as it is. `calcolato_*` and every other key the app owns are never applied: the edit is reported (`ignored`) and the
  file rewritten. **Invalid** (broken or tagged YAML, unknown key, wrong type, value outside a closed list, impossible date, a changed
  code, a refusal of a service) is listed with an Italian reason that names keys, never values. **The diary is append-only**: a new
  entry (`## AAAA-MM-GG · nota|esito`, no id comment) is created; a changed or removed earlier entry is a conflict and nothing of the
  file is applied, and only the app's version can be kept. An entry with no id that the base already holds was created when that base was accepted, and is not new again (a multiset by `entryKey`); a line of an entry's text that looks like a heading is written with a backslash before it and read without (`escapeDiaryText`), so the text round-trips whatever it holds. A write with no `version` (a task, a note, the dossier's name for `titolo`) is checked inside the service's own transaction against what the scan read, and refused as a `version_conflict` if it changed (`TaskExpectation` for tasks). **A deleted file deletes nothing**: it is a proposal (`deletions`), answered
  `trash` (the services' trash, 30 days) or `keep` (the file comes back); the diary and `Documenti.md` (never read, but a deletion is told) only `keep`. **New files**: an
  event in `Eventi/` without `codice` (needs `procedimento`, `tipo`, `titolo`, `data`; it takes the next code and its file is renamed),
  a note in `Note/` (any name, front matter optional, an empty file waits); a new task, a new anchored note or an unknown code is invalid.
  **Anchored notes** (owner, 2 December, option b): an `Annotation` has no dossier, only an article's key, so a note is **one file
  in the common `Note ancorate/` folder beside `Pratiche/`** (`layout.ts` `anchoredFiles`; identity `id`; named by the article's
  citation, `A-<short id>` with `codes`, pinned like the other names), and the file of **each practice that holds the article links
  to it** in its «Note ancorate» block. Its body is the note's text and is read back through `service/anchoredNotes.ts` (the
  annotation route's own write: only `content`); `passaggio`, `fonte` and `calcolato_pratiche` are the app's and an edit is ignored
  and reported; the anchor (`textContext`, `position`, the key) is never written from a file (rule 23, tested). A deleted file is a
  proposal answered only `keep` (no trash holds annotations: a note is deleted from the app, where its anchor is). The per-practice
  copies an earlier layout wrote are removed by the writer when untouched; an edited one stays, and is listed as invalid. **Not read
  back:** `Fonti/` (rule 23: restored by the writer), `Scadenzario/`, the guides, `_lexcraft/`, `Documenti.md`. Nothing is read through a link (`Pratiche/` or a folder
  in a path that leads outside the root is not read). **Answers by id** (`router.ts`; no path anywhere): `GET /folder/review`,
  `POST /folder/conflicts/:id/resolve {keep: database|file}`, `POST /folder/invalid/:id/restore`, `POST /folder/deletions/:id/resolve
  {action: trash|keep}`; an id is a hash of the finding's kind, path and text, so it names nothing once the file changes (404), and each
  answer takes a fresh scan under the lock. `_lexcraft/conflitti.md` lists the same (paths and field labels, never a value). Tests:
  `tests/work/folderRead.test.ts` (local file only) and `tests/work/folderMerge.test.ts` (pure). **Members and parties**: a
  `responsabile` or `collaboratore` (and an event's or a task's `responsabile`, a new diary entry's `*author*` line) is read
  as the name of a member not in the trash (`memberOf`: the same name ignoring case, or the short name); none, two, or one
  who left makes the file invalid with a reason that names the key, never the name, and no member is ever made from a
  file. A task's member is given through `updateImpegno`. The parties (`calcolato_parti`) are never read back, and the
  old keys (`cliente`, `controparte`, `avvocato_controparte`, `pec_avvocato_controparte`, `giudice`) are unknown keys.
  **Typed events**: `folder_read` (counts by kind of file applied, created, moved, refused, the lists' sizes; recorded
  when something was done or the lists changed, so a waiting conflict is one event) and `folder_settled` (the finding's
  kind, the choice, the kind of file).
  **Bounds** (the attack review): every file is read through `readRegular` (no link, no hard link, no FIFO, 1 MiB from the
  open handle); a pass reads at most `PASS_LIMITS.bytes` (64 MiB: the recorded files first, then the others in the walk's
  order; a folder larger than that has its last files unread pass after pass, which `folder_read` says as
  `budgetExhausted`) and creates at most `PASS_LIMITS.creations` (100) events and notes, the rest on the next passes; a
  pass that ran out proposes no deletion; a file elsewhere in a practice's folder is read by its head (its front
  matter) and whole only when it names one of the app's own; a front matter has at most 1,000
  lines; the app's blocks are cut by `indexOf`, bodies trimmed by `trimEnd` (both were quadratic as regular
  expressions). A text a service refused is not sent again while it stays the same (`Refusals`); a diary file's new
  entries are one transaction (`createDiaryEntries`); an answer applies or removes a file only if it still holds the
  text the lawyer answered about, in a folder inside the root; a file name's control characters never leave its code
  span in `conflitti.md`.
  **Not atomic across services**: a file whose fields go to several services (a task's member, fields and completion;
  a practice's fields and its name) is applied one service after the other; a refusal of a later one leaves the
  earlier ones written and the file listed as invalid (its «restore» rewrites it from the database). A task's member
  is written first, checked in the impegno's transaction against the member the plan was written with, by id. A
  member named by short name or in other letters is the same member, not a change nor a conflict.
- Document templates (B4, spec `docs/superpowers/specs/2026-12-10-work-document-templates-design.md`):
  `service/documentTemplates.ts` (the firm's), `service/templateUse.ts` (the app's, preview, document, copy, export),
  `service/letterhead.ts`, `src/work/templates/`. A template's text is a tree of our own (`templates/body.ts`): every node,
  mark and key is checked on the way in, and what is beyond them is refused, never dropped in silence nor stored. A new
  node goes in that schema, in `contract.ts`, in the Word writer (`templates/docx.ts`) and in the editor together. The
  fields are the closed list of `templates/fields.ts`, each read from one named place (`templates/values.ts`): no note,
  outcome, rate, fee or computed term is ever in it. A value goes in as text and is not read again (`templates/fill.ts`);
  what is missing is written «[manca: …]», in yellow. The app's own templates are `templates/builtin/`, each with its
  source, licence and norms; `approvedOn` is set only on the owner's words, and until then the document says so.
  `WorkDocumentVersion`'s `templateId`, `templateKey` and `templateNumber` are plain columns, emptied by the service: a
  relation would rebuild the table that holds every file's key. An export looks for what this computer knows
  (`templates/known.ts`). `tests/work/templateBody.test.ts` and `templateDocx.test.ts` (pure),
  `documentTemplates.test.ts` and `templateUse.test.ts`.
- Typed events (`src/work/activity.ts`, `WorkActivity`, local only): the granularity rule of 7 December 2026. What the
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
- The workbook of Work (spec §5, `src/work/excel/`; this stage is the export, plan
  `docs/superpowers/plans/2026-12-03-work-excel.md`). `layout.ts` is LexCraft's own layout, pure: the eight sheets
  (Pratiche, Procedimenti, Eventi, Diario, Regole, Festivi, Elenchi, and Registro only on request), the Italian
  headers, each column input or computed (a computed header ends with ` (calcolato)`, a read-only sheet carries no
  suffix), typed (text, day, time, datetime, integer, cents shown as euro, boolean) and required or not, with the
  Italian text of each fixed list, `findColumns` (columns found by header text, never by letter), and the serials
  (a day is Excel's date serial, with its 1900 quirk). Every scalar field of the models is either a column or on
  `NOT_IN_WORKBOOK` (`tests/work/excelLayout.test.ts`): a new field of a Work model is placed in the same change.
  Tasks are not in it (the task that IS an event, `Task.isEventTask`, least of all: the event is its row). People are
  written by name: a practice's responsible and collaborator, an event's responsible and a diary entry's author are
  input columns marked `member` (the id on the model, `responsibleMemberId` and so on, the name in the cell; a diary
  entry that came as a written name shows that name), a rule's validator is a read only name. The parties are one
  computed column «Parti» on the practices sheet («Cliente: name; Controparte: name») and on the proceedings sheet (the
  proceeding's own, the judge), read only: the old columns Cliente, Controparte, Avvocato controparte, PEC and Giudice are
  gone, the old text fields are on `NOT_IN_WORKBOOK`, and the parties change in the app only. The log sheet shows
  a member by name, never by id. `xlsx.ts` writes a new workbook from rows: SpreadsheetML by hand, zipped with `fflate`, values
  only (no `<f>` anywhere), text as inline strings (never a formula; a text that starts like one also gets the style
  flag `quotePrefix`; Excel's `_xHHHH_` escape is itself escaped), dates as serials under a date format, the same bytes
  for the same rows (fixed zip timestamp, no date in the properties). `csv.ts` prefixes OWASP's list (`=`, `+`, `-`,
  `@`, tab, CR, LF, the full-width forms) in any CSV; nothing writes a CSV yet. `data.ts` reads the live rows of the
  main register in the layout's terms (the computed columns by the views' own code), `export.ts` is the route's
  service. The file is chosen by the shell, never by the page: `pick.ts` writes `LEXCRAFT_PICK ...` on stdout and
  waits for the shell's `pick id=<uuid> path=<base64>` or `pick id=<uuid> cancel` on stdin (the exact lines are in
  `src/local/main.ts`'s header); one request at a time (409), five minutes (409 «Nessun file scelto.»), a cancel is a
  409 «Esportazione annullata.»; `file.ts` writes only that file, absolute and `.xlsx`, through a temporary sibling
  that is flushed and renamed, never through a symbolic link, with fixed messages that name no path. Routes:
  `GET /api/work/excel` (`{ linked: false, export: true, import: true }`) and `POST /api/work/excel/export` (`{ includeLog? }`, a
  strict body: a path or any other key is a 400; answers `{ written: true, name }`, the base name only).
  The import (spec §5.2, §5.10; `POST /api/work/excel/import/preview`, then `.../:previewId/apply`, both with an empty strict
  body): `read.ts` reads the bytes of an `.xlsx` under limits enforced while inflating (20 MB, 2,000 entries, no entry named twice, 200 MB
  inflated, counted from what comes out of fflate's streaming `Unzip` fed 16 KB at a time, never from a header), refuses a
  macro or binary workbook and any part that holds `<!DOCTYPE` or `<!ENTITY` (checked as text before `saxes`, ISC, parses it;
  its `doctype` event is an error too), bounds the work as well as the bytes (elements nested at most 64 deep, at most 32 sheets and
  none sharing a part, 50,000 rows counted even when empty and 500,000 cells, a number format code read in one linear pass up
  to 255 characters, rows and cells in order and once each or the file is refused), reads values only (a formula's cached value is kept apart, never taken for an input);
  `rows.ts` finds the sheets and columns by name and header text and types each cell (dates only under a date number format,
  Italian list texts back to their values, a cell that cannot be read is a problem of its row); `plan.ts` classifies each
  row against the register (create, update with field-level before and after, unchanged, conflict, invalid) and runs the pane's
  checks to a fixpoint; `applyOps.ts` writes the plan through the services' `…In(tx)` variants in one transaction, every
  change log row `import` (`writingFrom` of `author.ts`, whoever the session's member is), after comparing a fingerprint of every row it can touch (id and version) with
  the preview's (409); `import.ts` holds one preview for 15 minutes (`workNow`), runs the plan once as a dry run that is
  rolled back (a refusal of the services is a `blocking` entry and `canApply` false), and takes the preview out of the store
  before applying. The file is chosen by the shell (`mode=open`), read once through `importFile.ts` (no symbolic link, a
  zero-byte file is «non disponibile»). Never deleted, a rule imported is `imported` and unvalidated, a computed column is
  never input, a diary entry is added only when the practice has no entry with the same day and text (one in the trash is a
  conflict). People are names: a member column (a practice's responsible and collaborator, an event's responsible, a diary
  entry's author) is matched in `plan.ts` to a live member of the firm by `nameKey` (the same name, case ignored) or the
  member's short name; an unknown or ambiguous name, or a member who left the firm (unless the row already has them),
  refuses that row with its reason, an empty cell is none (a diary entry the file gives no author has none, not the
  member who runs the import), and an import never makes a member. The parties are the app's: the old columns Cliente,
  Controparte, Avvocato controparte, PEC avvocato controparte and Giudice are ignored with a `warnings` entry on the sheet's
  report (`RETIRED_COLUMNS` of `rows.ts`) and «Parti (calcolato)» is a computed column; no subject and no party is written.
  An event is made through `createEventRowIn` (the page's own door without the page's answer, five queries an event the import has no use for), so it has the task that IS it as any event does, its position in the practice's list counted once per dossier (`positions` of `createEventTask`) instead of one `max` over the dossier's tasks per event; a computed event whose origin the app's own events (not in the file) compute from is refused as a row; the
  workbook has no task row and the import never writes one. The preview's fingerprint covers the members too. The dry run also lists the dates the import moves without the file naming them (`indirectDates`: code, day before, day after), the next checks it makes (`nextChecks`, G-721: a check that repeats, closed by the file, gives the next one as in the app; the states of the checks are written after every other operation, and its code is past every one the file names, on a skipped row too; it has a note on the row that closes it, is counted apart in the result, and an apply that would make another one is a 409), an update of a date, an origin, a rule, an override or a state is always listed past `MAX_REPORTED`, a plan of more than `MAX_OPS` (50,000, a bound against abuse far above a firm's register: since T199 the apply is still ONE transaction, all or nothing, whose time limit grows with the plan: `transactionMs` = 30 s and 15 ms a write, at most ten minutes, measured at about 1.5-2 ms a write; the dry run has the same function, fed with `dryRunWrites`, an upper bound (2 + 3 × the names of the party cells, split on «;», for each row) since its plan is made inside the transaction; the one SQLite connection is busy meanwhile, and its lock is a FIFO queue with no time limit, in which a request waits already in the session and the limiters: so `busyGate` (`work/busy.ts`, mounted first on `/api` in `app.ts`, through `local/work.ts`, after the online sections and the sign-in routes it never needs to hold) answers every request that reads the database (Work, tasks, dossiers, notes, highlights, notifications…) 503 `work_busy`, all but `GET /api/health` (the sources are asked of the Python API by the page, not through this server), «Importazione in corso: riprovare tra poco.», at once while the import (the dry run or the apply) is inside its transaction, before the page's 30 s timeout, writing nothing; `TX_OPTIONS.maxWait` is 20 s for ordinary requests (the import's own transactions keep 30 s) and a start-P2028 past it is the same 503 from `inWork`, saying «Importazione in corso» only while an import runs and «L'archivio è occupato: riprovare tra poco.» for any other long transaction; the page says «Importazione in corso…») writes is blocked and a transaction that runs out of its time is a 409 with a fixed text (`isTransactionExpired`), and a hidden sheet is a warning. A new event is made `to_do` and its state written after; `held` and `postponed` are taken as recorded facts, without
  the hearing's action. A code has at most six digits after its prefix (`codeWasGiven`, which an import asks once per row, is two
  indexed lookups).
  `src/local/work.ts` reaches the picker with a loose `require`; `src/local/main.ts`'s one reader of stdin hands it the
  `pick` lines the access holder does not take. Runtime dependencies: `fflate` 0.8.3 (MIT) and `saxes` 6.0.0 (ISC, with `xmlchars`); development only: `exceljs`
  4.4.0 (MIT), the independent reader of the tests. `tests/work/excelLibreOffice.test.ts` converts an export with
  `soffice` and runs only where it is on the PATH; Excel itself is checked by hand.
  The firm's template (T199, spec `2026-12-17-work-firm-workbook-format-design.md` §6) is edited in place by pure modules, never
  loaded and saved by a library: `ooxml.ts` (the archive's parts, a scanner that gives each element's offsets, edits as «replace
  these characters»), `inPlace.ts` (`writeInPlace`: only the cells a plan names change, a cell keeps its `s`, text is an inline
  string with a `quotePrefix` copy of the style when it looks like a formula, a cell holding a formula is never written and is an
  `InPlaceRefusal`, `fullCalcOnLoad` is set and the calc chain dropped, every other part is copied byte for byte), `formula.ts`
  (an A1 tokenizer and `fillDown`) and `lengthen.ts` (`lengthenWorkbook`: an input sheet is given the data and a fifth more rows
  to the next hundred, by copying its last prepared row, moving every range over it in every sheet, name, validation, conditional
  format, autofilter and chart; what it cannot read with certainty is a `LengthenStop` with an Italian message, and nothing is
  returned). `read.ts`'s `openArchive` is the one place that opens an archive under the limits. Their tests build a synthetic
  template in code (`tests/work/support.firmTemplate.ts`), never a firm's file.
  The import of the firm's own workbook (T199, PR D, spec `2026-12-17-work-firm-workbook-format-design.md` §1–§8): `recogniseFormat`
  (`firmLayout.ts`) tells the firm's format from LexCraft's by the header rows (row 2 of Pratiche, Procedimenti, Eventi), never by the
  file's name, and both at once is `excel_unknown_format`. `firmLayout.ts` declares the firm's sheets and columns by header text (Regole
  and Festività have theirs in row 3, Liste in row 1, read by column: `firmRows.ts`); `firmPlan.ts` plans them: the sheets both formats
  have through `plan.ts` with the firm's layout (the plan functions take a layout and, for practices and proceedings, hooks for the
  parties), the parties in `firmParties.ts` (the rules of `subjects_from_names`: cells split on «;», the n-th PEC to the n-th lawyer, the
  search name, a name that is several subjects of the address book is asked), «Preventivi e parcelle» (a quote with `quotes.ts`, a fee note
  written whole by `feeNotes.ts` with its one collection), «Fallimenti e passivo». A name that is no member (a practice's responsible…)
  does not refuse its row: the preview lists it (`choices.people`, with the rows that use it and, for a composite name or one that is
  also a party's, the reason it is never made a member by a click) and the apply's strict body (`applyBodySchema`) says what to do for each:
  create, which member it is, or leave empty; the preview itself runs the same operations with every open name left empty and every open
  subject new, and rolls back. A computed event with a day in «Data» is judged against the app's computation at the write
  (`settleWrittenDay`): the same day is no override. `firmApply.ts` runs the firm's own operations in the apply's transaction
  (`executePlan(…, firm)`), and `firmFingerprint` adds the address book, the parties, the quotes, the fee notes, their collections, the
  entries that sit on a fee note and the insolvency data to what a preview holds fixed. `tests/work/excelFirmImport.test.ts` (routes),
  `excelFirmRows.test.ts` (pure). **What the owner's test of his real file settled** (T199, `fix/work-firm-import-real-file`): a row of an input sheet whose input cells are all empty
  is no row (`nothingTyped` in `rows.ts`: formulas and cached values of the computed columns, and formulas of columns the layout does not know,
  are not content; the parties and a rule's «Validata», typed all the same, are: `WRITTEN_ALL`), so the template's prepared rows are neither
  counted nor «senza codice» — a row with any typed cell and no code still is; «Da verificare» (`Column.freeText`) is «Sì», «No», or a text
  of the firm's own that reads as yes and is appended to the event's notes as a paragraph «Da verificare: …» (`keepVerifyText` in `plan.ts`:
  once, and not again where the notes already hold it; the export still writes «Sì»/«No» and the notes as they are); an «Atto / evento» longer than the title's limit (300) becomes the title cut with «…» and its whole text a paragraph «Atto / evento (testo intero): …» of the notes, once (`keepLongTitle`); an origin that is a refused row of the file says «L'evento di partenza è tra le righe non importate.» (`ORIGIN_NOT_IMPORTED`), one that is nowhere «non esiste»; an event with neither a
  day nor a computation is created undated, as in LexCraft's format (#994); in the firm's format only, a computed event whose origin has no day written by hand or is computed itself (a computation the template cannot make either) is created UNDATED, to verify, with a notes paragraph «Calcolo da ripristinare: dall'evento … con la regola …» (`restoreCalculation`, once; it is computed again as soon as its origin has a day), counted in the sheet's `adjustedBy` (`{ reason, rows }`, fixed texts) and said in the row's notes, not a refusal; LexCraft's format keeps refusing it; each sheet's report has `refusedBy` (`{ reason, rows }` over ALL refused rows, counted by a FIXED group text: a refusal that names a code or a name
  is an `about(group, text)` and never cleaned with a pattern; the sum is always counts.invalid + counts.conflict), and each of `choices.people` a `suggested` (`create` for a name that answers for something,
  `leave` for one that only wrote the diary, `null` when there is a reason). What the review of PR D settled: **a fee note is stated and amounted by the file only when it is the
  file's own kind** (`ownsAmounts`, in `firmPlan.ts` and again in `feeNotes.ts`: no lines, entries, advance, proforma or deduction;
  any other is a conflict, «si cambia nell'app»), a cancelled note is changed by nothing, an issued invoice keeps its number, an issued
  or cancelled note has an amount above zero and a day, and a number written makes the note an invoice. The party hooks of `plan.ts`
  run **after** a row's schema has passed (a subject the book registers for a refused row is one nobody creates); a party cell and its PEC
  cell are read as pairs by position and deduplicated on (name, PEC); a name or a PEC the address book, and a field the fee note's or the
  insolvency's schema, would refuse make the row invalid. A name with no letter or digit in a person cell is an empty cell. The
  choices of the apply are settled **before** the preview is taken out of the store (`settlePeopleChoices`: a member who is gone, a short
  name that cannot be given, two spellings for one member's one short name; a composite name never becomes a short name). An insolvency
  row writes `insolvencyProcedure` on its practice and its «Responsabile» when the practice has none (`insolvencyPractice`, through the
  practice service, logged as an import). A quote never takes the number of a fee note.
  The export into the firm's template (T199, PR E, `POST /excel/firm/export`, body `{ changeTemplate? }`, never a path): `firmExport.ts` asks
  the shell for the template (`mode=open`; once it is the firm's it is remembered in `WorkOrganisation.firmTemplatePath`, `templateMemory.ts`:
  personal, never mirrored, logged or sent to the page, written without a new version of the organisation; `changeTemplate` forgets it, and a
  file gone or no longer the firm's is asked for again) and for the file to save, refuses the template as the target, checks its headers with
  `recogniseFormat`, discovers each sheet's columns by header text and its prepared rows, lengthens (`lengthenArchive`) every sheet the data and
  a fifth more do not fit, and writes the register's input cells in place (`writeCells`: never a formula, the prepared rows after the data
  emptied, every other part the template's bytes). The register is read by `firmExportData.ts`; the support sheets (Regole, Festività, Liste)
  are merged with what the template has (its national holidays, courts, rules), «Persone» is the members. A computed event is written with an
  empty «Data» and its origin and rule; `templateEngine.ts` is the template's own engine, the formulas of its sheet «Eventi» (Base, Grezza,
  ConFer, DataCalc: the suspension by rule and proceeding, the prudent «Sì» back when the proceeding says nothing, WORKDAY over weekends and the
  sheet «Festività» whatever the rule's «Se cade di festivo»), and where it gives another day than the app's the app's day goes in «Data» and the
  event is in `differentDates` (codes). A fee note's «Importo totale» is its total. The report counts what the template cannot say (lists past
  39 values, partial costs, several collections, court holidays, parties with no column, a code twice); the typed event keeps counts only.
  `tests/work/excelFirmExport.test.ts` (routes, with a round trip through the import), `excelTemplateEngine.test.ts` (the engine, days worked
  out by hand from the formulas).
- The encrypted zip of «Esporta tutto» (`docs/superpowers/specs/2026-12-17-desktop-export-all-design.md`, «Encryption»;
  `src/work/archive/aesZip.ts`, over `node:crypto` and `node:zlib`, since fflate does not encrypt): WinZip's AES format,
  every entry AES-256 AE-2 (PBKDF2-SHA1 1,000 rounds, AES-CTR with a little-endian counter from 1, HMAC-SHA1 cut to
  10 bytes), so 7-Zip, Keka, WinRAR and libarchive open it and the Finder's Archive Utility does not. The writer streams
  each entry into a new file it creates exclusively (mode 600, never through a link) and writes its sizes back into its
  header, and removes the file at `abort()`; the caller writes under a temporary name and renames; an entry past 4 GB is refused, an archive past 4 GB or 65,535 entries gets the Zip64
  records. The reader takes AE-1 and AE-2, AES-128 to 256 and entries in clear, refuses ZIP's old cipher, checks the
  password on the verifier, and streams an entry from its offset, throwing `ZipIntegrityError` at the end when the MAC,
  the CRC (AE-1) or the size fail, so what it gives is written somewhere that can be thrown away. `strict` (the import)
  refuses at `open` an entry in clear, a name given twice and an unsafe one: no MAC protects an entry in clear. A writer
  whose entry failed half-way can only be aborted. Names are never encrypted: they carry codes and numbers only.
  `tests/work/aesZip.test.ts` reads archives 7-Zip, bsdtar and pyzipper wrote, and holds the writer to archives the three
  opened (`tests/work/fixtures/aesZip/README.md`).
- «Esporta tutto» (the same spec; plan `docs/superpowers/plans/2026-12-18-desktop-export-all.md`; `src/work/archive/`,
  `GET /api/work/archive`, `POST /archive/password`, `POST /archive/export`). `tables.ts` names every model of the local
  schema as exported or left out with a reason, and for an exported one the columns never written (the keys bound to this
  computer), the links written as null (to a table not in the archive) and the links to a user (the profile as
  `"<profile>"`, another user as null); `tests/work/archiveTables.test.ts` holds both lists to the schema, so a new table
  is decided in the change that adds it. `rows.ts` (pure, so the server job tests it) makes a row and the files' list
  as the archive holds them; `collect.ts` reads every row in one transaction (the Work tables whole; of the
  others, the practices' dossiers, their items, snapshots, atti, instructions and files' metadata, the tasks of those
  dossiers and of events with their subtasks (one moved to a study dossier comes back in the general list), the notes and
  highlights on their sources, their assistant's note versions, the trash entries of those dossiers), then `export.ts` reads the
  files after it, one at a time, each checked against its `sha256` (a version is written once, so it is the same moment);
  a file that does not read refuses the whole export. Entries are named by codes and numbers only
  (`documenti/P-001/D-001-v1.pdf`, `documenti/P-001/atti/F-001-v1.pdf`; an extension only if it is a known type, else
  `bin`, since «Procura Avv.Bianchi» ends in a name); `lexcraft-work.json` indexes each file by its row's id (`files`);
  the real names are in the encrypted
  `LEGGIMI.txt` (`leggimi.ts`). The password is checked before the dialog (`passwords.ts`: 16 characters or four words,
  not known, not one run repeated; the phrase is five of BIP-39's 2,048 Italian words, `wordsIt.ts`, MIT), never stored
  or logged, and handed to the shell's keychain only when asked (`LEXCRAFT_ARCHIVE_PASSWORD`, `src/local/main.ts`). The
  archive is written beside the target under a temporary name and put in place by `excel/file.ts`'s `placeFile`. One at a
  time; the typed event `archive_exported` holds counts only. `dati-personali.json` is `accountExportData` of
  `controllers/authController.ts`, what `GET /api/auth/export` answers.
- «Importa tutto» (the same spec, «Importa tutto»; `src/work/archive/import.ts`, `format.ts`; `POST /api/work/archive/import/preview`
  with the password or `useSaved` (the one the shell's keychain sends with the path, ` saved=`, for an archive of that name),
  then `.../:previewId/apply`). Only while Work is empty: every Work table holds only what first start made, unchanged
  (`isEmptyWork`, checked again inside the apply's transaction), since the import replaces it. The preview opens the archive the shell's «Open» dialog gave in strict mode, brings `lexcraft-work.json` to
  the current format (`format.ts`: `CURRENT`, one adapter per older version with its test; a later version, or a later
  local migration than this app's, is refused with words), reads every file through against the index's size and
  `sha256`, writes nothing and holds what it found, with the password, for 15 minutes in memory. The apply checks the
  disk's room, writes the files first under their rows' ids with this computer's keys (names no row points to yet), then
  one transaction (10 minutes; foreign keys checked at its commit) that clears what first start made, writes
  every row as it was (ids kept, `"<profile>"` made this profile, instants and bytes revived from the table's `dates` and
  `bytes`, a null of a nullable JSON column as `DbNull`, `NULLABLE_JSON` held to the schema by its test) and adds the
  catalogue's rules the archive lacks. Any failure removes the files written and leaves Work as it was. One export or
  import at a time (`lock.ts`); the typed event `archive_imported` holds counts only. `tests/work/archiveImport.test.ts`
  exports, empties Work, changes the stores' keys (another computer) and imports under another profile.
- Hand-written SQL in the parts the desktop app runs (Work: dossiers, notes,
  tasks, Atti, the trash, the assistant) is SQL both Postgres and SQLite take.
  Row locks and advisory locks go through `src/lib/sqlDialect.ts`
  (`forUpdate()`, `forNoKeyUpdate()`, `advisoryXactLock()`), which writes them on
  Postgres and nothing on SQLite (spec §5); `tests/local/dialect.test.ts` fails
  on a lock clause written anywhere else, but in the files of the sections that
  stay online (Learn, the Forum).
- The desktop app's local server (spec §6) starts from `src/local/main.ts`, never
  from `src/index.ts` (which refuses `LEXCRAFT_MODE=local`, so the online
  background jobs never start there). Its contract with the app's shell is in
  that file's header: the database key and a launch secret on stdin, a READY line
  on stdout, the alert job's `LEXCRAFT_NOTIFY` lines and the file dialog's `LEXCRAFT_PICK` request (answered on stdin
  by one `pick` line), the end when stdin closes. Its port listens on 127.0.0.1 only, and
  every request passes `src/local/guards.ts`: the exact Host (421), no foreign
  Origin or `Sec-Fetch-Site` (403), the window's per-launch cookie, which only
  the shell obtains (`POST /__lexcraft/session` with the launch secret as a
  Bearer header, never in a URL). Locally there is no CORS, the online sections
  and the sign-in routes answer before the session (`src/local/online.ts`), and
  the sources go where the lawyer chose (G-764, `src/local/scrapers.ts`, spec
  2026-12-12-desktop-self-hosted-sources): on the computer, to the scrapers' process the shell starts
  (`services/visualex/local_app.py`; `scrapers port=<n> secret=<s>` on stdin, the secret sent as
  `X-Lexcraft-Secret`, the same `BODY_FIELDS`), or online. Before the choice, and online,
  they say the text needs the network (`src/local/sources.ts`), unless the
  shell names an online origin (G-659): with `LEXCRAFT_ONLINE_ORIGIN=https://<host>` (https
  only, else a warning and the 503) the source routes, exactly `SOURCE_ROUTES`, are forwarded
  there with the account's access token, which the shell writes on stdin as `access=<token>
  expires=<unix s>` (`access=` signs out) and the server keeps in memory only
  (`src/local/access.ts`, usable until 30 s before it expires). Only `Authorization`,
  content-type and accept go up (not accept-language), and of a source's body only the fields its route reads
  (`BODY_FIELDS`, rebuilt, nested ones too; a body that is not a JSON object is a 400), and no query string (G-678 §6
  #7), only content-type, content-disposition,
  content-length, cache-control and retry-after come back, redirects are never followed (502),
  the upstream address is built from the origin, the `SOURCE_ROUTES` entry the path begins with and
  a rest whose segments are all `[A-Za-z0-9._~-]` (never `.` or `..`: so no `%2f`, `%5c`, `%2e` the
  ingress would decode, no backslash), with the query (the glosse's only) rebuilt by `URLSearchParams`; anything else is
  refused (400); `/health` and `/health/detailed` are answered here (`{ status: 'ok', local: true }`), and a good alias
  catalogue is kept 24 h in memory; forwarded bodies carry
  `nosniff` and `default-src 'none'; sandbox` set here, no forwarding when `NODE_TLS_REJECT_UNAUTHORIZED=0`,
  30 s to the headers. The web is never answered 401: no usable token or an upstream 401 is 503
  `online_sign_in` (the web's background call, `/fetch_alias_catalog`, never asks the shell
  for a token without one) and one `LEXCRAFT_ACCESS_NEEDED reason=missing|expired|refused` line on
  stdout (at most one per 5 s); unless the lawyer signed out, the request first waits up to 8 s for the shell's next
  access line, since the shell renews only when asked (G-678), and the glosse ask with `reason=quiet`; a network failure is 503 `network_needed`. Nothing logs a
  query, a body or the token. The whole contract is the header of `src/local/main.ts`. Any
  change there runs `tests/local/guards.test.ts`, `tests/local/entry.test.ts`,
  `tests/local/entryOnline.test.ts` and `tests/local/sourcesForward.test.ts`.
- `npm run test:local` runs `tests/local/`, `tests/work/` and the Work test files of
  `tests/local/work-files.txt` on the encrypted local file
  (`LEXCRAFT_TEST_DB=local`: no Postgres; `tests/localRun.ts`), as the CI job
  «local» does on macOS and Windows. A Work test that cannot run locally in M1
  (a connected application, the Forum, Learn, signing in, the sources) is listed
  by name in `tests/local/skips.txt` under its reason, and a whole file in
  `work-files.txt` as «not run» with its reason; `tests/local/workFiles.test.ts`
  fails on an entry that no longer names a test. Raw SQL a test writes itself
  uses `src/lib/sqlDialect.ts` too.
- `npm run build:local` bundles the local server into `dist-local/` (esbuild:
  `main.cjs` with both generated clients, `sql/`, and the encrypted driver's
  native addon for this platform); `npm run local:flow` drives that bundle as the
  app's shell would (36 checks, the export's and the import's pick exchanges among them). The CI job «local» runs both after the tests.
- `src/index.ts` — graceful shutdown on SIGTERM/SIGINT: clear the MERL-T
  watchdog's and the saved-norm watcher's intervals, `server.close()`, drop each
  keep-alive socket as soon as it goes idle, `prisma.$disconnect()`, exit; a
  forced exit after 10 s. The idle sweep is load-bearing: a socket that was
  mid-request otherwise holds `close()` open for the whole keep-alive timeout
  (~6 s, measured), past what a process manager waits before its SIGKILL (pm2,
  on the old server, waited 1.6 s).
- `src/middleware/rateLimiter.ts` — tiers: anonymous 100/min (by IP),
  authenticated 300/min (by userId), writes 200/min; in the desktop app's local
  mode 1500 and 1000, since the window and the AI applications share one user's
  count there (each AI connection keeps its own 120). Every limiter comes from
  `createLimiter`: `RateLimiterRedis` when `REDIS_ENABLED=true`, else in-memory
  with a startup warning. On Redis, a store error (down, not ready; a Redis that hangs without erring is not covered, there is no command timeout) hands the
  count to an in-memory limiter with the same limits (the insurance limiter),
  so a limit holds per process; the fail-open branches are only a last resort.
  The session check (`GET /api/auth/me`, G-484) has its own counter,
  `SESSION_CHECK_POINTS` (600) a minute per user or address, mounted in `app.ts`
  after `delegatedAuth` and before the general limiter, which it skips.
  A route that costs far more than a request has a count of its own on top, `perUserLimit` (per user, an hour):
  the assistant's questions (`/experts/query`, `/query/async`, `/refine`; `MERLT_QUESTIONS_PER_HOUR`, 60, each a
  paid model call) and a case's uploads (`praticaFiles.ts`: a file, a version, an act as text;
  `PRATICA_UPLOADS_PER_HOUR`, 120). Every route mounted after `globalRateLimiter` in `app.ts` is counted by it:
  CodeQL's `js/missing-rate-limiting` does not recognise `rate-limiter-flexible` and flags them anyway.
- `src/routes/auth.ts` — failed sign-ins and registrations: 5 per 15 minutes per
  address (shared, as before, with the wrong passwords of `PUT /auth/change-password`,
  `POST /auth/contributions/remove` and `DELETE /auth/account`); failed attempts on those three
  (a wrong password, or any other refusal) per signed-in user (`rl:password-checks-user`, the
  user's id): 10 an hour from any address, a count of its own, so it never blocks the owner's
  sign-in; ending every session (`POST /auth/logout-all`) needs no password, and ends the
  sessions the server holds (cookie sessions, #517); failed sign-ins per account (the SHA-256 of the
  email as typed, trimmed and lower-cased, existing or not): 10 an hour from any
  address; refreshes: 30 a minute per address. Counted on arrival (a burst is
  held too) and given back on success. A refusal is 429 with `Retry-After`.
  Someone who knows an email can block that sign-in for up to an hour: the
  accepted price of stopping guesses spread over many addresses.
- **Self-service sign-up and password recovery** (spec `docs/superpowers/specs/2026-12-13-auth-self-service-design.md`).
  Two flags, two meanings: `isVerified` is the address confirmed (by the mailed link), `isActive` an account that may
  sign in; sign-in needs both. **Confirming never activates an account**: `isActive` comes from the registration
  (`!REQUIRE_ADMIN_APPROVAL`, default off: the switch that closes sign-up again without a release) and from an
  administrator; an account an administrator creates or resets is confirmed. Routes, all JSON only (415 otherwise:
  another site's form must not post them): `POST /auth/register`, `/auth/resend-verification`, `/auth/forgot-password`
  (**one answer, byte for byte, whatever the address**; token and mail after the answer, `mailTokenLater`), and their
  side effects tell nothing either: a sign-in to an address not confirmed answers 401 «Invalid credentials» as a wrong
  password, and a sign-up whose email has an account holds the username it asked for (`username_holds`) as a new
  account would; a username in use (an account or a hold) is a 400 `username_taken`, checked before the email.
  Addresses are lower-cased at sign-up and found without regard to case (`userByEmail`: exact, then `lower(email) =`
  with the index `users_email_lower_idx`; **never Prisma's case-blind `equals`, an ILIKE where `_` is a wildcard**).
  Registering an unconfirmed address again sets the new password and username (the old one held), and `POST /auth/verify-email {token, password}` checks it before spending the
  link (a wrong one, 400 `wrong_password`, leaves it usable): whoever registered the address first cannot share the
  account its owner confirms. It opens a session as a sign-in does, unless the account is not active
  (`pending_approval: true`, no session). `POST /auth/reset-password {token, new_password}`: no session;
  `tokenVersion` + 1, every web session ended, every OAuth grant revoked, every open link spent, as the
  administrator's reset. The links live in `auth_tokens` (`src/auth/authTokens.ts`, the only writer): SHA-256 only,
  single use, purpose checked, 24 h and 1 h, at most one live per account and purpose (a partial unique index in the
  migration, which Prisma cannot express); a mail of one kind at most once a minute and five times an hour per
  account (`issueToken` answers null: send nothing, answer the same); a password change, a reset and a deactivation
  spend the open ones (`spendOpenTokens`). Mail through `src/auth/mailer.ts` (Resend's HTTP API with `fetch`,
  `RESEND_API_KEY`, `MAIL_FROM`), the texts in `mailTemplates.ts`, the token in the link's fragment
  (`/verify-email#token=`), the base `APP_BASE_URL` or the first `ALLOWED_ORIGINS` entry. Without the key: in
  development the mail is logged, in production the three mail routes answer 503 `mail_unavailable` (never a crash at
  boot). **A limiter that gives back successes does not limit a route that always succeeds**: the three mail routes
  have their own count, every request, 10 an hour per address (an IPv6 address by its /64, `mailAddressKey`;
  `rl:auth-mail-ip`), and at most 300 mails **sent** an hour of each kind from everyone (`AUTH_MAILS_PER_HOUR`; past
  it nothing is issued, the user's earlier link stays valid, the log says `MAIL_BUDGET_SPENT`, the answer is
  unchanged; a reset link goes only to a confirmed account), beside the failed-attempts
  count of `register`; the two link routes count their failures apart from the sign-in's, 10 in 15 minutes per address
  (`rl:auth-link-ip`). The desktop app's local mode refuses all five (`SIGN_IN_ROUTES`). Signed tokens (Bearer) carry
  `tv`, the account's `tokenVersion`; `authenticate` and `refresh` refuse another value or none, and a password
  change, the administrator's reset, `db:reset-admin` and the self-service reset raise it. Tests:
  `tests/authSelfService.test.ts`, `tests/authEnumeration.test.ts` (the mailer mocked at module level, never through
  `fetch`, which the suite's nock shim owns).
- `src/utils/redis.ts` — `getRedisClient()`, returns `null` when disabled;
  connection errors go to the limiters' memory fallback.
- **The web's session (A.1, step 1 of `docs/superpowers/specs/2026-11-16-web-session-cookies-design.md`).**
  `src/auth/webSession.ts`: a session is a `WebSession` row (SHA-256 of the
  secret, a coarse device label, no IP); the browser holds the secret in an
  `HttpOnly; SameSite=Strict; Path=/` cookie, `__Host-vx_session` and `Secure`
  when the first `ALLOWED_ORIGINS` entry is https (`SESSION_COOKIE_SECURE`
  overrides), `vx_session` otherwise. 7 days idle, 30 at most
  (`SESSION_IDLE_DAYS`, `SESSION_MAX_DAYS`); `lastUsedAt` written at most every
  10 minutes; dead rows swept at most daily on a sign-in.
  `middleware/webSession.ts`, mounted on `/api` before the ingress's login check
  and the limiters, sets `req.user` and `req.webSessionId`; a Bearer token takes
  precedence until the web has moved. Its `forgetDeadSession`, at `GET /api/auth/me`,
  clears in the 401 a session cookie that opens no session (over, revoked), so the
  browser stops sending it: the ingress never reads a request carrying one as
  anonymous (G-774). Sign-in opens a session only for a request
  with `X-VisuaLex-Client: web` (answering the user, no tokens), otherwise the
  tokens as before. Routes: `POST /auth/logout`, `GET /auth/sessions`,
  `DELETE /auth/sessions/:id`, `POST /auth/logout-all`. What ends sessions
  (D3): one's own password change (all but the one in use), the
  administrator's reset and `db:reset-admin` (all, and every OAuth grant
  revoked), a deactivation (all), account deletion (cascade).
- `src/middleware/csrfGuard.ts` — on `/api` after `delegatedAuth`: a
  POST/PUT/PATCH/DELETE that carries the session cookie or the web header must
  carry `X-VisuaLex-Client: web` and, when an `Origin` is present, one in
  `ALLOWED_ORIGINS` or the request's own host; otherwise **403**
  `code: "csrf_refused"`. Exempt: exchanged tokens, `/api/merlt/internal/*`,
  and (until step 3) a Bearer token or a request with neither cookie nor
  header. The scraping gate applies the same rule to a cookie-authenticated
  write named by `X-Forwarded-Method`. In tests, `authHeader` sends the cookie
  and the header; `bearerHeader` the old JWT; `cookieOnly` the cookie alone.
- `src/middleware/auth.ts` — `authenticate` answers **401** only when the
  session is over: no token, a token that does not verify, the wrong type, a
  missing or disabled user. When it cannot read the user (the database is
  unreachable) it answers **503**: the web client treats a 401 as "log out",
  so a 401 there logged every open tab out at each database hiccup.
  `tests/authUnavailable.test.ts` holds both sides.
- `src/middleware/scrapeGate.ts` — the handlers behind `GET /api/auth/verify`, the question
  the production ingress (Caddy `forward_auth`) puts to the server before it lets a scraping
  request through to the Python API. In order: a cap per address (`SCRAPE_IP_POINTS`, 1200 a
  minute: a flood with no token stops here), the desktop app's sources token (G-659, below), the norms without a
  login (G-774: a request with no credential at all — no Authorization header, no session cookie, valid or not —
  to a route of `ANONYMOUS_NORM_ROUTES`, the norms alone and not an act's tree or headings nor the stream, matched on
  the path exactly as written, `anonymousPath`; per address (an IPv6 one by its /64, `addressKey`), an article opened
  (`ANONYMOUS_READING_ROUTES`: `/fetch_article_text`, `/fetch_recitals`) is one reading per request — whatever range
  of articles its body names, which the gate cannot see (`forward_auth` sends no body) — against
  `SCRAPE_ANON_SHORT_POINTS` 60 in `SCRAPE_ANON_SHORT_WINDOW_SECONDS` 600 and `SCRAPE_ANON_DAY_POINTS` 300 a day —
  «una lettura è un articolo aperto», Guglielmo 13/12 —, any other request one against `SCRAPE_ANON_OTHER_SHORT_POINTS`
  300 and `SCRAPE_ANON_OTHER_DAY_POINTS` 1500; then every such request together against `SCRAPE_ANON_GLOBAL_POINTS`
  3000 in the short window; over any a `429` with `code: 'anonymous_limit'`; a limiter that fails shuts it, `503`;
  `SCRAPE_ANON_SHORT_POINTS=0` turns it off; decisions, PDF, document analysis, Brocardi and MERL-T stay behind the
  login. Before the site opens to the public (attack review of core #905): the address behind the ingress must be the
  client's for IPv6 too (the docker-proxy); a reading without a login must be one article (the gate answers with a
  header the ingress copies to the scrapers, after dropping any the client sent, and `fetch_article_text` refuses a
  range or a list under it: `infra/`, to reserve); and `/fetch_tree` and `/fetch_rubriche` would need their address
  checked before they could join), `authenticate`, the user's quota
  (`SCRAPE_QUOTA_POINTS`, 300 points per `SCRAPE_QUOTA_WINDOW_SECONDS`, charged by the route
  the ingress names in `X-Forwarded-Uri`: an export 20, a stream 3, a whole act 5, the
  detailed health page 5, a decision lookup 2, a batch of norm readings
  (`/parse_query_batch`, up to 200 strings) 3, a batch of link addresses (`/fetch_norm_links`,
  up to 200 norms of 30 acts, which reaches Normattiva) 5, anything else 1), then `204`. A `401` or `429`
  (with `Retry-After`) goes back to the browser as it is. Mounted **before** the general
  limiter in `app.ts` on purpose: it has limits of its own, and reading many articles must
  not spend the quota of every other call. Both caps count over
  `SCRAPE_QUOTA_WINDOW_SECONDS`. Limiter errors fail open, authentication never does.
- **The OAuth 2.1 authorization server** (MCP spike; spec
  `docs/superpowers/specs/2026-10-02-mcp-spike-design.md`), `src/oauth/` and
  `routes/oauth.ts`, mounted at the root **before** the general limiter and the
  body parsers: `/.well-known/oauth-authorization-server`, `/oauth/register`,
  `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, `/oauth/introspect`.
  Built on the MCP SDK's handlers one by one (pinned 1.32.0), not its
  `mcpAuthRouter`, whose metadata puts the endpoints at the root and knows no
  token exchange; the metadata is ours (`oauth/metadata.ts`) and `iss` equals
  its `issuer` character for character. Every redirect `/oauth/authorize` sends to a client carries `iss`, errors
  included (RFC 9207; a client of MCP 2026-07-28 rejects a response without it): the SDK's handler writes some
  redirects by itself, without it, so `oauth/issRedirect.ts` sits in front of that handler and adds it to whatever is
  redirected; the redirect to the consent page is not an authorization response and goes through `redirectToOwnPage`.
  A redirect URI `oauth/redirectUri.ts` refuses is never followed: `refuseUnregisteredRedirect` (`oauth/authorize.ts`)
  applies the rule before the SDK's handler and answers 400; a `client_id` or `redirect_uri` that is not one string
  (a parameter given twice is an array) is refused there before anything is compared, and the rule itself compares
  only a string. The SDK compares more loosely (the port free on a
  loopback host over any scheme; a fragment and credentials not looked at) and, for a request of the wrong shape,
  redirects by itself before `beginAuthorization` runs; that one checks again and answers, never throws (a throw from
  the provider becomes a redirect too). The route's limit is the SDK's, taken out of its handler (`rateLimit: false`)
  and put first, so that nothing reads the database before it (it therefore also counts what the SDK used to refuse
  before counting: other methods, a body it cannot parse). Registration makes every client public
  (no secret, whatever it asked) and accepts only loopback redirect URIs and
  the `OAUTH_ALLOWED_REDIRECT_URIS` allow-list, at most five; on a loopback
  address only the port may differ (`oauth/redirectUri.ts`). `/oauth/authorize`
  never issues a code: it stores an `OAuthAuthorizationRequest` (ten minutes)
  and redirects to the web consent page, so calling it twice is harmless. The
  consent page uses `routes/oauthAccount.ts` (`/api/oauth`, user session): the
  first user who opens a request claims it; the decision is single use and
  issues a 60-second code bound to client, redirect, challenge and resource.
  Codes and tokens are stored only as SHA-256. Access tokens last 8 hours,
  refresh tokens 30 days and rotate; a replayed code revokes its chain, a
  replayed refresh token the whole grant, except a retry within 30 s (`GRACE_MS` in `oauth/tokens.ts`, the Security
  BCP's grace): the immediately previous refresh token, same client, grant and resource and no other scope, gets the
  same new pair again, and only while that pair's refresh token is still current (one entry per chain, replaced at
  each rotation: a token from two rotations back is a replay). Two presentations of one token at the same moment are
  still a replay that revokes (finding 1b of the PR #53 review): the grace answers only a retry after the rotation. The pair is held in this process's memory only (at most
  1000, each for 30 s); a restart or a second instance remembers nothing and revokes, the safe side. Revoking (RFC 7009) a desktop app's refresh token
  revokes its whole grant, so signing out of the app removes the device from «App collegate»; an MCP client's still
  takes its chain only. Introspection answers only the MCP
  server's credential (`mcp-omnilex`, HTTP Basic, `OAUTH_MCP_CLIENT_SECRET`).
  `GET`/`DELETE /api/oauth/grants` list and revoke the user's connected
  applications. `GET /api/oauth/connection` gives the «Collega un'app AI» page the MCP
  address (`OAUTH_MCP_RESOURCE`; null in production when it is a loopback address, the
  compose default of a stack without `MCP_PUBLIC_URL`) and every scope worded as the
  consent page words it (`SCOPE_LABELS`); session only, like every `/api/oauth` route but
  the quota. Housekeeping (`oauth/sweep.ts`) runs, awaited, on registration
  at most every ten minutes: never fire-and-forget it, a background sweep
  deadlocked the test suite's TRUNCATE (the suite now empties tables with DELETEs, which
  take no table lock but still wait on the rows a write in flight holds, and can deadlock
  with it; a write that commits after its table's DELETE leaves a row for the next test).
- **CIMD clients** (MCP 2026-07-28; spec `docs/superpowers/specs/2026-12-05-mcp-2026-07-28-design.md` §5;
  `src/oauth/cimd/`). A client may identify itself by the HTTPS address of its metadata document instead of
  registering; the server fetches that address on a stranger's word, so **this is a server-side request forgery
  surface, and every rule below is a limit on it: loosening one is a security decision.** Behind
  `OAUTH_CIMD_ENABLED` (off unless `true`: off, such a client does not exist on `/oauth/authorize` and the metadata
  says `client_id_metadata_document_supported: false`; clients already stored keep their grants). **Only
  `/oauth/authorize` fetches** (the endpoint itself, not a path under it), in `cimdClients` (`resolver.ts`),
  mounted after the route's limit and before anything looks the client up; the token and revocation endpoints read
  the stored row, so a refresh never depends on the client's host. **Only listed hosts** (decision D2 (b), 21 Dec
  2026): `OAUTH_CIMD_HOSTS`, exact names, default `DEFAULT_CIMD_HOSTS` in `config.ts` (Claude, VS Code, ChatGPT);
  an identifier on another host is refused in `url.ts` before any fetch (`host_not_listed`), so nobody can spend
  the fetches; `*` reads any public host (D2 (a)).
  - *The identifier* (`url.ts`): `https`, no credentials, port, query or fragment, a path, a public DNS name (never
    an address in any notation, a single label, a special-use name, or one of this server's own hosts), at most 512
    characters, and written exactly as the parser writes it back.
  - *The name's addresses* (`dns.ts`, `address.ts`): asked of the DNS from the event loop with a `Resolver`, both
    families, the name as it is with its final dot. **Never `dns.lookup`**: `getaddrinfo` runs on libuv's four
    threads and cannot be interrupted (a few names whose DNS never answers would stall file reads and the server's
    own connections), and it reads `/etc/hosts` and adds the network's search domains. The look-up is cancelled at
    the fetch's deadline. The name is refused unless **every** address is public (IPv4: every special-use block out;
    IPv6: only 2000::/3 less the blocks set apart inside it); a family that could not be asked leaves the name
    unresolved.
  - *The fetch* (`fetch.ts`): the connection goes to the addresses just checked (the socket's `lookup` is pinned to
    them, and Node tries each in turn), with the name kept for TLS; no redirect is followed; `GET`, `Accept:
    application/json`, nothing of the user; only a 200 with a JSON media type, not encoded; 5 kB read, 5 seconds for
    everything; not at all when `NODE_TLS_REJECT_UNAUTHORIZED=0`; it never throws. Nothing else is ever fetched (no
    `logo_uri`, no `jwks_uri`).
  - *The document* (`document.ts`): `client_id` exactly the address; one to five redirect URIs under
    `isRegistrableRedirectUri` (CIMD does not widen where a code may be sent); a name, required and cleaned; a public
    client (`none`), no secret, the authorization code flow; nothing else is kept, in particular not `software_id`,
    so a CIMD client is never the desktop app.
  - *What is kept* (`resolver.ts`): what is accepted becomes an `oauth_clients` row whose id is the address (no
    migration), fresh for the document's `Cache-Control` `max-age` between 5 minutes and 24 hours; a failure is
    never kept as an answer. Storing a document runs the sweep (`sweepAtMostEvery`), as registration does: once
    clients prefer their document nobody registers, and nothing else would run it. A CIMD row with no grant and no
    request under way is swept after an hour (`sweep.ts`; it is a copy of a document read again at the next sign-in,
    and anyone who publishes documents can have rows made); a row is never deleted otherwise (its grants would go
    with it).
  - *The limits*, counted in this process: one fetch for requests arriving together; at most 6 a minute towards one
    host and 30 in all; at most 3 a minute caused by one address for identifiers never accepted here; after a
    failure the same identifier is not fetched again for 30 seconds. They bound what a stranger can make the server
    do; they are also a lever to hold a client back, so **a client read well within the last 24 hours keeps signing
    in on its stored row when its document cannot be read now** (its host down, a limit met; the draft's §6.1), and
    is logged as `stale`. Not after its document was read and refused. What remains: sign-ins of clients never seen
    here can be held back by whoever spends the fetches.
  - *The answers*: a document that cannot be read or is refused ends the request, 503 or 400, never a redirect to
    the client. The log has the host and the reason's code; the answer never says why a fetch was refused, and a
    name that resolves to an address that is not public is answered exactly as one that does not resolve (the
    difference would say which names exist on the network the server sits in).
  - *The consent*: the request carries `client.idHost` (the document's host, null for a registered client) and
    `client.loopbackRedirect` (this request goes back to this computer); `GET /api/oauth/grants` carries `idHost`. A
    pending request whose redirect is no longer among the client's (its document changed meanwhile) can neither be
    shown nor approved (410). Client names are cleaned of every control and format character (`cleanClientName`).
  - Tests script the DNS, the resolver and the connection (`tests/oauth/cimd/`; `dns.test.ts` runs a DNS server on
    the test machine): none reaches the network.
- **The desktop app's sources token** (G-659; spec
  `docs/superpowers/specs/2026-12-03-desktop-sources-token-design.md`). The app registers one client per device
  (RFC 7591, `software_id` `it.lexcraft.app`, a neutral `client_name`, «LexCraft — Mac», with no computer name and no
  system version: G-679, D5; the lawyer may name the device on the consent page, `deviceName` in the decision, cleaned
  as a registration's name and ignored for any other client), only with
  `http://127.0.0.1` redirects. Its one resource is `OAUTH_SOURCES_RESOURCE` (default `{issuer}/sources`) and its one
  scope `sources:read`; neither is offered to MCP clients, nor listed in `scopes_supported`, and the app may not ask
  for the MCP resource. Its access token lives ten minutes (the refresh token rotates as every other). It is accepted
  in two places, both read by `desktopToken` (`middleware/desktopToken.ts`) for one scope: `GET /api/auth/verify`
  with `sources:read` (`desktopSourcesToken` in `middleware/scrapeGate.ts`), then the quota applies; and, with
  `community:read` (G-659, glosse (b), asked by the app besides the sources), the community's readings
  `GET /api/article-discussions`, `/passages`, `/feed` (G-677) and `/:threadId` (mounted in `app.ts`
  before the general limiter, so it counts per user). **Publishing** (G-850, spec
  `docs/superpowers/specs/2026-12-22-app-community-writes-design.md`) is a third scope, `community:write`, on five POST
  routes (`DESKTOP_COMMUNITY_WRITE`): granted only by the box of the consent page, whose words the owner approved one by
  one (`oauth/communityConsent.ts`: a change needs a new approval and a new version), never merged from an earlier grant,
  read live on the grant at each use (403 `community_write_required`), and given back by the app itself with
  `POST /api/oauth/desktop/withdraw-community`. On the app's local server the writes have a door of their own
  (`local/communityWrites.ts`, on the window's port only: never the AI channel's nor the internal listener's), which
  sends the named fields of `WRITES` and nothing else, never queues and never sends twice; the withdrawal is kept there
  too (`local/communityPermission.ts`). All of it exists only for a shell that sets `LEXCRAFT_COMMUNITY_WRITE=1`;
  introspection calls it inactive and the token exchange refuses it. `tests/oauth/desktopSources.test.ts` walks every
  route of the app and checks the token gets there what a made-up token gets. Of a desktop connection the server
  keeps that it exists and its last use (written at most every five minutes), never what it searched; the over-quota
  warning logs the route without its query. `req.authClient` says which kind of client made a request (`web`,
  `desktop`, `mcp`, `token`), set only by the middleware that authenticated it. `GET /api/oauth/grants` gives each
  connection its `kind` (`desktop` or `mcp`), and so does the consent request.
- **Exchanged tokens: how the MCP server acts for a user** (spec section 5).
  `grant_type=urn:ietf:params:oauth:grant-type:token-exchange` on
  `/oauth/token` (`oauth/exchange.ts`), for `mcp-omnilex` only: the client's
  access token becomes a two-minute HS256 JWT (audience the API, `act` =
  `mcp-omnilex`, the grant, a scope within the subject's) signed with
  `OAUTH_DELEGATION_SECRET`, which must differ from `JWT_SECRET`.
  `middleware/delegated.ts` (`delegatedAuth`, on `/api` **before** the general
  limiter, so the MCP server's calls count per user) recognises it by its
  `act` claim, verifies it strictly, and holds it to `oauth/delegatedRoutes.ts`
  — default deny: any route outside the table is 403, a missing scope 403
  `insufficient_scope` — to a live grant and an active user, and to the daily
  quota (points by route, `OAUTH_DAILY_POINTS`; and named daily counters,
  `DELEGATED_COUNTERS`: 10 dossiers created, 100 notes, 20 deletions, 100
  cards, 100 glosses proposed on passages (the counter `passage`), 200 pages of an entry's text, 3 courses, 40 modules and exams; an entry may also need a second
  scope, `alsoScope`). A delegated POST must be JSON (415): the weight is read from the body
  before the app's parsers run. A refused call (4xx/5xx) gives back its points
  and the counter it spent; a route may give back part of both on a 200 (`res.locals.delegatedRefund`,
  `res.locals.delegatedCounterRefund`). **Study dossiers only** (T170, spec `2026-12-13-mcp-web-app-design.md`): a
  delegated `POST /dossiers` whose `kind` is not `studio` is 403 `practice_in_app` (`PRACTICES_IN_APP`), a delegated
  call under `/dossiers/:id` on a dossier of another kind is the route's own 404, and `listDossiers` lists only
  `studio` to a delegated caller: the practices are the desktop app's, whose MCP reaches them through the local
  channel. Then it sets `req.user` and `req.delegation`, and `authenticate` lets
  the request through; nothing else sets `req.delegation`. **Adding a route to
  the table is a security decision**: every entry is reachable by any MCP
  client the user connected. None updates or moves, and none deletes for
  good: the three trash routes (below) move rows to a trash only the user's
  session restores or empties.
  `GET /api/oauth/quota` reports what is left (`{ points, counters }`).
- **The practices stay in the app: the web session** (G-800, the owner, 14 December 2026: «Sì, anche nel server»;
  `middleware/practiceGate.ts`; nothing filtered in `LEXCRAFT_MODE=local`). Online the user's own session sees what a
  connected application sees: the list holds study dossiers only, and every route under `/api/dossiers/:id` answers a
  practice with its own 404. `practiceGate` runs after `authenticate` with no path in `routes/dossiers.ts`, which
  `app.ts` mounts on `/api` before the other routers with such routes (the assistant's proposals and passages, the
  trash): it reads `baseUrl` + `path` without regard to case and decodes the id, as Express routes it (`/api/Dossiers/
  %70…` is that dossier). A new dossier with no kind is `studio`; a body asking for `lavoro` is 403 `practice_in_app`
  (`refusePracticeKind`, in the controller). A practice is no target of a move, a restore, a publication or an act's
  file (`reachableDossiers` in the query); the tasks and the acts filed under one are left out of every list and
  answered 404 (`reachableFiled`); the trash neither lists, restores nor empties a practice or the entries taken from
  one (`hiddenTrashEntries`; a dossier trashed before kinds counts as a practice). Nothing is deleted: the rows stay,
  unread, and still count in the caps (`dossierCaps`, the 500 acts). `GET /auth/export` keeps them: art. 15 GDPR asks
  for all the server holds (decided 14 December 2026).
- **The Massimario's volumes for a connected application** (`routes/rassegneVolumi.ts`, design
  `docs/superpowers/specs/2026-12-12-massimario-volumes-design.md` §8; G-749): `POST /api/rassegne/volumi` `{}`,
  `/api/rassegne/indice` `{volume}`, `/api/rassegne/capitolo` `{volume, sezione}` pass the Python API's three readings
  on (`postLegalApi`), since the MCP server never reaches the Python API (D-037). Behind `authenticate`; the body a JSON
  object holding only those whole numbers (else 400 `richiesta_non_valida`, nothing sent up); the API's answer as it
  gives it, its 404 with its reason as `error`, 503 `rassegne_non_disponibili` for the store or the API down (and in
  the desktop's local mode, which reaches no source). Delegated under `dossier:read`, one point a call, no counter.
  Nothing of what is read is logged, no event recorded (G-748). Tests: `tests/rassegne/volumiRoutes.test.ts`.
- **Provenance and notes** (MCP second round; spec
  `docs/superpowers/specs/2026-10-04-mcp-second-round-design.md` §5). Dossiers
  and items carry `created_by_client_id`/`_name`: the connected application
  that created the row, set by `provenanceFromRequest` from `req.delegation`
  and never from a body; answered as `created_by: { clientName } | null`.
  Every dossier and item answer goes through `serializeDossier`/`serializeItem`
  in `dossierController.ts`: add a field there, not in a route.
  Caps (G-576, `utils/dossierCaps.ts`): 500 dossiers per account, 2,000 entries per
  dossier, 10,000 entries in all per account. Every path that creates dossiers or
  entries calls `assertDossierRoom` first in its transaction (it locks the account's
  row, as the Atti do): create, add an entry, notes, norms, decisions, move, the study
  import (and the Forum download and environment recovery through it), a taken
  suggestion, and both trash restores. A refusal is 409 with an Italian `detail` that
  names the cap and `error` `dossier_limit`, `dossier_items_limit` or
  `account_items_limit`. A new creation path must call it too.
  `POST /dossiers/:id/items/bulk { items }` (G-595) takes a dossier's entries in one
  request: up to 2,000 entries and 8 MB (its own JSON parser in `app.ts`, under the
  ingress's 10 MB). One transaction; each entry is checked as `POST /items` checks it
  (`prepareItem`), the caps once (`itemRoom`): what fits goes in, in order, the rest is
  listed. The answer is `{ entered, total, items, refused: [{ index, error, detail }] }`
  with the single route's code and sentence per refused entry (`validationDetail` for a
  schema error; `invalid` where the single route answers no code), and each created
  entry carries its `index` in the request. It costs one write plus one per 50 entries past the first 50
  (`chargeWrites`). Session only.
  A dossier has a `kind`, `lavoro` (a practice: it may hold a client's data; the default, and
  what every dossier older than the column became) or `studio` (a topic studied: a dossier
  taken from a Forum suggestion is one); `POST`/`PUT /dossiers` take it. Each dossier answer
  carries `published` — its copy in the Forum (`SharedEnvironment.sourceDossierId`, unique,
  `SET NULL`): `{ shared_environment_id, version, is_active, updated_at }` or null; the link is
  the owner's alone and never part of the Forum's content. A dossier in the trash keeps its kind,
  and its copy stays published, linked again on restore if still the user's and unlinked (spec
  `docs/superpowers/specs/2026-10-13-environments-into-forum-design.md`).
  `POST /api/dossiers/:id/notes` `{ text, aboutItemId? }` (user session and
  exchanged tokens with `dossier:write`): plain text, 1–4,000 characters; with
  `aboutItemId` the note is about a norm entry of the same dossier as a whole
  (`about_item_id`, no foreign key), never a passage of its text (root rule 23).
  A note moved to another dossier loses its `about_item_id`; a client treats one
  that points outside its dossier as a plain note. `PUT /api/dossiers/:id/items/:itemId`
  `{ aboutItemId: id | null }` reattaches or detaches a note (only a note; user
  session only, the route is not in the delegated table). An undone removal on the
  web no longer needs it: the trash restores an entry with its own id (question 181).
  `assertArticleOfDossier` is the one check behind both routes.
- **D7b: passages and notes an assistant proposes, validated by hand; D8: glosses in place of the passages** (spec
  `docs/superpowers/specs/2026-10-23-mcp-next-tools-design.md` §8, as its first cut revised it on
  25 October 2026; migration `20261027100000_assistant_proposed_marks`; D8: `docs/superpowers/specs/2026-10-29-d8-glosses-design.md`,
  migration `20261030100000_assistant_glosses`). **Since D8 no application proposes coloured passages**: highlighting is
  the user's gesture (owners, 29 October 2026). `POST /dossiers/:id/items/:itemId/passages` answers **410** with the reason
  in Italian, whatever it is sent and with either switch, and reads and stores nothing (kept in the delegated table at one
  point, given back, so an application is told in words rather than with a bare 403). The coloured proposals saved before
  stay as they are: readable, validatable, movable and removable through the web app's routes below, never converted. Their
  colours meant (owner, 25 October 2026) `giallo` the central point, `verde` a condition or a premise, `blu` a definition or
  an exception. **A gloss** is a `Highlight` of `kind` `gloss` (every other row is a `mark`): an assistant's note on a
  passage, with **no colour** (`color` null; the migration's CHECKs: a mark has a colour and a gloss none; a gloss has a
  connection, a state and a shown note that is not empty), anchored by `(startOffset, text)` as every highlight (root rule
  23), with the same original position, boundary move and note states as a proposal. The general gloss on a norm is the
  dossier note about the whole article (`POST /dossiers/:id/notes` with `aboutItemId`), unchanged. Two runtime switches
  (`assistant/switches.ts`, table `app_switches`, a missing row is off, except in the desktop app's local mode, where these two read on, as online (G-839), and a row still wins; `GET /api/features` is public, mounted before every
  limiter, and answers `{ assistantPassages, assistantGlosses, lingoCourses, lingoTraces, articleParts }` from five seconds' memory, which an admin's change clears;
  an admin switches them with `PUT /api/admin/switches/:key { enabled }`): `assistant_passages` is the web app's side (off,
  its routes below answer 404 and the dossier answers carry no state); `assistant_glosses` is the connected application's
  side of glosses (off, the glosses route answers 404 and the MCP does not list `lexcraft_glossa_voce`). An entry's text is
  behind no switch: it is how an application quotes it verbatim (G-372). The glosses route needs **both** switches (a
  gloss written while the web's side is off is one the user could neither see nor remove). The web shows
  glosses as cards and on the blocks' signs, never as a coloured mark. `article_parts` (G-387 (a),
  spec 2026-10-29): a part of an article Normattiva splits as an entry of its own; on, a reference's comma reaches the
  API and the part that holds it is stored (`parte`, below); off, the article is stored as before. Switched on only once
  the web opens parts (3c).
  **The connected application's side** (`routes/assistantPassages.ts`, in the delegated
  table): `GET /dossiers/:id/items/:itemId/text?parte=` (`dossier:text`, a point and a page of the
  counter `text`) gives a norm's or a decision's text in pages of 20,000 characters cut at a line end,
  `in_vigore`, for a norm Normattiva's update notes after `testo` on every page (G-386: `note_aggiornamento`, the Python
  API's list, unless the text already holds them, `note_nel_testo`; `avviso_note` «note di aggiornamento non lette:
  verificare su Normattiva» when some could not be read; `assistant/entryText.ts` `updateNotesOf`, a malformed note
  counted as not read), `avviso_testo_parziale` when the text is one part of an article Normattiva splits («testo
  parziale: commi 1-100 di 1364 (diviso in 14 parti)», G-387, `partialNoticeOf`; for a part stored as an entry, the part
  served: «commi 701-800 di 1364»), and the glosses this application proposed still `proposed`, as the model wrote them (`glosse: [{ testo,
  nota }]`; never the user's marks, a saved coloured proposal, a state, a comment, an edit or moved boundaries);
  `POST /dossiers/:id/items/:itemId/glosses { glosse }` (`dossier:write` **and** `dossier:text`, an exchanged token only;
  1–10 glosses `{ testo 15–2000, nota 1–1500 UTF-16 units, prima?, dopo? }`, no colour, two points and one of the counter
  `passage` each, the refused ones given back) finds each quote in the text the reader
  reads (`assistant/locateQuote.ts`: whitespace runs match whitespace runs or nothing, every other
  character as written; `prima`/`dopo` choose among occurrences), stores the projection's own slice at
  its offset (root rule 23), and answers one outcome per gloss (`proposta` with its id, or `rifiutata` with the reason; no
  text). A gloss repeats only the same application's gloss where the model put it (never another application's: the answer
  must not tell what it glossed); a user's mark or a saved coloured proposal on the same words
  stays beside it, unread. The text is fetched once per call
  from the Python API as the web fetches it (a text marked `text_source: "akn"`, scan A.7, is
  `TextUnavailable`: anchors in it would not land) (`assistant/entryText.ts`: ports of `buildItemKey`,
  `uniqueArticleIdFromNorma`, the body of `fetchArticleForNorma`, `describeVersion`'s `readOnly`,
  `decisionProjection`, pinned to cases the web shares, so neither side imports the other:
  `tests/assistant/entryText.test.ts` reads `conventions/sources/norm-keys.json`, and
  `ruleTwentyThree.test.ts` checks that `conventions/contract/anchors.json` is what the server computes from its
  frozen texts (`tests/assistant/anchorsContract.ts`; the web's `anchorsContract.test.ts` draws each passage there);
  a part of a split article, `parte` in the content, is read as that part and keyed with one more
  segment, `…--1--c701-800` and `1~c701-800`, as the spec says the web writes it from 3c; a part the article no
  longer has (Normattiva split it again, G-389 Q3) is a 400 in the API's words, never a 503 to try again; every
  reader takes `parte` through `norms/parts.ts` `partOf` (the API's shape, «701-800»); the watcher reads a
  watched part as that part; a Forum proposal keeps a `parte` of the form «701-800»; LingoLex anchors and the
  MERL-T graph keep the article, one per article, G-389 Q4); a text the reader shows read-only is refused (400), an article or a decision the source says is
  not there is a 400, a source that cannot answer now is a 503, an entry changed while its text was read a 409.
  The dossier's row lock holds at most 30 open proposals per entry, glosses and saved marks together (a mark with no note,
  or a note not validated). **A proposal** (a saved coloured mark or a gloss) is a `Highlight` with the connection's mark,
  its entry (`dossier_item_id`, no foreign key), where the model put it (`assistant_text`,
  `assistant_start_offset`, never changed) and, with a note, the model's original (`assistant_note`,
  never changed; `note` is the one shown), its state (`note_state`: `proposed`, `validated`, `review`)
  and the review comment (kept after the state changes, for the second cut). The state belongs to the
  note: a mark with no note has none. **An assistant's row shows only on its entry, in every state**:
  `GET /highlights` and the generic `PUT`/`DELETE /highlights/:id` leave out every row with a
  connection, so Study Mode, the Forum, environments and the PDF never receive one. **The web app's
  side** (`routes/assistantProposals.ts`, session only): `GET …/items/:itemId/proposals` (each with its `kind`; a gloss's
  `color` is null), `PUT
  …/proposals/:pid/state { state, comment? }` (comment ≤ 500, read only with `review`), `PUT
  …/proposals/:pid/note { text }` (stamps the edit and validates; a mark's note may be emptied, a gloss's may not: 400),
  `PUT …/proposals/:pid/range {
  startOffset, text }` (the user's new boundaries, not checked against the source, as the user's own
  highlights; the state never changes) and `DELETE …/proposals/:pid` (for good: the web delays it behind
  «Annulla»). A note entry an assistant writes (`POST /dossiers/:id/notes` through an exchanged token)
  has the same three states on `dossier_items` (`PUT …/items/:itemId/state`, `PUT …/items/:itemId/text`;
  the generic item `PUT` never changes an assistant's note's text or state: the web sends the content back
  with a star); the migration made every older one `proposed`, and one in the trash then comes back so. Every
  item answer of the user's session carries `assistant_notes` (a norm's or decision's counts by state, glosses included,
  for the light on its row) and `assistant_note` (a note entry's state), both null for an exchanged token
  and with `assistant_passages` off. The trash takes an entry's proposals and glosses with it (`proposals` in the payload)
  and brings them back with their ids, kind and state (a payload stored before D8 has no kind: a mark).
  `assistant_note_versions` is for the second cut (the
  versions an assistant replaced); nothing writes it yet. The scope `dossier:text` is worded on the
  consent page and in «Applicazioni collegate» (`SCOPE_LABELS`): the texts of norms and decisions and, since G-381 (b)
  (owners, 29 October 2026), the user's notes, and since LC56 (16 November 2026) the text of the acts uploaded to a
  case. **A note's content reaches a connected application only** through a token
  with `dossier:text` whose grant was approved with those words: approving a request for `dossier:text` stores
  `TEXT_CONSENT_VERSION` (`oauth/config.ts`, now 2) on the grant (`oauth_grants.text_consent_version`), `delegatedAuth`
  reads it live into `req.delegation.readsNotes` (version ≥ 1, `NOTES_CONSENT_VERSION`) and `readsActs` (≥ 2: the
  act text route answers a lower one 403 «… va ricollegata: il permesso «Leggere i testi» ora comprende anche gli
  atti.»), and `serializeItem` answers a note's `content` null otherwise (a
  norm's or a decision's never). The migration gave version 1 to the grants that already held `dossier:text` (G-385,
  owners, 29 October 2026: no active users yet); widening the words means raising the version, and a grant with a lower
  one reads no note until the user connects again. A grant made before `dossier:text` existed has it only
  once the user connects again.
- **Recitals in a dossier** (spec `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §6, G-538): a
  recital of an EU regulation or directive is a `norm` item whose content has the key `considerando`, with no
  kind of its own and no migration. The key decides: such a content is checked by `schemas/recitalEntry.ts`
  (the act's type, number and date, the recital's number, the web's star; anything else refused,
  `numero_articolo` first; cases shared with the web in `conventions/sources/recital-entries.json`) on
  `POST /items` and `PUT /items/:itemId`, and titled with its citation («considerando 26, reg. (UE)
  2016/679», `norms/recital.ts`); a PUT never turns an article into a recital or back. Every reader of a
  `norm` item reads the key (§6.3 of the spec): `citeStoredItem` cites it; `rebuildNormEntry` keeps it for
  published content (environments, the study import, the recovery, «Aggiungi ai miei dossier»); Forum
  suggestions and course citations refuse it in words; the assistant's text (`RecitalHasNoText`), the
  add-by-reference route and the saved-norm watcher leave it out. Marks on a recital use its identity
  `celex:32016R0679~rct26` as `normaKey`, with an empty `articleId`.
- **Decisions in a dossier**: an item may be `sentenza`: a court decision's
  identity and a label, never its text. The courts are the Cassazione, the Corte costituzionale
  and the two courts of the Union, named by their case (`norms/euCourts.ts`: a number of at most
  four digits, the formation as the source names it, `data_decisione`, `cause_riunite`; design
  `docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md` §3), and the
  Consiglio di Stato, the C.G.A.R.S. and the TAR (`norms/adminCourts.ts`: `provvedimento`, the kind,
  required and part of the key; a TAR's `sede`, one of the 29 of `conventions/sources/tar-seats.json`,
  of which `SEATS` is a copy pinned by `tests/norms/adminCourts.test.ts`; numbers to 99999, years from
  1990; design `docs/superpowers/specs/2026-10-12-administrative-courts-design.md`), and the European
  Court of Human Rights (`norms/eduCourt.ts`: `corte_edu`, `numero` and `anno` the first application's,
  `data` the day of the judgment, required and part of the key `corte_edu:43517:2009:2013-01-08`; the
  formation, the joined applications as «43517/09»; and the case's name `parti` (G-745), which is the
  source's and never a client's: `withoutClientName` drops it from every request and from every entry
  rebuilt from someone else's data, `norms/eduSourceName.ts` reads it from the reader's answer when the
  single add or an update writes (an update keeps the stored one for the same judgment; the bulk asks
  nothing and writes none), `/decisions` takes it from the answer it has already read, and
  `eduLabelName` is the one gate: letters, digits, spaces and `. ' ’ - , & ( )`, at most 120
  characters, a «c.» between two words, else the name is left out. The label is
  «Corte EDU, sez. II, sent. 8 gennaio 2013, Torreggiani e altri c. Italia, ric. n. 43517/09 e altri», the
  short one has no name; design `docs/superpowers/specs/2026-12-12-ecthr-reader-design.md` §3.2). Its content is checked by
  `schemas/decisionItem.ts` (unknown keys refused) when an item is added and
  when a decision's content is updated; it must stay aligned with the web's
  `parseSentenzaContent`, so change both together. The item's `title` follows
  `etichetta`, a copy of the decision's citation that every write recomputes on the
  server from the identity and the attributes (`withDecisionLabel`, source convention D9),
  whatever the client sent; reading writes nothing. A Forum proposal of a dossier is someone else's data, and its entries end up
  cited to the owner (the web, the MCP reads and deletion dialog): every entry is rebuilt
  from closed values when the proposal is stored and again when it is taken
  (`utils/suggestionEntries.ts`) — a norm through `schemas/normEntry.ts` (an act type the
  convention's tables know; an article's suffix one of the printed ordinals, an annex a number,
  a Roman numeral or a letter, fixed forms for number, date and version; the
  sources' addresses kept only when they are Normattiva's or EUR-Lex's; unknown keys dropped),
  a decision through the item schema with its label recomputed. One refused entry refuses the
  proposal whole, with an Italian 400 naming the entry, the field and why; nothing applied.
- **Measures of the authorities in a dossier** (design
  `docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md` §7): an item may be
  `provvedimento`, a measure of the Garante privacy or of CONSOB: its identity and a label, never
  its text. `norms/measures.ts` holds the identity (the authority, CONSOB's kind, the date, the
  number as a string; a document with no number by what opens it and its day, G-752 and G-753: a
  Garante document by its web document number, a CONSOB one by its page and `genere`), the key
  (`garante_privacy:2023-03-30:112`, `consob:delibera:2025-07-02:23623`,
  `garante_privacy:docweb:1712680`, `consob:pagina:<page>`) and the two labels, pinned to the golden file's `measures` by
  `tests/norms/measures.test.ts`; the Python API holds the same identity
  (`services/authorities/model.py`). Its content is checked by `schemas/measureItem.ts` (unknown keys
  refused) when an item is added and when its content is updated: the identity, the Garante's
  `docweb` or CONSOB's `pagina` and `data_pubblicazione`, `etichetta`. **The source's own title is
  never stored** (it names the persons a measure concerns, and a dossier's content reaches the
  mirror and the MCP dialogs), nor the portal's kind (an open list). `title` follows `etichetta`,
  recomputed on every write (`withMeasureLabel`), and `citeStoredItem` cites a stored one from its
  identity (`citeStoredMeasure`). The published environments, the Forum proposals, the study
  import and the courses do not take a `provvedimento` yet: each refuses it in its own words (an
  unknown kind of entry), and the assistant's text routes read norms and decisions only. The web
  must know the type before this is released: until then it shows the entry as an empty note.
- **Deleting through a connected application, and the trash** (second-round
  spec §4.2–4.3). Scope `content:delete`: the consent page offers it apart and
  unticked, `PATCH /api/oauth/grants/:id {canDelete}` switches it, and
  introspection, the exchange and `delegatedAuth` read it **live from the
  grant** (`effectiveScopes`), so switching it off stops a token exchanged
  before; a deletion route also needs the read scope of what it deletes
  (`readScope` in the delegated table). `trash/trash.ts` copies the rows into
  `trash_entries` and deletes them in one transaction, the dossier row locked
  (`FOR UPDATE`; for the cards, `trashLingoCards` locks the author's rows in id order,
  so a `PATCH` in flight finishes before the payload is read and one that comes
  after finds no card): `POST /dossiers/:id/trash {itemIds, taskCount}` (the entries the user
  saw and the number of planner tasks the dialog told them, both required: a dossier that changed
  answers 409; every dossier answer carries `task_count` for that dialog, a count and never a title), `/dossiers/:id/trash-items`,
  `/lingo/cards/trash` — `/dossiers/:id/trash` is for exchanged tokens only; the
  card trash and `trash-items` are open to the web app too (a session's `trash-items` takes
  up to 5000 ids, an exchanged token's 1 to 50), and so are the web app's own deletions: `DELETE /dossiers/:id` moves
  the whole dossier there (owner, 13 October 2026, question 160: before, it was gone at
  once), whatever it holds (`trashDossier` with no `seen`; its planner tasks go with it in the
  payload, listed as `taskCount`, and come back on restore with their ids), answering
  `{ trashId, itemCount, taskCount }` for the page's «Annulla»; `DELETE /dossiers/:id/items/:itemId`
  moves that one entry (question 181, «ok come raccomandi»), answering
  `{ trashId, moved, notFound }`, as `trash-items` does for a selection: one trash entry per action,
  restored with the entries' ids, a note's `aboutItemId` and `createdBy`. Nothing the web app reaches
  deletes an entry for good any more. A deletion by the user's session is stored with no client,
  no name and no grant (`BY_THE_USER`, `DeletedBy` all null) and listed with
  `byApplication: false`, while one through a connected application is
  `byApplication: true` even when its name is unknown. `GET /api/trash`,
  `POST /api/trash/:id/restore {targetDossierId?}`, `DELETE /api/trash/:id` are the user's session's.
  Restore brings every column back with the original ids — for a card, also the author's
  review state and log (`LingoStatoRipasso`, `LingoRevisioneSRS`), which the card's deletion
  would otherwise cascade away; an entry from before carries none and restores as it was; entries 30 days,
  then swept (awaited, at most every ten minutes). A restore deletes its entry first and restores the
  payload that deletion returns: one purged, swept or restored meanwhile is waited for and answers 404,
  as a second restore does (two at once: 200 and 404); ids taken again (P2002) are a 409. A dossier's
  restore locks its published copy before the entry, the order of the admin's withdraw and republish
  (the copy, then the entry they rewrite), so the two never deadlock and a block written meanwhile
  comes back with the dossier. Entries restored into a dossier lock it, their own or the one the user
  picks: their own gone meanwhile answers the 409 that asks where, a picked one 404 `Dossier not found`. No route reachable by an
  exchanged token deletes for good.
- **`POST /api/dossiers/:id/norms`** — 1 to 50 references in free text
  (`norms/resolveReference.ts`): `parse_query`, then `fetch_norma_data` (the
  norm as the reader stores it; the `comma` or `parte` the parser reads is sent
  on only while `article_parts` is on, G-387 (a): then «art. 1, comma 773, l.
  296/2006» stores part 8, `parte: "701-800"`, an entry apart from its article
  (`normIdentity`), cited «art. 1, commi 701-800, l. 27 dicembre 2006, n. 296»;
  a comma the article does not have is `does_not_exist` in the API's words. Off,
  the article is stored as before), then existence once per act: the
  fingerprints for a single-part Normattiva act, the tree's (annex, article)
  pairs for an act with annexes, the article's own text for an EU act. Never
  the text alone for Normattiva: it answers a missing article with the act's
  art. 1 and a 200. A source that fails or answers 429 makes the reference
  `unavailable`, never "missing". Outcomes: `added`, `already_present`,
  `not_recognised`, `does_not_exist`, `ambiguous`, `unavailable`; the added
  ones in one transaction, after the dossier's last item. Each resolved
  reference's `display` is its citation (below), never Python's own label
  («Art. 3 — legge» named no act).
- **`POST /api/dossiers/:id/decisions`** — 1 to 10 court decisions in words
  (`norms/resolveDecisions.ts`; design
  `docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md` §2): the Python
  API's internal `/parse_decision` reads them in one call, then `/fetch_decision` confirms each,
  two at a time, within a 100-second budget for the whole call (`decisionLookup`; the MCP server
  waits 120, a cold Corte costituzionale lookup can take 240): past it a lookup is `unavailable`
  and nothing is stored for it. `postLegalApi` takes the budget's signal in place of its own
  30-second timeout. Outcomes: `added`, `already_present` (by the decision's key, against the
  dossier's `sentenza` items and earlier references: `POST /items` itself checks none),
  `not_recognised`, `court_not_supported` (with the `court` the words name), `ambiguous` (the
  candidates' citations in `detail`, and what to add: the archive, a TAR's seat or the kind; the same citations
  as a list in `candidates`, which the MCP's one-call dossier names, D8 S1), `does_not_exist` (`non_trovata` with motivo `inesistente`;
  a penal suggestion in `detail`), `unavailable` (the source down, a timeout, and `fuori_archivio`
  or `anno_parziale`, which the source cannot verify). Each stored decision is what the item
  schema admits, labelled by the server; `citation` names it in the answer, and a TAR read at a
  seat deduced from its region (D3) says which in `detail` («Sede dedotta dalla regione: Roma.»,
  the seat named from the identity, never from the notice's words). The same words may name a
  measure of an authority (design 2026-12-12 §7; one route and one MCP tool for both, the owner's
  decision of 13 October 2026): `/parse_decision` answers `provvedimento` for it, read before the
  authority's name that travels beside it, `/fetch_measure` confirms it at its source, and it is
  stored as a `provvedimento` item, told from the ones already kept by its key. One outcome is
  the measures' alone, `not_storable`: a document that bears neither a number nor a day (an FAQ),
  read and not kept. A measure the source does not show (`non_disponibile`) or could not check
  (`non_verificabile`) is `unavailable`, never `does_not_exist`. In the delegated
  table with `dossier:write`, two points per reference, the unverified ones given back.
- **`norms/citation.ts`** and **`norms/decisionCitation.ts`** — how the server names a
  source, in the source convention (spec
  `docs/superpowers/specs/2026-10-04-source-convention-design.md`, decided by the owner):
  `citeArticle` («art. 3, l. 31 dicembre 2012, n. 247», «art. 1284 c.c.», «art. 5, reg. (UE)
  2016/679», «art. 6, l. n. 184 del 1983»), `shortNorm` («art. 3 l. 247/2012»), `citeAct` (the
  act alone, without the article or the annex, carried as `act_citation` for a reader that
  names each act once above its articles; `citeArticle` is built on the same code, so the two
  cannot drift), `citeDecision` («Cass. civ., sez. un., sent. 6 dicembre 2024, n. 31310») and
  `shortDecision`. Dossier items carry `citeStoredItem` as `citation` — a norm's or a
  decision's, null for anything else — in every dossier answer and in the trash's list, and the
  MCP tools pass it on. The tables (`norms/actTypes.ts`) are a copy of the web app's
  `utils/sources/actTypes.ts`; the web app, the API and MERL-T write the same words with their
  own code. `tests/norms/sourcesGolden.test.ts` pins this copy to
  `conventions/sources/golden.json` and the codes table to the API's `map.py`: change the
  wording in the golden file and every copy together. A stored decision is cited only from the
  values the item schema admits, because the citation reaches the MCP confirmation dialog.
  The saved-norm notifications name the norm by its citation (`changeMessage`), the stored key
  only when the snapshot names no article.
- `src/middleware/errorHandler.ts` — the only place a status is decided for an
  unhandled throw. `AppError` carries its own, and an optional `code` answered as `error` beside the
  Italian `detail` (a stable name the web can act on, e.g. `own_contribution`); a Zod `ZodError` becomes **400**
  naming the offending fields; the JSON parser's own refusals (a malformed or too large body) keep
  their 4xx with a fixed `detail`, logged by type only — their error carries the raw body; everything
  else is a 500. Controllers therefore
  call `schema.parse()` and let it throw — 41 sites across 13 controllers — and
  must not catch it to hand-roll a status. The body is
  `{ detail: string, errors?: [{ field, message }] }`: `detail` stays a plain
  string because `services/api.ts` renders it straight to the user.
  The older controllers' free-text fields have a maximum length (`utils/bodyLimits.ts`: `boundedText`,
  `boundedTags`, `parseBody`; item 14 of the security inventory): a text or a list over it is a 400
  `{ detail: "Campo «nota»: al massimo 50.000 caratteri.", error: "too_long" }`, every other failure
  as above. An error nobody caught (`utils/processGuards.ts`): a rejection is logged and the server keeps
  running; an exception is logged, then the graceful shutdown ends the process; neither logs its message.
- **The Forum's content** (`SharedEnvironment.content`; spec
  `docs/superpowers/specs/2026-10-13-environments-into-forum-design.md` D6–D7). The server trusts
  none of it: `utils/publishedContent.ts` rebuilds every row from an allow-list — a dossier's
  title, description and tags; its entries through `utils/environmentDossiers.ts` (norms through
  `schemas/normEntry.ts`, decisions through `rebuildDecisionEntry` with the label recomputed, notes
  as text of at most `MAX_NOTE_LENGTH`, an entry keeping only its type, date, star and a note's
  entry); notes and highlights (key and article id without `::art::`, text, anchor, a non-negative
  offset, a known colour — a note whose anchor has no valid offset stays, without the anchor); quick norms and aliases (label or trigger, the search's known
  parameters, a source's own address) — and drops everything else: user ids, `originalAuthor`,
  `sourceSuggestionId`, `bookmarkId`, usage counts, MCP provenance, any unlisted key. Row ids become
  positional (`d1`, `d1-2`, `a3`, `h1`, `q1`, `c1`), a note's `aboutItemId` following its entry.
  Text and anchors travel as stored (root rule 23). On a publication or an update the first row
  that does not pass refuses the operation with an Italian 400 naming it; restoring a version
  refuses a bad entry and leaves out other bad rows; **every read** (list, mine, detail,
  download) goes through it too and leaves out what does not pass, so items published before the
  filter answer only what it allows, with no row rewritten.
  **Published from a dossier** (`sourceDossierId` on `POST /shared-environments`, the caller's
  dossier or 404; a second publication of it 409, the unique index's P2002 too): exactly one
  dossier, no quick norms or aliases, notes and highlights only when their switch is on, and the
  dossier inside named by the item's title, description and tags, never the private dossier's
  name — kept so by `PUT` (a new name rewrites it without a new version; a new content sets the two
  switches from what it holds, so a later version may carry notes the first had none of; `coexist`
  refused) and by a restore. The link is answered to the owner only (`sourceDossierId`, `withdrawnByAdmin`), never
  changed after the publication. **A withdrawn item** is a 404, like a missing one, to everyone
  but its owner and an admin on detail, like, download, versions, report, a new suggestion and
  added items; the list shows active items only, and a proposer's sent list keeps only the id of a
  withdrawn item. An admin's withdrawal stamps `withdrawn_by_admin_at` (also on an item its author
  had withdrawn first), and the author's republish — or a `coexist` copy — then answers 403 until
  an admin republishes it (owner, question 190). The dossier it came from is stamped too
  (`dossiers.forum_blocked_at`, answered as `forum_blocked`, kept through the trash): the author may
  delete the copy but not publish the dossier again until an admin republishes the copy or lifts
  the block — both also reach a dossier waiting in the trash, whose stored row carries the block (`GET /admin/forum-blocks` — owner and date, never the dossier's private name —
  and `DELETE /admin/forum-blocks/:dossierId`). Messages the Forum shows are Italian (the daily limit: «Puoi pubblicare
  al massimo 5 dossier al giorno: riprova domani.»).
- **Study dossiers from content** (`services/studyImport.ts`, spec D8–D9, D11–D12): the one way
  content becomes a user's dossiers — `POST /shared-environments/:id/download` with
  `{ addNotes, addHighlights }` («Aggiungi ai miei dossier»; without a body an older client still
  gets the filtered content), `POST /environments/:id/recover` («Recupera i dossier» from the
  archive) and `POST /dossiers/import-study { content, addNotes?, addHighlights? }` (packs, old
  links, at most 1 MB; session only, not delegated). Each spends one of `IMPORTS_PER_HOUR` (30) per
  user (`spendStudyImport`, 429 in Italian; a limiter failure lets it through). The content is read through the allow-list
  (`readableContent`, which counts what it leaves out as `refused`); each dossier becomes a **new**
  `studio` dossier (never an existing one changed), entries as the web writes them (title, the star
  in `_dossierMeta`, a note's `aboutItemId` following its entry); notes and highlights go under the
  key the web reads (`wireNormaKey`: `<key>::art::<articleId>`, a decision's `<decisionKey>::art::`),
  a highlight's `endOffset` from its text's length, one identical (same key, text, anchor, offsets,
  compared exactly) to the user's skipped; a legacy item's quick norms and aliases merge by label
  (case folded) and trigger (exact). The user's rows are read first, then everything — a download's
  count too — is written in one transaction (30 s): a database error rolls it all back, a skip
  never does. Rows from someone else's item carry
  `originalAuthorId` (the «da @utente» chip); notes live on the article, so they outlive the study
  dossier. A download counts once per non-owner request. The suggestion «take» stores a note on a
  decision under its `::art::` key too (before 14 October 2026 it wrote an empty key), and refuses
  a highlight with no offset (400) instead of marking the article's first characters.
- **Environments**: `Environment` model keeps searchable metadata in columns
  (`name/description/author/version/category/color/tags`) and everything else in
  one opaque `content` JSON blob. Deliberately separate from `SharedEnvironment`
  (the forum entity), the tables stay distinct. Since «Ambienti» went into the Forum the web
  app only lists, exports, recovers and deletes them (the archive, spec
  `2026-10-13-environments-into-forum` D11b). The server serves only list, read, delete and recover: the create and update routes were removed in the stabilisation of 1.8.0 (`tests/environmentsWriteRoutesRemoved.test.ts`).
- **QuickNorm / CustomAlias**: full CRUD, plus a dedicated `POST /:id/use` per
  entity (see gotcha 19). `CustomAlias` carries `@@unique([userId, trigger])`;
  the controller maps Prisma P2002 to 409.
- **A highlight's range can change in place** (G-417, the owner's decision of 3 November 2026): `PUT /highlights/:id`
  takes `color` and `note` as before, and the range whole — `startOffset`, `endOffset` and `text`, all three or none,
  `endOffset > startOffset` and `endOffset - startOffset` the text's length in UTF-16 units (as the web creates one),
  else 400; not checked against the source's text, as a new highlight's is not. The row stays the same: its id, its
  owner (the check is unchanged: the user's own rows with no connection, else 404) and its first author
  (`originalAuthorId`, `sourceSuggestionId`, gotcha 21 of the web), so the web's highlighter can shrink a highlight taken
  from the Forum when it cuts a piece out of it (A4) instead of recreating it without its author. Other keys (the owner,
  the attribution, `kind`, an assistant's columns) are dropped by the schema, never written. Offsets are 0 to
  2,147,483,647 (the column's integer), in `POST` too. `PUT`'s answer carries `originalAuthor` as `GET /highlights`
  does. `tests/highlightsUpdate.test.ts`.
- **A part of a highlight cut in the middle keeps its author** (G-418, the owner's decision of 3 November 2026): the
  first part shrinks in place (`PUT`, above), the second is `POST /highlights` with `splitFrom`, the id of the highlight
  cut, and takes its `originalAuthorId` and `sourceSuggestionId` (both halves of the attribution contract). Only the
  user's own highlight with no connection, on the same `normaKey`: an unknown one or another user's is a 404 (the same
  answer, as `PUT` and `DELETE`), another text or a value that is not an id a 400 — refused, never ignored, so no part
  is made quietly without its author. The attribution is never taken from the body. When what it names goes between
  the read and the create (the author's account deleted, the Forum copy's suggestions removed: P2003), it is read again
  and the part created once more. A part's answer carries `originalAuthor`; a `POST` without `splitFrom` (or with it
  null) is answered as before. The range is not required to lie inside the cut highlight's, which the web may shrink
  first. `tests/highlightsSplit.test.ts`.
- **No bulk delete of notes or highlights**: `DELETE /annotations` and `DELETE /highlights`
  (one request that wiped all of a user's notes, for good) went with environments' «Sostituisci»,
  their only caller (spec `2026-10-13-environments-into-forum`, D10; the owner's answer 185).
  Notes and highlights are deleted one at a time.
- Dossier item mutations are scoped to their dossier (IDOR fix — keep it that
  way when adding item routes). `POST`/`GET /dossiers/:id/snapshots` are
  scoped to the owner the same way. Write-only from the UI today ("Snapshot"
  in the detail view); there is no restore yet.
- **`POST /dossiers/:id/items/:itemId/move`** — a move to another dossier is
  the row itself changing `dossier_id` and `position` (target max + 1), not an
  `addItem` on the target plus a `deleteItem` on the source. Ownership is
  checked on **both** dossiers — the target comes from the body, so the URL's
  dossier proves nothing about it — and the item is scoped to the source. The
  client's `moveToDossier` reverts a refused item into the source at its old
  index; leaving it in the target would make every later star or delete there
  404, since the server still has the row in the source.
- **Saved-norm change tracking** (`routes/notifications.ts`, all behind
  `authenticate`): `POST /notifications/normas/check` — the reader registers
  `{normaKey, normaData: {norma_data, article_text}}` (Zod, 2 MB cap on the
  text) — plus `GET /notifications/normas`, `GET …/unread-count`,
  `POST …/mark-read`. One `NormaWatch` row per `(userId, normaKey)` holds
  the last snapshot; a `NormaChangeNotification` is written when the
  **text** differs in the anchors' projection (a change of `\n` alone is none). `compareNormaSnapshots` in `utils/normaWatcher.ts` is
  the one definition of "changed" for both writers of those rows (this
  endpoint and the background watcher): compare anything but `article_text`
  and the two ping-pong false notifications forever, because each stores
  `norma_data` in its own shape. A stored snapshot with no text
  (metadata-only, from before this contract) is a `baseline`: the snapshot
  is replaced and nothing is notified. A text the API marks `text_source:
  "akn"` (the AKN export served when Normattiva's HTML could not be read, scan
  A.7) is neither compared nor stored, by either writer: the endpoint takes the
  field, and for a client that does not send it (today's web) reads the
  export's «### » heading, which the HTML extractor never writes.
- **`utils/normaWatcher.ts`** — started from `index.ts`. Every
  `NORMA_WATCH_INTERVAL_MS` (6 h, floor 1 min) it refetches up to 100
  watches through the Python API — `LEGAL_API_URL` is the **base** URL,
  `/fetch_article_text` is appended — and notifies on a text change.
  `NORMA_WATCH_ENABLED=false` turns it off. A malformed answer (no
  `norma_data`, empty text) or an AKN fallback text (`text_source: "akn"`) is a no-op, never a fallback to the stored data.
  A run that fails outright (database unreachable as it starts) is logged by
  the scheduler. **Nothing in the backend handles rejections globally**, so
  any fire-and-forget promise (`void f()`) that rejects crashes the whole
  server: catch it where it is fired.
- **Article discussions** (`routes/articleDiscussions.ts`): threads anchored
  on `{normaKey, articleId, version}` with comments, votes up and down and
  reports; `PATCH /admin/article-discussions/:threadId` (moderation) is
  `requireAdmin`. `sort=recent|active|popular` orders by `createdAt`,
  `lastActivityAt` (set at creation and by a reply, by nothing else), score. A thread may carry a `passage` (quotation, plain-text
  offset, 32-char prefix and suffix), `articleUrn` and `textHash` (SHA-256 of the plain
  projection when the thread was opened); the title is optional only for passage
  threads; `GET /article-discussions/passages` lists an article's passage threads
  without bodies. The stored passage is never rewritten; the reader's browser locates it.
  A thread may be anchored on a **court decision** (spec 2026-10-05 §8.7), in
  columns of its own (`target_kind` `'article'|'decision'`, `decision_key`,
  CHECKs in the migration `20261011100000_article_threads_decision_target`).
  The server derives the target from `normaKey` (`norms/decisionKey.ts`
  `readDecisionKey`, the twin of the web's `identityFromKey`, both pinned to
  `conventions/sources/decision-keys.json`): a key in the
  `cassazione:` / `corte_costituzionale:` / `corte_giustizia_ue:` / `tribunale_ue:` / `consiglio_di_stato:` / `cgars:` / `tar:` space must read back (else 400) and
  comes with `articleId` `''` and no `version` or `articleUrn`; an optional body
  `target: { kind, key }` is accepted only if it agrees (an article target takes no key). The answer carries
  `target` and `passageReleased`. The list queries may omit `articleId` for a
  decision; a decision thread never shows in an article's list nor the reverse.
  `textHash` and passage offsets are on the decision's projection (the client
  computes them). A withdrawn quotation is hidden by the panel from everyone
  but its author and admins; `PATCH /admin/article-discussions/:id` takes
  `{ hidden?, passageReleased? }` and sets or clears `passage_released_at` /
  `passage_released_by` (the admin's id) on a decision thread with a passage.
  The API still returns the stored quotation. Deleting the releasing admin
  sets `passage_released_by` null and keeps the release (the CHECK allows it).
  Every discussion route answers its 400s and 404s in Italian (`parseItalian`,
  not the global handler's English prefix); moderation on a missing thread is a
  404 «Glossa non trovata».
- **The Forum's Community** (spec `docs/superpowers/specs/2026-10-20-forum-community-glosse-design.md`,
  G-304, G-392): discussion on someone's glossa, built on the tables above. Pull request 1 (migrations
  `20261031100000_community_licence_key`, `20261031100001_forum_community`) holds the data: a glossa, a
  reply or a comment **outlives its author's account** (`user_id` SET NULL; every view says «utente
  cancellato» and a null author is nobody's own, G-307); a report names its item by a **plain id, no
  foreign key**, and keeps `reported_text` (the item as reported) for the moderators until 90 days after
  it is closed (G-308; `forum/sweep.ts`, once a day, awaited by the writing routes and checked hourly by
  a timer `index.ts` starts, also deletes notifications read 90 days ago, and erases a closed report's
  `details` and `resolution_note` 12 months after it was closed, G-503, and turns a moderation log
  entry's `reason` into «(tolto dopo 12 mesi)» 12 months after it was written, G-550, and names a
  deleted account «utente cancellato» in the log's `user` targets, G-504); `article_comment_reports`, `forum_notifications`,
  `forum_moderation_log`, `users.forum_moderator`; accepted answer, edit/delete marks (emptied text is
  `''`, a CHECK), lock, `materia`, `licence_text_id` (the version of `CONTRIBUTO_COMMUNITY` a row was
  written under). `GET /auth/export` adds the user's votes, reports (never their copy, who closed them or
  why) and notifications, drops `lockedById`, and counts anonymous replies among the others'. The closed lists (report reasons and hiding categories, `forum/reportReasons.ts`;
  statuses; notification kinds; log actions) are CHECKs. **Pending PR2c** (the reader's panel cannot
  meet them yet): a free report reason is read as `altro` with its text in `details`; no licence check
  (`licence_text_id` stays null); releasing a quotation needs no reason.
  Pull request 2, the routes (`controllers/communityController.ts`, `forumModerationController.ts`,
  `forumNotificationController.ts`, `routes/forumCommunity.ts`; helpers in `src/forum/`):
  `GET /article-discussions/feed` (every listed glossa: `sort=active` by default |recent|popular|unanswered;
  `kind`, `act`, `normaKey`, `court`, `materia`, `mine`, `participated`, `accepted`; pages of 1–50) and
  `GET /article-discussions/:threadId` (replies with their comments nested, a stored third level flattened;
  the accepted reply first, then votes, then the oldest), both carried over from #205 and withholding a
  decision's quotation (`forum/views.ts` `isPassageWithheld`); `PATCH`/`DELETE` on a glossa and on
  `/article-discussion-comments/:id` (the author; a deletion is `deleted` when nothing of anyone else's,
  hidden included, hangs on it, else `emptied`); `POST …/:threadId/accept { commentId | null }`;
  `POST /article-discussion-comments/:id/report`; replies at **two levels** (400 under a comment, a
  comment 1–2,000 characters), 409 on a locked glossa. **Every write that adds under a glossa or decides
  about what hangs on it locks the glossa, then the reply** (`forum/locks.ts`, `SELECT … FOR UPDATE`),
  in that order. Visible = not hidden, not emptied (`VISIBLE`); a list shows an emptied glossa only while
  something visible hangs on it (`LISTED_THREAD`), without its author's name. Moderation (moderators =
  `users.forum_moderator` or admins, read from the database on every call, `forum/roles.ts`):
  `GET /moderation/reports?status=` (one row per item, its text even hidden, its anchor whole, each
  report's copy, `deleted` when gone for good; reporters not named), `POST /moderation/reports/:kind/:itemId/resolve
  { action: hide|dismiss, category?, reason }` (one decision closes every pending report of the item; hiding
  something gone is a 409), `PATCH /moderation/threads/:id { hidden?, locked?, category?, reason }`,
  `PATCH /moderation/comments/:id { hidden, category?, reason }`, `POST /moderation/:kind/:itemId/empty
  { reason }` (admins, anonymous contributions only); each act in `forum_moderation_log`. The admin route
  `PATCH /admin/article-discussions/:id` no longer hides (400) and logs releases. `PUT /admin/users/:id
  { forumModerator, reason }` appoints and revokes, with a required reason, logged. Notifications
  (`forum/notify.ts`, in the event's transaction, never one's own act, never naming who acted):
  `GET /forum/notifications`, `POST /forum/notifications/read { ids | all }`; the Forum's badge
  (`/notifications/forum-unread-count`) adds `community` to its total, and `pendingReports` (items, not in
  the total) for moderators. Daily per-user limits (`forum/limits.ts`, 24 hours from the first write:
  `FORUM_DAILY_GLOSSE` 10, `FORUM_DAILY_REPLIES` 60, `FORUM_DAILY_REPORTS` 20, `FORUM_DAILY_EDITS` 60,
  `FORUM_DAILY_VOTES` 300; an Italian 429; a refused write gives its point back; fail-open). None of these
  routes is in `oauth/delegatedRoutes.ts`: no MCP client can read or write the Community. The desktop app reads
  its glosse and its feed, GET only, with `community:read` (`DESKTOP_COMMUNITY_READ`, G-659, G-677), and publishes from its
  reader with `community:write` (five POST routes, G-850).
  **Votes up and down** (spec `docs/superpowers/specs/2026-11-14-forum-community-server-design.md` §A, D-248;
  migration `20261116100000_forum_votes_up_down`; `forum/votes.ts`): `PUT /article-discussions/:threadId/vote`
  and `PUT /article-discussion-comments/:commentId/vote` `{ value: 1 | -1 | 0 }` → `{ value, score, upvotes,
  downvotes }`, one vote per person per item (`value` SMALLINT, a CHECK), locking the glossa then the reply.
  Never on one's own contribution: **403 with `error: 'own_contribution'`**, on the old toggle too; on a
  comment only `0` (400 otherwise); 404 on what is hidden, emptied or under a hidden glossa; a locked glossa
  can still be voted. The old `POST …/vote` stays for the reader's panel as a toggle of the up vote (none →
  up, up → none, down → up), answering `{ voted, voteCount }`. `article_threads.score` and
  `article_comments.score` are **kept by a database trigger** on the votes (cascades included), never
  written by the server. Every glossa, reply and comment in an answer carries `score`, `upvotes`,
  `downvotes`, `userVote`, and the legacy `voteCount` (= up votes) and `userVoted`; every author object
  carries the author's **personal score** (`forum/votes.ts` `personalScores`: the sum over their visible
  glosses, replies and comments, those under a hidden glossa left out; `null` without an author).
  `popular` and a glossa's replies (after the accepted one) order by `score`. Deleting an account first
  locks every glossa and then every reply the deletion writes (the ones the person voted, wrote, locked or
  released), each by id, then deletes the votes (`lingo/deleteUserAccount.ts`): left to the cascade and
  the SET NULLs, the rows would be locked in any order, a reply before its glossa, and could deadlock with
  a reply being written or voted. In the same transaction the moderation log keeps every act on the person
  and names them «utente cancellato» (`target_id` of kind `user` and `profile`, and `profile:<id>` on
  report rows; G-504); the sweep repairs the `user` rows of accounts deleted any other way, never the
  profile rows, since a profile takes a new id on a move to a pseudonym.
  **The minimal profile** (spec §B, D-246, D-247, D-249, G-477, G-479; migration
  `20261116100001_forum_profiles`; `forum/profiles.ts`, `controllers/forumProfileController.ts`):
  `forum_profiles`, one per person, deleted with the account, under the real name **or** a pseudonym, never
  both (CHECKs); a declared qualification (closed list) and real name, nothing records a check; the subjects
  (`LingoMateria[]`). Its `id` is the person's **public id in the Forum**: every author object in the
  Community's answers and the reader's lists is `{ id: <profile id or null>, name, identity: real_name |
  pseudonym | username | withdrawn | deleted, qualification, score, username }` (`username` repeats `name`
  for the reader's panel) and never carries the account's id, which the published dossiers show with the
  username. `GET`/`PUT /forum/profile` (one's own: `profile`, `required`, `canWrite`, `canSign`, `score`,
  `contributions` not emptied, hidden included, `nameWithdrawn`), `GET /forum/profiles/:profileId` (name,
  identity, qualification, subjects, score: nothing else). **A pseudonym never relabels what others read
  under another name**: refused (409) while any glossa, reply or comment not emptied stands under the real
  name or the username; leaving the real name renews the public id; unique against pseudonyms and usernames
  without regard to case (an index on `lower(pseudonym)`; the check is an exact `lower() =`, never Prisma's
  case-blind `equals`, an ILIKE where `_` is a wildcard); never one's own username (the published dossiers
  show it); Latin letters only, in a real name too (no lookalike letter of another alphabet), counted in
  characters as the CHECKs count them; reserved words. A pseudonym never signs a glossa;
  the app switch **`forum_identity`** (off) makes a glossa need the real name and a reply any profile.
  `requireWriter` runs inside each create and edit, after the glossa's and the reply's locks, holding the
  account row for share; `PUT` holds it for update, so no write lands between the check and a change of name.
  Writing refusals carry codes: `real_name_required`, `profile_required`, `name_withdrawn`.
  **«Non è chi dice di essere»** (G-479): `POST /forum/profiles/:profileId/report { details? }`
  (`forum_profile_reports`, the profile by a plain id, one pending per reporter, the `report` counter);
  the owners (admins) alone: `GET /moderation/profile-reports?status=`, `POST
  /moderation/profile-reports/:profileId/resolve { action: confirm | dismiss, reason }` (confirm withdraws
  the name: «nome ritirato» everywhere, no writing, no change of profile) and `…/restore { reason }`; logged
  as `withdraw_name`, `restore_name` (target `profile`) or `dismiss` (target `report`, `profile:<id>`). The
  sweep erases a closed report's details after 90 days, and the owners' note after 12 months (G-503). The export carries the profile and the reports one
  made.
  **Communities by subject** (spec §C, D-214, D-267, G-478; migration `20261116100002_forum_communities`;
  `controllers/forumCommunitiesController.ts`, `forum/roles.ts`, `forum/validation.ts`, `forum/appeals.ts`,
  `forum/reportQueue.ts`): a community is one of Learn's subjects (`lingo/subjects.ts`, the one table that names them), a glossa's `materia` places it;
  `GET /forum/communities` (listed glosse, `members` = profiles following the subject, moderators and
  validators by their profiles, `withoutSubject`). **Roles per subject** (`forum_subject_roles`): `PUT
  /admin/users/:id/forum-roles { materia, role: moderator | validator, granted, reason }`, owners only,
  logged with the subject (`forum_moderation_log.materia`); a validator needs a real-name profile, a
  moderator any profile; the person's account row held for update, as a change of profile holds it. A
  **subject's moderator** has the whole Community moderators' acts on the glosse of their subject alone:
  every moderation route reads the subject **after** locking the glossa (`requireModeratorOf`), the queue
  and the badge's `pendingReports` hold their subject's items (`readReportGroups`; an item whose glossa is
  gone is the whole Community moderators'), the queue never shows them the account's username (`author`
  null; `authorName`, `authorId` = profile id), and a glossa's page shows them hidden items only in their
  subject. **Validation** (`forum_validations`, one per validator per glossa or reply, `ON DELETE SET NULL`
  on the validator: it still counts, «utente cancellato»): `POST`/`DELETE /forum/validations/:kind/:itemId`,
  a validator of the glossa's subject, under the real name, on someone else's visible glossa or reply (not a
  comment, not a glossa without a subject, 409; the validation under the `edit` counter, the withdrawal under
  none); the author told once (`validated`, as long as that notification lives: the sweep deletes it 90 days
  after it is read) when the item reaches the **threshold**, `FORUM_SOGLIA_VALIDAZIONI` in `lingo_impostazioni`
  (1–5, default 2; `GET`/`PUT /admin/forum/validation-threshold`, logged in `lingo_impostazioni_log`, read at
  every request: nothing is stored per item). The migration adds the enum value and compares the key as
  text in the CHECK: Postgres refuses to use a new enum value in the transaction that added it. Validation
  **never hides or holds back** anything (G-478): every item carries `validation` (`count`, `threshold`,
  `validated`, `validatedAt`, `validators`) or null; a glossa's replies order validated first (more
  validations, then the earliest to reach it), then the accepted one, then score, then the oldest; the feed
  carries `validated` and `validatedReplies` and takes `validated=true|false`. A new text withdraws the
  item's validations, a new subject the glossa's and its replies' (`validationsWithdrawn` in the edit's
  answer); emptying an item, by its author or the owners, withdraws its validations. A validator, or whoever
  gave validations, cannot take a pseudonym. **Appeals to the owners**
  (`forum_appeals`, the item by a plain id; `hidden_at` on threads and comments, set by every hiding and
  cleared when shown): `POST /forum/appeals { kind, itemId, text }` by the author of a hidden item, once per
  hiding (the `report` counter); the owners' `GET /moderation/appeals` and `POST /moderation/appeals/:id/decide
  { action: uphold | reject, reason }` (uphold shows the item, logged `unhide`; reject logged
  `appeal_rejected`; the author told, `appeal`; the queue's `hidingReason` is the log's, so after 12 months
  it reads «(tolto dopo 12 mesi)» and only the category is left, G-550); showing an item by any route closes its pending appeal as
  upheld with a fixed note, never the moderator's free reason (it may name who reported); the author's deletion of the item deletes its appeals; the hidden notice carries `appeal`
  (`pending` | `rejected` | null) and, to the author alone after a rejection, `appealReason`; an `appeal` notification carries
  `appeal: { status, reason } | null`, the decision it tells of (`forum/appeals.ts` `decisionToldBy`). The profiles carry `roles` (public) and `validatedCount`; `GET
  /forum/profiles/:profileId/validated` lists the visible contributions at the threshold. The export
  carries the roles, the validations given and the appeals, never who appointed or decided.
- **LingoLex trace bank** (first slice of the study layer; plan in
  `docs/superpowers/plans/2026-09-30-lingolex-foundation.md`): `LingoTraccia`
  (`lingo_tracce`) holds exam traces and references no other model. Nothing
  writes to it through the API; rows arrive by
  `npx tsx src/utils/importLingoTracce.ts <file.json> [--apply]` (dry run
  unless `--apply`; it prints the counts by subject, kind of test and
  session). The file's contract is `schemas/lingo/traccia.ts`, strict
  on purpose: every row carries a `provenienza` block that is checked, and
  two states enter: `ufficiale_verificato` (the text read on the official
  source) and `da_verificare_ufficiale` (T210: a trace the Ministry never
  published, taken trace by trace from a third-party collection, which the row
  must name in `raccolta` and `url`; only with `fonte: "terzi"`). Material with
  `fonte: "terzi"` can never be `ufficiale_verificato`, so a collection cannot
  pass by being labelled official. Of `provenienza` the bank keeps who
  published the text (`testoFonte`: `MINISTERO_GIUSTIZIA`, the default of the
  2000-2009 rows, `TERZI`, `ORIGINALE`) and the collection (`raccoltaNome`,
  `raccoltaUrl`), rewritten with the text; the rest is not stored. The official
  text wins: a third party's text for a key whose stored text is the Ministry's
  refuses the file, and an official row replaces a third party's one.
  One bad row refuses the whole file. The repository is public and the
  collections of traces found around are mostly other people's work, so a
  file of unknown origin never lands by omission. A row's id derives from its
  `chiave` (`tracciaIdFromChiave`): importing again updates in place — the
  text and classification always, but the answer key, the difficulty and
  `attiva` only when the file names them, since they are curated after the
  import and the contract's defaults would otherwise wipe them. `runImportCli`
  returns the exit code (0 done or dry run, 1 file refused, 2 unreadable).
- **LingoLex trace routes** (`routes/lingoSimulazioni.ts`, mounted in `app.ts`
  at `/api/lingo/simulazioni` **before** the catch-all routers, like MERL-T's,
  so a request authenticates once): `GET /tracce` (filters `materia`,
  `tipoProva`, `sottoTipoAtto`; `limit` 1–100, default 50; `offset` 0–100000) and
  `GET /tracce/:id`. They serialise an explicit `select`, never the answer key
  (`normeRiferimento`, `questioniForma`, `questioniSostanza`: what the
  correction compares an essay against) and never an inactive trace (404, like
  a missing one). The list carries no text; the detail does. Keep it that way
  when adding fields: a new column stays hidden until someone shows it.
  **The correction through MCP** (spec `docs/superpowers/specs/2026-12-03-learn-exam-traces-design.md`,
  part 1a; nothing stored, no model called, the essay never reaches the server). The whole router is behind
  the switch `lingo_traces` (`GET /features` answers `lingoTraces`; off, every route 404, for a session too) and
  the three routes are in the delegated table under the scope `lingo:traces:read` (worded on the consent page
  in `SCOPE_LABELS`; offered as soon as the core is released, whatever the switch says). Both answers carry
  `origine` (`lingo/tracciaOrigine.ts`, derived from `fonteTraccia`, which stays in them, and from
  `testoFonte`, `raccoltaNome` and `raccoltaUrl`, which are read for it and never answered as columns:
  «Ministero della giustizia, sessione 2005», or «Esame di avvocato, sessione 2015» for a third party's text;
  `daAttualizzare` is true for a session before 2023; `raccolta` `{ nome, url }` or null; `avviso` is
  «Testo da una raccolta di terzi, non verificato sul testo ufficiale» for a third party's text, else null; a
  trace that is not of a session has a label, `sessione` null and `daAttualizzare` false). The list also
  carries `sessioniSenzaScritto` (2022, 2021, 2020, each «Nessuna prova scritta (orale rafforzato)»), so the
  gap reads as the exam's. The detail also has `condizioni`
  (`lingo/condizioniProva.ts`: the next session's duration and admitted texts, with the article of the decree
  they come from; a new session changes that file). `GET /tracce/:id/correzione` (two points) answers a
  connected application only (a session gets 403) with `{ guida, traccia, origine, chiave }`: `guida` is
  `lingo/guidaCorrezione.ts`, one versioned Italian text addressed to a model, quoting the criteria of art. 9
  and the pass mark of art. 10 of the D.M. 3 settembre 2026 (the decree states no maximum total, and the code
  states none; raise `versione` when the words change); `chiave` is the key as stored, empty lists when the
  bank has none (every act today). The route has its own `select`, so the key is shown nowhere else.
  `router.param('id')` makes an id that is not a uuid a 404 on the detail and the correction; an id with a
  `%00` never reaches it from a connected application, whose path fails the delegated table's segment
  pattern first (403, default deny).
- **`src/srs/fsrsEngine.ts`** — the spaced-repetition engine: FSRS v4 as a pure
  function (`review(previous, rating, elapsedDays, options)`), no database and
  no dependency. Checked against `ts-fsrs@3.0.0`, which is FSRS v4 proper
  (`ts-fsrs@3.5.x` is FSRS 4.5, another curve and other weights): bit-identical
  over 100,000 random reviews. The stability update uses the *new* difficulty
  and difficulty is rounded to two decimals at each step, as the reference does.
  No learning steps in minutes. Every exported function refuses what is not a
  finite number in range with a `RangeError`, including a custom set of weights
  that overflows: a NaN must never reach a stored row.
- **LingoLex card routes** (`routes/lingoCards.ts`, `/api/lingo/cards`; second-round
  spec §6): `POST` (1–10 cards, at most 20 distinct anchor references a call,
  anchors given in words and resolved by `lingo/anchors.ts` — the official
  `urn:nir:…` as identity, `normaKey`/`articleId` derived in one place, the AKN
  fingerprint from the part matched to the annex by article numbers, refused
  when ambiguous; a card with an unverifiable anchor is refused, the others
  created; always the author's draft, with the connected application that wrote
  it in `created_by_client_id`/`_name`, answered as `origine: { clientName } | null`,
  the client's id never), `GET /` and `GET /:id` (own cards only; the list
  filters by `materia`, `stato`, `tipo`, `normaKey` — any anchor on the act —
  `q` — 1–100 characters, in the institute or the question, case-insensitive —
  and `origine=applicazione`, ordered `ordine=recenti` (default) or `materia`,
  then institute, newest, id; for the session, `dovuteOggi=true` keeps the cards due by
  today's Rome day, and each card carries the caller's `prossimoRipasso` — `YYYY-MM-DD`,
  or null when never reviewed or no longer reviewable — while under an exchanged token the
  field is absent and `dovuteOggi` answers 403: study state is not delegated surface;
  `GET /:id` adds, for the user's session only, `approvazioni` and `rilievi` — the
  «migliorabile» and «errata» reasons, never who gave them: a connected application gets the
  card without them, since a reason may name someone),
  `POST /:id/proponi` and `POST /:id/ritira` (session only; see Studia validation below),
  `POST /trash` (personal states only, `PERSONAL_STATES`; the session and
  exchanged tokens alike), and `PATCH /:id` for the session only (not in the
  delegated table: a default-deny 403 for an exchanged token). The patch takes
  one card in the shape of an element of `POST`'s `cards` and replaces its
  fields and anchors whole: `lingo/planCards.ts` (shared with `POST`) checks
  the references first — every one unreachable is a 503, an unverifiable one a
  400 `{ detail, anchors }`, and the draft stays as it was — then one
  transaction locks the row (`FOR UPDATE`) and re-reads author and state (404;
  409 unless `BOZZA_PERSONALE`). It never touches `created_by_client_*`.
  Postgres text cannot hold a NUL byte, which would reach it as a 500, so
  `lingo/noNul.ts` `hasNoNul` refuses it first: a 400 on the strings of the query
  (`q` here, `urn` on `/articolo`) and of the trash body (`cardIds`), a 404 on a
  `:id` (`router.param`: a NUL names no card). Scopes
  `lingo:cards:read` / `lingo:cards:write`; two points per reference, one of
  the day's hundred per card. `lingo/serializeCard.ts` is the one answer shape.
- **`GET /api/lingo/articolo?urn=`** (`routes/lingoArticolo.ts`, session only):
  the user's non-archived cards anchored on the article (`comunita: false`,
  `approvazioni: null`), then other people's `VALIDATA` ones (`comunita: true`,
  `approvazioni` = the count of approvals; a card whose author is gone included),
  at most 50, never another person's draft, proposal or archived card. The address is the reader's (`…urn:nir:…~art1453!vig=…`); the
  identity is `anchorUrn`, the same cut that stores an anchor's `urn`, so
  storage and lookup agree. An address with no `urn:` is a 400.
- **Studia validation** (spec `docs/superpowers/specs/2026-10-07-studia-cards-screens-design.md`
  decisions 13–15, 19, 20, 22; every route session only, none in the delegated table).
  `POST /api/lingo/cards/:id/proponi { accettoTestoId? }`: the author's draft → proposed, in one
  transaction that locks the row and reads the current version of `PROPOSTA_SCHEDA`
  (`lingo/texts.ts` `currentText`, `hasAccepted`). If the caller has not accepted it, the body
  must name that version's id and the acceptance is stored with the proposal; otherwise 409
  `{ detail, richiedeTesto }` with the current version, nothing written. The card records the
  version in `propostaTestoId`. `POST /:id/ritira`: proposed → draft at any time, deleting the
  card's votes and clearing `propostaTestoId`. `POST /:id/togli` (G-556, session only): the author
  removes a validated or under-review card — deleted when nobody else uses it (no one else has it in
  review, and it is in no course someone else wrote or follows) and answered `{ esito: "cancellata" }`,
  otherwise its author becomes null and the answer is `{ esito: "senza_nome", detail }`; another state is
  a 409, another person's card a 404; the card row is locked first
  (`lingo/removeOwnContributions.ts`). `DELETE /api/lingo/validazione/:cardId/motivazione` (G-557,
  session only): the validator erases the reason of their vote, the judgement stays; a remark whose
  reason was erased reaches the card's author as `motivazione: ""`. `routes/lingoValidazione.ts`:
  `GET /api/lingo/validazione/coda?materia=&limit=` (1–20) and `POST /api/lingo/validazione/:cardId
  { giudizio, motivazione? }` (reason 1–2,000 characters, required unless `APPROVATA`), for
  validators only: `User.lingoValidatore`, set by an administrator through `PUT /admin/users/:id`
  and read from the database on every call (a validator demoted mid-queue is refused at the next
  vote). The queue holds proposed cards not written by the caller (author-less ones included —
  a null `autoreId` fails a bare `not`, hence the `OR`) and not yet voted on by them, oldest first.
  The vote locks the card row, refuses one's own card (403), a second vote (409) and a card that
  is no longer proposed (404), stores the vote and lets `lingo/validationRule.ts` decide the
  state with the thresholds in force, read after the card's lock: **provisional** (to confirm
  with the other developer), defaults 2 approvals and no «errata» validate, one «errata»
  archives. The thresholds are stored (`lingo_impostazioni`, `lingo/validationSettings.ts`)
  and set by an administrator in `routes/adminStudiaSoglie.ts` (`GET /api/admin/studia/soglie`,
  `POST …/anteprima` for the counts a change would give, `PUT …` to save: 1–5 approvals, 1–3
  «errata»; every change logged in `lingo_impostazioni_log`). Saving recomputes every
  **proposed** card in one transaction; validated and archived cards never change. An archived card is its author's
  alone (`PERSONAL_STATES`), so one whose author's account is gone is deleted in the vote's
  transaction instead of archived (nobody could see or delete it); the answer still says
  `ARCHIVIATA`. `GET /api/lingo/testi/:chiave` gives
  the current text to accept and whether the caller accepted it; `routes/adminStudiaTesti.ts`
  (`GET`/`POST /api/admin/studia/testi[/:chiave]`, administrators only) lists every version and
  saves a new one numbered above the highest (two at once: the unique index refuses the second,
  409). A version is never updated or deleted: acceptances and cards point at it with
  `RESTRICT`. Version 1 of each key is written by the migration that creates the key
  (`20261019100000_lingo_validation` for `PROPOSTA_SCHEDA`, `20261024100001_merlt_privacy_notice` for
  `INFORMATIVA_MERLT`, the MERL-T notice: a key added to the enum cannot be used in the transaction
  that added it, hence the second migration). The MERL-T notice is accepted through the consent
  route, not `LingoAccettazioneTesto`: a person answers it with a level. `GET /auth/me` and the login answer
  carry `lingo_validatore`.
- **Card review** (`routes/lingoSrs.ts`, `/api/lingo/srs`, session only — not in the
  delegated table, so every path is a 403 for an exchanged token; Studia spec decisions
  7–9, 17, 18): `GET /sessione?materia=&istituto=` (`istituto` only with `materia`, else 400; exact match on the values `/percorso` returns, so a stop round-trips; a session narrowed this way never marks the day's queue finished; `?corso=` alone narrows to one course, below) answers `{ conteggi: { dovute, nuove }, cards }`,
  the due cards first (earliest `dueAt`, at most 500 fetched, `dovute` exact), then the
  new ones (oldest first) up to the daily goal minus the cards introduced today — state
  rows with `reps = 1` reviewed today, since only a day's first grade is recorded — so
  the goal holds across devices, and across subjects: a session narrowed to one subject
  still counts the day's new cards of every subject; each card carries `nuova`, `comunita` and `anteprima`
  (the days each grade would give, `previewIntervals`). `lingo/reviewQueue.ts`
  `reviewScope(userId, materieComunita, courseDay, materia?, istituto?)` is decision 8: the user's own drafts, proposals
  and validated cards (a course card only from the Rome day after its module was done by the user's enrolment, and
  not once withdrawn: `courseCardModuleDone`; none at all while `lingo_courses` is off, `courseDay` null — read it
  with `courseDayFor`), and the community's validated cards in the subjects switched on —
  never `autoreId != me`, which in SQL would drop the cards whose author is gone. `POST /revisioni { cardId,
  rating, durataMs? }`: one transaction serialised on the pair by
  `pg_advisory_xact_lock` (a first review has no state row to lock), the card row held
  `FOR KEY SHARE` (a grade racing the trash waits, then answers 404; a P2003 is a 404 too), the scope checked
  again inside it (404, nothing written), a second grade the same Rome day answered
  `registrata: false` with nothing written; otherwise FSRS's `review` with the elapsed
  Rome days, the state row upserted (`dueAt` = 00:00 Rome of the due day, `reps`,
  `lapses`) and a log row appended. `GET`/`PUT /preferenze`: the daily goal of new cards
  (1–200, default 20), the review goal `ripassiAlGiorno` (1–200, default 10) and the
  community subjects; `GET` never creates the row.
- **Today's counts, read only** — `GET /api/lingo/srs/conteggi` (G-356; session only, no parameters: any is a 400)
  answers `{ giorno, dovute, nuove }`: the Rome day, the cards due by its end and the new cards it still allows
  (the daily goal less the cards introduced today, at most those available), over the whole `reviewScope`, the
  same counts `/sessione` answers in `conteggi`. For a page that only shows them (Opus's «Oggi»): unlike
  `/sessione` and `/progressi` it never marks the day's queue finished, settles a mission or credits points, and
  writes no row (not even the preferences). `tests/lingoConteggi.routes.test.ts` checks that nothing is written.
- **The streak and the progress dashboard** (spec
  `docs/superpowers/specs/2026-10-13-studia-progress-design.md`; session only, like the rest
  of `/api/lingo/srs`). `LingoGiornataStudio` (`lingo_giornate_studio`) holds one row per user
  and Rome day: reviews, first reviews, wrong ones, `coda_finita`, `valido` (the day counts:
  at least `ripassiAlGiorno` reviews, or the whole day's queue finished). `lingo/studyDays.ts`
  writes it and nothing else does: `recordGradeDay`, inside the grade's transaction after the
  log row (the row created `ON CONFLICT DO NOTHING`, then locked `FOR UPDATE`, so racing grades
  of one user both count; `ripassi_dovuti` counts the grades of a card already due, which
  Gymnasium's «dovute» reads, G-334); `markQueueFinished`, when a read of the session (not narrowed to a
  subject) or of the progress finds the queue finished, so a day with nothing to do counts;
  `recountToday`, when the goal changes (past days stay as stored); `countVoteDay`, in the vote's
  transaction, for `voti` (the day's validation votes, Gymnasium XP below; it changes nothing for the
  streak, and the calendar leaves out a row with no review that did not count). The trash never touches the
  rows, so trashing a studied card does not rewrite a past day. `lingo/todayQueue.ts`
  `queueFinished` is the one definition of a finished queue (nothing due in the whole scope, no
  new slot or no new card left), and it is false for someone who never reviewed a card in scope.
  `lingo/streak.ts` `computeStreak` is the one definition of the streak: one missed day in seven
  is a rest (`REST_SPACING_DAYS`), today still open never breaks it. The grade's answer carries
  `oggi: { giorno, ripassi, obiettivo, raggiunto, appenaRaggiunto, serie }` when the grade is recorded;
  `appenaRaggiunto` is true on the one grade that made the day count. `GET /progressi?materia=`
  (`lingo/progress.ts`): `oggi`, `serie`, `stati` (new / learning / consolidated at
  `CONSOLIDATED_DAYS` = 21, `lingo/cardMaturity.ts`), `materie` (all five), `calendario`
  (26 weeks from a Monday, whole-day rows; narrowed to a subject, its counts from the log, the
  flags still the whole day's), `prossimi` (14 days, overdue counted today). **In SQL a review's
  Rome day is `(data_revisione AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Rome'`**: the review
  columns are `TIMESTAMP` without a zone holding UTC, and `AT TIME ZONE 'Europe/Rome'` alone
  reads them as Rome time (off by one or two hours). A `DATE` column travels through Prisma as
  UTC midnight: `dayToDate` / `dateToDay`, never `romeDay`.
- **Gymnasium XP and levels** (spec `docs/superpowers/specs/2026-10-20-gymnasium-xp-levels-design.md`,
  plan `docs/superpowers/plans/2026-10-20-gymnasium-xp-levels.md`; migration `20261026100000_lingo_xp_ledger`).
  `LingoCreditoXp` (`lingo_crediti_xp`) is an append-only ledger: one row per mission credited per period
  (`G:<day>`, `S:<Monday>` for the week, `U` once; `M:<module id>` and `C:<course id>` for the courses' two missions), its points at the time, the kind and id of the event
  (`REVISIONE` the log row, `PROPOSTA` the card, `VOTO` the vote, `LETTURA` none) and the subject where one
  applies. `@@unique([utenteId, missione, periodo])` makes a mission pay once per period, `@@unique([missione,
  fonteId])` makes a card earn «scrivi» once in its life; the CHECKs (points 1–1000, the period's shape by
  mission, an id for every event but a read) are in the migration. Nothing updates or deletes a row: only the
  account's cascade removes one, the trash never touches it. `lingo/missions.ts` holds the catalogue (the web's
  ids and order, the draft's values) and `settleMissions`, **the one writer**: inside the caller's
  transaction, under `SAVEPOINT xp` with `SET LOCAL lock_timeout = '1s'` (an error or a long wait rolls back to
  the savepoint, logs the error's name only, and answers no credit: XP never fails the event), then the user's
  two-key advisory lock (`LINGO_XP_LOCK_CLASS`, `hashtext(user)`), then the daily safety net
  (`XP_DAILY_CEILING` = 450, above the catalogue's 255, two modules and a course passed: G-377 Q5). Each mission is decided from stored facts only (the
  stored day, the log, the review states, the scopes) in Rome days of the server's clock; the user's quota and
  goal cannot lower «Impara 5» or the goal's 10 reviews. Callers, all of the user's session and none in the
  delegated table (`tests/lingoXp.security.test.ts` pins both): the grade (after `recordGradeDay`, and for a course
  card after «superato» is checked under the enrolment's lock), the proposal,
  the vote (after `countVoteDay`, before the card's state changes; `validationRule.ts` never reads XP, G-253,
  G-318), the courses' study writes and course page (`lingo/courseStudy.ts`, `lingo/coursePage.ts`, below),
  `readProgress` and the unnarrowed session read when it marks the queue finished — the two reads in a
  transaction that takes `users` `FOR KEY SHARE` first, or the credit's insert deadlocks with an account
  deletion. Lock order: cards, today's day row, the XP lock. `lingo/levels.ts` is the curve (100 + 25·(n − 1),
  no ceiling, integers; only ever gentler after release); the level is never stored, `lingo/xpLedger.ts`
  `levelNow` computes it. Answers: the grade (recorded only), the proposal and the vote carry `xp: { crediti,
  livello, nuovoLivello }` (the vote's answer is `{ stato, xp }`, the proposal's the card plus `xp`);
  `GET /progressi` carries `livello`, `missioni` (never narrowed by `materia`; `convalida` only for a validator,
  `caso` always `in-arrivo`) and `crediti`, the credits that read wrote. The export carries the ledger as
  `data.lingoCreditiXp` without the events' ids. No MCP tool reads or writes XP.
- **Gymnasium's courses, «Percorsi»** (A1; spec `docs/superpowers/specs/2026-10-23-gymnasium-courses-design.md`
  §10; migrations `20261029100000_lingo_courses`, the thirteen tables, the two columns on `lingo_cards` and the
  CHECKs, and `20261029100001_lingo_courses_declaration`, the ledger's `periodo` CHECK for `MODULO` (`M:<uuid>`)
  and `PERCORSO` (`C:<uuid>`) and version 1 of `MATERIALE_STUDIO`; version 2,
  `20261211100000_lingo_courses_declaration_v2`, says «LexCraft» and is skipped where an administrator saved one first). S1 holds the content side; S2 (no migration)
  the study, mastery, the exam's attempts, the missions, the course page and `/oggi`, below. Content
  (`LingoCorso` and the tables under it, the author's) is apart from progress (`LingoCorsoIscrizione` and under
  it, one person's): content rows are never updated but for a course's title and `moduliPrevisti`, and a
  correction is a new module naming the one it supersedes (`sostituisceId`). Behind the switch `lingo_courses`
  (`app_switches`; `GET /api/features` answers `lingoCourses`): off, every `/api/lingo/corsi` route and `POST
  /api/lingo/testi/MATERIALE_STUDIO/accetta` answer 404, the card route refuses a module, and the trash neither
  lists, restores nor empties a `LINGO_CORSO` or `LINGO_CORSO_MODULO` entry (404; the sweep still expires it); the
  rows stay. The admin's texts page still lists `MATERIALE_STUDIO`: admins are the owners. `GET
  /api/lingo/srs/sessione` is strict: `?corso=` with a subject is a 400, with the switch off or a course not the
  caller's a 404. Off also hides the course cards from the review (`reviewScope`), and nothing of a course is
  credited: `evaluatePassed` and the courses' missions in `settleMissions` read the switch themselves.
  `routes/lingoCorsi.ts` over `lingo/courses.ts`: `POST /` (course, competences C1… in the order given, the
  author's enrolment with a study dossier of the user's, locked `FOR KEY SHARE`; 409 `{ detail, richiedeTesto,
  link }` until the current `MATERIALE_STUDIO` is accepted; 30 a user), `POST /:id/moduli` (one module whole, the
  course locked `FOR NO KEY UPDATE`, so two writes queue and the limits hold; a module past `moduliPrevisti` is a
  409, a correction never) and `POST /:id/esami` are a connected application's only (the session gets 403;
  `lingo:courses:write`, counters `corso` 3 and `modulo` 40 a day); `GET /` (session and `lingo:courses:read`)
  lists the caller's courses; `GET /:id/struttura` (token only) gives the assistant the content with its keys
  except an exam's not yet handed in, the flags and the judgements; `PATCH /:id { titolo?, moduliPrevisti?,
  obiettivo?, dataEsame? }`, `DELETE /:id`, `DELETE /:id/moduli/:moduloId` (a module never opened; 409 once a state row exists) and `GET
  /:id/export` are the session's. **The learner's goal and exam date** (G-488; migration
  `20261117120000_lingo_course_goal`) sit on the enrolment, not the course: `obiettivo { tipo, nota }` (a kind of
  `LingoCorsoObiettivo`, `ESAME_AVVOCATO`, `ESAME_MATERIA`, `AGGIORNAMENTO_NORMATIVO`, `ALTRO`, and a sentence of
  1–200 characters, only with a kind: a CHECK; `''` is no sentence) and `dataEsame` (a Rome day, from today to
  five years on when set, kept once it passes); null clears either, a goal replaces kind and sentence together.
  `goalView` puts both on `GET /`, `GET /:id`, `/oggi` (in `corso`) and the PATCH's answer; the exports carry the
  columns. Every read and write is scoped to the author: anything else is 404. The lesson
  is a closed Markdown subset (`lingo/courseFormat.ts`): HTML, links but `[testo](#cN)`, images, code, other
  heading levels, nested lists and every control character but `\n` are refused, never stripped; each `#cN`
  names an entry of the enrolment's dossier, a norm or a decision, stored as a copy of its identity
  (`rebuildNormEntry`, `rebuildDecisionEntry`) and its citation, with no call to the sources. The body limits are
  `LIMITS` in `schemas/lingo/corso.ts` (a module's body measured first, 300,000 characters). An item's right key
  is the column `corretta`, read only by an explicit `select` (`ITEM_SELECT`). `POST /api/lingo/cards` takes a
  `moduloId` for the call and `competenze` (codes) per card: a token also needs `lingo:courses:write`, the module
  must be the caller's (the user's row `FOR KEY SHARE`, then the module `FOR NO KEY UPDATE`), at most 20 cards a
  module; such a card is `daPercorso` for good,
  `POST /:id/proponi` refuses it (409, G-362), and `reviewScope` offers it from the Rome day after its module is
  done. `GET /lingo/cards` and `/:id` carry `modulo: { id, corsoId, titolo, fatto } | null` (the session while the
  switch is on; a token only with `lingo:courses:read` too). The trash takes a course (`LINGO_CORSO`: content, enrolments, states, outcomes, attempts,
  cards with their review rows; the dossier stays, answered for the toast) and a module never opened
  (`LINGO_CORSO_MODULO`, with its corrections' ids); a course card in the card trash keeps its competences and
  comes back detached when its module is gone; a dossier's trash records the enrolments that pointed at it and
  links them again; a restore holds the limits again (30 courses, the programme, 40 and 60 modules: 409). The
  account export carries `data.lingoCorsi` (the user's courses with their own enrolment, the keys of an exam not
  handed in left out) and each card's `moduloId`, `daPercorso` and codes. Everything cascades from `User`;
  `deleteUserAccount` locks the person's courses before their cards, the order the course trash takes (course,
  modules, cards), and `createCourse` takes the user's row `FOR KEY SHARE` first, so neither deadlocks with it.
  **Studying (S2)**, the user's session only (a token gets 403; none is in the delegated table, so no token ever
  settles XP; the learner's own notes on a block's words too, `lingo/lessonNotes.ts`, `POST …/moduli/:moduloId/note` and `PATCH`/`DELETE
  /:id/note/:notaId`: hung on the enrolment, never in the structure an assistant reads): `lingo/courseStudy.ts` — `GET /:id/moduli/:moduloId` (the lesson; an item carries its key,
  explanations and the caller's outcome only once answered), `POST …/apri`, `POST …/risposte { domandaId, scelta }`
  (graded on the server; one outcome per item, a retry answers the stored one with `registrata: false`; the first
  answer opens the module), `GET`/`POST …/aperta` (the model answer and rubric once the quiz is whole and, under 70%,
  the hybrid's choice graded; the ticks sit on the open question's row, never scored, Q6), `POST …/fine` (the whole
  quiz; `quizPercentuale` floored; idempotent), `POST /:id/domande/:domandaId/segnala` (an answered item; changes no
  score, Q7), `POST …/ritira` (opened, and a live correction supersedes it), `POST /:id/esami/:esameId/inizia` (once
  every counting module is done; one attempt per exam, never a key before the hand-in) and `…/consegna { risposte,
  aperta? }` (graded at once: 70% overall and 60% on each competence, an item left blank is wrong; idempotent), then
  `…/aperta { spuntate }` (the opinion's ticks once handed in, when the rubric is shown; never scored). Every
  study write locks the course `FOR KEY SHARE` (the course and module trash take it `FOR UPDATE` first), then the
  user's row `FOR KEY SHARE` (an account's deletion locks courses before it deletes the user), then the enrolment
  `FOR NO KEY UPDATE`; the XP lock last. `lingo/courseMastery.ts` is mastery as a pure function (§4: five answers in
  a Rome day make a session; «acquisita» at two sessions of 80% seven days apart; «da riprendere» at a fall under
  60% after an acquisition); `lingo/courseProgress.ts` reads its answers (module and exam items whose choice was
  graded, a course card's first grade of each Rome day from the log, «Bene» or «Facile» right, a withdrawn module's
  items and cards left out) and writes «superato» (`evaluatePassed`, once, under the enrolment's lock: at an answer,
  the end, a withdrawal, a hand-in, a course card's grade, the course page). `lingo/coursePage.ts`: `GET /:id` (the
  competences' state and numbers, the modules, what «in preparazione» lacks, the exam's state with
  `nuovoEsameDal`, the dossier, the cards `{ dovute, nuove, inAttesa, verifica }`; it settles credits left behind),
  `GET /oggi` (per course: the module to suggest, none on a day one was done, and the due and check cards; writes
  nothing), and the course's review: `GET /srs/sessione?corso=` adds **check cards** (`verifica: true`) for the
  competences whose next session counts today, «da riprendere» first, never a new card or one graded today, none for a
  competence whose reviewed cards cannot reach five answers today (they would be drilled daily), at most once every
  seven Rome days (`wantsCheckCards`); after them an «acquisita» competence weekly from its last valid session, then
  a «da iniziare» one with answers from the day after its first ones, then weekly (G-390: the constants
  `CHECK_ACQUIRED` and `CHECK_UNSTARTED`, both on). **Missions:** «Completa un modulo» (30, at 70%, at
  most two a Rome day, the rest credited by a later event or the course page) and «Supera un percorso» (100, for three
  competences and three counting modules at least), settled in `settleMissions` with the events `modulo`, `esame`,
  `corso` and a course card's `revisione`; neither is in «Le missioni di oggi».
- **The short lesson** (LC63; migrations `20261117100000_lingo_lessons`, `20261117100001_lingo_lessons_period`).
  `routes/lingoLezioni.ts` over `lingo/lessons.ts`, session only (in no delegated row, so a token gets 403).
  `POST /api/lingo/lezioni { materia }` builds 5–8 exercises from the subject's cards in `reviewScope` (at least
  `LESSON_MIN_CARDS` = 4, else 409 with the reason; at most `LESSONS_PER_DAY` = 20 a Rome day, else 429): multiple
  choice, true or false, article ↔ institute, a word taken out of a card's answer — the cards' own words, no sentence
  of its own. `LingoLezione` (`lingo_lezioni`, cascade from `User`) stores them with their keys; the answer carries
  none. `POST /:id/risposte { indice, risposta }` grades on the server, stores `{ indice, giusta }` and answers the
  key; a second answer is `registrata: false`. The answer that completes the lesson sets `finitaIl` and, in its
  transaction, `settleMissions` with `{ tipo: 'lezione' }` credits «Lezione» (`LESSON_MISSION`: 10, at most three a
  Rome day, `L:<lesson id>`, fonte `LEZIONE`; not in «Le missioni di oggi»). The export carries `data.lingoLezioni`
  without the exercises' words (cards' texts, often other people's).
- **The read by institute** — `GET /api/lingo/srs/percorso?materia=` (`lingo/percorso.ts`; spec
  `docs/superpowers/specs/2026-10-19-gymnasium-restyle-design.md` §6, G5). Answers `[{ materia, istituto, nuove, apprendimento, consolidate, dovute }]`, sorted by
  subject then institute, over exactly the cards the session may offer (`reviewScope`: one's own
  drafts / proposed / validated cards plus the community's validated ones in the subjects of
  `materieComunita`; `materia` optional). Same institute name in two subjects = two rows. `nuove`: no review
  state of the user; `apprendimento` / `consolidate`: reviewed, interval under / at least
  `CONSOLIDATED_DAYS` (`maturity`, the split of `stati` in the progress read); these three partition the
  cards. `dovute`: reviewed and `dueAt` before the end of today in Rome (`startOfRomeDay(today, 1)`, overdue
  included), a **subset** of `apprendimento + consolidate`, not capped by the daily goal. No migration; it
  counts new cards with a `groupBy` (`newCardsWhere`) and reads only the user's review states, as the progress read does.
- **`lingo/studyDay.ts`** — what «a day» is (spec decision 18): `romeDay`, `daysBetween`
  and `startOfRomeDay`, on `Intl` alone, the same under any `TZ`. `startOfRomeDay` takes
  Rome's offset at the UTC-midnight guess and subtracts it: exact, because Rome changes
  its clocks at 01:00 UTC, never near its midnight. Never compute a study day from the
  server's local date or the browser's.
- **LingoLex cards** (data layer): `LingoCard` and
  `LingoCardAncora` (`lingo_cards`, `lingo_card_ancore`). `schemas/lingo/card.ts`
  is the strict contract: one to ten anchors, a lower-case SHA-256 fingerprint,
  at most one primary, and the caller cannot set state, score, author or id.
  `is_primary` defaults to false in the database: the service is the only thing
  that decides which anchor is the primary one.
  `lingo/cards.ts` `createLingoCard(authorId, input, client?, origin?)` is one nested write that
  starts the card as `BOZZA_PERSONALE`; `lingo/cardStates.ts` holds the
  lifecycle (`canTransition`; proposed → draft is the withdrawal). The author is optional: when an account goes
  (`deleteUserAccount`, used by `DELETE /auth/account` and by the administrator's
  `DELETE /admin/users/:id`; never delete the user row by hand) the cards the
  community has taken up (proposed, validated, to review) stay without an author,
  and the person's drafts and archived cards are deleted with them, in one
  transaction that locks the person's cards first, so a vote archiving one meanwhile
  finishes before the states are read (plan, decision 14). Their votes outlive them, anonymous
  (`LingoValidazioneCard.utenteId` `SET NULL`), as do the text versions they wrote
  (`autoreId` `SET NULL`); their acceptances go. A card's votes go with the card: one
  restored from the trash comes back without them. Before leaving, the person can remove
  everything they wrote for others at once (G-558): `POST /auth/contributions/remove { password }`,
  session only, one transaction (`account/removeAllContributions.ts`) — their glosse, then their
  replies and comments, newest first, by the author's own delete rule (`deleteOwnThreadIn`,
  `deleteOwnCommentIn` in `controllers/communityController.ts`); the Forum validations they gave;
  their proposed cards withdrawn; their validated or under-review cards by G-556; their votes' reasons
  erased (G-557). It answers `{ glosse: {cancellate, svuotate}, risposte: {cancellate, svuotate},
  validazioniForum, schede: {ritirate, cancellate, senzaNome}, motivazioni }`; a wrong password is a
  400 and changes nothing. `GET /auth/export` includes the user's cards
  as `data.lingoCards`, their votes as `data.lingoValidazioni` (card id, verdict, reason, time)
  and their acceptances as `data.lingoAccettazioni` (key, version, time). Review data is personal: `LingoStatoRipasso`
  (`lingo_stato_ripasso`, one row per user and card, indexed by `(utente_id, due_at)`),
  the append-only log `LingoRevisioneSRS` (`lingo_revisioni_srs`, kept to fit the weights
  later) cascade from the user and from the card, `LingoPreferenzeStudio`
  (`lingo_preferenze_studio`) from the user; the export carries the log as `data.lingoRipassi` (not the derived state)
  and the preferences as `data.lingoPreferenze` (null when never saved), and the stored study days
  as `data.lingoGiornate` (`giorno` as 'YYYY-MM-DD', with `voti` and `ripassiDovuti`); `LingoGiornataStudio` cascades from the user,
  as do the XP credits (`data.lingoCreditiXp`: mission, period, day, points, kind of event, subject).
- **The planner's tasks** (Opus, wave 1; the task model answered in the owners' notes, answers
  1–4, 7, 11, 13): `Task` (`tasks`, migration `20261025100001_planner_tasks`: a new table and two
  enums, nothing else; CHECKs for priority 1–4, a time only with its date, a positive duration, no
  self-parent). The owner's alone (`userId`); `assigneeId` stays null until sharing (wave 4) and no
  route writes it, nor `durationMinutes`. `dossierId` null = the inbox; a subtask always sits in its
  parent's dossier, and a task moved to another dossier takes its subtasks and loses their entries.
  `dossierItemId` is an entry of the same dossier: `SET NULL` when the entry goes (trash included,
  not restored with it) and cleared by `moveDossierItem`. Planned date and deadline are two
  Europe/Rome civil days (`DATE`, through `dayToDate`/`dateToDay`) with an optional `TIME`
  ('HH:MM'); «today» is `romeDay`. The deadline is what the user wrote: nothing computes one (wave
  2), and no wording may suggest it. Repetition (`tasks/recurrence.ts`): a closed RRULE subset —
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
  the same transaction and the series resumes from its kept day. Routes
  (`routes/tasks.ts`, `/api/tasks`, session only — not in the delegated table): `GET
  ?view=today|upcoming|inbox|dossier|trash[&dossierId]` (`today`: planned or due today or before;
  `upcoming`: planned or due today to +6; open tasks only; at most 1000, `truncated`), `GET`/`PUT
  /:id`, `POST /`, `POST /:id/complete`, `/:id/reopen`, `POST /reorder { taskIds }` (one list at a
  time — same dossier, same parent — else 400; one `UPDATE … FROM unnest … WITH ORDINALITY`, never a
  loop of updates inside the interactive transaction's 5 s), `DELETE /:id`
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
  entry or parent is a 404 (`tests/tasks.idor.test.ts`). **A title may name a client**: no message
  repeats one, closed values answer without echoing, and the router's own error handler logs a
  database error by kind and code only, never Prisma's message. `serializeTask` is the one answer
  shape. The account export carries them as `data.tasks`: the user's own, the trashed ones too
  (days 'YYYY-MM-DD', times 'HH:MM'), never `assigneeId` (another person's id from wave 4) — the
  export's rule, no other person's id, name or text. They cascade with the account, and a task
  assigned to a deleted account loses its assignee.
- **A case's act files** (LC50, server part; testing only, no real client files until the volume has a
  backup off the host). `routes/praticaFiles.ts`, mounted at `/api/dossiers` before the dossier routes;
  the user's session only (the three LC56 rows left the delegated table with the practices, T170). `GET /:dossierId/files` (originals with
  `versioni`, and `cestino`), `POST /:dossierId/files` and `/:dossierId/files/:fileId/versions` (multipart
  `file`; 25 MB a file, 500 MB a case, 2 GB a user, the trash counted; PDF, DOCX, DOC, ODT, RTF, TXT,
  JPG, PNG, the extension agreeing with the first bytes, 415 otherwise; 413 over a ceiling),
  `GET /:dossierId/files/:fileId/content`, `POST …/trash` and `…/restore` (an original takes its
  versions), `DELETE /:dossierId/files/:fileId` (only from the trash: rows and disk), `GET|PUT
  /:dossierId/istruzioni { testo }` (Markdown, at most 20,000 characters). Another user's dossier or file
  is a 404. `pratica/fileStore.ts`: AES-256-GCM, a random key per file wrapped with `PRATICA_FILES_KEY`
  (32 bytes, base64), the file id as AAD of both; the blob at
  `PRATICA_FILES_DIR/<userId>/<dossierId>/<fileId>`, the wrapped key in `pratica_files.chiave_cifrata`.
  Both read per call: without a valid key the file routes answer 503 (the instructions still work).
  A download is decrypted whole and its tag verified before a byte goes out; a tag that fails (the key
  changed: there is no rotation) is a 500 that says so. `scripts/datakit` backs up the `pratica_files`
  volume with the others; the key is never in a backup. `pratica_file_accessi`
  logs each listing, download, deposit, trash, restore and deletion (user, client, file, time; no
  foreign key to the file). No table has a foreign key to `dossiers`: a dossier in the trash keeps its
  files (unreachable, the owner check finds no dossier) and gets them back on restore;
  `purgeTrashEntry` and `sweepExpiredTrash` remove them (`removeDossierFiles`), and `deleteUserAccount`
  removes the user's directory after its transaction. `readPraticaFileContent` is an internal reader no
  route calls. `tests/praticaFiles.test.ts`.
  **An exchanged MCP token** reaches none of these routes since T170 (13 December 2026): LC56 (16 November 2026) had
  opened three to it (`contesto`, a file's text, an act deposited), and they left with the practices, which are the
  desktop app's. `pratica/docText.ts`: text out of DOCX (`word/document.xml`), ODT (`content.xml`) and TXT,
  and a minimal DOCX in, with `node:zlib` only (no package reads PDF here). `tests/praticaFilesMcp.test.ts`.
- **Search history** (`controllers/historyController.ts`, `/api/history`): a row is a
  norm (`act_type`) or a court decision (`decision_key`), never both and never neither: the
  `search_history_one_kind` CHECK (migration `20261015100000`, not in Prisma's model) holds it
  and `parseHistory` answers the Italian 400s first. A decision key must read back through
  `norms/decisionKey.ts` (`readDecisionKey`). The five-minute de-duplication runs per kind
  (by key for a decision). Responses carry `decision_key` and a nullable `act_type`.
- **Development mode**: `User.devModeAllowed` is set only by `PUT /admin/users/:id`
  (`devModeAllowed`); revoking it writes `devMode: false` in the same update. The user's own
  switch is `PUT /auth/dev-mode {enabled}`, a strict schema (an extra key is a 400, not
  stripped), session-only (not among the delegated routes), 403 «Modalità sviluppo non
  abilitata per questo account» without the permission; the check is part of the write
  (`updateMany` with `devModeAllowed: true` in the `where`), so a revocation between
  `authenticate` and the write cannot leave the mode on. The mode only hides surfaces in the
  web app, it never grants a permission. `GET /auth/me`, the login and the switch answer with
  one shape (`toMeResponse`) carrying `dev_mode_allowed` and `dev_mode`;
  `tests/devMode.test.ts`.
- **Account data**: `GET /auth/export` (the user's data, minus password and
  tokens; the MERL-T consent and its history as `data.merltConsenso` and
  `data.merltConsensoStorico`, with the notice version of each choice) and
  `DELETE /auth/account` (password re-checked; every relation to
  `User` cascades, except the community's study cards and the Community's glosse,
  replies and comments, which stay without an author, the reports and moderation
  acts, which stay without their person, and the validators' votes and the text versions an administrator wrote,
  which stay anonymous: see LingoLex cards). A person who ever gave MERL-T a
  consent also gets an erasure request in MERL-T, written in the deletion's
  transaction and retried until MERL-T confirms (`services/merlt/userData.ts`,
  `docs/merlt/claude-notes.md`). Reached from the Settings modal. The export's
  history rows include `decisionKey` (raw Prisma fields, as the rest of the export); its
  discussion threads keep a release's time but not the releasing admin's id.
  The export holds only what the user wrote or what is about them, never another
  person's id, name or text (G-306): under a thread the others' replies are a
  count, `repliesFromOthers` (the user's own replies are in `data.comments`); a
  note, highlight, dossier, quick norm or alias taken from someone else carries
  `fromAnotherUser: true` instead of `originalAuthorId`, and an archived
  environment's content has its `originalAuthor`/`originalAuthorId` keys turned
  into the same flag. Its `authorId`, `username`, `user_id`, `email` and the like
  (`IDENTITY_KEYS` in `authController.ts`; case, `_` and `-` folded), at any depth,
  stay only when they hold the user's own id, username or email (a person object,
  `user`, `owner`, `suggester`, `reporter`, goes whole): an environment imported
  by hand may be someone else's file. Persons are also read by shape
  (`personKind`): an object whose own `id` is another user's, beside a name, goes
  whole; an id beside `username`, `email`, `displayName`, `fullName` and the like,
  or another user's id beside a name in an object with no `id` of its own, loses
  its ids and names, whatever they are called; the user's own record stays, and so
  does an object with the user's own id beside a name (`{ name, userId, folderId }`).
  Any `originalAuthor…` key is the web's attribution and becomes `fromAnotherUser`
  (never inside a search's `searchParams`: the row's own flag says it). Another user's
  id or email (the export's ids and emails are looked up among the users) goes
  under any key, or is covered by `[altro utente]` inside a longer text. Not
  caught: a deleted user's id under a key no rule reads, and another user's
  username under such a key (a bare word cannot be told from a username). Taken
  too, in a file the user imported by hand: an `IDENTITY_KEYS` key that names no
  user (a doctrine's `author`, a client's `email`, a source's `displayName`) unless
  it holds the user's own identity, and the ids and names of an object that pairs a
  `PERSON_KEYS` key with an id not the user's (`{ id: 'src-1', displayName: 'Gazzetta' }`
  loses both), and a key that only starts like the attribution (`originalAuthority`
  goes, and leaves a `fromAnotherUser`). A taken proposal's texts (a quick norm's `label`, an
  alias's `expandTo` and `description`) travel as they are, like a taken note's
  text: the user took them and may have changed them. A dossier entry's and a snapshot's `content`, and a quick
  norm's or an alias's `searchParams` (a proposal's JSON, stored as it came), are
  read the same way (a dossier imported from a link keeps a note entry as the
  client sent it). An archived environment's `author`
  travels only when it is the user's own username (a Forum download stored its
  publisher's), else `null`. `tests/accountData.test.ts`, and
  `tests/accountExport.otherUser.test.ts`: a second user touches the first one's
  world everywhere (replies, votes, reports, suggestions taken, declined and
  pending, a Forum download, Gymnasium votes and reviews, notifications) and the
  whole serialized export must hold none of their id, username, email or text.
- **`GET /api/health/detailed`** — a `SELECT 1`, for the frontend's health
  banner. The Python `/health/detailed` is the one that probes the sources
  (see Key API Endpoints).

## Prisma migrations

Write a migration by hand in `prisma/migrations/<timestamp>_<name>/migration.sql`,
following Prisma's naming, then apply it with `npx prisma migrate deploy`, run
`npx prisma generate`, and check with `npx prisma migrate status`. Never
`prisma migrate dev`: on a drifted database it offers to reset it, and an agent
can accept (the shared hook refuses it). To get the exact SQL without a
database, `npx prisma migrate diff --from-schema-datamodel <copy of the old
schema> --to-schema-datamodel prisma/schema.prisma --script`. Do not run
`prisma format` on `schema.prisma`: it realigns about ninety untouched lines
(measured) and buries the diff that the other developer is asked to review.

## Tests

Only through `npm test`: the setup refuses a database whose name lacks "test". Each run creates a
database of its own beside the one `DATABASE_URL` names (`<name>_run_<pid>_<random>`), applies the
migrations to it with `prisma migrate deploy` and drops it at the end (`tests/globalSetup.ts`,
vitest's `globalSetup`); `tests/setup.ts` points `DATABASE_URL` at it before anything reads the
variable. No Prisma command that drops data runs: Prisma 7 refuses its reset when an AI agent runs
it, a safeguard never worked around (G-542). The role in `DATABASE_URL` must be allowed to create
databases (the CI service's is; locally it may need `CREATEDB`). A run stopped with Ctrl-C or killed
skips the teardown and leaves its database behind: list them with
`SELECT datname FROM pg_database WHERE datname LIKE '%\_run\_%'` on the test server and drop the
ones no run is using. Nothing drops them automatically, since two runs on one server cannot tell an
orphan from a live one. Before every test
`tests/setup.ts` empties every table of `public` but `_prisma_migrations` and puts back the text
versions the migrations insert (`lingo_testi_versioni`, read once right after the migrations):
every test starts from empty tables plus the versions of each text to accept that a fresh
database has. The seeded `lingo_impostazioni` rows are not put back: a missing row reads as the
default, as it always has in the suite. The tables come from the catalog, so a new table is
emptied with no change to the setup; one statement deletes them, each table after those that
reference it (`tests/testDatabase.ts` `deletionOrder`; the two cycles among the keys, a dossier
and its Forum copy, a glossa and its accepted reply, are broken at a `SET NULL` key). A `TRUNCATE`
cost about 200 ms a test, the DELETEs a few. No table has a sequence or an identity column and
the migrations create no trigger, so there is no counter to restart. Two differences remain. A
`TRUNCATE` gave each test brand-new table files, so a read without `ORDER BY` usually came back
in insertion order (a sequential scan of rows never updated); after DELETEs Postgres may put a new row in space freed earlier, so a test that
compares a list in order must ask for one. And a schema change a test leaves behind (a `CHECK`
added for a moment, undone in a `finally`) would reach the next files: each file compares the
schema with the one the run started from (`SCHEMA_FINGERPRINT`) and refuses to run when it
differs. Under `npm run test:watch` the run's database is made once, at start: restart it after
adding a migration. The global setup builds a Prisma client in vitest's main process, whose environment the
test processes inherit, and takes out what it loads at once, as below. The suite's environment is `.env.test` and the setup's own
values, never a development `.env`: `dotenv` is mocked in the setup (so `src/config.ts` reads
nothing); Prisma 7 loads no `.env` of its own (G-612), so nothing else needs wrapping; and every
`OAUTH_*` / `MERLT_*` that `.env.test` does
not name is dropped, a shell export too — `tests/devEnvGuard.ts`. A development MCP secret once made the whole
OAuth suite answer `invalid_client` in the main checkout only. nock is replaced by a fetch shim (vitest
alias) because nock 14 corrupted supertest's sockets, and the suite shares one
persistent server bound to `127.0.0.1` (a wildcard bind on macOS could share its
port with another local process).

## Container image

`apps/server/Dockerfile` (context: this folder) has two targets. `runtime` carries the
production dependencies and `dist/` (the generated Prisma client inside it), on Debian slim,
as user `node`, with an exec-form `CMD` so SIGTERM reaches the graceful shutdown. Prisma 7 has
no query engine binary; openssl stays for the CLI's schema engine in the `migrate` target.
`migrate` is a one-shot (`prisma migrate deploy`) from the build stage, which has the
`prisma/` folder (schema and migrations) the runtime does not. `prisma` is a production
dependency since G-555, so the blocking `npm audit` covers the CLI that writes to the
production database; the runtime takes it out again (`npm uninstall --no-save prisma`), since
from Prisma 7 it brings about 200 MB the server never loads (G-612). `.dockerignore` excludes every `.env*`: a secret never
enters an image. The admin seed runs compiled: `node dist/utils/seed.js`.

Under `infra/compose.app.yml` the server's `DATABASE_URL` and the secrets it shares with
MERL-T (`MERLT_INTERNAL_SECRET`, `MERLT_API_KEY`) come from `infra/.env`, not from
`apps/server/.env`, whose `DATABASE_URL` points at localhost for the development flow;
`apps/server/.env` keeps the server's own (the JWT secret, the admin seed). The MERL-T
dead-letter log (`MERLT_DEAD_LETTER_DIR`, default `./logs`; a file a day, deleted after
`MERLT_DEAD_LETTER_RETENTION_DAYS`, no personal data: `docs/merlt/claude-notes.md`) is a
volume and the root filesystem is read-only.

## Environment Variables

**Node backend** — see `apps/server/.env.example`. `REDIS_ENABLED` defaults to
`"true"` there to mirror production; set `"false"` for dev without Redis.
`NORMA_WATCH_ENABLED` / `NORMA_WATCH_INTERVAL_MS` / `LEGAL_API_URL` drive the
saved-norm watcher (see the Node backend section); all three have defaults.
`SCRAPE_QUOTA_POINTS` / `SCRAPE_QUOTA_WINDOW_SECONDS` / `SCRAPE_IP_POINTS` (defaults
300, 60, 1200) size the quota behind `GET /api/auth/verify`; `SCRAPE_ANON_SHORT_POINTS` /
`SCRAPE_ANON_SHORT_WINDOW_SECONDS` / `SCRAPE_ANON_DAY_POINTS` (articles opened: 60, 600, 300; 0 short points turns
it off), `SCRAPE_ANON_OTHER_SHORT_POINTS` / `SCRAPE_ANON_OTHER_DAY_POINTS` (the other requests: 300, 1500) and
`SCRAPE_ANON_GLOBAL_POINTS` (3000) the norms read without a login (G-774).
`PRATICA_FILES_KEY` (32 bytes, base64; `openssl rand -base64 32`) and `PRATICA_FILES_DIR` drive a
case's act files (no default for either: without them the file routes answer 503).
`OAUTH_*` configure the authorization server (see `.env.example`);
`tests/setup.ts` lifts its per-address limits for the suite and sets a test
`OAUTH_MCP_CLIENT_SECRET`.

## Critical Files

Breaking one of these breaks the product. Read before editing.

**Backend** — `prisma/schema.prisma` · `src/lib/prisma.ts` · `controllers/` (`environmentController`,
`quickNormController`, `customAliasController`, `dossierController`) ·
`routes/` (all authenticate-gated, mounted on `/api`).
