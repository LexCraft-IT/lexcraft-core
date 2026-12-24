# Discussions on articles and decisions, shared passages, citex on the community's texts

## A decision's shared passage, checked against its text

`src/forum/passageCheck.ts` — a decision's passage shared in the Forum, checked against the decision's current
text (spec `docs/superpowers/specs/2026-12-21-decision-passages-design.md` §3.3, D7): `checkThreadPassage(id)` reads
the decision through the Python API (`fetchDecision` in `assistant/entryText.ts`), looks for the quotation by the
web panel's rule (`passageLands`, the twin of the web's `locatePassage`: keep them in step) and stores `present`,
`gone` or `unread` with its time. Run after the commit of a passage glossa, never failing the write.
`forum/views.ts` `isPassageWithheld` shows a decision's quotation away from the text only while the last check is
`present` and at most seven days old (or an admin released it). Never throws, logs the outcome's kind only;
`PASSAGE_CHECKS=off` makes it a no-op (the suite's `tests/setup.ts` sets it; `tests/forumDecisionPassages.test.ts`
turns it on with nock), and so does the desktop app.

### The nightly check of shared passages

`forum/passageSweep.ts` checks them again once a night (05:00-05:59 Rome time, a tick every twenty minutes,
started by `index.ts`): the public passages never checked or checked longest ago first, one at a time, at most
`PASSAGE_CHECKS_PER_NIGHT` (default 500), not those an admin released; counts only in the log, with how many are
«behind» (checked more than six days ago, or never). With a budget B, past about 6×B public passages some go past
the seven days before their turn and read «in verifica» (fail closed): raise the budget when «behind» grows. Five
reads in a row without an answer stop the night, so a source that is down does not withhold the rest.

## Glosse and replies handed to citex

`src/citex/` — the glosse and replies handed to citex (spec `docs/superpowers/specs/2026-12-17-citex-everywhere-design.md`
§5; the Python API's `POST /citations_register` and `/citations_forget`, internal, never routed by the ingress).
`community.ts`: `registerCitations(text)`, `forgetCitations(text)` (SHA-256 of the UTF-8 bytes in Node), 3 s each,
never throwing, logging the outcome and never a text; `CITEX_COMMUNITY_CALLS=off` makes them no-ops (the suite's
`tests/setup.ts` sets it, so no test reaches a real Python API; the two citex test files turn it on with a recorder); `CitationEffects` collects what a write wants and `flush()`
asks **after the commit** (forgets first), never inside a transaction. Every path that writes or removes the body of
a glossa or a reply goes through it: create (`articleDiscussionController`), edit and the author's deletion
(`communityController`, `deleteOwnThreadIn`/`deleteOwnCommentIn` take the collector, so «remove my contributions»
passes its own), moderation (`forumModerationController`: hide, show, a report's «hide», an administrator's empty),
an appeal upheld (`forumCommunitiesController`). A glossa hidden takes its replies out of sight: all its texts are
forgotten, and shown again the visible ones are registered (`communityTexts.ts`).

### Forgetting: retries and the nightly sweep

The cache keeps an entry a year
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

## Discussions

**Article discussions** (`routes/articleDiscussions.ts`): threads anchored
on `{normaKey, articleId, version}` with comments, votes up and down and
reports; `PATCH /admin/article-discussions/:threadId` (moderation) is
`requireAdmin`. `sort=recent|active|popular` orders by `createdAt`,
`lastActivityAt` (set at creation and by a reply, by nothing else), score. A thread may carry a `passage` (quotation, plain-text
offset, 32-char prefix and suffix), `articleUrn` and `textHash` (SHA-256 of the plain
projection when the thread was opened); the title is optional only for passage
threads; `GET /article-discussions/passages` lists an article's passage threads
without bodies. The stored passage is never rewritten; the reader's browser locates it.

### Discussions on a court decision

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

### Answers in Italian

Every discussion route answers its 400s and 404s in Italian (`parseItalian`,
not the global handler's English prefix); moderation on a missing thread is a
404 «Glossa non trovata».
