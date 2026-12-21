import type { WorkDiaryEntry, WorkEvent, WorkHoliday, WorkListItem, WorkPractice, WorkProceeding, WorkRegister, WorkRule } from '../../generated/prisma-local/client';
import { daysLeft, effectiveDay, eventAlarm, isOpenEvent } from '../alarms';
import { MARK_TEXT, readComputedBy } from './computation';
import { plannedAfterDue, type EventTaskLink, type LinkedTask } from './linkedTasks';
import type { BillingMode, Visibility } from '../contract';
import type { PartyNames } from './parties';
import { groupRef, memberRef, type People } from './people';

/**
 * The answers of the routes: a row as the page reads it. Ids of other rows are replaced by their codes (the identity a
 * workbook and a lawyer use), the register is left out, dates of rows travel as ISO instants and civil days as written.
 * A member is answered as a `MemberRef` (`people.ts`): who answers for a practice or an event, who wrote a diary entry,
 * who validated a rule. A practice carries its own name (its dossier's) and the names of its first client and
 * counterparty, which are parties now (`parties.ts`). These answers carry names for the app's own pages: the mirror never reuses them (spec 2026-12-03 §5).
 */

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);

export function serializeRegister(row: WorkRegister) {
  return { id: row.id, name: row.name, kind: row.kind, state: row.state, parentId: row.parentId, forkedAt: iso(row.forkedAt), version: row.version, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) };
}

export function serializePractice(row: WorkPractice, people: People, parties: PartyNames, name: string | null) {
  return {
    code: row.code,
    // Its dossier's name: what the lawyer calls the practice (`read.ts`, `practiceNames`).
    name,
    dossierId: row.dossierId,
    // The first client and the first counterparty, by name: the rest is in the practice's parties.
    parties,
    responsible: memberRef(people, row.responsibleMemberId),
    collaborator: memberRef(people, row.collaboratorMemberId),
    // Stored and served, not enforced (G-667): on this computer everyone sees everything.
    visibility: row.visibility as Visibility,
    group: groupRef(people, row.groupId),
    status: row.status,
    outcome: row.outcome,
    quoteStatus: row.quoteStatus,
    quoteAmountCents: row.quoteAmountCents,
    hourlyRateCents: row.hourlyRateCents,
    billingMode: row.billingMode as BillingMode | null,
    notes: row.notes,
    insolvencyProcedure: row.insolvencyProcedure,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    deletedAt: iso(row.deletedAt),
  };
}

export function serializeProceeding(row: WorkProceeding, practiceCode: string) {
  return {
    code: row.code,
    practice: practiceCode,
    type: row.type,
    rite: row.rite,
    degree: row.degree,
    subject: row.subject,
    clientRole: row.clientRole,
    court: row.court,
    section: row.section,
    docketNumber: row.docketNumber,
    decisionNumber: row.decisionNumber,
    valueCents: row.valueCents,
    valueIndeterminable: row.valueIndeterminable,
    costsAwardedCents: row.costsAwardedCents,
    costsCollectedCents: row.costsCollectedCents,
    status: row.status,
    outcome: row.outcome,
    notes: row.notes,
    summerSuspension: row.summerSuspension,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    deletedAt: iso(row.deletedAt),
  };
}

/** What an event needs from the rows around it. */
export type EventContext = {
  proceedingCode: string;
  practice: Pick<WorkPractice, 'code' | 'status' | 'responsibleMemberId'>;
  people: People;
  originCode: string | null;
  /** The rule that computed it, to say whether it is validated. */
  rule: Pick<WorkRule, 'validatedAt'> | null;
  today: string;
  /** The tasks this event generated that are still to do (spec §2.8). */
  openTasks: readonly LinkedTask[];
  /** The task that is this event (the impegno's), when it has one. */
  impegno?: EventTaskLink | null;
};

export function serializeEvent(row: WorkEvent, context: EventContext) {
  const day = effectiveDay(row);
  const computedBy = readComputedBy(row.computedBy);
  const marks = [...(computedBy?.marks ?? []).map(String)];
  if (row.ruleCode !== null && row.computedDate !== null && context.rule && context.rule.validatedAt === null) marks.push('rule-unvalidated');
  return {
    code: row.code,
    proceeding: context.proceedingCode,
    practice: context.practice.code,
    type: row.type,
    title: row.title,
    date: row.date,
    time: row.time,
    origin: context.originCode,
    rule: row.ruleCode,
    manualOverride: row.manualOverride,
    computedDate: row.computedDate,
    effectiveDate: day,
    daysLeft: day === null ? null : daysLeft(day, context.today),
    ruleValidated: row.ruleCode === null ? null : context.rule ? context.rule.validatedAt !== null : null,
    marks: marks.map((code) => ({ code, text: MARK_TEXT[code] ?? code })),
    mode: row.mode,
    peremptory: row.peremptory,
    // Its own, and who answers for it: its own or, when it has none, the practice's.
    responsible: memberRef(context.people, row.responsibleMemberId),
    answeringMember: memberRef(context.people, row.responsibleMemberId ?? context.practice.responsibleMemberId),
    noticeDays: row.noticeDays,
    toVerify: row.toVerify,
    notes: row.notes,
    status: row.status,
    open: row.deletedAt === null && isOpenEvent(row, context.practice),
    alarm: row.deletedAt === null ? eventAlarm(row, context.practice, context.today) : null,
    // Its tasks still to do: on the answer that closes an event, the ones the page proposes to close with it. And the
    // warning of spec §2.8: a task planned after the date it is now due.
    openTasks: context.openTasks,
    taskWarnings: plannedAfterDue(context.openTasks),
    // The task that IS the event (a hearing, a term or a check made as an impegno): its id, to edit and close it through the event; its priority and labels.
    impegno: context.impegno ?? null,
    doneDate: row.doneDate,
    recheckOn: row.recheckOn,
    hearingOutcome: row.hearingOutcome,
    channel: row.channel,
    receiptsComplete: row.receiptsComplete,
    receiptsAnomaly: row.receiptsAnomaly,
    receiptsArchived: row.receiptsArchived,
    receiptsArchivedOn: row.receiptsArchivedOn,
    receivedAtTime: row.receivedAtTime,
    expectedAmountCents: row.expectedAmountCents,
    paidAmountCents: row.paidAmountCents,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    deletedAt: iso(row.deletedAt),
  };
}

export function serializeRule(row: WorkRule, people: People) {
  return {
    code: row.code,
    description: row.description,
    reference: row.reference,
    direction: row.direction,
    quantity: row.quantity,
    unit: row.unit,
    summerSuspension: row.summerSuspension,
    holidayPolicy: row.holidayPolicy,
    saturdayIsHoliday: row.saturdayIsHoliday,
    followsPostponement: row.followsPostponement,
    validated: row.validatedAt !== null,
    validatedAt: iso(row.validatedAt),
    // The member who validated it; the text is the catalogue's own mark («LexCraft (G-633)»), which is not a member.
    validatedBy: memberRef(people, row.validatedByMemberId),
    validatedByText: row.validatedBy,
    notes: row.notes,
    origin: row.origin,
    version: row.version,
    updatedAt: iso(row.updatedAt),
    deletedAt: iso(row.deletedAt),
  };
}

export const serializeHoliday = (row: WorkHoliday) => ({ id: row.id, date: row.date, label: row.label, court: row.court, version: row.version });

export const serializeListItem = (row: WorkListItem) => ({ id: row.id, list: row.list, value: row.value, position: row.position, extra: row.extra, version: row.version });

export const serializeDiaryEntry = (row: WorkDiaryEntry, practiceCode: string, people: People) => ({
  id: row.id,
  practice: practiceCode,
  date: row.date,
  // A member, for what the app writes; the text, for an author that came as a written name (the workbook, an import).
  author: memberRef(people, row.authorMemberId),
  authorText: row.author,
  text: row.text,
  kind: row.kind,
  version: row.version,
  createdAt: iso(row.createdAt),
});
