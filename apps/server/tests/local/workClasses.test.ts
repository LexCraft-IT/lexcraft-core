import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOCAL_SCHEMA, SOURCE, WORK_FRAGMENT, parseFragment } from '../../scripts/local-schema';

/**
 * Every field has a data class and a mirror rule (spec §11.1, G-638, G-639), written beside it as
 * `/// class: <class>; mirror: <rule>`: the models of prisma/local/work.prisma, and the models of schema.prisma that
 * the app holds and the mirror could carry. A scalar field with no class or no rule, or an unknown one, fails; a
 * `personal` field is `never` or `confirm`; the docket and decision numbers are `never`.
 */
const CLASSES = ['personal', 'pseudonymisable', 'non-personal'];
const RULES = ['never', 'confirm', 'pseudonymise', 'yes'];
/** The rule each class may take (§11.1): personal data stays home or waits for the lawyer, free text is pseudonymised. */
const ALLOWED: Record<string, string[]> = { personal: ['never', 'confirm'], pseudonymisable: ['pseudonymise'], 'non-personal': ['yes'] };
/** The models of schema.prisma that carry one (spec §11.1 «Which models»), with the notes and highlights. */
const SERVER_MODELS = ['Dossier', 'DossierItem', 'Task', 'Highlight', 'Annotation'];
/** The columns `Task` has only locally (the fragment's `local-field` directives), with their class and rule. */
const LOCAL_TASK_FIELDS = ['Task.workEventId non-personal/yes', 'Task.workAssigneeMemberId personal/never', 'Task.isEventTask non-personal/yes'];

type Field = { model: string; name: string; type: string; cls: string | null; mirror: string | null };

/** The scalar and enum fields of the named models (all of them when `only` is null), with what their comment says. */
function fields(schema: string, only: string[] | null, known: string[] = []): Field[] {
  const modelNames = new Set([...known, ...[...schema.matchAll(/^model (\w+) \{/gm)].map((m) => m[1])]);
  const out: Field[] = [];
  let model: string | null = null;
  for (const line of schema.split('\n')) {
    const open = /^model (\w+) \{/.exec(line);
    if (open) { model = open[1]; continue; }
    if (/^\}/.test(line)) { model = null; continue; }
    if (!model || (only && !only.includes(model))) continue;
    const field = /^\s+(\w+)\s+(\w+)(?:\[\])?\??(?:\s|$)/.exec(line);
    if (!field || line.trim().startsWith('//') || modelNames.has(field[2])) continue;
    const doc = /\/\/\/\s*class:\s*([\w-]+);\s*mirror:\s*([\w-]+)\s*$/.exec(line);
    out.push({ model, name: field[1], type: field[2], cls: doc?.[1] ?? null, mirror: doc?.[2] ?? null });
  }
  return out;
}

/** What is wrong with these fields, one sentence each. */
function problems(list: Field[]): string[] {
  const out: string[] = [];
  for (const f of list) {
    const at = `${f.model}.${f.name}`;
    if (!f.cls || !f.mirror) out.push(`${at}: no class or no mirror rule`);
    else if (!CLASSES.includes(f.cls)) out.push(`${at}: unknown class ${f.cls}`);
    else if (!RULES.includes(f.mirror)) out.push(`${at}: unknown mirror rule ${f.mirror}`);
    else if (!ALLOWED[f.cls].includes(f.mirror)) out.push(`${at}: a ${f.cls} field cannot be mirrored as ${f.mirror}`);
  }
  return out;
}

const server = readFileSync(SOURCE, 'utf8');
const fragment = readFileSync(WORK_FRAGMENT, 'utf8');
const local = readFileSync(LOCAL_SCHEMA, 'utf8');
const fragmentModels = [...fragment.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);
/** The fragment's relations point at server models, so the fragment alone does not name every model. */
const allModels = [...server.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]).concat(fragmentModels);

describe('the checker', () => {
  const schema = `model A {
  id   String @id /// class: non-personal; mirror: yes
  name String /// class: personal; mirror: never
  bs   B[]
  b    B? @relation(fields: [bId], references: [id])
  bId  String? @map("b_id") /// class: non-personal; mirror: yes
  tags String[] /// class: pseudonymisable; mirror: pseudonymise
  kind K /// class: non-personal; mirror: yes
}
model B {
  id String @id
}
`;
  it('reads scalars, lists and enums, and skips relations, comments and attributes', () => {
    expect(fields(schema, null).map((f) => `${f.model}.${f.name}:${f.type}`)).toEqual(['A.id:String', 'A.name:String', 'A.bId:String', 'A.tags:String', 'A.kind:K', 'B.id:String']);
    expect(fields(schema, ['A']).map((f) => f.model)).toEqual(Array(5).fill('A'));
  });

  it('fails a field with no class, an unknown class, an unknown rule, or a rule its class cannot take', () => {
    expect(problems(fields(schema, null))).toEqual(['B.id: no class or no mirror rule']);
    const bad = schema
      .replace('name String /// class: personal; mirror: never', 'name String /// class: personal; mirror: yes')
      .replace('class: pseudonymisable; mirror: pseudonymise', 'class: secret; mirror: pseudonymise')
      .replace('kind K /// class: non-personal; mirror: yes', 'kind K /// class: non-personal; mirror: sometimes')
      .replace('bId  String? @map("b_id") /// class: non-personal; mirror: yes', 'bId  String? @map("b_id")');
    expect(problems(fields(bad, ['A']))).toEqual([
      'A.name: a personal field cannot be mirrored as yes',
      'A.bId: no class or no mirror rule',
      'A.tags: unknown class secret',
      'A.kind: unknown mirror rule sometimes',
    ]);
  });

  it('fails a personal field that is mirrored in the pseudonymised or the plain way', () => {
    for (const mirror of ['pseudonymise', 'yes']) {
      expect(problems([{ model: 'M', name: 'f', type: 'String', cls: 'personal', mirror }])).toHaveLength(1);
    }
    for (const mirror of ['never', 'confirm']) {
      expect(problems([{ model: 'M', name: 'f', type: 'String', cls: 'personal', mirror }])).toEqual([]);
    }
  });
});

describe('the data classes of Work (spec §11.1)', () => {
  it('names the models it holds to a class: the fragment\'s, and the server\'s that a mirror could carry', () => {
    // This list grows on purpose: a new model of the fragment is named here, and classified below.
    expect(fragmentModels).toEqual([
      'WorkRegister', 'WorkPractice', 'WorkProceeding', 'WorkEvent', 'WorkRule', 'WorkHoliday', 'WorkListItem',
      'WorkDiaryEntry', 'WorkChange', 'WorkTaskTemplate', 'WorkAlertState',
      // Subjects and the firm's members (spec 2026-12-03-work-soggetti-members-design §2-4).
      'WorkSubject', 'WorkSubjectAlias', 'WorkParty', 'WorkOrganisation', 'WorkMember', 'WorkGroup', 'WorkGroupMember',
      'WorkUpgrade',
      // Time, expenses and fee documents (spec 2026-12-07-work-time-fees-design §2, §4, §5).
      'WorkEntry', 'WorkFeeDocument', 'WorkCollection',
      // The practice folder's base (spec 2026-11-28-work-three-levels-design §8.4).
      'WorkFolderFile', 'WorkActivity',
      // The AI applications' connections and their events (spec 2026-12-08-desktop-local-mcp-design §5, §8).
      'WorkMcpConnection', 'WorkMcpEvent',
      // A practice's documents (spec 2026-12-07-work-documents-design §2).
      'WorkDocument', 'WorkDocumentVersion',
      // The document editor's draft (spec 2026-12-14-work-document-editor-design §1.1).
      'WorkDocumentDraft',
      // The firm's document templates and its letterhead (spec 2026-12-10-work-document-templates-design §9).
      'WorkDocumentTemplate', 'WorkDocumentTemplateVersion', 'WorkLetterhead',
      // The firm's workbook format: quotes and insolvency data (spec 2026-12-17-work-firm-workbook-format-design §5).
      'WorkQuote', 'WorkInsolvency',
    ]);
    for (const name of SERVER_MODELS) expect(server).toMatch(new RegExp(`^model ${name} \\{`, 'm'));
  });

  it('gives every scalar field of the fragment\'s models a class and a mirror rule', () => {
    const list = fields(fragment, null, allModels);
    expect(new Set(list.map((f) => f.model))).toEqual(new Set(fragmentModels));
    expect(list.length).toBeGreaterThan(150);
    expect(problems(list)).toEqual([]);
  });

  it.each(SERVER_MODELS)('gives every scalar field of %s in schema.prisma a class and a mirror rule', (name) => {
    const list = fields(server, [name]);
    expect(list.length).toBeGreaterThan(5);
    expect(problems(list)).toEqual([]);
  });

  it('puts every model\'s id, version and dates under a rule too, and the task\'s local links', () => {
    for (const model of fragmentModels) {
      const names = fields(fragment, [model], allModels).map((f) => f.name);
      expect(names).toEqual(expect.arrayContaining(['id', 'version', 'createdAt', 'updatedAt']));
    }
    // The local fields of `Task`, exactly (this list grows on purpose): the event that generated it, and the member
    // it is assigned to, who is a person.
    const scalars = parseFragment(fragment).directives.filter((d) => d.kind === 'local-field' && /\/\/\/ class:/.test(d.rest));
    expect(scalars.map((d) => `${d.model}.${d.field}`)).toEqual(LOCAL_TASK_FIELDS.map((f) => f.split(' ')[0]));
    const link = scalars.find((d) => d.field === 'workEventId');
    expect(link?.rest).toMatch(/\/\/\/ class: non-personal; mirror: yes$/);
    expect(fields(local, ['Task']).find((f) => f.name === 'workEventId')).toMatchObject({ cls: 'non-personal', mirror: 'yes' });
    const assignee = scalars.find((d) => d.field === 'workAssigneeMemberId');
    expect(assignee?.rest).toMatch(/\/\/\/ class: personal; mirror: never$/);
    expect(fields(local, ['Task']).find((f) => f.name === 'workAssigneeMemberId')).toMatchObject({ cls: 'personal', mirror: 'never' });
  });

  it('keeps the same classes in the derived local schema, which the migrations are made from', () => {
    const key = (list: Field[]) => list.map((f) => `${f.model}.${f.name} ${f.cls}/${f.mirror}`).sort();
    const expected = [...fields(server, SERVER_MODELS), ...fields(fragment, null, allModels)].map((f) => `${f.model}.${f.name} ${f.cls}/${f.mirror}`);
    expect(key(fields(local, [...SERVER_MODELS, ...fragmentModels]))).toEqual([...expected, ...LOCAL_TASK_FIELDS].sort());
  });

  it('keeps the docket number and the decision number at home: personal, never', () => {
    const proceeding = fields(fragment, ['WorkProceeding'], allModels);
    for (const name of ['docketNumber', 'decisionNumber']) {
      expect(proceeding.find((f) => f.name === name)).toMatchObject({ cls: 'personal', mirror: 'never' });
    }
    // Wherever a field of that name is: no other field of the fragment may be mirrored under such a name.
    for (const f of fields(fragment, null, allModels).filter((x) => /docket|decision/i.test(x.name))) expect({ field: `${f.model}.${f.name}`, mirror: f.mirror }).toEqual({ field: `${f.model}.${f.name}`, mirror: 'never' });
  });

  it('keeps names, PECs, people and the change log\'s values at home', () => {
    const never = (model: string, names: string[]) => {
      const list = fields(fragment, [model], allModels);
      for (const name of names) expect(list.find((f) => f.name === name)).toMatchObject({ cls: 'personal', mirror: 'never' });
    };
    never('WorkPractice', ['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec', 'responsible', 'collaborator']);
    never('WorkProceeding', ['judge', 'docketNumber', 'decisionNumber']);
    never('WorkEvent', ['responsible']);
    never('WorkChange', ['before', 'after', 'author']);
    never('WorkListItem', ['value']);
    never('WorkDiaryEntry', ['author']);
    never('WorkRule', ['validatedBy']);
  });
});

/**
 * Subjects and members (spec 2026-12-03-work-soggetti-members-design «Risks first», §2.1, §3.3): the address book is the
 * most sensitive table of the app, and no id of a subject or a member, nor a reference to one, may enter the mirror,
 * which shows a role and a side and never who.
 */
describe('subjects, members and every reference to them stay at home', () => {
  const all = fields(fragment, null, allModels);
  const byModel = (model: string) => all.filter((f) => f.model === model);
  const rule = (f: Field) => `${f.cls}/${f.mirror}`;

  it('holds every field of a subject and of its aliases to personal, never: the id, the kind and the dates included', () => {
    for (const model of ['WorkSubject', 'WorkSubjectAlias']) {
      const list = byModel(model);
      expect(list.length).toBeGreaterThan(5);
      for (const f of list) {
        expect({ field: `${f.model}.${f.name}`, rule: rule(f) }).toEqual({ field: `${f.model}.${f.name}`, rule: f.name === 'version' ? 'non-personal/yes' : 'personal/never' });
      }
    }
    expect(byModel('WorkSubject').map((f) => f.name)).toEqual([
      'id', 'kind', 'name', 'searchName', 'taxCode', 'vatNumber', 'address', 'phone', 'email', 'pec', 'notes', 'mergedIntoId',
      'version', 'createdAt', 'updatedAt', 'deletedAt',
    ]);
  });

  it('holds every reference to a subject, a member or the organisation to personal, never, wherever it is', () => {
    const references = all.filter((f) => /(?:^s|S)ubjectId$|(?:^m|M)emberId$|^organisationId$|^mergedIntoId$/.test(f.name));
    expect(references.map((f) => `${f.model}.${f.name}`).sort()).toEqual([
      'WorkChange.authorMemberId', 'WorkDiaryEntry.authorMemberId', 'WorkDocumentDraft.memberId', 'WorkDocumentTemplateVersion.memberId', 'WorkDocumentVersion.memberId', 'WorkEntry.memberId', 'WorkEvent.responsibleMemberId', 'WorkFeeDocument.recipientSubjectId', 'WorkFeeDocument.responsibleMemberId',
      'WorkGroup.organisationId', 'WorkGroupMember.memberId', 'WorkMember.organisationId', 'WorkParty.subjectId', 'WorkPractice.collaboratorMemberId',
      'WorkPractice.responsibleMemberId', 'WorkQuote.responsibleMemberId', 'WorkRule.validatedByMemberId', 'WorkSubject.mergedIntoId', 'WorkSubjectAlias.subjectId',
    ]);
    for (const f of references) expect({ field: `${f.model}.${f.name}`, rule: rule(f) }).toEqual({ field: `${f.model}.${f.name}`, rule: 'personal/never' });
  });

  /**
   * The same, whatever a field is called: the list above is found by name, and a reference named otherwise (`ownerId`,
   * `partyId`) would not be in it. Here every scalar a relation is made of, when the relation points at a subject, an
   * alias, a party, a member or the organisation, in the fragment's models and in its `local-field` directives.
   */
  it('holds the scalar of every relation to a subject, an alias, a party, a member or the organisation to personal, never', () => {
    const AT_HOME = ['WorkSubject', 'WorkSubjectAlias', 'WorkParty', 'WorkMember', 'WorkOrganisation'];
    const relation = /^\s*(\w+)\s+(\w+)(?:\[\])?\??\s.*@relation\((?:[^)]*?)fields:\s*\[([^\]]+)\]/;
    const found: string[] = [];
    let model: string | null = null;
    for (const line of fragment.split('\n')) {
      const open = /^model (\w+) \{/.exec(line);
      if (open) { model = open[1]; continue; }
      if (/^\}/.test(line)) { model = null; continue; }
      const directive = /^\/\/\/ local-field (\w+)\.(.*)$/.exec(line);
      const owner = directive ? directive[1] : model;
      const made = relation.exec(directive ? `  ${directive[2]}` : line);
      if (!owner || !made || !AT_HOME.includes(made[2])) continue;
      for (const scalar of made[3].split(',').map((name) => name.trim())) found.push(`${owner}.${scalar}`);
    }
    // Every reference of the list above is found this way too, and the task's, which is a directive.
    expect(found.sort()).toEqual([
      'Task.workAssigneeMemberId', 'WorkChange.authorMemberId', 'WorkDiaryEntry.authorMemberId', 'WorkDocumentDraft.memberId', 'WorkDocumentTemplateVersion.memberId', 'WorkDocumentVersion.memberId', 'WorkEntry.memberId', 'WorkEvent.responsibleMemberId',
      'WorkFeeDocument.recipientSubjectId', 'WorkFeeDocument.responsibleMemberId', 'WorkGroup.organisationId', 'WorkGroupMember.memberId', 'WorkMember.organisationId', 'WorkParty.subjectId', 'WorkPractice.collaboratorMemberId',
      'WorkPractice.responsibleMemberId', 'WorkQuote.responsibleMemberId', 'WorkRule.validatedByMemberId', 'WorkSubject.mergedIntoId', 'WorkSubjectAlias.subjectId',
    ]);
    const classOf = new Map(fields(local, null).map((f) => [`${f.model}.${f.name}`, rule(f)]));
    for (const reference of found) expect({ reference, rule: classOf.get(reference) }).toEqual({ reference, rule: 'personal/never' });
    // And the ids those relations point at.
    for (const name of AT_HOME) expect({ id: `${name}.id`, rule: classOf.get(`${name}.id`) }).toEqual({ id: `${name}.id`, rule: 'personal/never' });
  });

  it('holds the account a task is assigned to at home too: locally it is the account of the task\'s member', () => {
    // `Task.assigneeId` is the server's column: the desktop app writes the member's account in it (spec §3.3), and an
    // account's id names a person of the firm as `WorkMember.userId` does. Both stay home.
    const task = fields(server, ['Task']);
    expect(task.find((f) => f.name === 'assigneeId')).toMatchObject({ cls: 'personal', mirror: 'never' });
    expect(fields(local, ['Task']).find((f) => f.name === 'assigneeId')).toMatchObject({ cls: 'personal', mirror: 'never' });
    expect(byModel('WorkMember').find((f) => f.name === 'userId')).toMatchObject({ cls: 'personal', mirror: 'never' });
  });

  it('holds the ids and the names of the organisation, of a member and of a party to personal, never', () => {
    const never = (model: string, names: string[]) => {
      for (const name of names) expect(byModel(model).find((f) => f.name === name)).toMatchObject({ cls: 'personal', mirror: 'never' });
    };
    never('WorkOrganisation', ['id', 'name']);
    never('WorkMember', ['id', 'userId', 'name', 'shortName', 'email', 'title', 'taxCode', 'vatNumber', 'bar', 'address', 'phone', 'pec']);
    never('WorkParty', ['id']);
  });

  it('lets the mirror say a role, a side and a visibility, and pseudonymises a party\'s label and a group\'s name', () => {
    const is = (model: string, name: string, expected: string) => expect({ field: `${model}.${name}`, rule: rule(byModel(model).find((f) => f.name === name) as Field) }).toEqual({ field: `${model}.${name}`, rule: expected });
    is('WorkParty', 'role', 'non-personal/yes');
    is('WorkParty', 'side', 'non-personal/yes');
    is('WorkParty', 'label', 'pseudonymisable/pseudonymise');
    is('WorkMember', 'role', 'non-personal/yes');
    is('WorkMember', 'state', 'non-personal/yes');
    is('WorkGroup', 'name', 'pseudonymisable/pseudonymise');
    is('WorkPractice', 'visibility', 'non-personal/yes');
    is('WorkPractice', 'groupId', 'non-personal/yes');
    is('WorkPractice', 'mirrorId', 'non-personal/yes');
  });
});
