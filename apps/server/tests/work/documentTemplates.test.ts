import { describe, expect, it } from 'vitest';
import { app, authHeader, changesOf, lawyer, onLocalFile, prisma, request, type Lawyer } from './support';

/**
 * The firm's document templates and its letterhead, through the routes (B4, spec
 * docs/superpowers/specs/2026-12-10-work-document-templates-design.md §4.4, §9, §10). Invented words only.
 */

const CANARY = 'CANARIO';
const body = (...words: string[]) => ({ schemaVersion: 1, content: words.map((text) => ({ type: 'paragraph', style: 'text', content: [{ type: 'text', text }, { type: 'field', name: 'cliente.nome' }, { type: 'ask', label: `${CANARY} domanda` }] })) });
const make = async (api: Lawyer, extra: Record<string, unknown> = {}) => {
  const res = await api.post('/document-templates', { name: 'Diffida', body: body('Gentile '), ...extra });
  expect(res.status).toBe(201);
  return res.body;
};
const eventsOf = async (api: Lawyer) => (await prisma.workActivity.findMany({ where: { register: { userId: api.user.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((row) => ({ type: row.type, ...(row.data as object) }));

describe.skipIf(!onLocalFile)('document templates', () => {
  it('are written, listed by name and read with their text', async () => {
    const api = await lawyer();
    const made = await make(api, { description: ' Primo sollecito ', folder: 'Corrispondenza/ Uscita', letterhead: true });
    expect(made).toMatchObject({
      origin: 'firm', version: 1, name: 'Diffida', description: 'Primo sollecito', folder: 'Corrispondenza/Uscita', letterhead: true, currentVersion: 1,
      fields: ['cliente.nome'], asks: [{ label: `${CANARY} domanda`, long: false }], approvedOn: null, copiedFrom: null, deletedAt: null, source: null, body: body('Gentile '),
    });
    expect(made.versions).toMatchObject([{ number: 1, addedBy: { name: 'avvocato' } }]);
    await make(api, { name: 'Accordo' });
    const list = (await api.get('/document-templates')).body.templates;
    expect(list.filter((row: { origin: string }) => row.origin === 'firm').map((row: { name: string }) => row.name)).toEqual(['Accordo', 'Diffida']);
    expect(list[0]).not.toHaveProperty('body');
    expect((await api.get(`/document-templates/${made.id}`)).body).toEqual(made);
    expect((await api.get('/document-templates/fields')).body.fields).toContainEqual({ name: 'avvocato.foro', label: "foro dell'avvocato", group: 'Studio e avvocato' });
  });

  it('make a version when the text changes, and only then; an old one is read by its number', async () => {
    const api = await lawyer();
    const made = await make(api);
    const renamed = (await api.patch(`/document-templates/${made.id}`, { name: 'Diffida di pagamento', body: body('Gentile '), version: 1 })).body;
    expect(renamed).toMatchObject({ name: 'Diffida di pagamento', version: 2, currentVersion: 1 });
    const rewritten = (await api.patch(`/document-templates/${made.id}`, { body: body('Egregio '), version: 2 })).body;
    expect(rewritten).toMatchObject({ version: 3, currentVersion: 2, body: body('Egregio ') });
    expect(rewritten.versions.map((version: { number: number }) => version.number)).toEqual([2, 1]);
    expect((await api.get(`/document-templates/${made.id}?number=1`)).body).toMatchObject({ currentVersion: 2, body: body('Gentile ') });
    expect((await api.get(`/document-templates/${made.id}?number=9`)).status).toBe(400);
    // Nothing changed: nothing written.
    expect((await api.patch(`/document-templates/${made.id}`, { body: body('Egregio '), version: 3 })).body.version).toBe(3);
    expect((await api.patch(`/document-templates/${made.id}`, { name: 'x', version: 1 })).body.error).toBe('version_conflict');
  });

  it('keep the last fifty versions, and never give a number twice', async () => {
    const api = await lawyer();
    const made = await make(api);
    await prisma.workDocumentTemplateVersion.createMany({ data: Array.from({ length: 49 }, (_, i) => ({ templateId: made.id, number: i + 2, body: body(`${i}`) })) });
    const saved = (await api.patch(`/document-templates/${made.id}`, { body: body('Nuovo '), version: 1 })).body;
    expect(saved.currentVersion).toBe(51);
    expect(saved.versions).toHaveLength(50);
    expect(saved.versions.at(-1).number).toBe(2);
  });

  it('go to the trash, come back, and leave for good from there only; a document made from one stays', async () => {
    const api = await lawyer();
    const made = await make(api);
    expect((await api.del(`/document-templates/${made.id}/permanent?version=1`)).body.error).toBe('template_live');
    expect((await api.del(`/document-templates/${made.id}?version=1`)).body).toEqual({ id: made.id, version: 2 });
    expect((await api.get(`/document-templates/${made.id}`)).status).toBe(404);
    expect((await api.get('/document-templates')).body.templates.filter((row: { origin: string }) => row.origin === 'firm')).toEqual([]);
    expect((await api.get('/document-templates?trashed=true')).body.templates).toHaveLength(1);
    expect((await api.post(`/document-templates/${made.id}/restore`, { version: 2 })).body).toMatchObject({ version: 3, deletedAt: null });
    await api.del(`/document-templates/${made.id}?version=3`);

    const practice = (await api.post('/practices', {})).body;
    const { id: practiceId, registerId } = await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code, register: { userId: api.user.id } } });
    const document = await prisma.workDocument.create({ data: { registerId, practiceId, name: 'x.docx', date: '2026-12-10' } });
    await prisma.workDocumentVersion.create({ data: { registerId, documentId: document.id, number: 1, fileName: 'x.docx', size: 1, sha256: 'x', wrappedKey: new Uint8Array([1]), templateId: made.id, templateNumber: 1 } });
    expect((await api.del(`/document-templates/${made.id}/permanent?version=4`)).status).toBe(204);
    expect(await prisma.workDocumentTemplateVersion.count({ where: { templateId: made.id } })).toBe(0);
    expect(await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: document.id } })).toMatchObject({ templateId: null, templateNumber: null });
  });

  it('refuse what is outside the schema, past a bound, or not a template', async () => {
    const api = await lawyer();
    for (const bad of [{ name: '' }, { name: 'x'.repeat(121) }, { body: undefined }, { body: '<p>x</p>' }, { body: { schemaVersion: 1, content: [{ type: 'image' }] } }, { folder: 'a/b/c/d/e' }, { extra: 1 }]) {
      const res = await api.post('/document-templates', { name: 'Diffida', body: body('a'), ...bad });
      expect(res.status).toBe(400);
      expect(res.text).not.toContain(CANARY);
    }
    const long = await api.post('/document-templates', { name: 'Diffida', body: body(...Array.from({ length: 40 }, () => 'x'.repeat(10_000))) });
    expect([long.status, long.body.error]).toEqual([422, 'template_too_large']);
    expect((await api.get('/document-templates/not-a-uuid')).status).toBe(404);
    expect(await prisma.workDocumentTemplate.count()).toBe(0);
  });

  it('leave no word of theirs in the change log or in an event', async () => {
    const api = await lawyer();
    const made = await make(api, { name: `${CANARY} nome`, description: CANARY, folder: CANARY, body: body(CANARY) });
    await api.patch(`/document-templates/${made.id}`, { name: `${CANARY} due`, body: body(`${CANARY} due`), version: 1 });
    await api.del(`/document-templates/${made.id}?version=2`);
    await api.post(`/document-templates/${made.id}/restore`, { version: 3 });
    expect(await eventsOf(api)).toEqual([
      { type: 'template_saved', how: 'new', copiedFrom: null, blocks: 1, tables: 0, lists: 0, asks: 1, fields: ['cliente.nome'], letterhead: false },
      { type: 'template_saved', how: 'version', copiedFrom: null, blocks: 1, tables: 0, lists: 0, asks: 1, fields: ['cliente.nome'], letterhead: false },
      { type: 'template_removed', how: 'trashed' },
      { type: 'template_removed', how: 'restored' },
    ]);
    const log = await changesOf('document-template', '');
    expect(log).toEqual(expect.arrayContaining([['textVersion', '1', '2'], ['name', null, '(modificato)']]));
    expect(JSON.stringify([log, await eventsOf(api)])).not.toContain(CANARY);
  });
});

describe.skipIf(!onLocalFile)('the letterhead', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const logo = async (api: Lawyer, version: number, file: Buffer) => {
    await api.get('/status');
    return request(app).put(`/api/work/letterhead/logo?version=${version}`).set(authHeader(api.user)).attach('file', file, 'logo.png');
  };

  it('has its defaults until it is saved, then what was saved, the logo apart', async () => {
    const api = await lawyer();
    const first = (await api.get('/letterhead')).body;
    expect(first).toEqual({ version: 0, above: [], below: [], hasLogo: false, logoPlace: 'left', pageNumbers: false, font: 'Times New Roman', size: 12, spacing: 'oneAndHalf', margins: { top: 25, right: 25, bottom: 25, left: 25 } });
    const { hasLogo: _hasLogo, ...sent } = { ...first, above: [{ text: `Studio ${CANARY}`, align: 'center', bold: true }], font: 'Garamond', pageNumbers: true };
    const saved = await api.put('/letterhead', sent);
    expect([saved.status, saved.body]).toEqual([200, { ...sent, hasLogo: false, version: 1 }]);
    expect((await api.put('/letterhead', sent)).body.error).toBe('version_conflict');
    expect((await logo(api, 1, PNG)).body).toMatchObject({ hasLogo: true, version: 2, font: 'Garamond' });
    const bytes = await request(app).get('/api/work/letterhead/logo').set(authHeader(api.user));
    expect([bytes.status, bytes.headers['content-type'], bytes.body]).toEqual([200, 'application/octet-stream', PNG]);
    expect((await api.del('/letterhead/logo?version=2')).body).toMatchObject({ hasLogo: false, version: 3 });
    expect((await api.get('/letterhead/logo')).status).toBe(404);
    expect(await prisma.workLetterhead.count()).toBe(1);
    expect((await eventsOf(api)).map((event) => event.type)).toEqual(['letterhead_saved', 'letterhead_saved', 'letterhead_saved']);
    expect(JSON.stringify([await changesOf('letterhead', ''), await eventsOf(api)])).not.toContain(CANARY);
  });

  it('takes a logo first, refuses what is not an image and what is too large', async () => {
    const api = await lawyer();
    expect((await logo(api, 0, Buffer.from('<svg onload="x"/>'))).status).toBe(422);
    expect((await logo(api, 0, Buffer.alloc(1024 * 1024 + 1))).status).toBe(413);
    expect((await logo(api, 0, PNG)).body).toMatchObject({ hasLogo: true, version: 1 });
    const { hasLogo: _hasLogo, ...current } = (await api.get('/letterhead')).body;
    for (const bad of [{ font: 'Comic Sans' }, { size: 30 }, { margins: { top: 1, right: 25, bottom: 25, left: 25 } }, { above: Array.from({ length: 7 }, () => ({ text: 'x', align: 'left', bold: false })) }]) {
      expect((await api.put('/letterhead', { ...current, ...bad })).status).toBe(400);
    }
  });
});
