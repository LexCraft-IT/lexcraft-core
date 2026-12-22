# Plan: shared passages of court decisions (T212)

Spec: `docs/superpowers/specs/2026-12-21-decision-passages-design.md`. One pull request per step, each reviewed
independently before merge; the web's after the core's they read. Migration reserved by name before PR 1.

## PR 1 — core: the short glossa, its label, the feed's filters (blocked on D7)

Migration `20261221120000_decision_passage_sharing` (hand-written, `apps/server/CLAUDE.md`):
- `article_threads.passage_label text NULL`, CHECK `passage_label IN ('massima','principio','utile')`, CHECK
  `passage_label IS NULL OR (target_kind = 'decision' AND passage_quote IS NOT NULL)`.
- With D7a: `passage_checked_at timestamptz NULL`, `passage_check text NULL` CHECK `IN ('present','gone','unread')`,
  both null or both set; index `(target_kind, passage_checked_at)` for the nightly job.

Tasks:
1. Schema and migration; `schema.prisma` in step.
2. `createThreadSchema`: body optional (≤ 280) only for a decision with a passage; `label` accepted only there.
   Edit route: the author changes line and label; moderation may clear the label. Tests first.
3. Audit every read of an empty body (`body === ''`, `!body`, `excerpt`) so a short glossa is never taken for an
   emptied one; tests on the feed row, the thread view, the profile's lists, the export.
4. Feed: `passages=true`, `label=`; view fields `passageLabel`, `passageStart`. Tests.
5. With D7a: `forum/passageCheck.ts` — read the decision (`readDecision`), compare quote at start in the projection
   (the renderer's tolerance), store the result; called after creation without blocking the answer;
   `isPassageWithheld` reads the check (≤ 7 days). Tests with a stubbed Python API (nock), fail-closed cases.

Verification: `npm --prefix apps/server test` on the touched files against a throwaway Postgres; build.

## PR 2 — core: the nightly re-check (only with D7a)

A periodic job in the server, built as `utils/normaWatcher.ts` and `citex/communitySweep.ts` are: the oldest checks first, at most N per run (N in config, default 200), through
the scrape gate; logs counts only. Tests; the deploy scripts' test if the job is wired there.

## PR 3 — web: share from the decision's reader

`SelectionPopup` «Condividi il passaggio» (not in the desktop app), the small composer (labels, one line, the
licence the first time), the label as the margin sign's name, the «Passaggi condivisi» list in the decision's
panel, `?glossa=<id>` focusing the thread. Tests: composer, popup in app mode, deep link, `decisionRender.test.ts`
untouched (no character added). Browser pass at 390 px and dark on the slice's Vite.

## PR 4 — web: the Forum section «Passaggi delle sentenze»

`/forum/community/passaggi`, the view switch on the Community page, filters (label, court, subject, sort), rows
linking to `decisionPath(...)?glossa=<id>`, «Passaggio in verifica» for a withheld quotation, read-only in the app.
Tests; screenshots before/after (`scatti.py`, `confronta.py`).

## PR 5 — web: «Crea scheda» from the decision's reader (D6)

Coordinated with learn-schede (t116) first. Wire `onCreateCard` in the decision's reader with the decision as
anchor. Tests; browser pass.

## Order and stops

PR 1 waits for D7 and the migration's reservation. PR 3 and PR 4 wait for PR 1 merged. PR 5 is independent of
PR 1–4 and waits for t116's ok. No release here: Alfred releases.
