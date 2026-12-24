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
import type { feesView, practiceAccounts, toBillView } from './service/accounts';
import type { createCollection, listCollections, restoreCollection, updateCollection } from './service/collections';
import type { createEntry, hoursView, listEntries, restoreEntry, updateEntry } from './service/entries';
import type { commitDraft, editing, holdDraft, putDraft } from './service/documentDrafts';
import type { addDocumentVersion, documentPreview, documentsSummary, documentText, getDocument, importDocument, listDocuments, restoreDocument, updateDocument } from './service/documents';
import type { createTemplate, getTemplate, updateTemplate } from './service/documentTemplates';
import type { getLetterhead } from './service/letterhead';
import type { makeDocument, previewTemplate } from './service/templateUse';
import type { TemplateBody } from './templates/body';
import type { createFeeDocument, getFeeDocument, issueFeeDocument, listFeeDocuments, reopenFeeDocument, restoreFeeDocument, takeEntries, updateFeeDocument } from './service/feeDocuments';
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
export type PartyRole = 'client' | 'counterparty' | 'counterparty_lawyer' | 'co_counsel' | 'domiciliary' | 'judge' | 'expert' | 'third_party' | 'trustee' | 'other';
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
  /** Who stands in `practice`, by its id in the address book: two parties of one role are told apart by it. */
  subjectId: string;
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

/** `GET /org`, `PATCH /org` (body: the `version` read and any of `name` and the accounting settings). `self` is the id of the member that holds the session's account. */
export interface Organisation {
  id: string;
  name: string;
  /** The firm's accounting (spec 2026-12-13-work-contabilita-design §2.4, §3.1); percentages in basis points. */
  taxRegime: TaxRegime;
  generalExpensesBp: number;
  cpaBp: number;
  vatBp: number;
  withholdingBp: number;
  billingMode: BillingMode;
  timeTracking: boolean;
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
  /** What a lawyer signs with (G-725): written before the name («Avv.»), and the card a document's template reads. */
  title: string | null;
  taxCode: string | null;
  vatNumber: string | null;
  /** The Foro it is registered with («Milano»). */
  bar: string | null;
  address: string | null;
  phone: string | null;
  pec: string | null;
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
  /** Each as the address book checks it; null or empty: none. */
  title?: string | null;
  taxCode?: string | null;
  vatNumber?: string | null;
  bar?: string | null;
  address?: string | null;
  phone?: string | null;
  pec?: string | null;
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
  /**
   * The practice's name: its dossier's, as the lawyer wrote it (or the code it was named after). Pseudonymisable, as the
   * dossier's name is: the mirror never takes it from here.
   */
  name: string | null;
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
  /** The template has a newer version than the one previewed. */
  | 'template_changed'
  /** A deletion for good of a template that is not in the trash. */
  | 'template_live'
  /** A template past the bounds of its text (422). */
  | 'template_too_large'
  /** A change of one of the app's templates: it is copied first. */
  | 'template_builtin'
  /** An export of a template that holds known data (the body also carries `places`). */
  | 'template_names_people'
  | 'version_conflict'
  /** A subject a live party of a live practice names is not trashed. */
  | 'subject_in_use'
  /** A live party with the same practice, proceeding, subject and role is already there. */
  | 'party_exists'
  /** An entry on an issued fee document is neither changed nor trashed: the document is reopened first. */
  | 'entry_billed'
  /** Issuing a draft with something missing (the body also carries `missing`); an issued invoice left without its number or date. */
  | 'fee_document_incomplete'
  /** A change an issued document does not take, or its trashing. */
  | 'fee_document_issued'
  /** A collection on a draft; an invoice from a proforma that is not issued. */
  | 'fee_document_draft'
  /** Reopening a document a collection is on. */
  | 'fee_document_collected'
  /** Issuing a draft whose figures are no longer the ones the page named (spec 2026-12-13 §3.5). */
  | 'fee_document_changed'
  /** Reopening an advance's document an issued document already deducted from (spec 2026-12-13 §4). */
  | 'advance_settled'
  /** A second invoice from a proforma a live one follows; reopening a proforma an invoice follows. */
  | 'proforma_invoiced'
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
// Every amount is whole cents, every duration whole minutes.

/** A civil day, YYYY-MM-DD. */
export type Day = string;
/** `fee`: a fixed amount for a piece of work, an act, a phase or the practice as a whole (spec 2026-12-13 §2.1). */
export type EntryKind = 'time' | 'expense' | 'fee';
export type ExpenseKind = 'exempt' | 'taxable';
export type BillingMode = 'hourly' | 'flat' | 'per_act';
export type TaxRegime = 'ordinary' | 'flat_rate';
export type EntryBilling = 'not_billable' | 'to_bill' | 'drafted' | 'billed';
export type FeeDocumentKind = 'proforma' | 'invoice';
export type FeeDocumentState = 'draft' | 'issued' | 'part_collected' | 'collected' | 'invoiced' | 'cancelled';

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

/** A quote's state (spec 2026-12-17-work-firm-workbook-format-design §2.5). */
export type QuoteStatus = 'to_do' | 'sent' | 'accepted' | 'rejected';

/** A quote («Preventivo»): a document of the accounting, apart from the fee documents. Its practice follows its latest. */
export interface Quote {
  id: string;
  version: number;
  /** The firm's code, PP-001. */
  number: string;
  practice: CodeRef;
  proceeding: CodeRef | null;
  date: Day | null;
  description: string | null;
  amountCents: number | null;
  status: QuoteStatus;
  dueOn: Day | null;
  responsible: MemberRef | null;
  notes: string | null;
  createdAt: Iso;
  updatedAt: Iso;
}

/** `GET /quotes`: by number. */
export interface QuotesPage {
  quotes: Quote[];
}

/** The claim's state in an insolvency proceeding (the firm's «Stato della domanda»). */
export type ClaimStatus = 'to_file' | 'filed' | 'late_to_file' | 'late_filed' | 'admitted' | 'partly_admitted' | 'excluded' | 'closed';

/** `GET|PUT /proceedings/:code/insolvency`: an insolvency proceeding's own data (spec 2026-12-17 §2.6). */
export interface Insolvency {
  proceeding: CodeRef;
  version: number;
  procedureType: string | null;
  rank: string | null;
  claimStatus: ClaimStatus | null;
  notes: string | null;
  createdAt: Iso;
  updatedAt: Iso;
}

/** A piece of work or a cost on a practice: «voce». */
export interface Entry {
  id: string;
  version: number;
  kind: EntryKind;
  /** An expense's kind (spec 2026-12-13 §2.2); null on time and fees. An expense written before it reads `exempt`. */
  expenseKind: ExpenseKind | null;
  practice: CodeRef;
  proceeding: CodeRef | null;
  event: CodeRef | null;
  date: Day;
  /** Time only; null on an expense. */
  minutes: number | null;
  /** An expense's or a fixed fee's; null on time. */
  amountCents: number | null;
  /** Time only: the entry's own rate, null when it follows its practice's or its member's. */
  rateCents: number | null;
  /** Time only: the rate the value was computed with, null when there is none. */
  appliedRateCents: number | null;
  /** What the entry is worth: time by its applied rate, an expense or a fee by its amount. Null for time with no rate. */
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
  /** An expense's only; omitted on creation: `exempt`. */
  expenseKind?: ExpenseKind;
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

export type FeeDocumentMissing = 'recipient' | 'reason' | 'amount' | 'invoiceNumber';

/** A subject of the address book, as a document names its recipient: its id, and its name as it is now. */
export interface SubjectRef {
  id: string;
  name: string;
}

/** A request for money, as a record: a proforma or an invoice, with one amount. */
export interface FeeDocument {
  id: string;
  version: number;
  kind: FeeDocumentKind;
  /** `cancelled`: «Annullata», kept with its lines and totals, counted nowhere (spec 2026-12-17-work-firm-workbook-format-design §5). */
  status: 'draft' | 'issued' | 'cancelled';
  /** The proceeding it is for, the day it is due by («Entro il»), the member who follows it (spec 2026-12-17 §2.5). */
  proceeding: CodeRef | null;
  dueOn: Day | null;
  responsible: MemberRef | null;
  /** Read, never stored: what was collected, and whether an invoice follows a proforma. */
  state: FeeDocumentState;
  /** The firm's label: the practice's code and a counter never given twice. Not a fiscal number. */
  number: string;
  practice: CodeRef;
  /** On an invoice: the proforma it follows. */
  proforma: FeeDocumentRef | null;
  /** On a proforma: the live invoice that follows it, a draft included. */
  invoice: FeeDocumentRef | null;
  /** Typed by the lawyer, as his invoicing program gave it. */
  invoiceNumber: string | null;
  invoicedOn: Day | null;
  recipient: SubjectRef | null;
  reason: string | null;
  /**
   * The fee (spec 2026-12-13 §3.3, `C`): the lawyer's own amount, or on a draft without one the value of its time and
   * fixed fees. Its expenses are lines of their own. On a document issued before the lines: its one amount.
   */
  amountCents: number;
  /** True when the lawyer wrote the amount; false when it follows the entries. Always true once issued. */
  amountSet: boolean;
  /** The sum of its entries, whatever the amount says. An invoice that follows a proforma reads its proforma's. */
  entriesCents: number;
  /** The regime its lines follow: the firm's on a draft, the one it was issued with after; null issued before the lines. */
  regime: TaxRegime | null;
  /** The percentages its lines follow, in basis points: its own, or the firm's where it has none. */
  rates: DocumentRates;
  /** Its own percentages only, null where it follows the firm: what a draft's form writes. */
  ownRates: { generalExpensesBp: number | null; cpaBp: number | null; vatBp: number | null; withholdingBp: number | null };
  /** The client withholds (C3, chosen on each document). */
  withholding: boolean;
  /** The stamp duty is charged when due. */
  stamp: boolean;
  /** The lines (spec §3.3): computed on a draft, written when it is issued. */
  lines: DocumentLines;
  /** What the document amounts to, every line. */
  totalCents: number;
  /** What the client pays: the total less the withholding. */
  netCents: number;
  /** An advance's document (spec §4). */
  advance: boolean;
  /** An advance's: how much of its fee issued documents deducted so far (the pair's, for a proforma and its invoice). */
  advanceSettledCents: number;
  /** An advance's: what of its fee is still to deduct. */
  advanceLeftCents: number;
  /** What it deducts (a draft) or deducted (issued), advance by advance (spec §4). */
  deductions: Array<{ advance: FeeDocumentRef; cents: number }>;
  entriesMinutes: number;
  entriesCount: number;
  issuedOn: Day | null;
  /** What was collected on it; on an invoice, on its proforma too. */
  collectedCents: number;
  /** The day of its latest collection. */
  collectedOn: Day | null;
  /** Its net less what was collected, never below zero; zero on a draft and on an invoiced proforma. */
  outstandingCents: number;
  /** What keeps a draft from being issued; empty once issued. */
  missing: FeeDocumentMissing[];
  notes: string | null;
  createdAt: Iso;
  updatedAt: Iso;
}
/** `GET /fee-documents/:id`, and the answer of every write of a document. */
export interface FeeDocumentDetail extends FeeDocument {
  entries: Entry[];
  collections: Collection[];
}

/** `POST /fee-documents`. `PATCH /fee-documents/:id` takes the rest but `practice`, `kind`, `proformaId` and `take`, with the `version` read. */
export interface FeeDocumentInput {
  /** On creation only: a practice's code. */
  practice: string;
  /** On creation only. */
  kind: FeeDocumentKind;
  /** On creation only, an invoice's: the issued proforma it follows. Never with `take` or `entryIds`. */
  proformaId?: string;
  /** On creation only: true takes every entry of the practice that is to bill. Never together with `entryIds`. */
  take?: boolean;
  /** The whole set of its entries, a draft's only: billable entries of its practice, on no other live document. */
  entryIds?: string[];
  recipientSubjectId?: string | null;
  reason?: string | null;
  /** Null gives the amount back to the entries, a draft's only. */
  amountCents?: number | null;
  invoiceNumber?: string | null;
  invoicedOn?: Day | null;
  notes?: string | null;
  /** A draft's: the client withholds (C3). */
  withholding?: boolean;
  /** A draft's: the stamp duty is charged when due. */
  stamp?: boolean;
  /** A draft's own percentages, in basis points; null follows the firm's. */
  generalExpensesBp?: number | null;
  cpaBp?: number | null;
  vatBp?: number | null;
  withholdingBp?: number | null;
  /** On creation only: an advance's document (spec §4). Never with `take`, `entryIds` or `proformaId`. */
  advance?: boolean;
  /** On creation only, an advance's: what the client pays; the fee is computed so that the net is this. */
  advanceNetCents?: number;
}

/** The percentages a document's lines follow, in basis points. */
export interface DocumentRates {
  generalExpensesBp: number;
  cpaBp: number;
  vatBp: number;
  withholdingBp: number;
}

/** A document's lines (spec 2026-12-13 §3.3), whole cents. */
export interface DocumentLines {
  /** The fee before the advances deducted. */
  grossFeeCents: number;
  /** The fees of the issued advances this final document deducts. */
  advancesCents: number;
  /** The fee the lines are computed on: the gross fee less the advances, never below zero. */
  feeCents: number;
  generalExpensesCents: number;
  taxableExpensesCents: number;
  cpaCents: number;
  vatBaseCents: number;
  vatCents: number;
  exemptExpensesCents: number;
  stampCents: number;
  totalCents: number;
  withholdingCents: number;
  netCents: number;
}

/** `GET /views/balances`: what each recipient was asked and paid, for the documents of the scope (spec §4). */
export interface Balances {
  rows: Array<{ subject: SubjectRef; practices: CodeRef[]; netCents: number; collectedCents: number; balanceCents: number }>;
  /** Advances recorded on a practice with no document: money in, not yet billed. */
  unbilledAdvancesCents: number;
}

/** `GET /fee-documents`: 50 a page, the drafts first, then the newest. */
export interface FeeDocumentsPage {
  documents: FeeDocument[];
  nextCursor: string | null;
}

/** Money that came in, as a record: on a document, or an advance on the practice. */
export interface Collection {
  id: string;
  version: number;
  practice: CodeRef;
  feeDocument: FeeDocumentRef | null;
  date: Day;
  amountCents: number;
  note: string | null;
  createdAt: Iso;
  updatedAt: Iso;
}
/** `POST /collections`: a document's id, or for an advance a practice's code; one of the two. */
export interface CollectionInput {
  feeDocumentId?: string | null;
  practice?: string;
  date: Day;
  amountCents: number;
  note?: string | null;
}
/** `GET /collections`: 100 a page, the newest day first; `totalCents` is the sum of all the filter finds. */
export interface CollectionsPage {
  collections: Collection[];
  totalCents: number;
  nextCursor: string | null;
}

/** The totals (spec §6), of one practice or of all the practices of a scope. A proforma and its invoice count once. */
export interface Accounts {
  /** The minutes of every time entry. */
  minutes: number;
  /** What the billable work is worth: the time with a rate and the fixed fees (spec 2026-12-13 §2.1). */
  timeCents: number;
  /** Of `timeCents`, the fixed fees. */
  feesCents: number;
  /** Every expense, billable or not. */
  expensesCents: number;
  /** The minutes of the time entries that are to bill or on a draft. */
  toBillMinutes: number;
  /** The value of the entries that are to bill or on a draft: time and expenses. */
  toBillCents: number;
  /** Of `toBillMinutes`, the ones with no rate that applies: they are worth nothing yet. */
  unratedMinutes: number;
  /** The amounts of the issued documents, a proforma an issued invoice follows left out. */
  issuedCents: number;
  /** Every collection, on a document or not. */
  collectedCents: number;
  /** For each document counted in `issuedCents`, its amount less what was collected; never below zero. */
  outstandingCents: number;
}

/** `GET /practices/:code/accounts`. */
export interface PracticeAccounts {
  practice: CodeRef;
  accounts: Accounts;
  /** The practice's quote, from the two fields it already has. */
  quote: { status: string | null; amountCents: number | null };
  /** The practice's own hourly rate; null when it has none. */
  rateCents: number | null;
  /** The hourly rate of the practice's responsible, which applies to his time when the practice has none. */
  responsibleRateCents: number | null;
  /** The practice's drafts that take entries, for «Prepara il proforma»: with one, the page adds to it. An invoice that follows a proforma is not among them. */
  drafts: FeeDocumentRef[];
}

/** `GET /views/to-bill`: one row per practice with something to bill. */
export interface ToBill {
  practices: Array<{
    practice: CodeRef;
    minutes: number;
    /** What the work to bill is worth: time and fixed fees. */
    timeCents: number;
    expensesCents: number;
    totalCents: number;
    unratedMinutes: number;
    /** Who the entries to bill are of: who worked, and who paid an expense. */
    members: MemberRef[];
    drafts: FeeDocumentRef[];
  }>;
  totalCents: number;
}

/** `GET /views/fees`. The months are whole calendar months, the current one in Rome last. */
export interface Fees {
  accounts: Accounts;
  /** `month` is `YYYY-MM`: what was issued, by `issuedOn`, and collected, by a collection's date, in it. */
  months: Array<{ month: string; issuedCents: number; collectedCents: number }>;
}

/** `GET /views/hours`: one row per day of the range, the empty days included. */
export interface Hours {
  from: Day;
  to: Day;
  days: Array<{ date: Day; minutes: number }>;
  totalMinutes: number;
}

// --- A practice's documents (spec 2026-12-07-work-documents-design §9) ---------------------------------------------

/** What kind of file a document is, from its current file's extension: a label for the page's chips. */
export type DocumentType = 'pdf' | 'word' | 'sheet' | 'image' | 'email' | 'archive' | 'other';
/** What the preview may draw, read from the file's bytes at import (§8.2). */
export type DocumentPreviewKind = 'pdf' | 'image' | 'docx';

/** One file of a document. */
export interface DocumentVersion {
  number: number;
  /** The name the file came with. */
  fileName: string;
  /** Bytes. */
  size: number;
  addedBy: MemberRef | null;
  note: string | null;
  createdAt: string;
  /** The template it was made from (its uuid, or the key of one of the app's); null: a file brought in, or a template gone for good. */
  template: { id: string; name: string; number: number } | null;
  /** How the version came to be (editor spec §2, §5): null is a file brought in or uploaded. */
  source: VersionSource | null;
  /** The version it was edited or copied from. */
  baseNumber: number | null;
  /** The signature its bytes carry, read when the version is written; null: none found, or not read yet (PR 5). */
  signature: 'pades' | 'cades' | 'xades' | null;
}
/** How a version came to be (editor spec §9). */
export type VersionSource = 'editor-close' | 'editor-manual' | 'editor-recovered' | 'copy' | 'signature';
/** The kind of act of D.M. 110/2023 a document is (editor spec §7); null: none chosen. */
export type ActType = 'atto-introduttivo' | 'memoria' | 'note-127-ter';

export interface Document {
  id: string;
  version: number;
  practice: CodeRef;
  proceeding: CodeRef | null;
  event: CodeRef | null;
  name: string;
  /** A path of names separated by `/`; empty: «Da smistare». */
  folder: string;
  type: DocumentType;
  date: Day;
  /** The current version's number and its size in bytes. */
  currentVersion: number;
  size: number;
  /** False when the current version's file is not in the store: listed, and not downloadable. */
  hasFile: boolean;
  /** What the preview may draw of the current version; null: none. */
  preview: DocumentPreviewKind | null;
  createdAt: string;
  updatedAt: string;
  /** The document and version this one was made from; `deleted`: it is gone for good (its id stays, naming nothing). */
  copyOf: { id: string; number: number; state: 'live' | 'trashed' | 'deleted' } | null;
  /** `annotations`: a PDF's annotated copy; `pdf`: a Word document exported to PDF; null for anything else. */
  madeBy: 'annotations' | 'pdf' | null;
  actType: ActType | null;
}
/** `GET /documents/:id` and the answer of every write on a document. The newest version first. */
export interface DocumentDetail extends Document {
  versions: DocumentVersion[];
  /** The documents made from this one (editor spec §5, §6): live and trashed, never those deleted for good. `number`: the version they were made from. */
  copies: Array<{ id: string; number: number; madeBy: 'annotations' | 'pdf'; trashed: boolean }>;
}
/** `GET /documents/:id/editing`: what the editor opens (editor spec §2.3, §5, §9). */
export interface Editing {
  document: DocumentDetail;
  from: 'draft' | 'version';
  /** The document's draft, to name when this session goes on with it or discards it; null: none. With `from: 'version'`, one no editor opens. */
  draft: string | null;
  /** The version the content is: the current one, or, from a draft, the one the editing started from. */
  number: number;
  readOnly: boolean;
  heldBy: 'other-session' | null;
  editor: 'wordcraft' | 'pdfcraft' | null;
  /** For an original PDF: its annotated copy of the current version, if made. */
  copy: { id: string; number: number; trashed: boolean } | null;
  /** The limit of D.M. 110/2023 for the kind of act chosen; null when none is. */
  limit: { actType: ActType; characters: 80000 | 50000 | 10000; applies: 'yes' | 'no' | 'unknown' } | null;
}
/** `PUT /documents/:id/draft`. */
export interface DraftSaved {
  draft: { id: string; size: number; updatedAt: string };
  document: DocumentDetail;
}
/** `POST /documents/:id/draft/hold`: until when the session holds the draft; null when there is no draft to hold. */
export interface DraftHold {
  heldUntil: string | null;
}
/** `POST /documents/:id/draft/commit`. */
export interface DraftCommitInput {
  session: string;
  /** Higher at every save, commit and discard of the session. */
  seq: number;
  version: number;
  note?: string | null;
  source: 'editor-close' | 'editor-manual';
}
/** The fields of `POST /documents` (multipart text, beside the part `file`). */
export interface DocumentInput {
  /** On creation only: a practice's code. */
  practice: string;
  folder?: string;
  proceeding?: string | null;
  event?: string | null;
  /** Omitted on creation: the file's own name. */
  name?: string;
  /** Omitted on creation: today, in Rome. */
  date?: Day;
}
/** `PATCH /documents/:id`. */
export type DocumentPatch = Partial<Omit<DocumentInput, 'practice'>> & { version: number; /** The kind of act, for the limit of D.M. 110/2023 (editor spec §7); null: none. */ actType?: ActType | null };
/** The fields of `POST /documents/:id/versions` (multipart text, beside the part `file`). */
export interface DocumentVersionInput {
  version: number;
  note?: string | null;
  /** True: the document takes the new file's name. */
  rename?: boolean;
}
/** `GET /practices/:code/documents/summary`. */
export interface DocumentsSummary {
  practice: CodeRef;
  count: number;
  /** Bytes of every version of every live document. */
  bytes: number;
  byType: Array<{ type: DocumentType; count: number; bytes: number }>;
  /** Each folder that holds a document itself, by path; the empty path is «Da smistare». */
  folders: Array<{ folder: string; count: number }>;
}
/** `GET /documents/:id/preview`: a Word file as HTML from the converter's own tags (spec §8.3). */
export interface DocumentPreview {
  html: string;
}
/**
 * `GET /documents/:id/text`: a document's text, a part of 50,000 characters at a time, for the lawyer's AI application
 * (G-716). `text` is null when the file has none to read, and `reason` says why in Italian.
 */
export interface DocumentText {
  id: string;
  name: string;
  /** The version read. */
  number: number;
  part: number;
  parts: number;
  text: string | null;
  reason: string | null;
}
/** `GET /documents`: 100 a page, the newest date first. */
export interface DocumentsPage {
  documents: Document[];
  nextCursor: string | null;
}

// --- Document templates (spec 2026-12-10-work-document-templates-design §10) ----------------------------------------

/** A field of the closed list: `GET /document-templates/fields` answers `{ fields }`. */
export interface TemplateFieldInfo {
  name: string;
  label: string;
  group: string;
}
export type TemplateMark = 'bold' | 'italic' | 'underline';
export type TemplateInline =
  | { type: 'text'; text: string; marks?: TemplateMark[] }
  /** A name of the list. */
  | { type: 'field'; name: string; marks?: TemplateMark[] }
  /** A question asked when the template is used; `long`: a box of several lines. */
  | { type: 'ask'; label: string; long?: boolean; marks?: TemplateMark[] }
  | { type: 'break' };
export interface TemplateParagraph {
  type: 'paragraph';
  style: 'text' | 'title' | 'subtitle' | 'heading' | 'quote' | 'signature';
  align?: 'left' | 'center' | 'right' | 'justify';
  content: TemplateInline[];
}
/** Up to three levels, one inside the other. */
export interface TemplateList {
  type: 'list';
  ordered: boolean;
  items: Array<{ content: Array<TemplateParagraph | TemplateList> }>;
}
/** Rows of cells, each of one or more paragraphs; as many cells in every row. */
export interface TemplateTable {
  type: 'table';
  headerRow: boolean;
  rows: TemplateParagraph[][][];
}
export interface TemplateText {
  schemaVersion: 1;
  content: Array<TemplateParagraph | TemplateList | TemplateTable | { type: 'pageBreak' }>;
}

export interface DocumentTemplate {
  /** A uuid, or the key of one of the app's. */
  id: string;
  origin: 'lexcraft' | 'firm';
  version: number;
  name: string;
  description: string | null;
  /** Where its documents go; empty: «Da smistare». */
  folder: string;
  letterhead: boolean;
  currentVersion: number;
  /** The fields it uses, by name, and its questions: each once, in reading order. */
  fields: string[];
  asks: Array<{ label: string; long: boolean }>;
  /** The app's only: the day its text was approved; null: «Da approvare». Always null for the firm's. */
  approvedOn: Day | null;
  copiedFrom: string | null;
  /** Null for the app's: they change with the app. */
  updatedAt: Iso | null;
  deletedAt: Iso | null;
}
/** `GET /document-templates/:id` (`?number=`: that version's text), and the answer of every write. The newest version first. */
export interface DocumentTemplateDetail extends DocumentTemplate {
  body: TemplateText;
  versions: Array<{ number: number; addedBy: MemberRef | null; createdAt: Iso }>;
  /** The app's only: where its text comes from, its licence, the norms it rests on. */
  source: { text: string; licence: string | null; norms: string[] } | null;
}
/** `POST /document-templates`; `PATCH /document-templates/:id` takes any of these and `version`. */
export interface DocumentTemplateInput {
  name: string;
  description?: string | null;
  folder?: string;
  letterhead?: boolean;
  body: TemplateText;
}

/** The body of `POST /document-templates/:id/preview`. */
export interface TemplateUse {
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  /** A member's id; left out: the practice's responsible. */
  signer?: string | null;
  /** By the question's label; one left out, or empty, is missing. Each up to 4,000 characters. */
  answers?: Array<{ ask: string; value: string }>;
}
export interface TemplatePreview {
  /** The template's version the preview was made with. */
  number: number;
  /** The fields and the questions the template uses; `value` null: missing. */
  fields: Array<{ name: string; label: string; value: string | null }>;
  asks: Array<{ ask: string; value: string | null }>;
  /** Over one, the page says which was taken: the first. */
  clients: number;
  counterparties: number;
  proposedName: string;
  folder: string;
  /** False: one of the app's that nobody approved yet. The document will say so too. */
  approved: boolean;
  /** The text with the values in place: what is missing is still a `field` or an `ask`. */
  body: TemplateText;
}
/** `POST /documents/from-template`. */
export interface DocumentFromTemplateInput extends TemplateUse {
  template: string;
  /** The `number` the preview answered; the template changed since: 409 `template_changed`. */
  number: number;
  name?: string;
  folder?: string;
  date?: Day;
}
export interface DocumentFromTemplate {
  document: DocumentDetail;
  missing: { fields: string[]; asks: string[] };
}
/** `GET /document-templates/:id/export`: nothing of a client or of the firm. */
export interface TemplateExport {
  format: 'lexcraft-template';
  formatVersion: 1;
  name: string;
  description: string | null;
  body: TemplateText;
}
/** Each of `places`, in the 409 `template_names_people` of an export: where, by the text's block, never what. */
export interface TemplatePlaceFound {
  where: 'name' | 'description' | 'text';
  block: number | null;
  kind: 'name' | 'code' | 'contact' | 'address';
}

export interface LetterheadLine {
  text: string;
  align: 'left' | 'center' | 'right';
  bold: boolean;
}
/** `GET /letterhead`; `PUT` takes it without `hasLogo`. `version` is 0 until the first save. */
export interface Letterhead {
  version: number;
  above: LetterheadLine[];
  below: LetterheadLine[];
  /** Read and written at `/letterhead/logo`. */
  hasLogo: boolean;
  logoPlace: 'left' | 'center' | 'right';
  pageNumbers: boolean;
  font: string;
  /** Points. */
  size: number;
  spacing: 'single' | 'oneAndHalf' | 'double';
  /** Millimetres. */
  margins: { top: number; right: number; bottom: number; left: number };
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
  Holds<Answer<typeof listFeeDocuments>, FeeDocumentsPage>,
  Holds<Answer<typeof getFeeDocument>, FeeDocumentDetail>,
  Holds<Answer<typeof createFeeDocument>, FeeDocumentDetail>,
  Holds<Answer<typeof updateFeeDocument>, FeeDocumentDetail>,
  Holds<Answer<typeof takeEntries>, FeeDocumentDetail>,
  Holds<Answer<typeof issueFeeDocument>, FeeDocumentDetail | { missing: FeeDocumentMissing[] }>,
  Holds<Answer<typeof reopenFeeDocument>, FeeDocumentDetail>,
  Holds<Answer<typeof restoreFeeDocument>, FeeDocumentDetail>,
  Holds<Answer<typeof listCollections>, CollectionsPage>,
  Holds<Answer<typeof createCollection>, Collection>,
  Holds<Answer<typeof updateCollection>, Collection>,
  Holds<Answer<typeof restoreCollection>, Collection>,
  Holds<Answer<typeof practiceAccounts>, PracticeAccounts>,
  Holds<Answer<typeof toBillView>, ToBill>,
  Holds<Answer<typeof feesView>, Fees>,
  Holds<Answer<typeof listDocuments>, DocumentsPage>,
  Holds<Answer<typeof getDocument>, DocumentDetail>,
  Holds<Answer<typeof importDocument>, DocumentDetail>,
  Holds<Answer<typeof updateDocument>, DocumentDetail>,
  Holds<Answer<typeof restoreDocument>, DocumentDetail>,
  Holds<Answer<typeof addDocumentVersion>, DocumentDetail>,
  Holds<Answer<typeof editing>, Editing>,
  Holds<Answer<typeof putDraft>, DraftSaved>,
  Holds<Answer<typeof holdDraft>, DraftHold>,
  Holds<Answer<typeof commitDraft>, DocumentDetail>,
  Holds<Answer<typeof documentsSummary>, DocumentsSummary>,
  Holds<Answer<typeof documentPreview>, DocumentPreview>,
  Holds<Answer<typeof documentText>, DocumentText>,
  Holds<Answer<typeof getTemplate>, DocumentTemplateDetail>,
  Holds<Answer<typeof createTemplate>, DocumentTemplateDetail>,
  Holds<Answer<typeof updateTemplate>, DocumentTemplateDetail>,
  Holds<Answer<typeof previewTemplate>, TemplatePreview>,
  Holds<Answer<typeof makeDocument>, DocumentFromTemplate>,
  Holds<Answer<typeof getLetterhead>, Letterhead>,
  Holds<TemplateBody, TemplateText>,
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
export const CONTRACT_HOLDS: ContractHolds = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];
