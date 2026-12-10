# Work: subjects and the firm's members (B1 + B5), in the desktop app only

Status: contract, 3 December 2026. Tables, routes and response shapes come first, so that the web can build its
screens on fake data with the same shapes (`fakeWorkApi`) while the core builds them. Local mode only. It extends
`2026-11-28-work-three-levels-design.md` (the «Work spec» below) and changes nothing online.

The decisions it rests on:

- **G-663**: the order of the gestionale's backend blocks is B1 Soggetti + B5 multi-user data model, then B3 time and
  fees, then B2 documents, then B4 templates. This design covers B1 and B5 only.
- **G-664**: in the desktop app the Work section is the home page. Dossiers stay as the research tool, linkable to a
  practice. Nothing here replaces a dossier.
- **G-666**: B5 turns the «persona» of the views into a member of the firm at once. The names already written become
  members through an automatic migration. While one person works alone, that member is the user.
- **G-667**: before the first internal version, B5 is data only:
  - the organisation, members and roles;
  - `assigneeId` written on tasks;
  - a responsible member on events;
  - the author on `WorkChange`;
  - visibility per practice, as data.

  No team screens and no enforced permissions (G-570).
- **G-621, G-644**: client data never reach LexCraft's servers. Subjects are client data by definition.
- **G-668**: the members' five roles, the parties' nine roles, and the old text columns kept one release (the end of
  this document).
- **G-638, G-639, G-641**: every field carries a data class and a mirror rule. The codes P-001, P-001-A and E-0001 are
  shown in the web mirror.
- The owner's idea of 3 December, verbatim: «Se creiamo un sistma di codici (es. P-001 per la pratica e P-001-A per il
  procedimento ed E-001 per l'eventi) poi nel web possiamo usare quelli». §5 settles it.
- The v4.1 prototype is the screens' reference: Rubrica, a practice's «Soggetti» tab, «Studio», and «Tutto lo studio /
  I miei». The fields below are the ones it shows.

## Risks first

- **Subjects are the most sensitive table of the app.** They hold the names, tax codes, addresses and PECs of clients,
  counterparties and judges.
  - Every table here is in the local fragment (`prisma/local/work.prisma`), and the online schema names none of them.
  - `/api/work` is mounted by `src/app.ts` only under `LOCAL_MODE`, through `src/local/work.ts`. Online it answers 404.
  - Tests prove both (§8).
- **Every field of a subject, and every reference to a subject or a member, is `personal; never`.** No subject, member
  or party id ever enters the mirror. The mirror shows a role and a side («Cliente», «Controparte A»), never who.
- **The pseudonymiser's list of names grows.** Work spec §11.2 replaces a practice's names from the exact list of its
  `never` fields. After this design that list is built from:
  - the subjects of its parties: name, PEC, tax code and address;
  - the aliases those subjects kept from merges (§2.5);
  - every member's name and short name, **and the names a member had before**, which the change log keeps (`member`,
    fields `name` and `shortName`, `before`). A member renamed is still named by his old name in what was written
    before;
  - the names a subject had before it was renamed, which the change log keeps the same way (`subject`, field `name`,
    `before`). A rename makes no alias: an alias is a merged subject's name.

  The app itself writes no member's name in a text: the diary's line of a rule's validation says «Regola X validata.»
  and its author is the member (§3.3). A lawyer may still type one, and the lines the first stage wrote («Regola X
  validata da …») are still there: hence the list.

  A subject merged away keeps its name as an alias. Without that, a text that still says «Rossi» would pass in clear.
- **The migration of written names is a guess, not a certainty.** It joins only names that are equal after trimming and
  ignoring case, so «Rossi» and «Avv. Mario Rossi» stay two. The lawyer merges the rest by hand (§2.5). No merge happens
  without him.
- **Permissions are data, not enforcement.** A practice marked «Solo le mie» is still visible to everyone who opens the
  app on that computer. The page must not promise otherwise until enforcement comes (G-570).
- **What else could carry these data out of the computer.**
  - Three routes are forwarded online in local mode with their body: `/export_pdf`, `/extract_citations` and
    `/parse_query` (`src/local/sources.ts`). The web must never put text taken from a Work answer in them.
  - The routes of this design are not in the local MCP server's delegated routes.
  - The lawyer's switch «Claude può leggere lo scadenzario» (Work spec §7.3) does not open subjects or parties. A later
    switch of their own may, if the owner decides it.

## 1. What changes, in one table

| Today (Work stage 1) | After this design |
| --- | --- |
| `WorkPractice.client`, `.counterparty`, `.counterpartyLawyer`, `.counterpartyLawyerPec`: free text | a **party** of the practice: a subject with a role (§2.3) |
| `WorkProceeding.judge`: free text | a party of the proceeding, with role `judge` |
| `WorkPractice.responsible`, `.collaborator`, `WorkEvent.responsible`: free text, which the «persons» list only suggests | `responsibleMemberId`, `collaboratorMemberId`: a **member** (§3) |
| `WorkDiaryEntry.author`: free text | `authorMemberId` for what the app writes. The text stays for an author that comes as a written name: the workbook or an import |
| `WorkRule.validatedBy`: free text | `validatedByMemberId` for the firm's validations. The text stays: the catalogue's rules carry «LexCraft (G-633)» there, which is not a member |
| `WorkChange.author`: always null | `authorMemberId`: the session's member, on every write the app makes. The text stays for the workbook, imports and the MCP |
| `Task.assigneeId`: never written | written for a member who has an account (today, the user), plus `Task.workAssigneeMemberId` (local only) for any member (§3.3) |
| the «persons» list (`WorkListItem`, list `persons`) | gone: the members are the list. `GET` and `PUT /lists/persons` answer 404 |
| no visibility | `WorkPractice.visibility` and `groupId`, stored and served, not enforced (§3.5) |

Some text columns are no longer written once their pull request lands (§9), and are never served again:
- the practice's client, counterparty, counterparty's lawyer and PEC;
- the proceeding's judge;
- the practice's and the event's responsible, and the practice's collaborator.

They stay in the tables for one release, so a later local migration can drop them after every installation has run
its step (§4). `WorkDiaryEntry.author`, `WorkRule.validatedBy` and `WorkChange.author` stay for good.

## 2. B1: subjects

### 2.1 `WorkSubject`: the firm's address book («Rubrica»)

One table for the firm, whatever the register, like rules and lists: a subject is the same person in every branch.
**Every field is `personal; never`**, the id and the kind included, except `version`, which is `non-personal; yes`.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid | the route's key; never leaves the computer |
| `kind` | `person` \| `organisation` | «Persona», «Società o ente» |
| `name` | text, required | as shown: «Mario Rossi», «Verdi S.r.l.», «Avv. Carlo Ferri». It names somebody: it has a letter or a digit, and no NUL. The pseudonymiser replaces the exact names, and one that is empty, a dash or a zero-width space would match everywhere. The service refuses such a name, the steps leave it out, and a CHECK holds what it can without the code (no NUL, not blank, not ASCII punctuation alone). Up to 300 characters, the width the written names had |
| `searchName` | text | `name` in lower case, without accents and without the titles of §2.5, with `%` and `_` read as spaces. Written by the service and used by the `q` filter, since SQLite's `LIKE` ignores case only for ASCII and takes those two as wildcards: what is typed is read the same way, so a search finds what contains it and nothing else, and one that is left with nothing to look for finds nothing |
| `taxCode` | text? | codice fiscale. Its shape is checked (16 letters and digits, or 11 digits) for either kind, because a sole trader's is the owner's 16 characters. Its existence is never checked |
| `vatNumber` | text? | partita IVA, 11 digits |
| `address` | text? | one line |
| `phone`, `email`, `pec` | text? | |
| `notes` | text? | about a person, so never pseudonymised out |
| `mergedIntoId` | uuid? | set when merged (§2.5); a self-relation with `onDelete: NoAction`, like `WorkRegister.parent` |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as the other Work tables; it goes to the trash like every Work row |

- **No code.** A subject has no code like P-001. It is addressed by its id, which is never mirrored, exported to the web
  or shown. This is the owner's line: a subject never gets a code that goes online.
- **Nothing is unique.** Two subjects may share a name or a tax code. A shared tax code is a duplicate to look at, which
  §2.5 finds; it is never refused.

`WorkSubjectAlias` (`id`, `subjectId`, `name`, `searchName`, `version` and the dates, all `personal; never` except
`version`) keeps the names of the subjects merged into this one. The pseudonymiser reads it (see «Risks first»), and so
does the `q` filter.

### 2.2 Roles

The roles are a fixed set in the first version, as the event states are (a CHECK). Each has a default **side**:

| `role` | Label | Default `side` |
| --- | --- | --- |
| `client` | Cliente | `ours` |
| `counterparty` | Controparte | `theirs` |
| `counterparty_lawyer` | Avvocato di controparte | `theirs` |
| `co_counsel` | Codifensore | `ours` |
| `domiciliary` | Domiciliatario | `ours` |
| `judge` | Giudice | `neutral` |
| `expert` | Consulente (CTU, CTP) | `neutral` |
| `third_party` | Terzo (chiamato, interveniente) | `neutral` |
| `other` | Altro | `neutral` |

- `side` is stored, so the lawyer can mark a CTP as ours.
- Role and side are `non-personal; yes`. The mirror may say that a practice has a client and two counterparties, never
  who they are.

### 2.3 `WorkParty`: a subject in a practice or a proceeding

Parties are per register, like practices.

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | personal; never |
| `registerId`, `practiceId` | uuid | non-personal; yes |
| `proceedingId` | uuid? | non-personal; yes. Empty: the party belongs to the whole practice. Set: to that proceeding only (a judge, a CTU) |
| `subjectId` | uuid | personal; never |
| `role`, `side` | §2.2 | non-personal; yes |
| `position` | int | non-personal; yes |
| `label` | text? | pseudonymisable; pseudonymise. Free words for `other` («custode», «delegato alla vendita») |
| `version` | | non-personal; yes |
| `createdAt`, `updatedAt`, `deletedAt` | | personal; confirm, as every Work row |

- **Uniqueness lives in the service.** A live party with the same practice, proceeding (null counts as equal), subject
  and role is refused with 409 `party_exists`. The check runs inside the transaction, as `registers.ts` does for the main
  register: Prisma has no partial unique index, and SQLite treats NULLs as distinct.
- **Parties follow their practice and proceeding** into the trash and back, in `trashPractice`, `restorePractice` and
  their proceeding twins, as events and the diary do today.
- A subject is **in use** while a live party of a live practice names it, in any register. A practice in the trash
  frees its subjects, and one of them may go to the trash meanwhile: it comes back with the practice, so that no party
  ever returns to a subject that is not there.
- A party trashed by itself has no way back: the lawyer adds it again. The order of a practice's parties is written
  whole, `{ ids }`: a set that is no longer the practice's is refused, which is what a version would say there.

### 2.4 The conflict check

`GET /subjects/:id` and the practice's parties answer **`conflicts`**. A conflict is a live practice where the same
subject, or a subject with the same tax code, stands on the other side: `ours` against `theirs`. It is the prototype's
«Da controllare, compare anche dall'altra parte».

The check warns and never blocks. Whether it is a conflict of interest is the lawyer's judgement (art. 24 of the Codice
deontologico forense).

- It reads the session's register, as the roles a subject's row carries do.
- The same practice counts: a subject on both of its sides is said.
- One conflict per place of the subject and per practice on the other side, the same subject before a namesake by tax
  code; an answer lists 500 at most.

### 2.5 Merging duplicates

`POST /subjects/:id/merge` takes `{ into, version, intoVersion }`, in one transaction:

- every party of `:id` moves to `into`, in whatever register, live or in the trash with its practice. A live party
  that would duplicate one of `into` is trashed instead; one in the trash is kept from coming back with its practice.
  The answer counts the live ones of the session's register, which the lawyer sees move: how many practices of another
  account's register named the subject is not his to learn;
- the empty fields of `into` take the values of `:id`. A field both have keeps `into`'s value, and the answer lists the
  values left aside so the page can show them;
- `:id`'s name, and its aliases, become aliases of `into`;
- `:id` gets `mergedIntoId = into` and goes to the trash. Restoring it undoes nothing of the parties: the change log
  holds what moved. It is then a subject of its own again, with no party, and its name stays an alias of `into`;
- both versions are checked, and either one stale answers 409.

`GET /subjects/duplicates` proposes pairs, as `{ pairs }`. A pair is two subjects with the same tax code, or the same
`searchName` (lower case, no accents, with the titles «Avv.», «Dott.», «Dott.ssa», «Ing.», «Sig.», «Sig.ra» and «Prof.»
set aside). A pair that has both is said once, by the tax code. In a group of several each is paired with the group's
first, so the list grows with the subjects and not with their square. A proposal is never applied by itself.

## 3. B5: organisation, members, groups, visibility

### 3.1 `WorkOrganisation`: one per local file

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | personal; never |
| `name` | text | personal; never: «Studio Marchetti e Conti» names people |
| `version` | | non-personal; yes |
| `createdAt`, `updatedAt` | | personal; confirm |

- The members step (§4) creates it, named «Studio» until the lawyer renames it. The local profile's `username` is a
  constant, the same on every computer, that names nobody: it is never given as a name. An account whose username a
  person chose gives it its name instead.
- With the firm server (B6), the organisation will be the unit that synchronises. Today it is one row.

### 3.2 `WorkMember`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id`, `organisationId` | uuid | personal; never | |
| `userId` | uuid? | personal; never | The account, when the member has one on this computer. A foreign key to `User`, unique, `onDelete: SetNull`; it needs the header line `/// back-relation User.workMember WorkMember?` |
| `name` | text | personal; never | «Avv. Elena Marchetti» |
| `shortName` | text? | personal; never | «Marchetti», for the rows of the views |
| `email` | text? | personal; never | for B6's invitation; unused now |
| `role` | `owner` \| `associate` \| `collaborator` \| `trainee` \| `staff` | non-personal; yes | «Titolare», «Associato», «Collaboratore», «Praticante», «Segreteria» |
| `state` | `active` \| `invited` \| `left` | non-personal; yes | a member who left stays, so the history keeps its author |
| `claimPending` | boolean | non-personal; yes | true on the self member the members step made up without a name to go by (§4). It is what `GET /org` answers as `selfUnclaimed`; a claim, or the lawyer saying that none of the names is his, sets it back |
| `position`, `version` | int | non-personal; yes | |
| `createdAt`, `updatedAt`, `deletedAt` | | personal; confirm | |

- **The self member.** The member whose `userId` is the session's user always exists once the step has run. It has role
  `owner`, and it cannot be trashed or set to `left` (409 `self_member`).
  - The same holds for a member that holds **any** account of the file: no account trashes another's member, makes it
    leave or changes its role, or that account would be left without one.
  - An account that opens Work after the step, on a file that already has the organisation, gets its own self member.
  - If anything else ever left an account's member in the trash or out of the firm, the account's next request puts it
    back.
- **A short name names somebody,** as a name does: a letter or a digit, up to 100 characters. The pseudonymiser replaces
  it.
- **Never deleted while named.** A member is never deleted for good while a row names it. Trashing one that is named
  answers 409 `member_in_use`; the way out is the state `left`, which hides it from the pickers.
- **The foreign keys to a member** use `onDelete: SetNull`. Each relation is named, because a practice has two links to
  members: `WorkPracticeResponsible` and `WorkPracticeCollaborator`.

### 3.3 Who answers for what

Every column below is `personal; never`.

- **Practice:** `responsibleMemberId` and `collaboratorMemberId`, both nullable.
- **Event:** `responsibleMemberId`. When it is empty, the practice's responsible answers for the event, as with names
  today.
- **Task generated by an event.** The member who answers for the event is the proposal's assignee (Work spec §2.8),
  unless he left the firm: no new work is given to one who left. When the task is created, and later through
  `POST /api/work/tasks/:taskId/assignee`:
  - `Task.workAssigneeMemberId`, a `local-field` like `workEventId`, holds the member;
  - `Task.assigneeId`, the online column that is never written today, holds the member's `userId` when it has one, and
    null otherwise. Online nothing changes: the column already exists there and stays null.
  - The assignee is read back on an event's open tasks, and for the planner with `GET /api/work/tasks/assignees`: the
    planner's own list is the same online, where there are no members, so it does not carry one.
  - **Its class.** `Task.assigneeId` was classed `non-personal; yes` in the server's schema, from before this design.
    Locally it now holds an account's id, as `WorkMember.userId` does: it is `personal; never`, changed in the server's
    schema with the pull request that first writes it. Online the column is as empty as before.
  - **A limit, said aloud.** A task that goes through a dossier's trash comes back without its member, as without its
    event: the trash keeps the server's columns only.
- **Diary:** `authorMemberId`. A new entry is written by the session's member unless another member is named.
- **Rule validation:** `validatedByMemberId`; the text is emptied. The diary's line is «Regola X validata.», and its
  author is the member: the name is not written in the text, where a later change of the member's name would leave the
  old one.
- **Change log:** `authorMemberId` is the session's member on every write the app makes: `inWork` sets who writes for
  the length of its transaction, and `logChanges` reads it. No request chooses its author.
  - The members step and later imports log with source `import`.
  - A row without a code (a subject, a member, a group, the organisation) logs an empty `code`, never its id or its
    name. A party logs its practice's code.

### 3.4 Groups

- **`WorkGroup`**: `id` (non-personal; yes), `organisationId` (personal; never, as every reference to the
  organisation), `name`, `version`, and the dates with the trash mark. The name is `pseudonymisable; pseudonymise`,
  because a firm may name a group after a client.
- **`WorkGroupMember`**: `id`, `groupId` (non-personal; yes), `memberId` (personal; never), `version`, and the dates.

They are the prototype's «Gruppi» column and its «Gruppo Contenzioso» visibility.

### 3.5 Visibility per practice: data only

`WorkPractice.visibility` (non-personal; yes) takes one of three values:

- `firm`: «Tutto lo studio», the default;
- `group`: «Il mio gruppo», with `groupId` (non-personal; yes). A CHECK requires `groupId` exactly when `visibility` is
  `group`;
- `own`: «Solo le mie», that is the responsible and the collaborator.

The visibility is stored, served and filterable. It is **not enforced**. The page shows the label and, until enforcement
exists, a note that on this computer everyone sees everything.

A practice that comes back from the trash after its group went there comes back as `own`, the narrowest: never to a
group that is no longer one, and never wider than it was. So no live practice names a group in the trash.

The views take `scope=firm|mine` («Tutto lo studio / I miei»). `mine` covers what the session's member answers for:

- **a practice** where it is the responsible or the collaborator (`GET /practices?scope=mine`);
- **an event** it answers for: the event's own responsible is the member or, when the event has none, the practice's
  responsible is. The same rule as `GET /views/person/:memberId`, so «I miei» is that view of oneself. An event of the
  member's practice that was given to another member is the other's; a practice's collaborator has, of its events, the
  ones given to him;
- **a task** assigned to it (`GET /tasks/assignees?scope=mine`).

A way of looking, never a permission.

## 4. The migration of written names: two one-time steps

- **The migration.** One local migration (`npm run local:migration`, then read by hand) adds the tables, the new columns
  and `work_upgrades`. `work_upgrades` records which one-time steps have run: `id`, `name` and `version` are
  `non-personal; yes`; `doneAt`, `createdAt` and `updatedAt` are `personal; confirm`.
- **Where the steps run.** Once per launch, behind a gate (`src/work/upgrade/startup.ts`) that opens when the shell's
  session exchange has been answered. Every request that reaches the app waits for the steps before it reaches the
  database; the page's own files, the online status and the sources' routes do not wait; the alert job starts after
  them. A step depends on the user id and the transaction, never on a request's content.
  - **In a transaction of their own, with a limit of its own** (half an hour). A request's transaction has 30 seconds,
    and a large firm's file takes a good part of them: 5,000 practices, 20,000 events and 20,000 diary entries measured
    5 seconds for the members step and 8.5 to 10.7 for the subjects step on an Apple Silicon Mac, and twice that file
    takes all 30. The file has one connection behind one lock: a step that ran out of time inside a request would hold
    the whole app for that long, roll back, and do it again at every request after it, for good.
  - **Not before the server says it is ready, and not before the shell has its session.** The app's shell waits 30
    seconds for the READY line and then kills the process: a step killed half-way rolls back, and the app would never
    start again. Once ready, the shell opens the window's session, which reads and writes the database, and gives that
    answer 10 seconds: behind a step holding the lock it would not come. So the answer to that exchange starts the
    steps.
  - **Not left to the page.** Started at login the window is hidden: if the steps waited for the page's first request
    and the page never asked, the alerts, which are why the app starts at login, would not start for the whole session.
  - **A request waits 20 seconds at most**, then is answered 503 `work_upgrading` with `Retry-After: 5`, and is never
    run afterwards. The page gives up after 30 seconds of its own, and a large file's steps may take longer: the page
    shows that the firm's archive is being brought up to date, and asks again.
  - **A request whose client went away while it waited is not run.** A write the lawyer saw fail must not happen
    behind his back once the file is ready.
  - **A step that fails** leaves the file as it was and the gate open. The rest of the app works; every Work route
    answers 503 `work_upgrade_failed` until the next launch tries again; the alert job does not start; one line on
    stderr says the kind of the error, never its message.
  - A step never selects through a relation: Prisma gives SQLite 999 bound values a statement and does not split the
    list of a nested relation's load, which fails outright at a thousand practices. It reads each table plainly.
  - Each runs once per local file, recorded in `work_upgrades`. An interrupted run rolls back whole.
  - A step's failure makes every Work route fail, so the steps are tested on every case below, and a step never
    refuses a row for what it holds: a name is trimmed and loses its NULs, and what names nobody is left out: a blank,
    and what a firm writes where it has no name («-», «/», «?»). As a subject, a dash would stand on both sides of half
    the practices.
  - A step logs counts only, never a name, and only once its transaction has committed.
  - Rows in the trash count, in every register: a practice that comes back must come back with its people.
- **When each step is switched on.** A step is switched on in the same pull request that stops the stage-1 routes from
  writing its text columns. Anything written after a step has run would otherwise never be migrated.

**Step `members_from_names`** (switched on in PR 3, §9):

1. **The organisation**, named «Studio» (§3.1).
2. **The names.** It collects the distinct names in:
   - the «persons» list;
   - the practices' responsible and collaborator;
   - the events' responsible;
   - the diary's authors;
   - the rules' `validatedBy`, **leaving out the catalogue's mark** «LexCraft (G-633)» (`CATALOGUE_VALIDATED_BY`). The
     seed writes that mark on every rule it inserts, of origin `lexcraft` or `example`, and it is not a person.

   Names are trimmed, and names equal ignoring case are one.
3. **The self member.**
   - **No name:** a member named «Titolare» is created. It has role `owner`, `userId` set, and is `active`. (As for the
     organisation, an account whose username a person chose gives the member that name instead, here and below.)
   - **Exactly one name:** that name is the self member, with role `owner` and `userId` set (G-666). No other member is
     created.
   - **Several names:** the one equal to the `username`, ignoring case, is the self member; the local profile's
     constant is never matched, so in the desktop app none is. If none is equal, a self member named «Titolare» is
     created with `claimPending` set, and `GET /org` answers `selfUnclaimed: true`, so the page can ask once «Quale di
     questi nomi sei tu?».
     - `POST /members/:id/claim` gives that member the account and the role `owner`, and it is `active`: a member
       written as left or invited who is at the keyboard is neither.
     - The placeholder self member is merged into it: every reference moves, and the placeholder goes to the trash.
       - Each practice, event, diary entry and rule moved gains a version and a row of the change log, in its own
         register: a member is the firm's, and a row of another account's register is told there.
       - The rows of the change log the account wrote before it had a name change author, and the log says how many
         (`member`, field `changesTakenOver`).
       - Every task of the claimed member takes the account in `assigneeId`, the ones it had before too.
   - **Every other name** becomes a member with role `collaborator`, `active`.
4. **The member ids are written** on practices, events, diary entries and the firm's rules, beside the written names,
   which stay. Each row written gains one version. The items of the persons list are trashed.
5. **The log.** One `WorkChange` per field written, with source `import` and no author: the organisation's and each
   member's name, each member id written, each list item trashed.

**Step `subjects_from_names`** (switched on in PR 4):

1. The practices' client, counterparty and counterparty's lawyer become subjects, the PEC going on the lawyer's subject.
   So does the proceedings' judge.
   - **A lawyer of the same name with another PEC is another subject.** The address is the one sign the file gives
     that «Avv. Rossi» of one practice is not «Avv. Rossi» of another; two subjects can be merged by the lawyer (§2.5,
     and the duplicates propose them, since they share a search name), and one cannot be split. A name written without
     an address is the first subject of that name, and takes the address a later practice has for it.
   - A PEC is kept only in a subject's `pec`, never in its notes: the pseudonymiser's list is built from the names,
     PECs, tax codes and addresses, and an address in a note would pass in clear.
   - A PEC written without the lawyer's name becomes a subject named after the address, for the lawyer to rename.
   - A subject's kind is `organisation` when the name ends in a company form: S.r.l., S.r.l.s., S.p.A., S.a.s., S.n.c.,
     S.s. or soc. coop. Otherwise it is `person`.
   - Names equal ignoring case, in different practices, become one subject. Nothing else is joined.
2. Each becomes a party with the matching role and the role's default side, in the order client, counterparty,
   lawyer, judges. A party is in the trash exactly when its practice or its proceeding is, with the same instant, so
   that restoring the one brings back the other.
3. The log, with source `import`: each subject's kind, name and PEC, without a code; each party's subject, role and
   side, under its practice's code.

## 5. The codes, and how the web mirror would key them

- **What exists today** (checked in `src/work/codes.ts` and `tests/work/codes.test.ts`). The codes P-001, P-001-A and
  E-0001 are given per register, in sequence: the next is the highest code ever given plus one. «Ever given» counts the
  live rows, the trashed ones and the change log. So the codes are:
  - **stable**: a code never changes once given;
  - **never reused**: a deleted row's code stays taken, through the log;
  - **never derived from a name**.
- **Per firm.** Today one profile is one firm, with its main register. Branches, when they come, must continue their
  parent's codes: a code given in a branch is taken in the main register too. With B6 the firm's register belongs to the
  organisation, and the rule stays the same: a code is unique and never reused within the firm.
- **A code is a label, not a key.** «P-001» repeats in every firm, so the web mirror cannot key a practice by it. This
  is designed here and built with the mirror (Work spec §11.5):
  - **The mirror id.** When the lawyer first turns on the mirror for a practice, the app draws a random mirror id of 128
    bits. It is stored locally on the practice (`WorkPractice.mirrorId`, `non-personal; yes`) and is never derived from
    the code, the name or the dossier.
  - The web keys a mirrored practice by the account and the mirror id, and shows the code as its label.
  - Turning the mirror off and on again keeps the mirror id. Withdrawing a practice for good draws a new one the next
    time, so a withdrawn practice cannot be linked to its return.
- **Not anonymous.** A pseudonymised practice is still personal data under the GDPR. Whoever holds the additional
  information can attribute it to a person (recital 26, art. 4(5)): here the lawyer does, with the subjects, the members
  and the pseudonym map. The web labels it «pseudonimizzata», never «anonima» (Work spec §11.6).
- **Subjects never get a code that goes online** (§2.1). The mirror carries parties as role and side only. Where a text
  names a party, it carries the pseudonym of Work spec §11.3 («Controparte A»).
- **The mirror builder** builds its payload from the class table, field by field. It never reuses the routes'
  serializers, which carry names for the app's own pages (§7).
- **No local id goes to the mirror, whatever its class.** A reference marked `yes` (`WorkParty.practiceId`,
  `WorkPractice.groupId`, a row's own `id`) says that the link may be mirrored, that a party belongs to this practice,
  not that the local id travels: a local id never changes, so it would link a withdrawn practice to its return, which
  the mirror id is drawn anew to prevent. The builder gives every row it carries an id of the mirror's own: the mirror
  id for a practice, one drawn for the mirror for anything else. To be settled with the mirror's stage (Work spec §11),
  which marked the practice's own `id` and `dossierId` as `yes` before this.

## 6. The routes

The routes follow stage 1's rules:
- they are under `/api/work`, mounted only in local mode, behind the local session;
- bodies and queries are validated with zod;
- messages are fixed Italian text that never repeats what was sent;
- every write names the `version` it read and answers with the row and its new version, or 409 `version_conflict`.

The new path parameters `:id` and `:memberId` are uuids, checked by a `router.param` guard as `code` is today. Anything
else, a NUL byte included, answers 404.

The subjects' routes answer a subject as its card (`SubjectCard`), on a read and on a write alike. `GET /subjects` also
takes `trashed=true`, for the subjects to restore. A text field sent back empty is cleared.

| Area | Routes |
| --- | --- |
| Subjects | `GET /subjects`: filters `q` (on `searchName` and the aliases), `kind`, `role` and `practice`; paged by `cursor`, 50 a page.<br>`GET /subjects/duplicates`, registered before `/subjects/:id`.<br>`POST /subjects`; `GET /subjects/:id`; `PATCH /subjects/:id`.<br>`DELETE /subjects/:id?version=`: to the trash, or 409 `subject_in_use`.<br>`POST /subjects/:id/restore`; `POST /subjects/:id/merge` |
| Parties | `GET /practices/:code/parties`; `POST /practices/:code/parties`; `PATCH /parties/:id`; `DELETE /parties/:id?version=`; `PUT /practices/:code/parties/order` |
| Organisation | `GET /org`; `PATCH /org` |
| Members | `GET /members` (filter: `state`); `POST /members`; `PATCH /members/:id`.<br>`DELETE /members/:id?version=`: 409 `member_in_use` or `self_member`.<br>`POST /members/:id/claim`.<br>Every route of the organisation, the members and the groups answers 409 `members_pending` on a file the members step has not been through |
| Groups | `GET /groups`; `PUT /groups`: the whole set with its members, written as the lists are. A group or a name twice in the set is 400; a group a live practice is visible to is not left out (409 `group_in_use`) |
| Tasks | `POST /tasks/:taskId/assignee` with `{ memberId: string \| null }`: any live task of the session's user, whether an event generated it or not. A task of another user, or one in the trash, answers 404.<br>`GET /tasks/assignees?scope=firm\|mine`: whose the session's user's tasks are |
| Changed | **Practices and events:** a write takes the `*MemberId` fields, `visibility` and `groupId`; an answer carries members as `MemberRef` and the group as `{ id, name }`, never the ids alone. A member a write gives a row exists and has not left the firm (400 otherwise); one the row already names is kept, whatever became of it.<br>**Practices' list:** `member=<id>`, `scope=firm\|mine`, `visibility=`.<br>**Views:** `scope` on the week, the month, the acts and the alarms, and `GET /views/person/:memberId` (a member id, no longer a name; a member who left still has his open events).<br>**Diary:** `authorMemberId`, the session's member when absent.<br>**Rule validation:** `validatedByMemberId`, the session's member when absent; the text is emptied |
| Gone | `GET` and `PUT /lists/persons` answer 404. The names once written as text (`responsible`, `collaborator`, a diary entry's `author`, a validation's `validatedBy`) answer 400 in a body |

## 7. The types (TypeScript), as the routes answer them

The web copies these into `fakeWorkApi`. The core exports the same types from `src/work/contract.ts`, and a test checks
that the serializers' answers satisfy them.

```ts
type Iso = string;   // an instant, ISO 8601
type Day = string;   // a civil day, YYYY-MM-DD
type Versioned = { version: number; createdAt: Iso; updatedAt: Iso; deletedAt: Iso | null };

// --- B1 ---------------------------------------------------------------------------------------------

type SubjectKind = 'person' | 'organisation';
type PartyRole = 'client' | 'counterparty' | 'counterparty_lawyer' | 'co_counsel' | 'domiciliary' | 'judge' | 'expert' | 'third_party' | 'other';
type PartySide = 'ours' | 'theirs' | 'neutral';

interface Subject extends Versioned {
  id: string;
  kind: SubjectKind;
  name: string;
  aliases: string[];              // names of the subjects merged into this one
  taxCode: string | null;
  vatNumber: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  pec: string | null;
  notes: string | null;
  mergedIntoId: string | null;
}

/** GET /subjects: a row of the address book. */
interface SubjectRow {
  id: string;
  kind: SubjectKind;
  name: string;
  taxCode: string | null;
  roles: Array<{ practice: string; proceeding: string | null; role: PartyRole; side: PartySide }>;
  version: number;
}
interface SubjectList { items: SubjectRow[]; nextCursor: string | null }

/** GET /subjects/:id */
interface SubjectCard extends Subject {
  roles: SubjectRow['roles'];
  conflicts: Conflict[];
}
interface Conflict {
  subjectId: string;      // who stands in `practice`: two parties of one role are told apart by it (10 Dec 2026)
  practice: string;       // P-004
  role: PartyRole;
  side: PartySide;
  against: { practice: string; role: PartyRole; side: PartySide };
  by: 'same_subject' | 'same_tax_code';
}

interface SubjectInput {          // POST /subjects; PATCH takes a partial and `version`
  kind: SubjectKind;
  name: string;                   // 1–300 characters: the width the written names had, so a migrated one saves back
  taxCode?: string | null;        // 16 letters and digits, or 11 digits
  vatNumber?: string | null;      // 11 digits
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  pec?: string | null;
  notes?: string | null;          // up to 4000
}

/** GET /subjects/duplicates */
interface DuplicatePair { a: SubjectRow; b: SubjectRow; by: 'same_name' | 'same_tax_code' }

/** POST /subjects/:id/merge, body { into, version, intoVersion } */
interface MergeResult { into: Subject; movedParties: number; trashedParties: number; leftAside: Partial<SubjectInput> }

interface Party extends Versioned {
  id: string;
  practice: string;               // P-001
  proceeding: string | null;      // P-001-A, or null for the whole practice
  subject: { id: string; kind: SubjectKind; name: string };
  role: PartyRole;
  side: PartySide;
  label: string | null;
  position: number;
}
/** GET /practices/:code/parties */
interface PartyList { items: Party[]; conflicts: Conflict[] }
interface PartyInput {            // POST /practices/:code/parties; PATCH takes role, side, label, proceeding and `version`
  subjectId: string;
  proceeding?: string | null;
  role: PartyRole;
  side?: PartySide;               // the role's default when absent
  label?: string | null;
}

// --- B5 ---------------------------------------------------------------------------------------------

type MemberRole = 'owner' | 'associate' | 'collaborator' | 'trainee' | 'staff';
type MemberState = 'active' | 'invited' | 'left';
type Visibility = 'firm' | 'group' | 'own';

/** GET /org */
interface Organisation { id: string; name: string; version: number; self: string /* member id */; selfUnclaimed: boolean }

interface Member extends Versioned {
  id: string;
  name: string;
  shortName: string | null;
  email: string | null;
  role: MemberRole;
  state: MemberState;
  position: number;
  isSelf: boolean;                // the session's user
  groups: string[];               // group ids
}
interface MemberInput { name: string /* 1–300 characters */; shortName?: string | null; email?: string | null; role: MemberRole; state?: MemberState }

interface Group { id: string; name: string; members: string[]; version: number }
/** PUT /groups: the whole set. A group without an id is new; a group left out goes to the trash. */
interface GroupsInput { groups: Array<{ id?: string; name: string; members: string[]; version?: number }> }

/** A member as other rows carry it. */
interface MemberRef { id: string; name: string; shortName: string | null; state: MemberState }

// --- What changes in the rows of stage 1 ------------------------------------------------------------

/** Added to a practice's answer (list, card, write). */
interface PracticeMembersAndVisibility {
  responsible: MemberRef | null;  // was a written name
  collaborator: MemberRef | null; // was a written name
  visibility: Visibility;
  group: { id: string; name: string } | null;
  // Display names of the first client and counterparty, for the app's own lists. Personal: the mirror never takes
  // them (§5, the mirror builder).
  parties: { client: string | null; counterparty: string | null };
}
// The practice's old fields `client`, `counterparty`, `counterpartyLawyer` and `counterpartyLawyerPec` leave its answer:
// they are parties now. The proceeding's `judge` leaves too. In a write body they answer 400.

/** Added to an event's answer. */
interface EventResponsible {
  responsible: MemberRef | null;      // its own
  answeringMember: MemberRef | null;  // its own, or else the practice's
}

/** A diary entry's author. */
interface DiaryAuthor {
  author: MemberRef | null;           // a member, for what the app writes
  authorText: string | null;          // a written name, from the workbook or an import
}

// In each proposal of GET /events/:code/task-proposals, each task of POST /events/:code/tasks, each of an event's openTasks.
interface TaskProposalAssignee { assignee: MemberRef | null }
/** GET /tasks/assignees?scope=firm|mine */
interface TaskAssignees { scope: Scope; assignees: Array<{ task: string; assignee: MemberRef }> }
/** In a rule's answer. */
interface RuleValidator { validatedBy: MemberRef | null; validatedByText: string | null }

/** POST /tasks/:id/assignee */
interface TaskAssignee { task: string; assignee: MemberRef | null; assigneeUserId: string | null }

/** Views: `scope=firm|mine` on week, month, acts and alarms; GET /views/person/:memberId. */
type Scope = 'firm' | 'mine';
```

Errors follow stage 1, as the server answers them (`src/middleware/errorHandler.ts`): `{ detail: string, error?: string }`.
`detail` is the Italian sentence for the lawyer, `error` the stable name a page acts on:
`'version_conflict' | 'subject_in_use' | 'member_in_use' | 'self_member' | 'group_in_use' | 'members_pending' | 'party_exists' | 'work_upgrade_failed' | 'work_upgrading'`.
(The first draft of this contract had the two the other way round, as `error` and `code`.) A body that does not
validate is `{ detail, errors: [{ field, message }] }` with 400. Two are 503s of the one-time steps (§4):
`work_upgrading`, of any `/api` route with `Retry-After: 5`, while the file is being brought up to date at this
launch (the page waits and asks again); `work_upgrade_failed`, of every Work route after a step failed (the page says
to close and reopen the app).

## 8. Tests

- **Online.**
  - `src/work/` stays unimported online (existing test).
  - The online app answers 404 to `GET /api/work/subjects`, `/members` and `/org` (new cases in
    `tests/work/online.test.ts`).
  - The online schema names none of the new models. Postgres has none of their tables, nor
    `tasks.work_assignee_member_id`.
- **Classes.** Every new field has its class and rule.
  - Three tests hold exact lists that grow on purpose, and the pull request says so: `workClasses.test.ts` (the list of
    models, and the local fields of `Task`) and `workOnline.test.ts` (the directives).
  - A new test holds every field of `WorkSubject` and `WorkSubjectAlias`, and every `*MemberId` and `subjectId`, to
    `personal; never`.
- **The canary.** Subjects and members carry canary strings, in a practice.
  - No canary, of a subject or of a member, may appear in the log's `entity`, `field`, `code` or `source`; in a
    refusal (a 400, a 404, a 409); in what the steps log; in the alerts' line to the shell.
  - A subject's canary may not appear in the answers of events, proceedings, the views of events (the week, the
    month, the acts, the alarms, by member, by area) or the alerts either. A practice's own answers carry the names of
    its first client and counterparty on purpose (§7), and so does its card.
  - A member's name is in those answers on purpose, as `MemberRef`: the app's own pages say who answers for a row. The
    mirror never reuses them (§5).
- **The migration.** It rebuilds six tables to give them their link to a member, and a rebuild copies only the columns
  the schema it was written from knew.
  - A file of the release before, with a firm's work in it, keeps every row of those tables, value by value.
  - A file of the first release, taken through every migration shipped, has the schema of `init.sql`: tables, columns,
    indexes, foreign keys and CHECKs by rule. Two migrations written on two branches for the same table fail here, and
    the one that merges second is made again from develop.
- **Steps.**
  - `members_from_names`: no name; one name; several names, one equal to the username; several with none equal, then a
    claim; the catalogue's «LexCraft (G-633)» left out.
  - `subjects_from_names`: company forms; equal names across practices; the judge on a proceeding's party; the PEC on the
    lawyer's subject.
  - Both: a second run is a no-op, a failure mid-way rolls back, and the log rows are there.
- **Merge.** Parties moved, a duplicate party trashed, empty fields filled, the aliases kept, both versions checked.
- **Parties and the trash.** A trashed practice takes its parties with it, and a restored one brings them back. The
  subject is then free, or in use again.
- **Assignee.** A generated task carries the event's responsible member. `assigneeId` is the user's id for the self
  member, and null for another member.
- The codes are already covered (`tests/work/codes.test.ts`).
- Everything runs in the local suite, in CI on macOS and Windows, as stage 1 does.

## 9. Pull requests

1. This contract and its plan.
2. The schema and the migration: tables, columns, CHECKs, `work_upgrades`, and the two steps' code with its tests. The
   steps are not switched on yet.
3. Members, groups, organisation, assignee and author: the routes, and the changes to practices, events, diary, rules
   and views. The practice's and event's responsible text stops being written, `/lists/persons` goes, and the step
   `members_from_names` is switched on.
4. Subjects and parties: the routes, conflicts, duplicates and merge. The practice's client fields and the proceeding's
   judge stop being written, and the step `subjects_from_names` is switched on.

PR 2–4 reach the app in one release, so no installation runs a stage-1 build after a step has run.

## Decided on 3 December (G-668)

The owner, verbatim: «ok ai tre, aggiungi domiciliatario».

1. **The members' roles:** the prototype's five, fixed (§3.2).
2. **The parties' roles:** nine, fixed: the eight first proposed plus `domiciliary` («Domiciliatario»), on our side by
   default (§2.2). `other` takes a free label. The firm's own list comes later.
3. **The old text columns:** kept one release without being written or read, then dropped (§1).

## Decided on 7 December (G-680, G-681)

The two points left open on 5 December, in the owner's words.

1. **The words** (§3.1, §4). «Sì, «Studio» e «Titolare»». The organisation made without a name to go by is «Studio»,
   and a self member made without one is «Titolare»: both for the lawyer to rename.
2. **«Exactly one name: that name is the self member» (G-666), when the one name is not the lawyer's.** «Quel nome sei
   tu, senza chiedere (la regola della G-666 così com'è)». The rule stays as it is, and no page asks «Sei tu …?».
   - What it means, known and accepted: a lawyer alone who wrote only another person's name, his trainee's as a
     practice's collaborator, and never his own, finds that name holding the account.
   - The way out is the lawyer's, by hand: he gives the self member his own name (`PATCH /members/:id`), adds the other
     person as a member (`POST /members`) and gives that member the practices that were his.
   - «Quale di questi nomi sei tu?», for a file with several names (§4), is untouched.

With these the members step is switched on (`ENABLED_UPGRADES`), in the pull request that stops the routes from writing
the names it reads.
