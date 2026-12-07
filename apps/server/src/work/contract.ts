/**
 * The contract of the firm's subjects and members with the web (spec
 * docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §7): the shapes the routes answer and take, as
 * TypeScript types. The web copies them into its fake API; here the serializers are held to them at compile time (the
 * checks at the end, run by `npm run typecheck:work`, which `tests/local/workTypes.test.ts` runs) and
 * `tests/work/contract.test.ts` holds the answers' keys at run time.
 *
 * Types only: nothing here runs, and nothing here reads the database.
 */
import type { serializeDiaryEntry, serializeEvent, serializePractice, serializeRule } from './service/serialize';
import type { claimMember, getOrganisation, listGroups, listMembers } from './service/members';
import type { createEventTasks, listTaskAssignees, setTaskAssignee, taskProposals } from './service/eventTasks';
import type { LinkedTask } from './service/linkedTasks';
import type { createEntry, hoursView, listEntries, restoreEntry, updateEntry } from './service/entries';
import type { createParty, listParties, orderParties, updateParty } from './service/parties';
import type { createSubject, getSubject, listDuplicates, listSubjects, mergeSubject, restoreSubject, updateSubject } from './service/subjects';

/** An instant, ISO 8601. */
export type Iso = string;
/** What every row of a card carries. */
export interface Versioned {
  version: number;
  createdAt: Iso;
  updatedAt: Iso;
  deletedAt: Iso | null;
}

// --- B1: subjects and parties (spec §2) -----------------------------------------------------------------------------

export type SubjectKind = 'person' | 'organisation';
export type PartyRole = 'client' | 'counterparty' | 'counterparty_lawyer' | 'co_counsel' | 'domiciliary' | 'judge' | 'expert' | 'third_party' | 'other';
export type PartySide = 'ours' | 'theirs' | 'neutral';

/** A subject of the address book. Every field is personal: no answer that carries one is ever mirrored. */
export interface Subject extends Versioned {
  id: string;
  kind: SubjectKind;
  name: string;
  /** The names of the subjects merged into this one. */
  aliases: string[];
  taxCode: string | null;
  vatNumber: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  pec: string | null;
  notes: string | null;
  mergedIntoId: string | null;
}

/** A subject's place in a practice of the session's register: the codes, never the names. */
export interface SubjectRole {
  practice: string;
  proceeding: string | null;
  role: PartyRole;
  side: PartySide;
}

/** `GET /subjects`: a row of the address book. */
export interface SubjectRow {
  id: string;
  kind: SubjectKind;
  name: string;
  taxCode: string | null;
  roles: SubjectRole[];
  version: number;
}
/** `GET /subjects`: 50 a page, by name; `nextCursor` is the last row's id, or null on the last page. */
export interface SubjectList {
  items: SubjectRow[];
  nextCursor: string | null;
}

/**
 * «Da controllare, compare anche dall'altra parte» (spec §2.4): in `practice` the subject stands on one side, and in
 * `against.practice` the same subject, or one with the same tax code, stands on the other. A warning, never a refusal.
 */
export interface Conflict {
  practice: string;
  role: PartyRole;
  side: PartySide;
  against: { practice: string; role: PartyRole; side: PartySide };
  by: 'same_subject' | 'same_tax_code';
}

/** `GET /subjects/:id`, and the answer of `POST /subjects`, `PATCH /subjects/:id` and `POST /subjects/:id/restore`. */
export interface SubjectCard extends Subject {
  roles: SubjectRole[];
  conflicts: Conflict[];
}

/** `POST /subjects`. `PATCH /subjects/:id` takes any of these and the `version` read. An empty text clears its field. */
export interface SubjectInput {
  kind: SubjectKind;
  /** 1 to 300 characters, with a letter or a digit. */
  name: string;
  /** 16 letters and digits, or 11 digits; kept in upper case. */
  taxCode?: string | null;
  /** 11 digits. */
  vatNumber?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  pec?: string | null;
  /** Up to 4000 characters. */
  notes?: string | null;
}

/** `GET /subjects/duplicates`: `{ pairs }`. A proposal, never applied by itself. */
export interface DuplicatePair {
  a: SubjectRow;
  b: SubjectRow;
  by: 'same_name' | 'same_tax_code';
}

/** `POST /subjects/:id/merge`, body `{ into, version, intoVersion }`. `leftAside` is what `:id` had and `into` kept its own of. */
export interface MergeResult {
  into: Subject;
  movedParties: number;
  trashedParties: number;
  leftAside: Partial<SubjectInput>;
}

/** A subject in a practice, or in one of its proceedings. */
export interface Party extends Versioned {
  id: string;
  practice: string;
  /** Null: of the whole practice. */
  proceeding: string | null;
  subject: { id: string; kind: SubjectKind; name: string };
  role: PartyRole;
  side: PartySide;
  label: string | null;
  position: number;
}
/** `GET /practices/:code/parties`, and the answer of `PUT /practices/:code/parties/order` (body `{ ids }`, the whole set). */
export interface PartyList {
  items: Party[];
  conflicts: Conflict[];
}
/** `POST /practices/:code/parties`. `PATCH /parties/:id` takes `role`, `side`, `label`, `proceeding` and the `version` read. */
export interface PartyInput {
  subjectId: string;
  /** A proceeding's code, of the same practice. */
  proceeding?: string | null;
  role: PartyRole;
  /** The role's default when absent. */
  side?: PartySide;
  label?: string | null;
}

// --- B5: the firm's members (spec §3) -------------------------------------------------------------------------------

export type MemberRole = 'owner' | 'associate' | 'collaborator' | 'trainee' | 'staff';
export type MemberState = 'active' | 'invited' | 'left';
export type Visibility = 'firm' | 'group' | 'own';
/** «Tutto lo studio / I miei»: `scope` on the week, the month, the acts, the alarms and the practices. */
export type Scope = 'firm' | 'mine';

/** `GET /org`, `PATCH /org` (body `{ name, version }`). `self` is the id of the member that holds the session's account. */
export interface Organisation {
  id: string;
  name: string;
  version: number;
  self: string;
  /** The self member was made up by the members step and is still to be claimed: «Quale di questi nomi sei tu?». */
  selfUnclaimed: boolean;
}

/** `GET /members` (`{ members }`, filter `state`), `POST /members`, `PATCH /members/:id`, `POST /members/:id/claim`. */
export interface Member {
  id: string;
  name: string;
  shortName: string | null;
  email: string | null;
  role: MemberRole;
  state: MemberState;
  /** What an hour of this member is charged, in cents, where neither the entry nor the practice says (spec 2026-12-07 §3). */
  hourlyRateCents: number | null;
  position: number;
  /** The member that holds the session's account. */
  isSelf: boolean;
  /** The ids of its groups. */
  groups: string[];
  version: number;
  createdAt: Iso;
  updatedAt: Iso;
  deletedAt: Iso | null;
}

/**
 * `POST /members`; `PATCH` takes any of these and `version`. A name has a letter or a digit, up to 300 characters; a
 * short name too, up to 100.
 */
export interface MemberInput {
  name: string;
  shortName?: string | null;
  email?: string | null;
  role: MemberRole;
  state?: MemberState;
  /** In cents; null: no rate. */
  hourlyRateCents?: number | null;
}

/** `GET /groups`, `PUT /groups` (`{ groups }`). */
export interface Group {
  id: string;
  name: string;
  /** Member ids. */
  members: string[];
  version: number;
}
/** `PUT /groups`: the whole set. A group without an id is new; a group left out goes to the trash. */
export interface GroupsInput {
  groups: Array<{ id?: string; name: string; members: string[]; version?: number }>;
}

/** A member as other rows carry it. */
export interface MemberRef {
  id: string;
  name: string;
  shortName: string | null;
  state: MemberState;
}

/**
 * In a practice's answer (list, card, write). A write takes `responsibleMemberId`, `collaboratorMemberId`, `visibility`
 * and `groupId`; the names once written as text (`responsible`, `collaborator`) answer 400 in a body.
 */
export interface PracticeMembersAndVisibility {
  responsible: MemberRef | null;
  collaborator: MemberRef | null;
  /** Stored and served, not enforced: on this computer everyone sees everything. */
  visibility: Visibility;
  group: { id: string; name: string } | null;
  /**
   * The names of the practice's first client and first counterparty, for the app's own lists. Personal: the mirror
   * never takes them. The client, the counterparty, its lawyer and the PEC once written on the practice are parties
   * now, and answer 400 in a body; so does a proceeding's `judge`.
   */
  parties: { client: string | null; counterparty: string | null };
}

/** In an event's answer. A write takes `responsibleMemberId`. */
export interface EventResponsible {
  /** Its own. */
  responsible: MemberRef | null;
  /** Its own, or else the practice's. */
  answeringMember: MemberRef | null;
}

/** In a diary entry's answer. A write takes `authorMemberId` (the session's member when absent). */
export interface DiaryAuthor {
  /** A member, for what the app writes. */
  author: MemberRef | null;
  /** A written name, from the workbook or an import. */
  authorText: string | null;
}

/** In a rule's answer. `POST /rules/:code/validate` takes `validatedByMemberId` (the session's member when absent). */
export interface RuleValidator {
  validatedBy: MemberRef | null;
  /** The catalogue's own mark («LexCraft (G-633)»), which is not a member. */
  validatedByText: string | null;
}

/**
 * In each proposal of `GET /events/:code/task-proposals`, in each task of `POST /events/:code/tasks`, and in each of an
 * event's `openTasks`. The member who answers for the event, unless he left the firm.
 */
export interface TaskProposalAssignee {
  assignee: MemberRef | null;
}

/** `GET /tasks/assignees?scope=firm|mine`: whose the planner's tasks are. `mine`: the session's member's, «I miei». */
export interface TaskAssignees {
  scope: Scope;
  assignees: Array<{ task: string; assignee: MemberRef }>;
}

/** `POST /tasks/:taskId/assignee`, body `{ memberId: string | null }`. */
export interface TaskAssignee {
  task: string;
  assignee: MemberRef | null;
  /** The account the planner's own `assigneeId` now holds: the member's, when it has one on this computer. */
  assigneeUserId: string | null;
}

/** `GET /views/person/:memberId`: the open events the member answers for. */
export interface MemberView {
  today: string;
  member: MemberRef;
  events: unknown[];
}

/** The stable names of the refusals a page acts on (`error`), beside the Italian sentence (`detail`). */
export type WorkErrorName =
  | 'version_conflict'
  /** A subject a live party of a live practice names is not trashed. */
  | 'subject_in_use'
  /** A live party with the same practice, proceeding, subject and role is already there. */
  | 'party_exists'
  /** An entry on an issued fee document is neither changed nor trashed: the document is reopened first. */
  | 'entry_billed'
  /** A member that holds an account stays the owner, in the firm, and is never trashed; a claim asked twice. */
  | 'self_member'
  /** A member a row names is not trashed: it leaves. */
  | 'member_in_use'
  /** A group a live practice is visible to is not left out of `PUT /groups`. */
  | 'group_in_use'
  /** The firm is not set up on this file yet (the members step has not run): close and reopen the app. */
  | 'members_pending'
  | 'work_upgrading'
  | 'work_upgrade_failed';
export interface WorkError {
  detail: string;
  error?: WorkErrorName;
}

// --- B3: time, expenses and fee documents (spec 2026-12-07) ---------------------------------------------------------
// Every amount is whole cents, every duration whole minutes. The entries and the hours are built; the fee documents,
// the collections and the totals come with their pull request, and their types with them.

/** A civil day, YYYY-MM-DD. */
export type Day = string;
export type EntryKind = 'time' | 'expense';
export type EntryBilling = 'not_billable' | 'to_bill' | 'drafted' | 'billed';
export type FeeDocumentKind = 'proforma' | 'invoice';
export type FeeDocumentState = 'draft' | 'issued' | 'part_collected' | 'collected' | 'invoiced';

/** A practice, a proceeding or an event, as a row names it: the code, never a name. */
export interface CodeRef {
  code: string;
}
/** A fee document, as a row names it. */
export interface FeeDocumentRef {
  id: string;
  number: string;
  kind: FeeDocumentKind;
  state: FeeDocumentState;
}

/** A piece of work or a cost on a practice: «voce». */
export interface Entry {
  id: string;
  version: number;
  kind: EntryKind;
  practice: CodeRef;
  proceeding: CodeRef | null;
  event: CodeRef | null;
  date: Day;
  /** Time only; null on an expense. */
  minutes: number | null;
  /** Expense only; null on time. */
  amountCents: number | null;
  /** Time only: the entry's own rate, null when it follows its practice's or its member's. */
  rateCents: number | null;
  /** Time only: the rate the value was computed with, null when there is none. */
  appliedRateCents: number | null;
  /** What the entry is worth: time by its applied rate, an expense by its amount. Null for time with no rate. */
  valueCents: number | null;
  member: MemberRef | null;
  description: string;
  billable: boolean;
  billing: EntryBilling;
  feeDocument: FeeDocumentRef | null;
  createdAt: Iso;
  updatedAt: Iso;
}

/** `POST /entries`. `PATCH /entries/:id` takes any of these but `kind` and `practice`, with the `version` read. */
export interface EntryInput {
  /** On creation only. */
  kind: EntryKind;
  /** On creation only: a practice's code. */
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  date: Day;
  minutes?: number;
  amountCents?: number;
  rateCents?: number | null;
  /** Omitted on creation: the session's member. */
  memberId?: string | null;
  description: string;
  billable?: boolean;
}

/** `GET /entries`: 100 a page, the newest day first; `nextCursor` is the last row's id, or null on the last page. */
export interface EntriesPage {
  entries: Entry[];
  nextCursor: string | null;
}

/** `GET /views/hours`: one row per day of the range, the empty days included. */
export interface Hours {
  from: Day;
  to: Day;
  days: Array<{ date: Day; minutes: number }>;
  totalMinutes: number;
}

// --- The serializers are held to the contract, at compile time -----------------------------------------------------

// In brackets, so that an answer that is a union is held whole: every variant must satisfy the shape, not one.
type Holds<Answer, Shape> = [Answer] extends [Shape] ? true : never;
type Answer<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

/** Each line fails to compile when a route's answer no longer satisfies its type. */
export type ContractHolds = [
  Holds<Answer<typeof listEntries>, EntriesPage>,
  Holds<Answer<typeof createEntry>, Entry>,
  Holds<Answer<typeof updateEntry>, Entry>,
  Holds<Answer<typeof restoreEntry>, Entry>,
  Holds<Answer<typeof hoursView>, Hours>,
  Holds<Answer<typeof listSubjects>, SubjectList>,
  Holds<Answer<typeof getSubject>, SubjectCard>,
  Holds<Answer<typeof createSubject>, SubjectCard>,
  Holds<Answer<typeof updateSubject>, SubjectCard>,
  Holds<Answer<typeof restoreSubject>, SubjectCard>,
  Holds<Answer<typeof listDuplicates>, DuplicatePair[]>,
  Holds<Answer<typeof mergeSubject>, MergeResult>,
  Holds<Answer<typeof listParties>, PartyList>,
  Holds<Answer<typeof orderParties>, PartyList>,
  Holds<Answer<typeof createParty>, Party>,
  Holds<Answer<typeof updateParty>, Party>,
  Holds<Answer<typeof getOrganisation>, Organisation>,
  Holds<Answer<typeof listMembers>, Member[]>,
  Holds<Answer<typeof claimMember>, Member>,
  Holds<Answer<typeof listGroups>, Group[]>,
  Holds<ReturnType<typeof serializePractice>, PracticeMembersAndVisibility>,
  Holds<ReturnType<typeof serializeEvent>, EventResponsible>,
  Holds<ReturnType<typeof serializeDiaryEntry>, DiaryAuthor>,
  Holds<ReturnType<typeof serializeRule>, RuleValidator>,
  Holds<Answer<typeof taskProposals>['proposals'][number], TaskProposalAssignee>,
  Holds<Answer<typeof createEventTasks>['tasks'][number], TaskProposalAssignee>,
  Holds<LinkedTask, TaskProposalAssignee>,
  Holds<Answer<typeof setTaskAssignee>, TaskAssignee>,
  Holds<Answer<typeof listTaskAssignees>, TaskAssignees>,
];
/** Used, so that an unused type is not what hides a failed check: every entry is `true`, or the file does not compile. */
export const CONTRACT_HOLDS: ContractHolds = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];
