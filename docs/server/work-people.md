# Work: subjects, parties, the firm's members

## The schema of subjects, parties, members

Subjects and the firm's members (G-663…G-668,
`docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md`): the schema here and in `database.md`, the one-time steps in `work-core.md`, the routes below. The fragment also holds `WorkSubject` (the address book: every field `personal; never`, the id included, no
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
11 digits.

### Text columns no route writes any more

The text columns no
route writes any more (a practice's client, counterparty, lawyer and PEC, responsible and collaborator; a
proceeding's judge; an event's responsible) are what the steps read; they stay in the tables for one release.

### How names are compared

`src/work/names.ts` is how names are compared, pure:
`nameKey` (the same name: trimmed, case ignored, nothing else), `searchNameOf` (lower case, no accents, titles set
aside, `%` and `_` read as spaces), `kindOfName` (an organisation when the name ends in a company form).

## Subjects and parties in use

Subjects and parties in use (spec §2, §6, §7). `service/subjects.ts`: the address book, one table for the firm.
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
register; it never refuses.

### Parties

`service/parties.ts`: a subject with a role and a side in a practice or in one of its
proceedings, per register; one subject, one role, once (409 `party_exists`, checked in the transaction: SQLite takes
two empty proceedings as distinct); the side is the role's default unless the lawyer says (`DEFAULT_SIDE`); the
parties follow their practice and their proceeding into the trash and back at the same instant
(`trashPartiesWith`, `restorePartiesWith`), and a subject trashed meanwhile comes back with them. A practice's
answer carries `parties: { client, counterparty }`, the names of its first client and counterparty (`partyNames`),
for the app's own lists; its client, counterparty, lawyer and PEC, and a proceeding's judge, are no longer written
nor answered, and a body that carries one is 400. The practices' `text` filter reads the parties' names.

## The firm's members in use

The firm's members in use (spec §3, §6, §7; G-667: data only, nothing here grants or refuses anything).
`service/members.ts`: `/org`, `/members`, `/members/:memberId/claim`, `/groups` (the whole set, as the lists). The
self member holds the session's account: it stays the owner, never leaves, is never trashed (409 `self_member`), and
the same holds for a member that holds any account of the file (`src/work/self.ts` puts an account's member back if
anything else ever trashed it); a member a row names is not trashed, it leaves (409 `member_in_use`); a file the
members step has not been through answers 409 `members_pending` there. The claim (`claimMember`) gives a member the
account, makes it the owner and active, and moves what named the made-up self member: each practice, event, diary
entry and rule with a change-log row in its own register, the log's own authors with a count (`changesTakenOver`),
the tasks with the account in `assigneeId`.

### Who writes, and people in the answers

**Who writes**: `inWork` sets the session's member for the length of its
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
`persons` list answers 404.

### Visibility and scope: ways of looking, not permissions

A practice's `visibility` and `groupId` are stored, served and filterable, never
enforced; a practice restored after its group went to the trash comes back as `own`. `scope=firm|mine` on the week,
the month, the acts, the alarms and the practices is a way of looking, not a permission; an event is a member's when
the member answers for it (its own responsible, or else the practice's), the rule of `/views/person/:memberId`.

### Assignees, the contract's types, tests

A
task's assignee is a member (`Task.workAssigneeMemberId`, local only), the one who answers for the event unless he
left, and the planner's own `assigneeId` takes the member's account when it has one (`POST /tasks/:taskId/assignee`;
read back on an event's `openTasks` and with `GET /tasks/assignees`); that column is classed `personal; never` in
`schema.prisma` for this reason, though online nothing writes it. `src/work/contract.ts` is
the contract's types (B5), types only: its last lines hold the serializers to them at compile time, so a changed
answer fails `npm run typecheck:work`. In the tests, `lawyer()` of `tests/work/support.ts` passes the gate of the
members step at its first request, as the shell's exchange does in the app; `lawyer(name, { gate: false })` leaves
the file before the step.
