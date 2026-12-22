import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { addMember, addParty, addSubject, handEvent, lawyer, made, onLocalFile, selfMember } from './support';

/**
 * The contract of the firm's subjects and members with the web (spec 2026-12-03-work-soggetti-members-design §7; `src/work/contract.ts`),
 * held at run time: each answer has exactly the keys its type names. The types themselves are held to the serializers
 * at compile time, by `npm run typecheck:work` (tests/local/workTypes.test.ts).
 */
const keys = (value: unknown) => Object.keys(value as object).sort();
const MEMBER_REF = ['id', 'name', 'shortName', 'state'];

describe('the contract file', () => {
  const source = readFileSync(path.resolve(__dirname, '../../src/work/contract.ts'), 'utf8');

  it('is types only, and holds every serializer it names to its type', () => {
    // Nothing of it runs but the constant the checks are spent on.
    expect(source.match(/^export (?:const|function|class|let|var) /gm)).toEqual(['export const ']);
    expect(source).toMatch(/^import type /m);
    expect(source).not.toMatch(/^import (?!type )/m);
    const held = [...source.matchAll(/^  Holds<(?:Answer<typeof (\w+)>|ReturnType<typeof (\w+)>|(\w+),)/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    expect(held).toEqual([
      'listEntries', 'createEntry', 'updateEntry', 'restoreEntry', 'hoursView',
      'listFeeDocuments', 'getFeeDocument', 'createFeeDocument', 'updateFeeDocument', 'takeEntries', 'issueFeeDocument', 'reopenFeeDocument', 'restoreFeeDocument',
      'listCollections', 'createCollection', 'updateCollection', 'restoreCollection', 'practiceAccounts', 'toBillView', 'feesView',
      'listDocuments', 'getDocument', 'importDocument', 'updateDocument', 'restoreDocument', 'addDocumentVersion', 'editing', 'putDraft', 'holdDraft', 'commitDraft', 'documentsSummary', 'documentPreview', 'documentText',
      'getTemplate', 'createTemplate', 'updateTemplate', 'previewTemplate', 'makeDocument', 'getLetterhead', 'TemplateBody',
      'listSubjects', 'getSubject', 'createSubject', 'updateSubject', 'restoreSubject', 'listDuplicates', 'mergeSubject', 'listParties', 'orderParties', 'createParty', 'updateParty',
      'getOrganisation', 'listMembers', 'claimMember', 'listGroups', 'serializePractice', 'serializeEvent', 'serializeDiaryEntry', 'serializeRule',
      'taskProposals', 'createEventTasks', 'LinkedTask', 'setTaskAssignee', 'listTaskAssignees',
    ]);
    // A union is held whole: the check does not distribute over it.
    expect(source).toMatch(/type Holds<Answer, Shape> = \[Answer\] extends \[Shape\] \? true : never;/);
    // One `true` per check: a check that failed would be `never`, and the file would not compile.
    expect(source.match(/CONTRACT_HOLDS: ContractHolds = \[(.+)\];/)?.[1].split(', ')).toHaveLength(held.length);
  });
});

describe.skipIf(!onLocalFile)('the answers have the keys the contract names', () => {
  it('Subject, SubjectRow, SubjectCard, Conflict, Party, PartyList, DuplicatePair, MergeResult', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const other = (await api.post('/practices')).body;
    const SUBJECT = ['address', 'aliases', 'createdAt', 'deletedAt', 'email', 'id', 'kind', 'mergedIntoId', 'name', 'notes', 'pec', 'phone', 'taxCode', 'updatedAt', 'vatNumber', 'version'];
    const CARD = [...SUBJECT, 'conflicts', 'roles'].sort();
    const ROW = ['id', 'kind', 'name', 'roles', 'taxCode', 'version'];
    const made1 = await api.post('/subjects', { kind: 'person', name: 'Mario Rossi' });
    expect(keys(made1.body)).toEqual(CARD);
    const rossi = made1.body.id as string;
    const party = await addParty(api, practice.code, rossi, 'client');
    await addParty(api, other.code, rossi, 'counterparty');
    expect(keys(party)).toEqual(['createdAt', 'deletedAt', 'id', 'label', 'position', 'practice', 'proceeding', 'role', 'side', 'subject', 'updatedAt', 'version']);
    expect(keys(party.subject)).toEqual(['id', 'kind', 'name']);
    const card = (await api.get(`/subjects/${rossi}`)).body;
    expect(keys(card)).toEqual(CARD);
    expect(keys(card.roles[0])).toEqual(['practice', 'proceeding', 'role', 'side']);
    expect(keys(card.conflicts[0])).toEqual(['against', 'by', 'practice', 'role', 'side', 'subjectId']);
    expect(keys(card.conflicts[0].against)).toEqual(['practice', 'role', 'side']);
    expect(keys((await api.patch(`/subjects/${rossi}`, { version: card.version, phone: '06 555 0101' })).body)).toEqual(CARD);
    const list = (await api.get('/subjects')).body;
    expect(keys(list)).toEqual(['items', 'nextCursor']);
    expect(keys(list.items[0])).toEqual(ROW);
    const parties = (await api.get(`/practices/${practice.code}/parties`)).body;
    expect(keys(parties)).toEqual(['conflicts', 'items']);
    expect(keys((await api.put(`/practices/${practice.code}/parties/order`, { ids: [party.id] })).body)).toEqual(['conflicts', 'items']);
    expect(keys((await api.patch(`/parties/${party.id}`, { version: party.version, label: 'x' })).body)).toEqual(keys(party));
    const twin = await addSubject(api, 'MARIO ROSSI');
    const duplicates = (await api.get('/subjects/duplicates')).body;
    expect(keys(duplicates)).toEqual(['pairs']);
    expect(keys(duplicates.pairs[0])).toEqual(['a', 'b', 'by']);
    expect(keys(duplicates.pairs[0].a)).toEqual(ROW);
    const merged = (await api.post(`/subjects/${twin}/merge`, { into: rossi, version: 1, intoVersion: (await api.get(`/subjects/${rossi}`)).body.version })).body;
    expect(keys(merged)).toEqual(['into', 'leftAside', 'movedParties', 'trashedParties']);
    expect(keys(merged.into)).toEqual(SUBJECT);
    expect(keys((await api.post(`/subjects/${twin}/restore`, { version: 2 })).body)).toEqual(CARD);
    // What a subject is found by is not answered: the search's own name stays in the table.
    for (const hidden of ['searchName']) expect(card).not.toHaveProperty(hidden);
    // A practice carries its first client and counterparty by name, and none of the names once written on it.
    const answer = (await api.get(`/practices/${practice.code}`)).body;
    expect(keys(answer.parties)).toEqual(['client', 'counterparty']);
    for (const gone of ['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec']) expect(answer).not.toHaveProperty(gone);
  });

  it('Organisation, Member, Group', async () => {
    const api = await lawyer();
    const other = await addMember(api, 'Paolo Conti');
    expect(keys((await api.get('/org')).body)).toEqual(['billingMode', 'cpaBp', 'generalExpensesBp', 'id', 'name', 'self', 'selfUnclaimed', 'taxRegime', 'timeTracking', 'vatBp', 'version', 'withholdingBp']);
    const members = (await api.get('/members')).body;
    expect(keys(members)).toEqual(['members']);
    for (const member of members.members) expect(keys(member)).toEqual(['address', 'bar', 'createdAt', 'deletedAt', 'email', 'groups', 'hourlyRateCents', 'id', 'isSelf', 'name', 'pec', 'phone', 'position', 'role', 'shortName', 'state', 'taxCode', 'title', 'updatedAt', 'vatNumber', 'version']);
    const groups = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [other] }] })).body;
    expect(keys(groups)).toEqual(['groups']);
    expect(keys(groups.groups[0])).toEqual(['id', 'members', 'name', 'version']);
    // No answer of a member carries the account it holds, nor the mark of the claim.
    for (const member of members.members) for (const hidden of ['userId', 'organisationId', 'claimPending']) expect(member).not.toHaveProperty(hidden);
  });

  it('a practice, an event, a diary entry and a rule carry members as MemberRef, and no name as text', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const other = await addMember(api, 'Paolo Conti');
    const { practice, proceeding } = await made(api, { responsibleMemberId: self, collaboratorMemberId: other });
    for (const field of ['responsible', 'collaborator']) expect(keys(practice[field])).toEqual(MEMBER_REF);
    expect(practice).toMatchObject({ visibility: 'firm', group: null });
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [] }] })).body.groups;
    const grouped = (await api.patch(`/practices/${practice.code}`, { version: practice.version, visibility: 'group', groupId: group.id })).body;
    expect(grouped.group).toEqual({ id: group.id, name: 'Contenzioso' });
    // The ids a write takes are not in the answer: a member is answered as who it is.
    for (const id of ['responsibleMemberId', 'collaboratorMemberId', 'groupId']) expect(grouped).not.toHaveProperty(id);

    const event = await handEvent(api, proceeding.code, '2027-03-10', { responsibleMemberId: other });
    expect(keys(event.responsible)).toEqual(MEMBER_REF);
    expect(keys(event.answeringMember)).toEqual(MEMBER_REF);
    expect(event).not.toHaveProperty('responsibleMemberId');

    const entry = (await api.post('/diary', { practice: practice.code, text: 'Sentito il cliente' })).body;
    expect(keys(entry.author)).toEqual(MEMBER_REF);
    expect(entry).toMatchObject({ author: { id: self }, authorText: null });
    const named = (await api.post('/diary', { practice: practice.code, text: 'Scritta per il collega', authorMemberId: other })).body;
    expect(named.author).toMatchObject({ id: other, name: 'Paolo Conti' });
    expect((await api.post('/diary', { practice: practice.code, text: 'x', author: 'Paolo Conti' })).status).toBe(400);
    const card = (await api.get(`/views/practice/${practice.code}`)).body;
    expect(keys(card.diary[0])).toEqual(['author', 'authorText', 'date', 'id', 'kind', 'text']);
    expect(keys(card.practice.responsible)).toEqual(MEMBER_REF);

    const rule = (await api.get('/rules/MEM-171TER-1')).body;
    expect(rule).toMatchObject({ validatedBy: null, validatedByText: 'LexCraft (G-633)' });
    expect(rule).not.toHaveProperty('validatedByMemberId');
  });

  it('a task proposal and a task\'s assignee', async () => {
    const api = await lawyer();
    const other = await addMember(api, 'Paolo Conti');
    const { proceeding } = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10', { responsibleMemberId: other });
    const [template] = (await api.put('/task-templates', { templates: [{ eventType: 'hearing', title: 'Preparare le note', daysBefore: 5 }] })).body.templates;
    const proposal = (await api.get(`/events/${event.code}/task-proposals`)).body.proposals[0];
    expect(keys(proposal.assignee)).toEqual(MEMBER_REF);
    const task = (await api.post(`/events/${event.code}/tasks`, { proposals: [{ template: template.id }] })).body.tasks[0];
    expect(keys(task.assignee)).toEqual(MEMBER_REF);
    const open = (await api.get(`/events/${event.code}`)).body.openTasks[0];
    expect(keys(open)).toEqual(['assignee', 'dueDate', 'id', 'plannedDate', 'title']);
    expect(keys(open.assignee)).toEqual(MEMBER_REF);
    const listed = (await api.get('/tasks/assignees')).body;
    expect(keys(listed)).toEqual(['assignees', 'scope']);
    expect(keys(listed.assignees[0])).toEqual(['assignee', 'task']);
    expect(keys(listed.assignees[0].assignee)).toEqual(MEMBER_REF);
    const assigned = (await api.post(`/tasks/${task.id}/assignee`, { memberId: null })).body;
    expect(keys(assigned)).toEqual(['assignee', 'assigneeUserId', 'task']);
  });

  it('a refusal is { detail, error }: the Italian sentence and the stable name', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const refused = await api.del(`/members/${self}?version=1`);
    expect(refused.status).toBe(409);
    expect(keys(refused.body)).toEqual(['detail', 'error']);
    expect(refused.body.error).toBe('self_member');
    expect(typeof refused.body.detail).toBe('string');
    // A body that does not validate names its fields, and never repeats what was sent.
    const invalid = await api.post('/members', { name: 'Canarino Rossi\u0000', role: 'partner' });
    expect(invalid.status).toBe(400);
    expect(keys(invalid.body)).toEqual(['detail', 'errors']);
    expect(JSON.stringify(invalid.body)).not.toContain('Canarino');
    // Nor a key it does not know: its name is the caller's text too.
    const unknown = await api.post('/members', { name: 'Paolo Conti', role: 'collaborator', 'Canarino Rossi deve 5000 euro': 1 });
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(unknown.body)).not.toContain('Canarino');
    expect(unknown.body.errors).toEqual([{ field: '(body)', message: 'Unrecognized key' }]);
  });
});
