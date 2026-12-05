/**
 * The contract of the firm's members with the web (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md
 * §7, the B5 half): the shapes the routes answer and take, as TypeScript types. The web copies them into its fake API;
 * here the serializers are held to them at compile time (the checks at the end, run by `npm run typecheck:work`, which
 * `tests/local/workTypes.test.ts` runs) and `tests/work/contract.test.ts` holds the answers' keys at run time.
 *
 * Types only: nothing here runs, and nothing here reads the database. The B1 half (subjects and parties) comes with
 * their pull request.
 */
import type { serializeDiaryEntry, serializeEvent, serializePractice, serializeRule } from './service/serialize';
import type { claimMember, getOrganisation, listGroups, listMembers } from './service/members';
import type { createEventTasks, listTaskAssignees, setTaskAssignee, taskProposals } from './service/eventTasks';
import type { LinkedTask } from './service/linkedTasks';

/** An instant, ISO 8601. */
export type Iso = string;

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

// --- The serializers are held to the contract, at compile time -----------------------------------------------------

// In brackets, so that an answer that is a union is held whole: every variant must satisfy the shape, not one.
type Holds<Answer, Shape> = [Answer] extends [Shape] ? true : never;
type Answer<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

/** Each line fails to compile when a route's answer no longer satisfies its type. */
export type ContractHolds = [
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
export const CONTRACT_HOLDS: ContractHolds = [true, true, true, true, true, true, true, true, true, true, true, true, true];
