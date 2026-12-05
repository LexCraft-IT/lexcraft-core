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
    expect(fragmentModels).toEqual([
      'WorkRegister', 'WorkPractice', 'WorkProceeding', 'WorkEvent', 'WorkRule', 'WorkHoliday', 'WorkListItem',
      'WorkDiaryEntry', 'WorkChange', 'WorkTaskTemplate', 'WorkAlertState',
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

  it('puts every model\'s id, version and dates under a rule too, and the task\'s local link', () => {
    for (const model of fragmentModels) {
      const names = fields(fragment, [model], allModels).map((f) => f.name);
      expect(names).toEqual(expect.arrayContaining(['id', 'version', 'createdAt', 'updatedAt']));
    }
    const link = parseFragment(fragment).directives.find((d) => d.field === 'workEventId');
    expect(link?.rest).toMatch(/\/\/\/ class: non-personal; mirror: yes$/);
    expect(fields(local, ['Task']).find((f) => f.name === 'workEventId')).toMatchObject({ cls: 'non-personal', mirror: 'yes' });
  });

  it('keeps the same classes in the derived local schema, which the migrations are made from', () => {
    const key = (list: Field[]) => list.map((f) => `${f.model}.${f.name} ${f.cls}/${f.mirror}`).sort();
    const expected = [...fields(server, SERVER_MODELS), ...fields(fragment, null, allModels)].map((f) => `${f.model}.${f.name} ${f.cls}/${f.mirror}`);
    expect(key(fields(local, [...SERVER_MODELS, ...fragmentModels]))).toEqual([...expected, 'Task.workEventId non-personal/yes', 'Task.isEventTask non-personal/yes', 'Task.responsible personal/never'].sort());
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
