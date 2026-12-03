# Work: subjects and the firm's members (B1 + B5), in the desktop app only

Status: contract, 3 December 2026. Tables, routes and response shapes first, so that the web can build its screens on
fake data with the same shapes (`fakeWorkApi`) while the core builds them. Local mode only. It extends
`2026-11-28-work-three-levels-design.md` (the «Work spec» below) and changes nothing online.

The decisions it rests on:

- **G-663**: the order of the gestionale's backend blocks is B1 Soggetti + B5 multi-user data model, then B3 time and
  fees, then B2 documents, then B4 templates. This design covers B1 and B5 only.
- **G-664**: in the desktop app the Work section is the home page; dossiers stay as the research tool, linkable to a
  practice. Nothing here replaces a dossier.
- **G-666**: B5 turns the «persona» of the views into a member of the firm at once. The names already written become
  members through an automatic migration; while one person works alone, that member is the user.
- **G-667**: before the first internal version, B5 is data only: the organisation, members and roles, `assigneeId`
  written on tasks, a responsible member on events, the author on `WorkChange`, visibility per practice as data. No
  team screens, no enforced permissions (G-570).
- **G-621, G-644**: client data never reach LexCraft's servers. Subjects are client data by definition.
- **G-638, G-639, G-641**: every field carries a data class and a mirror rule; the codes P-001, P-001-A, E-0001 are
  shown in the web mirror.
- The owner's idea of 3 December, verbatim: «Se creiamo un sistma di codici (es. P-001 per la pratica e P-001-A per il
  procedimento ed E-001 per l'eventi) poi nel web possiamo usare quelli». §5 settles it.
- The v4.1 prototype (Rubrica, a practice's «Soggetti» tab, «Studio», «Tutto lo studio / I miei») is the screens'
  reference; the fields below are the ones it shows.

## Risks first

- **Subjects are the most sensitive table of the app.** Names, tax codes, addresses, PECs of clients, counterparties
  and judges. Every table here is in the local fragment (`prisma/local/work.prisma`), the online schema names none of
  them, and the online server has no route for them: `/api/work` is mounted only by `src/local/`. A test proves both
  (§7).
- **Every subject field is `never`.** No subject, no subject id and no party row ever enters the mirror. The mirror
  shows roles («Cliente», «Controparte A»), never who.
- **The migration of written names is guessed, not certain.** «Rossi» and «Avv. Mario Rossi» are not joined by the
  migration: it joins only names equal after trimming and case. The lawyer merges the rest by hand (§3.4, §2.5); no
  merge happens without him.
- **Permissions are data, not enforcement.** A practice marked «Solo le mie» is still visible to everyone who opens
  the app on that computer. The page must not promise otherwise until enforcement comes (G-570).

## 1. What changes, in one table

| Today (Work stage 1) | After this design |
| --- | --- |
| `WorkPractice.client`, `.counterparty`, `.counterpartyLawyer`, `.counterpartyLawyerPec`: written text | a **party** of the practice: a subject with a role (§2.3) |
| `WorkProceeding.judge`: written text | a party of the proceeding with role `judge` |
| `WorkPractice.responsible`, `.collaborator`, `WorkEvent.responsible`: names of the «persons» list | `responsibleMemberId`, `collaboratorMemberId`: a **member** (§3) |
| `WorkDiaryEntry.author`, `WorkRule.validatedBy`: written names | `authorMemberId`, `validatedByMemberId` |
| `WorkChange.author`: always null | `authorMemberId`: the member of the session's user, on every write |
| `Task.assigneeId`: never written | written for the member who has an account (today: the user); `Task.workAssigneeMemberId` (local only) for any member (§3.3) |
| the «persons» list (`WorkListItem`, list `persons`) | gone: the members are the list; `GET`/`PUT /lists/persons` answer 404 |
| no visibility | `WorkPractice.visibility` and `groupId`, stored and served, not enforced (§3.5) |

The old text columns stay in the tables for one release, read only by the migration step (§4) and never written or
served again; a later local migration drops them.

## 2. B1: subjects

### 2.1 `WorkSubject`: the firm's address book («Rubrica»)

One table for the firm, whatever the register (like rules and lists): a subject is the same person in every branch.

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; never | the route's key; never leaves the computer |
| `kind` | `person` \| `organisation` | non-personal; never | «Persona», «Società o ente» |
| `name` | text, required | personal; never | as shown: «Mario Rossi», «Verdi S.r.l.», «Avv. Carlo Ferri» |
| `taxCode` | text? | personal; never | codice fiscale; checked for shape (16 characters for a person, 11 digits for an organisation), never for existence |
| `vatNumber` | text? | personal; never | partita IVA, 11 digits |
| `address` | text? | personal; never | one line |
| `phone`, `email`, `pec` | text? | personal; never | |
| `notes` | text? | personal; never | about a person: never pseudonymised out |
| `mergedIntoId` | uuid? | non-personal; never | set when merged (§2.5) |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as the other Work tables | to the trash like every Work row |

- **No code.** A subject has no code like P-001: it is addressed by its id, which is never mirrored, exported to the
  web or shown. This is the owner's line: a subject never gets a code that goes online.
- **Duplicates are allowed** and found, never refused: two clients can share a name.
- Unique: `taxCode` among live, unmerged rows, when set (a partial unique index in `checks.sql`).

### 2.2 Roles

A fixed set in the first version, as the event states are (a CHECK), each with its default **side**:

| `role` | Label | Default `side` |
| --- | --- | --- |
| `client` | Cliente | `ours` |
| `counterparty` | Controparte | `theirs` |
| `counterparty_lawyer` | Avvocato di controparte | `theirs` |
| `co_counsel` | Domiciliatario o codifensore | `ours` |
| `judge` | Giudice | `neutral` |
| `expert` | Consulente (CTU, CTP) | `neutral` |
| `third_party` | Terzo (chiamato, interveniente) | `neutral` |
| `other` | Altro | `neutral` |

`side` is stored, so the lawyer can mark a CTP as ours. Role and side are `non-personal; yes`: the mirror may say that a
practice has a client and two counterparties, never who they are.

### 2.3 `WorkParty`: a subject in a practice or proceeding

Per register, like practices.

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | non-personal; never |
| `registerId`, `practiceId` | uuid | non-personal; yes |
| `proceedingId` | uuid? | non-personal; yes. Empty: the party is of the whole practice; set: of that proceeding only (a judge, a CTU) |
| `subjectId` | uuid | non-personal; never |
| `role`, `side` | §2.2 | non-personal; yes |
| `position` | int | non-personal; yes |
| `label` | text? | pseudonymisable; pseudonymise. Free words for `other` («custode», «delegato alla vendita») |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as usual |

Unique among live rows: (`practiceId`, `proceedingId`, `subjectId`, `role`).

### 2.4 The conflict check

`GET /subjects/:id` and the practice's parties answer **`conflicts`**: the practices where the same subject (or a
subject with the same tax code) stands on the other side, `ours` against `theirs`. It is the prototype's «Da
controllare, compare anche dall'altra parte». It warns, never blocks: whether it is a conflict of interest is the
lawyer's judgement (art. 24 of the Codice deontologico forense).

### 2.5 Merging duplicates

`POST /subjects/:id/merge` with `{ into, version, intoVersion }`:

- every party of `:id` moves to `into`, in one transaction; a party that would duplicate one of `into` is trashed;
- `:id` gets `mergedIntoId = into` and goes to the trash; restoring it undoes nothing of the parties (the change log
  holds what moved);
- the empty fields of `into` take the values of `:id`; a field both have keeps `into`'s, and the answer lists the
  values left aside, so the page can show them;
- both versions are checked (409 on either); the log records each moved party with source `app`.

`GET /subjects/duplicates` proposes pairs: same name after trimming, case and the titles «Avv.», «Dott.», «Dott.ssa»,
«Ing.», «Sig.», «Sig.ra», «Prof.» are set aside; or the same tax code. A proposal is never applied by itself.

## 3. B5: organisation, members, groups, visibility

### 3.1 `WorkOrganisation`: one per local file

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | non-personal; never |
| `name` | text | personal; never («Studio Marchetti e Conti» names people) |
| `version`, `createdAt`, `updatedAt` | | as usual |

Created by the migration step (§4), named after the local profile's username until the lawyer renames it. With the
firm server (B6), the organisation is the unit that synchronises; today it is one row.

### 3.2 `WorkMember`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; never | |
| `organisationId` | uuid | non-personal; never | |
| `userId` | uuid? | non-personal; never | the account, when the member has one on this computer. Unique. Today only the user's own member has it |
| `name` | text | personal; never | «Avv. Elena Marchetti» |
| `shortName` | text? | personal; never | «Marchetti», for the rows of the views |
| `email` | text? | personal; never | for the invitation of B6; not used now |
| `role` | `owner` \| `associate` \| `collaborator` \| `trainee` \| `staff` | non-personal; yes | «Titolare», «Associato», «Collaboratore», «Praticante», «Segreteria» |
| `state` | `active` \| `invited` \| `left` | non-personal; yes | a member who left stays, so the history keeps its author |
| `position` | int | non-personal; yes | |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as usual | |

- **The user's member** (`userId` = the session's user) always exists, has role `owner` and cannot be trashed or set
  to `left`.
- A member is never deleted for good while a row names it; `left` hides it from the pickers.

### 3.3 Who answers for what

- **Practice:** `responsibleMemberId`, `collaboratorMemberId` (both nullable).
- **Event:** `responsibleMemberId`; when empty, the practice's responsible answers for it (as today with names).
- **Task generated by an event:** the event's responsible is the proposal's assignee (Work spec §2.8). On creation,
  and through `POST /api/work/tasks/:id/assignee`:
  - `Task.workAssigneeMemberId` (a `local-field`, like `workEventId`) holds the member;
  - `Task.assigneeId`, the online column that is never written today, holds the member's `userId` when the member has
    one, null otherwise. Online nothing changes: the column exists there already and stays null.
- **Diary:** `authorMemberId`; a new entry is written by the session's member unless another is named.
- **Rule validation:** `validatedByMemberId`; the text «Regola X validata da …» in the diary uses the member's name.
- **Change log:** `authorMemberId`, the session's member on every write the app makes. `WorkChange.author` (text) is
  kept for writes from the workbook, an import or the MCP, where the author is a written name.

### 3.4 Groups

`WorkGroup` (`id`, `organisationId`, `name`, `version`, the trash mark) and `WorkGroupMember` (`groupId`,
`memberId`): the prototype's «Gruppi» column and its «Gruppo Contenzioso» visibility. A group's name («Contenzioso»,
«Impresa e IP») is `pseudonymisable; pseudonymise`, since a firm may name a group after a client.

### 3.5 Visibility per practice: data only

`WorkPractice.visibility`: `firm` («Tutto lo studio», the default), `group` («Il mio gruppo», with `groupId`) or
`own` («Solo le mie»: responsible and collaborator). Stored, served and filterable; **not enforced**. The page shows
the label and, until enforcement exists, a note that on this computer everyone sees everything. The views take
`scope=firm|mine` («Tutto lo studio / I miei»), where `mine` means: the session's member is the practice's responsible
or collaborator, the event's responsible, or the task's assignee.

## 4. The migration of written names

One local migration (`npm run local:migration`, then reviewed by hand) adds the tables, the new columns and
`work_upgrades` (`name`, `doneAt`: which one-time steps have run). A step in
code, `src/work/upgrade/namesToMembers.ts`, then runs where the rule catalogue is seeded today: in `ensureWorkReady`,
at the first Work request, in that request's transaction, with the session's user known. It runs once (a row in
`work_upgrades` records it), and an interrupted run rolls back whole:

1. **The organisation and the user's member.** Both named after the profile's username until the lawyer renames them.
2. **Members from names.** The distinct names of the «persons» list, the practices' responsible and collaborator, the
   events' responsible, the diary's authors and the rules' `validatedBy`, trimmed. Names equal ignoring case become one
   member, with role `collaborator` and state `active`.
3. **Which one is the user (G-666).** If exactly one distinct name was written, that member *is* the user: it takes the
   user's account, and no second member is created. If several were written, the one equal to the profile's display
   username is the user; if none is, the user's member stays separate and `GET /org` answers `selfUnclaimed: true`, so the
   page can ask once «Quale di questi nomi sei tu?» (`POST /members/:id/claim`).
4. **Subjects from names.** The practices' client, counterparty and counterparty's lawyer (with the PEC on that
   subject), and the proceedings' judge, become subjects (kind `person`, or `organisation` when the name ends in a
   company form: S.r.l., S.p.A., S.a.s., S.n.c., S.s., soc. coop.) and parties with the matching role. Equal names
   (ignoring case) in different practices become one subject; nothing else is joined.
5. **The ids are written** on practices, events, the diary and the rules; the persons list's items are trashed.
6. **The log.** One `WorkChange` per field moved, source `import`, so the history says where each member and party
   came from.

The step never reads or writes anything outside the local file and logs counts only, never a name.

## 5. The codes, and how the web mirror would key them

- **What exists (checked in `src/work/codes.ts`):** P-001, P-001-A, E-0001 are given per register, sequentially, as
  the highest code ever given plus one, counted over the live rows, the trashed ones and the change log. So they are
  **stable** (a code never changes once given), **never reused** (a deleted row's code stays taken, through the log),
  and **never derived from a name**. Branches, when they come, must continue their parent's codes: a code given in a branch is taken in the main register too.
- **Per firm.** Today one profile is one firm and its main register; with B6 the firm's register is the organisation's.
  The rule stays the same: unique and never reused within the firm.
- **A code is a label, not a key.** «P-001» repeats in every firm, so the web mirror cannot key a practice by it.
  Designed here, built with the mirror (Work spec §11.5):
  - when the lawyer first turns on the mirror for a practice, the app draws a random **mirror id** (128 bits), stored
    locally beside the practice (`WorkPractice.mirrorId`, `non-personal; yes`) and never derived from the code, the
    name or the dossier;
  - the web keys a mirrored practice by (the account, the mirror id) and shows the code as its label;
  - turning the mirror off and on again keeps the mirror id; withdrawing a practice for good draws a new one next time,
    so a withdrawn practice cannot be linked to its return.
- **Not anonymous.** A pseudonymised practice is still personal data under the GDPR: whoever holds the additional
  information (here the lawyer, with the subjects and the pseudonym map) can attribute it to a person (recital 26,
  art. 4(5)). The web labels it «pseudonimizzata», never «anonima» (Work spec §11.6).
- **Subjects never get a code that goes online** (§2.1). The mirror carries parties as role and side only, with the
  pseudonym of Work spec §11.3 («Controparte A») where a text names them.

## 6. The routes

Under `/api/work`, mounted only by the local entry; behind the local session; bodies and queries validated with zod;
messages in fixed Italian that never repeat what was sent; every write names the `version` it read and answers with the
row and its new version (409 `version_conflict` otherwise), as the routes of stage 1.

| Area | Routes |
| --- | --- |
| Subjects | `GET /subjects` (filters: `q` on the name, `kind`, `role`, `practice`; paged by `cursor`, 50 a page); `POST /subjects`; `GET /subjects/:id`; `PATCH /subjects/:id`; `DELETE /subjects/:id?version=` (to the trash; refused with 409 `subject_in_use` while a live party names it); `POST /subjects/:id/restore`; `GET /subjects/duplicates`; `POST /subjects/:id/merge` |
| Parties | `GET /practices/:code/parties`; `POST /practices/:code/parties`; `PATCH /parties/:id`; `DELETE /parties/:id?version=`; `PUT /practices/:code/parties/order` |
| Organisation | `GET /org`; `PATCH /org` |
| Members | `GET /members` (`state` filter); `POST /members`; `PATCH /members/:id`; `DELETE /members/:id?version=` (409 `member_in_use` while a row names it: set it to `left` instead); `POST /members/:id/claim` |
| Groups | `GET /groups`; `PUT /groups` (the whole set, with their members, as the lists are written) |
| Tasks | `POST /tasks/:id/assignee` (`{ memberId: string \| null }`) |
| Changed | practices, events: the `*MemberId` fields and `visibility`, `groupId` in bodies and answers; the views: `scope` and `GET /views/person/:memberId` (a member id, no longer a name); diary: `authorMemberId`; rules' validate: `validatedByMemberId` |
| Gone | `GET`/`PUT /lists/persons` (404) |

## 7. The types (TypeScript), as the routes answer them

The web copies these into `fakeWorkApi`; the core exports the same from `src/work/contract.ts`, and a test checks that
the serializers' answers satisfy them.

```ts
type Iso = string;   // an instant, ISO 8601
type Day = string;   // a civil day, YYYY-MM-DD
type Versioned = { version: number; createdAt: Iso; updatedAt: Iso; deletedAt: Iso | null };

// --- B1 ---------------------------------------------------------------------------------------------

type SubjectKind = 'person' | 'organisation';
type PartyRole = 'client' | 'counterparty' | 'counterparty_lawyer' | 'co_counsel' | 'judge' | 'expert' | 'third_party' | 'other';
type PartySide = 'ours' | 'theirs' | 'neutral';

interface Subject extends Versioned {
  id: string;
  kind: SubjectKind;
  name: string;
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
  practice: string;       // P-004
  role: PartyRole;
  side: PartySide;
  against: { practice: string; role: PartyRole; side: PartySide };
  by: 'same_subject' | 'same_tax_code';
}

interface SubjectInput {          // POST /subjects; PATCH takes a partial and `version`
  kind: SubjectKind;
  name: string;                   // 1–200 characters
  taxCode?: string | null;
  vatNumber?: string | null;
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
interface PartyInput {            // POST /practices/:code/parties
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

interface Organisation { id: string; name: string; version: number; selfUnclaimed: boolean; self: string /* member id */ }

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
interface MemberInput { name: string; shortName?: string | null; email?: string | null; role: MemberRole; state?: MemberState }

interface Group { id: string; name: string; members: string[]; version: number }
/** PUT /groups: the whole set; a group without id is new, a group left out goes to the trash. */
interface GroupsInput { groups: Array<{ id?: string; name: string; members: string[]; version?: number }> }

/** A member as other rows carry it. */
interface MemberRef { id: string; name: string; shortName: string | null; state: MemberState }

// --- What changes in the rows of stage 1 ------------------------------------------------------------

interface PracticeMembersAndVisibility {
  responsible: MemberRef | null;  // was a written name
  collaborator: MemberRef | null; // was a written name
  visibility: Visibility;
  group: { id: string; name: string } | null;
  parties: { client: string | null; counterparty: string | null }; // display names of the first client and counterparty, for the lists
}
// The practice's old fields `client`, `counterparty`, `counterpartyLawyer`, `counterpartyLawyerPec` leave the answer:
// they are parties now. The proceeding's `judge` leaves too.

interface EventResponsible { responsible: MemberRef | null; answeringMember: MemberRef | null /* own or the practice's */ }
interface DiaryAuthor { author: MemberRef | null; authorText: string | null /* a written name from the workbook or an import */ }
interface TaskProposalAssignee { assignee: MemberRef | null }   // in GET /events/:code/task-proposals

/** POST /tasks/:id/assignee */
interface TaskAssignee { task: string; assignee: MemberRef | null; assigneeUserId: string | null }

/** Views: `scope=firm|mine` on week, month, acts, alarms; GET /views/person/:memberId. */
type Scope = 'firm' | 'mine';
```

Errors, as stage 1: `{ error: string /* Italian */, code?: 'version_conflict' | 'subject_in_use' | 'member_in_use' | 'self_member' | 'party_exists' }`.

## 8. Tests

- **Online.** `src/work/` stays unimported online (existing test); the online app answers 404 to `GET /api/work/subjects`,
  `/members` and `/org` (new cases in `tests/work/online.test.ts`); the online schema names none of the new models and
  Postgres has none of their tables, nor `tasks.work_assignee_member_id` (extending `workOnline.test.ts`).
- **Classes.** Every new field has its class and rule (`workClasses.test.ts` covers the fragment by default); a new test
  holds every field of `WorkSubject` and `WorkParty.subjectId` to `never`.
- **The canary.** A subject whose fields carry canary strings, in a practice: no canary appears in any answer outside the
  subject and party routes, nor in the log's `entity`/`field`/`code`.
- **Migration step.** Names to members (one name: it is the user; several with the user's name; several without), names
  to subjects (company forms, equal names across practices), idempotent on a second run and after an interrupted one,
  and the log rows.
- **Merge.** Parties moved, a duplicate party trashed, empty fields filled, both versions checked.
- **Codes.** A trashed then purged practice's code is not given again.
- **Assignee.** A generated task carries the event's responsible member; `assigneeId` is the user's id for the self
  member, null for another.
- All in the local suite, in CI on macOS and Windows, as stage 1.

## 9. Pull requests

1. This contract and its plan (draft until reviewed).
2. Schema, migration and the step of §4 (tables, columns, upgrade, tests).
3. Members, groups, organisation, assignee and author: routes and the changes to practices, events, diary, rules,
   views.
4. Subjects and parties: routes, conflicts, duplicates, merge.

## Questions for the owner (with the default this design takes)

1. **Roles of members.** The prototype's five (titolare, associato, collaboratore, praticante, segreteria). Default: those
   five, fixed.
2. **Roles of parties.** The eight of §2.2, fixed, with `other` and a free label. Default: as written; the firm's own list
   later.
3. **The old text columns.** Kept one release, unread, then dropped. Default: as written.
