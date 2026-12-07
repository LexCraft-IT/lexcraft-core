# Plan: Work subjects and members (B1 + B5), local only

Spec: `docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md`. Decisions G-663…G-667. Local mode only:
every change is in `apps/server/prisma/local/`, `apps/server/src/work/` and the local tests. The online schema
(`prisma/schema.prisma`) is not touched; if a task seems to need it, stop and ask.

Rules for every task:
- test first; the file under test, then the local suite (`npm --prefix apps/server run test:local`), green before each
  commit;
- never a Prisma command that resets a database;
- no real names in fixtures: invented ones only, «Mario Rossi», «Verdi S.r.l.»;
- an independent review after each pull request, and an attack review on PR 2 and PR 4 (the local/online boundary and
  the subjects);
- PR 2–4 reach the app in one release (spec §9): a step is switched on only in the pull request that stops writing its
  text columns.

## PR 1: the contract (this plan and the spec)

Draft into develop, for the web to start on `fakeWorkApi`. No code.

## PR 2: schema, migration, the steps' code (not switched on)

1. **Fragment.** Add to `prisma/local/work.prisma`:
   - **New models:** `WorkSubject`, `WorkSubjectAlias`, `WorkParty`, `WorkOrganisation`, `WorkMember`, `WorkGroup`,
     `WorkGroupMember` and `WorkUpgrade`. Each has `id`, `version` and the dates.
   - **New columns:** on practices, `responsibleMemberId`, `collaboratorMemberId`, `visibility`, `groupId` and
     `mirrorId`; on events, `responsibleMemberId`; on the diary and the change log, `authorMemberId`; on rules,
     `validatedByMemberId`.
   - **Header directives:** the `local-field` `Task.workAssigneeMemberId` with its relation, and the `back-relation`
     `User.workMember WorkMember?`.
   - **Relations:** named relations (`WorkPracticeResponsible`, `WorkPracticeCollaborator`, …); `SetNull` on member
     references; `NoAction` on `WorkSubject.mergedIntoId`.
   - Every scalar field with the class and mirror rule of spec §2–§4. Ids of subjects and members, and every reference
     to them, are `personal; never`.
   - Tests:
     - `workClasses.test.ts` with its model list and `Task`'s local fields extended. The pull request says these lists
       grow on purpose.
     - A new case holds the subject's fields and every `*MemberId` and `subjectId` to `personal; never`.
2. **CHECKs** in `prisma/local/checks.sql`: kinds, roles, sides, member roles and states, visibility (`group` exactly
   when `groupId` is set), the tax code's and VAT number's shapes, a name never blank and without a NUL. No uniqueness
   here: `checks.sql` takes CHECKs only, and a party's uniqueness is the service's (spec §2.3).
3. **Derivation and migration.** Run `npm run local:schema`, then `npm run local:migration`, and read the SQL by hand.
   - `workOnline.test.ts`: no new table online, and no `tasks.work_assignee_member_id`; all of them locally. Its list of
     directives grows.
   - The derivation's drift check, and `checks.test.ts`.
   - `workMigration.test.ts`: a file of the release before keeps every row of the rebuilt tables; a file of the first
     release, through every migration shipped, has the schema of `init.sql` (spec §8).
4. **The steps** go in `src/work/upgrade/`: `membersFromNames.ts` and `subjectsFromNames.ts`, with a `runUpgrades(tx,
   { userId, registerId }, enabled)` that `ensureWorkReady` will call. They are not called yet, and a test holds that
   nothing names them outside their folder. How names are compared is `src/work/names.ts`, pure.
   - Tests, one per case of spec §4 and §8 «Steps»:
     - the catalogue's mark left out;
     - one name; several names, with and without the username among them;
     - company forms; equal names across practices; the judge; the PEC;
     - idempotent, and rolled back on a failure;
     - log rows with source `import`;
     - no name in the logs (the logger spied).

## PR 3a: the steps wired, none switched on

Mergeable before the owner's answers: nothing changes for the lawyer.

1. `src/work/upgrade/index.ts`: `ENABLED_UPGRADES` (empty). `src/work/upgrade/startup.ts`: `upgradeWork` (the steps'
   own transaction, the report after the commit), `upgradeGate` (the first pass starts them; a failure is recorded,
   never thrown; `passed` says whether the file is ready).
2. The local server: the answer to the shell's exchange starts the steps; what reaches the app waits behind the gate
   (`whenReady` in `src/local/guards.ts`: 20 seconds, then 503 `work_upgrading`; a request whose client went away is
   not run); the alert job starts after the gate, and not after a failure. The Work router answers 503
   `work_upgrade_failed` after a failed step.
3. Tests: the gate on a small server (the wait's limit, a client that went away) and on the real local server (what
   starts the steps, who waits and who does not); the steps' own transaction and the report after the commit; a failed
   step (the file as it was, Work 503, the rest answering, no name in the line); nothing switched on.
4. For the web, with PR 3b: a 503 `work_upgrading` is waited out and asked again (`Retry-After`), with a line that the
   archive is being brought up to date; a 503 `work_upgrade_failed` says to close and reopen the app.

## PR 3b: members, groups, organisation, assignee and author

1. The change log carries the session's member and the source: `inWork` sets who writes (`src/work/author.ts`) and
   `logChanges` reads it, so the services keep their calls. The change log's `code` is empty for rows without a code.
   An account that opens Work after the members step gets its own self member (`src/work/self.ts`).
2. `src/work/service/members.ts`, and the routes `/org`, `/members`, `/members/:id/claim` and `/groups`, with a uuid
   guard on `:id` and `:memberId`.
   - Tests:
     - the self member cannot be trashed or set to `left`;
     - `member_in_use`;
     - a claim gives the account and `owner` and merges the placeholder; a second claim is refused;
     - groups are written as a set.
3. Practices and events take `responsibleMemberId`, `collaboratorMemberId`, `visibility` and `groupId`, and answer
   `MemberRef`.
   - They stop writing the text columns.
   - The views take `scope` and `/views/person/:memberId`.
   - `/lists/persons` answers 404.
4. Diary and rule validation by member. The text column is kept for imports.
5. Task proposals carry the member. `createEventTasks` writes `workAssigneeMemberId` and `assigneeId`, and
   `POST /tasks/:taskId/assignee` is added.
   - Tests: `assigneeId` is the user's id for the self member and null for another; a task of another user is 404.
6. **Switch on `members_from_names`**: its name goes into `ENABLED_UPGRADES` (PR 3a wired the rest), as the last commit
   of the pull request. The owner settled the two points on 7 December (G-680, G-681; the spec's last section): the
   two words stay, and the one-name rule of G-666 stays as it is, without a question.
   - Tests: the tests «the steps are not switched on yet» of `tests/work/upgrades.test.ts` are replaced; the suite,
     which has no local server in front of the app, passes the gate itself before a Work request.
7. `src/work/contract.ts`: the B5 types of spec §7. The serializers are held to them at compile time (checks in the
   file itself, run by `typecheck:work`), and `tests/work/contract.test.ts` holds the answers' keys at run time.
8. The canary for members (spec §8): no name in the log's keys, nor in a refusal.
9. After the two reviews of the draft: the claim (a member written as left becomes active; every reference moved is
   logged in its own register; the tasks' account), a member that holds any account is protected, a group or a name
   once in the set, a practice restored after its group went, «mine» as the view by member, the tasks' assignee read
   back, a short name that names somebody, no member's name in a text the app writes.

## PR 4: subjects and parties

1. `src/work/service/subjects.ts`:
   - list, with `searchName`, the aliases and a cursor;
   - create, with `searchName` computed;
   - read, with roles and conflicts;
   - patch; trash (`subject_in_use`); restore.
2. Parties:
   - list with conflicts;
   - create, with the role's default side; `party_exists` checked in the transaction;
   - patch, trash, order.

   They also follow the practice and the proceeding into the trash and back (`trashPractice`, `restorePractice` and
   their proceeding twins).
3. Duplicates, with `/subjects/duplicates` registered before `/subjects/:id`, and merge with aliases (spec §2.5).
4. The serializers drop the practice's client fields and the proceeding's judge, and write bodies refuse them. Practice
   rows carry `parties.client` and `parties.counterparty`.
5. **Switch on `subjects_from_names`**: its name joins `ENABLED_UPGRADES`. A file that ran the members step alone and
   was written to since is taken through the subjects step by itself, with what was written.
6. Tests:
   - the online 404s;
   - the canary of spec §8;
   - merge;
   - conflicts, by subject and by tax code;
   - the tax code's shape, including a sole trader's 16 characters;
   - parties and the trash.
7. `contract.ts`: the B1 types.

## Close

tsk T139 goes to `review` at each pull request, and Alfred merges at green CI. Each pull request carries the
classification table of its new fields, for the owner.
