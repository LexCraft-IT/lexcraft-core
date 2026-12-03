# Plan: Work subjects and members (B1 + B5), local only

Spec: `docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md`. Decisions G-663…G-667. Local mode only:
every change is in `apps/server/prisma/local/`, `apps/server/src/work/` and the local tests. The online schema
(`prisma/schema.prisma`) is not touched; if a task seems to need it, stop and ask.

Rules for every task: test first; the local suite (`npm --prefix apps/server run test:local`, or the file under test)
green before each commit; never a Prisma command that resets a database; no real names in fixtures (invented ones,
«Mario Rossi», «Verdi S.r.l.»); an independent review after each pull request, and an attack review on PR 2 and
PR 4 (the local/online boundary and the subjects).

## PR 1: the contract (this plan and the spec)

Draft into develop, for the web to start on `fakeWorkApi`. No code.

## PR 2: schema, migration, the step of names

1. **Fragment.** Add to `prisma/local/work.prisma`: `WorkSubject`, `WorkParty`, `WorkOrganisation`, `WorkMember`,
   `WorkGroup`, `WorkGroupMember`, `WorkUpgrade`; the columns `responsibleMemberId`, `collaboratorMemberId`,
   `visibility`, `groupId`, `mirrorId` on practices; `responsibleMemberId` on events; `authorMemberId` on the diary and
   the change log; `validatedByMemberId` on rules; the `local-field` `Task.workAssigneeMemberId` with its relation.
   Every scalar field with its class and mirror rule (spec §2, §3).
   - Test: `workClasses.test.ts` passes; a new case holds `WorkSubject` and `WorkParty.subjectId` to `never`.
2. **CHECKs** in `prisma/local/checks.sql`: kinds, roles, sides, member roles and states, visibility (`group` needs
   `groupId`), the partial unique index on `taxCode`.
3. **Derivation and migration.** `npm run local:schema`, then `npm run local:migration`; read the SQL by hand.
   - Tests: `workOnline.test.ts` (no new table or `tasks.work_assignee_member_id` online; all of them locally);
     the derivation's drift check; `checks.test.ts`.
4. **The step** `src/work/upgrade/namesToMembers.ts`, run by `ensureWorkReady` (`src/work/registers.ts`)
   beside the catalogue seed, in the request's transaction, recorded in `work_upgrades`.
   - Tests, one per case of spec §4: one written name is the user; several, one equal to the username; several, none
     equal (`selfUnclaimed`); company forms to `organisation`; equal names across practices to one subject; judge to a
     proceeding's party; PEC on the lawyer's subject; idempotent twice and after a failure mid-way (the transaction
     rolls back); log rows with source `import`; no name in the logs (the logger spied).
5. **Codes.** A test: a practice trashed and purged leaves its code taken.

## PR 3: members, groups, organisation, assignee, author

1. `src/work/service/members.ts` and routes `/org`, `/members`, `/members/:id/claim`, `/groups` (spec §6).
   - Tests: the self member cannot be trashed or left; `member_in_use`; claim moves the account and is refused when
     already claimed; groups written as a set.
2. Practices and events take and answer `responsible`/`collaborator` as `MemberRef`, `visibility`, `group`; the views
   take `scope` and `/views/person/:memberId`; `/lists/persons` answers 404.
3. `logChanges` writes `authorMemberId` (the session's member, read once per request in `inWork`).
4. Diary and rule validation by member.
5. Task proposals carry the member; `createEventTasks` writes `workAssigneeMemberId` and `assigneeId`;
   `POST /tasks/:id/assignee`.
   - Tests: the user's id in `assigneeId` for the self member, null for another; a task of another user is 404.
6. `src/work/contract.ts`: the types of spec §7, and a test that the serializers satisfy them.

## PR 4: subjects and parties

1. `src/work/service/subjects.ts`: list (cursor), create, read with roles and conflicts, patch, trash (`subject_in_use`),
   restore.
2. Parties: list with conflicts, create (role's default side; `party_exists`), patch, trash, order.
3. Duplicates (titles set aside, tax code) and merge (spec §2.5).
4. The serializers drop the practice's written client fields and the proceeding's judge; practice rows carry
   `parties.client`/`counterparty` display names.
5. Tests: the online 404s; the canary (spec §8); merge; conflicts by subject and by tax code; tax code shape.

## Close

tsk T139 to `review` at each pull request; Alfred merges at green CI. Each pull request names the classification table
of its new fields for the owner.
