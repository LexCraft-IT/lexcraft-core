import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FRAGMENT_SERVER_MODELS, schemaFields, workClasses } from '../../src/work/classes';
import { lawyer, onLocalFile } from './support';

const SERVER = path.resolve(__dirname, '../..');
const fragment = readFileSync(path.join(SERVER, 'prisma/local/work.prisma'), 'utf8');

describe('the classes of the Work fields (spec §11.1)', () => {
  it('reads every classified scalar field of the fragment, as {model, field, class, mirror}', () => {
    const classes = workClasses();
    expect(classes.length).toBeGreaterThan(150);
    expect(classes).toContainEqual({ model: 'WorkProceeding', field: 'docketNumber', class: 'personal', mirror: 'never' });
    expect(classes).toContainEqual({ model: 'WorkPractice', field: 'client', class: 'personal', mirror: 'never' });
    expect(classes).toContainEqual({ model: 'WorkEvent', field: 'date', class: 'personal', mirror: 'confirm' });
    expect(classes).toContainEqual({ model: 'WorkEvent', field: 'title', class: 'pseudonymisable', mirror: 'pseudonymise' });
    expect(classes).toContainEqual({ model: 'WorkRule', field: 'code', class: 'non-personal', mirror: 'yes' });
    expect(classes).toContainEqual({ model: 'WorkSubject', field: 'taxCode', class: 'personal', mirror: 'never' });
    expect(classes).toContainEqual({ model: 'WorkParty', field: 'role', class: 'non-personal', mirror: 'yes' });
    expect(new Set(classes.map((entry) => entry.model))).toEqual(new Set([
      'WorkRegister', 'WorkPractice', 'WorkProceeding', 'WorkEvent', 'WorkRule', 'WorkHoliday', 'WorkListItem', 'WorkDiaryEntry', 'WorkChange', 'WorkTaskTemplate', 'WorkAlertState',
      'WorkSubject', 'WorkSubjectAlias', 'WorkParty', 'WorkOrganisation', 'WorkMember', 'WorkGroup', 'WorkGroupMember', 'WorkUpgrade',
      // Time, expenses and fee documents (spec 2026-12-07).
      'WorkEntry', 'WorkFeeDocument', 'WorkCollection',
      // The practice folder's base (spec §8.4).
      'WorkFolderFile', 'WorkActivity',
      // The AI applications' connections and their events (spec 2026-12-08-desktop-local-mcp-design §5, §8).
      'WorkMcpConnection', 'WorkMcpEvent',
      // A practice's documents (spec 2026-12-07-work-documents-design).
      'WorkDocument', 'WorkDocumentVersion', 'WorkDocumentDraft',
      // The firm's document templates and its letterhead (spec 2026-12-10-work-document-templates-design §9).
      'WorkDocumentTemplate', 'WorkDocumentTemplateVersion', 'WorkLetterhead',
      // Quotes and an insolvency proceeding's data (spec 2026-12-17-work-firm-workbook-format-design §5).
      'WorkQuote', 'WorkInsolvency',
    ]));
  });

  it('holds every scalar field of the fragment: none is left without a class', () => {
    const all = schemaFields(fragment, null, FRAGMENT_SERVER_MODELS);
    expect(all.filter((field) => field.cls === null || field.mirror === null).map((field) => `${field.model}.${field.name}`)).toEqual([]);
    expect(workClasses()).toHaveLength(all.length);
  });

  it('reads the fields of a small schema, and skips relations and plain comments', () => {
    const text = `model A {
  id   String @id /// class: non-personal; mirror: yes
  name String /// class: personal; mirror: never
  // a comment
  bs   B[]
  tags String[] /// class: pseudonymisable; mirror: pseudonymise
}
model B {
  id String @id /// class: non-personal; mirror: yes
}
`;
    expect(workClasses(text)).toEqual([
      { model: 'A', field: 'id', class: 'non-personal', mirror: 'yes' },
      { model: 'A', field: 'name', class: 'personal', mirror: 'never' },
      { model: 'A', field: 'tags', class: 'pseudonymisable', mirror: 'pseudonymise' },
      { model: 'B', field: 'id', class: 'non-personal', mirror: 'yes' },
    ]);
  });
});

describe('the models that hold client text and have no class yet (carried from the review of PR 1)', () => {
  it('stay without classes, so the mirror leaves them out by default; their classes come with the mirror\'s stage', () => {
    const server = readFileSync(path.join(SERVER, 'prisma/schema.prisma'), 'utf8');
    for (const model of ['AssistantNoteVersion', 'DossierSnapshot', 'TrashEntry']) {
      const fields = schemaFields(server, [model]);
      expect({ model, fields: fields.length > 0 }).toEqual({ model, fields: true });
      expect({ model, classified: fields.filter((field) => field.cls !== null) }).toEqual({ model, classified: [] });
      expect(workClasses().some((entry) => entry.model === model)).toBe(false);
    }
  });
});

describe.skipIf(!onLocalFile)('GET /api/work/classes', () => {
  it('answers what the schema says, and needs the session', async () => {
    const api = await lawyer();
    const res = await api.get('/classes');
    expect(res.status).toBe(200);
    expect(res.body.classes).toEqual(workClasses(fragment));
    // Each personal field is never or confirm: the page marks them on this basis.
    for (const entry of res.body.classes as Array<{ class: string; mirror: string }>) {
      if (entry.class === 'personal') expect(['never', 'confirm']).toContain(entry.mirror);
    }
    const { request, app } = await import('./support');
    expect((await request(app).get('/api/work/classes')).status).toBe(401);
    expect((await request(app).get('/api/work/status')).status).toBe(401);
  });
});
