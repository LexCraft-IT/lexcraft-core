# The Forum's Community: glosse, votes, profiles, subjects, validation, appeals, moderation

## The data, and what expires

**The Forum's Community** (G-304, G-392; the later spec is `docs/superpowers/specs/2026-11-14-forum-community-server-design.md`): discussion on someone's glossa, built on the tables of `reader-forum-citex.md`. Pull request 1 (migrations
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

## The routes: feed, glossa, replies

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
something visible hangs on it (`LISTED_THREAD`), without its author's name.

### Moderation, notifications, daily limits

Moderation (moderators =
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

## Votes up and down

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
`popular` and a glossa's replies (after the accepted one) order by `score`.

### Deleting an account: the lock order

Deleting an account first
locks every glossa and then every reply the deletion writes (the ones the person voted, wrote, locked or
released), each by id, then deletes the votes (`lingo/deleteUserAccount.ts`): left to the cascade and
the SET NULLs, the rows would be locked in any order, a reply before its glossa, and could deadlock with
a reply being written or voted. In the same transaction the moderation log keeps every act on the person
and names them «utente cancellato» (`target_id` of kind `user` and `profile`, and `profile:<id>` on
report rows; G-504); the sweep repairs the `user` rows of accounts deleted any other way, never the
profile rows, since a profile takes a new id on a move to a pseudonym.

## The minimal profile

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

### «Non è chi dice di essere»

**«Non è chi dice di essere»** (G-479): `POST /forum/profiles/:profileId/report { details? }`
(`forum_profile_reports`, the profile by a plain id, one pending per reporter, the `report` counter);
the owners (admins) alone: `GET /moderation/profile-reports?status=`, `POST
/moderation/profile-reports/:profileId/resolve { action: confirm | dismiss, reason }` (confirm withdraws
the name: «nome ritirato» everywhere, no writing, no change of profile) and `…/restore { reason }`; logged
as `withdraw_name`, `restore_name` (target `profile`) or `dismiss` (target `report`, `profile:<id>`). The
sweep erases a closed report's details after 90 days, and the owners' note after 12 months (G-503). The export carries the profile and the reports one
made.

## Communities by subject: roles

**Communities by subject** (spec §C, D-214, D-267, G-478; migration `20261116100002_forum_communities`;
`controllers/forumCommunitiesController.ts`, `forum/roles.ts`, `forum/validation.ts`, `forum/appeals.ts`,
`forum/reportQueue.ts`): a community is one of Learn's five subjects, a glossa's `materia` places it;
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
subject.

### Validation

**Validation** (`forum_validations`, one per validator per glossa or reply, `ON DELETE SET NULL`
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
gave validations, cannot take a pseudonym.

### Appeals to the owners

**Appeals to the owners**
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
