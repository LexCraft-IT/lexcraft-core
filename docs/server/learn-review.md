# Learn: review, FSRS, streak, progress, XP

## The engine: FSRS v4

**`src/srs/fsrsEngine.ts`** — the spaced-repetition engine: FSRS v4 as a pure
function (`review(previous, rating, elapsedDays, options)`), no database and
no dependency. Checked against `ts-fsrs@3.0.0`, which is FSRS v4 proper
(`ts-fsrs@3.5.x` is FSRS 4.5, another curve and other weights): bit-identical
over 100,000 random reviews. The stability update uses the *new* difficulty
and difficulty is rounded to two decimals at each step, as the reference does.
No learning steps in minutes. Every exported function refuses what is not a
finite number in range with a `RangeError`, including a custom set of weights
that overflows: a NaN must never reach a stored row.

## Card review

**Card review** (`routes/lingoSrs.ts`, `/api/lingo/srs`, session only — not in the
delegated table, so every path is a 403 for an exchanged token; Studia spec decisions
7–9, 17, 18): `GET /sessione?materia=&istituto=` (`istituto` only with `materia`, else 400; exact match on the values `/percorso` returns, so a stop round-trips; a session narrowed this way never marks the day's queue finished; `?corso=` alone narrows to one course: `learn-courses.md`) answers `{ conteggi: { dovute, nuove }, cards }`,
the due cards first (earliest `dueAt`, at most 500 fetched, `dovute` exact), then the
new ones (oldest first) up to the daily goal minus the cards introduced today — state
rows with `reps = 1` reviewed today, since only a day's first grade is recorded — so
the goal holds across devices, and across subjects: a session narrowed to one subject
still counts the day's new cards of every subject; each card carries `nuova`, `comunita` and `anteprima`
(the days each grade would give, `previewIntervals`). `lingo/reviewQueue.ts`
`reviewScope(userId, materieComunita, courseDay, materia?, istituto?)` is decision 8: the user's own drafts, proposals
and validated cards (a course card only from the Rome day after its module was done by the user's enrolment, and
not once withdrawn: `courseCardModuleDone`; none at all while `lingo_courses` is off, `courseDay` null — read it
with `courseDayFor`), the community's validated cards in the subjects switched on, and the public cards the user
added from the community's page (T209; both without the ones a moderator hid) —
never `autoreId != me`, which in SQL would drop the cards whose author is gone. `POST /revisioni { cardId,
rating, durataMs?, risposta? }` (`risposta` is required for a true/false or a fill-in-the-blank card and a 400 on any
other: the server decides `esatta`, a wrong answer is graded 1 whatever was sent, a right one refuses 1): one transaction serialised on the pair by
`pg_advisory_xact_lock` (a first review has no state row to lock), the card row held
`FOR KEY SHARE` (a grade racing the trash waits, then answers 404; a P2003 is a 404 too), the scope checked
again inside it (404, nothing written), a second grade the same Rome day answered
`registrata: false` with nothing written; otherwise FSRS's `review` with the elapsed
Rome days, the state row upserted (`dueAt` = 00:00 Rome of the due day, `reps`,
`lapses`) and a log row appended. `GET`/`PUT /preferenze`: the daily goal of new cards
(1–200, default 20), the review goal `ripassiAlGiorno` (1–200, default 10) and the
community subjects; `GET` never creates the row.

## Today's counts, read only

**Today's counts, read only** — `GET /api/lingo/srs/conteggi` (G-356; session only, no parameters: any is a 400)
answers `{ giorno, dovute, nuove }`: the Rome day, the cards due by its end and the new cards it still allows
(the daily goal less the cards introduced today, at most those available), over the whole `reviewScope`, the
same counts `/sessione` answers in `conteggi`. For a page that only shows them (Opus's «Oggi»): unlike
`/sessione` and `/progressi` it never marks the day's queue finished, settles a mission or credits points, and
writes no row (not even the preferences). `tests/lingoConteggi.routes.test.ts` checks that nothing is written.

## The streak and the progress dashboard

**The streak and the progress dashboard** (spec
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

## XP and levels

**Gymnasium XP and levels** (spec `docs/superpowers/specs/2026-10-20-gymnasium-xp-levels-design.md`,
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
G-318), the courses' study writes and course page (`lingo/courseStudy.ts`, `lingo/coursePage.ts`: `learn-courses.md`),
`readProgress` and the unnarrowed session read when it marks the queue finished — the two reads in a
transaction that takes `users` `FOR KEY SHARE` first, or the credit's insert deadlocks with an account
deletion. Lock order: cards, today's day row, the XP lock. `lingo/levels.ts` is the curve (100 + 25·(n − 1),
no ceiling, integers; only ever gentler after release); the level is never stored, `lingo/xpLedger.ts`
`levelNow` computes it. Answers: the grade (recorded only), the proposal and the vote carry `xp: { crediti,
livello, nuovoLivello }` (the vote's answer is `{ stato, xp }`, the proposal's the card plus `xp`);
`GET /progressi` carries `livello`, `missioni` (never narrowed by `materia`; `convalida` only for a validator,
`caso` always `in-arrivo`) and `crediti`, the credits that read wrote. The export carries the ledger as
`data.lingoCreditiXp` without the events' ids. No MCP tool reads or writes XP.

## The read by institute

**The read by institute** — `GET /api/lingo/srs/percorso?materia=` (`lingo/percorso.ts`; spec
`docs/superpowers/specs/2026-10-19-gymnasium-restyle-design.md` §6, G5). Answers `[{ materia, istituto, nuove, apprendimento, consolidate, dovute }]`, sorted by
subject then institute, over exactly the cards the session may offer (`reviewScope`: one's own
drafts / proposed / validated cards plus the community's validated ones in the subjects of
`materieComunita`; `materia` optional). Same institute name in two subjects = two rows. `nuove`: no review
state of the user; `apprendimento` / `consolidate`: reviewed, interval under / at least
`CONSOLIDATED_DAYS` (`maturity`, the split of `stati` in the progress read); these three partition the
cards. `dovute`: reviewed and `dueAt` before the end of today in Rome (`startOfRomeDay(today, 1)`, overdue
included), a **subset** of `apprendimento + consolidate`, not capped by the daily goal. No migration; it
counts new cards with a `groupBy` (`newCardsWhere`) and reads only the user's review states, as the progress read does.

## What «a day» is

**`lingo/studyDay.ts`** — what «a day» is (spec decision 18): `romeDay`, `daysBetween`
and `startOfRomeDay`, on `Intl` alone, the same under any `TZ`. `startOfRomeDay` takes
Rome's offset at the UTC-midnight guess and subtracts it: exact, because Rome changes
its clocks at 01:00 UTC, never near its midnight. Never compute a study day from the
server's local date or the browser's.
