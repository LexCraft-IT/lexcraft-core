import { beforeEach, describe, expect, it } from 'vitest';
import { app, authHeader, communityLicenceForNewUsers, createSharedEnv, createTestUser, prisma, request, type TestUser } from './helpers';

// Notes and highlights on a measure of the Garante's (design 2026-12-28-marks-on-every-act §4): stored with the text on
// each side and the text's fingerprint, by every way in, or refused. CONSOB's measures and glosses wait for their steps.
communityLicenceForNewUsers();

const PAGE = 'garante_privacy:docweb:9990001';
const KEY = `${PAGE}::art::`;
const CONTEXT = { contextBefore: 'Il titolare conserva i ', contextAfter: ' per il tempo necessario.', textHash: 'a'.repeat(64) };
const MARK = { normaKey: KEY, text: 'dati', color: 'yellow', startOffset: 23, endOffset: 27 };
const NOTE = { normaKey: KEY, content: '[PROVA] nota', textContext: 'dati', position: 23 };
const NONE = { contextBefore: null, contextAfter: null, textHash: null };

describe('marks on a measure', () => {
  let alice: TestUser;
  let bob: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('measure-marks-alice');
    bob = await createTestUser('measure-marks-bob');
  });
  const post = (path: string, body: object, user = alice) => request(app).post(`/api/${path}`).set(authHeader(user)).send(body);
  const put = (path: string, body: object) => request(app).put(`/api/${path}`).set(authHeader(alice)).send(body);
  const stored = async (userId: string) => [
    await prisma.annotation.count({ where: { userId } }), await prisma.highlight.count({ where: { userId } }), await prisma.articleThread.count({ where: { userId } }),
  ];

  it('are stored with their context and read back with it; a free note has none', async () => {
    expect((await post('highlights', { ...MARK, ...CONTEXT })).body).toMatchObject(CONTEXT);
    expect((await post('annotations', { ...NOTE, ...CONTEXT })).body).toMatchObject(CONTEXT);
    expect((await post('annotations', { normaKey: KEY, content: 'libera' })).body).toMatchObject(NONE);
    expect((await post('annotations', { normaKey: KEY, content: 'libera', position: null })).status).toBe(201);
    const [marks, notes] = await Promise.all(['highlights', 'annotations'].map((path) => request(app).get(`/api/${path}`).set(authHeader(alice)).query({ normaKeyPrefix: KEY })));
    expect(marks.body).toMatchObject([CONTEXT]);
    expect(notes.body).toHaveLength(3);
  });

  it('are refused without their context, and nothing is stored', async () => {
    for (const answer of [await post('highlights', MARK), await post('annotations', NOTE), await post('highlights', { ...MARK, ...CONTEXT, textHash: null })]) {
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).toMatch(/contesto del passo/);
    }
    // the words without their place
    expect((await post('annotations', { ...NOTE, ...CONTEXT, position: null })).status).toBe(400);
    expect(await stored(alice.id)).toEqual([0, 0, 0]);
  });

  it('change range with their context, or not at all; a colour or a note changes alone', async () => {
    const mark = (await post('highlights', { ...MARK, ...CONTEXT })).body as { id: string };
    const range = { text: 'at', startOffset: 24, endOffset: 26 };
    const moved = { contextBefore: 'l titolare conserva i d', contextAfter: 'i per il tempo necessario.', textHash: 'b'.repeat(64) };
    expect((await put(`highlights/${mark.id}`, range)).status).toBe(400);
    expect(await prisma.highlight.findUniqueOrThrow({ where: { id: mark.id } })).toMatchObject({ text: 'dati', ...CONTEXT });
    expect((await put(`highlights/${mark.id}`, { color: 'green' })).body).toMatchObject({ color: 'green', ...CONTEXT });
    expect((await put(`highlights/${mark.id}`, { ...range, ...moved })).body).toMatchObject({ ...range, ...moved });

    const note = (await post('annotations', { ...NOTE, ...CONTEXT })).body as { id: string };
    expect((await put(`annotations/${note.id}`, { content: 'cambiata' })).body).toMatchObject({ content: 'cambiata', ...CONTEXT });
    expect((await put(`annotations/${note.id}`, { textContext: 'at', position: 24 })).status).toBe(400);
    expect((await put(`annotations/${note.id}`, { textContext: 'at', position: 24, ...moved })).body).toMatchObject({ textContext: 'at', ...moved });
    // half an anchor, whichever half: the row stays whole
    for (const half of [{ position: null }, { textContext: null }, { textContext: null, position: 24, ...moved }, { position: 24, ...moved }]) {
      expect((await put(`annotations/${note.id}`, half)).status).toBe(400);
      expect(await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ textContext: 'at', position: 24, ...moved });
    }
    expect((await put(`annotations/${note.id}`, { textContext: null, position: null })).body).toMatchObject({ textContext: null, ...NONE });
  });

  it('leave an article’s marks as they were, whatever is sent', async () => {
    const mark = await post('highlights', { ...MARK, ...CONTEXT, normaKey: 'codice-civile--2043::art::2043' });
    expect(mark.body).toMatchObject(NONE);
    expect((await put(`highlights/${mark.body.id}`, { text: 'at', startOffset: 24, endOffset: 26 })).body).toMatchObject({ text: 'at', ...NONE });
    // a note's words with no place, which the older notes have
    expect((await post('annotations', { ...NOTE, normaKey: 'codice-civile--2043::art::2043', position: null })).status).toBe(201);
  });

  it('are refused on CONSOB and on a key that names no page; a gloss on both authorities', async () => {
    for (const key of ['consob:pagina:avviso-1::art::', 'garante_privacy:2023-03-30:112::art::']) {
      expect((await post('highlights', { ...MARK, ...CONTEXT, normaKey: key })).status).toBe(400);
      expect((await post('annotations', { normaKey: key, content: 'libera' })).status).toBe(400);
    }
    for (const normaKey of [PAGE, 'consob:pagina:avviso-1']) for (const articleId of ['', '1']) {
      const gloss = await post('article-discussions', { normaKey, articleId, title: 'Sul provvedimento', body: 'Una domanda.' });
      expect(gloss.status).toBe(400);
      expect(JSON.stringify(gloss.body)).toMatch(/non si possono ancora aprire glosse/);
    }
    expect(await stored(alice.id)).toEqual([0, 0, 0]);
    // reading is no error
    const listed = await request(app).get('/api/article-discussions').set(authHeader(alice)).query({ normaKey: PAGE, articleId: '1' });
    expect([listed.status, listed.body.data]).toEqual([200, []]);
  });

  const published = (extra: object) => ({
    dossiers: [{ title: 'Prova', items: [{ id: 'n1', type: 'norma', data: { tipo_atto: 'codice civile', numero_articolo: '2043' } }] }],
    quickNorms: [],
    annotations: [{ normaKey: PAGE, articleId: '', text: 'nota', anchorText: 'dati', startOffset: 23, ...extra }, { normaKey: PAGE, articleId: '', text: 'libera' }],
    highlights: [{ normaKey: PAGE, articleId: '', text: 'dati', color: 'yellow', startOffset: 23, ...extra }],
  });

  it('travel in a study import with their context, once', async () => {
    const env = await post('shared-environments', { title: 'Prova', category: 'civil', content: published(CONTEXT) });
    expect(env.status).toBe(201);
    const take = () => post(`shared-environments/${env.body.id}/download`, { addNotes: true, addHighlights: true }, bob);
    expect((await take()).body).toMatchObject({ notes: { added: 2, skipped: 0 }, highlights: { added: 1, skipped: 0 } });
    expect(await prisma.highlight.findFirst({ where: { userId: bob.id } })).toMatchObject({ normaKey: KEY, ...CONTEXT });
    expect(await prisma.annotation.findFirst({ where: { userId: bob.id, textContext: 'dati' } })).toMatchObject(CONTEXT);
    expect((await take()).body).toMatchObject({ notes: { added: 0, skipped: 2 }, highlights: { added: 0, skipped: 1 } });
  });

  it('are not published without their context', async () => {
    expect((await post('shared-environments', { title: 'Prova', category: 'civil', content: published({}) })).status).toBe(400);
  });

  it('leave a content read with tolerance when incomplete, and the account’s export with their context', async () => {
    const { readableContent } = await import('../src/utils/publishedContent');
    const read = JSON.stringify(readableContent({ ...published({}), highlights: [...published({}).highlights, ...published(CONTEXT).highlights] }));
    expect(read.match(/"textHash"/g)).toHaveLength(1);
    expect(read).not.toContain('"text":"nota"');
    await post('highlights', { ...MARK, ...CONTEXT });
    const account = await request(app).get('/api/auth/export').set(authHeader(alice));
    expect(account.status).toBe(200);
    expect(JSON.stringify(account.body)).toContain(CONTEXT.textHash);
  });

  it('are taken from a suggestion with their context; without it the item stays pending', async () => {
    const envId = (await createSharedEnv(alice)).id;
    const at = { normaKey: PAGE, articleId: '', anchorText: 'dati', startOffset: 23 };
    const created = await post(`shared-environments/${envId}/suggestions`, { items: [
      { itemType: 'annotation', payload: { ...at, text: 'con', ...CONTEXT } }, { itemType: 'highlight', payload: { ...at, ...CONTEXT } },
      { itemType: 'annotation', payload: { ...at, text: 'senza' } }, { itemType: 'highlight', payload: at },
      { itemType: 'annotation', payload: { ...at, startOffset: undefined, text: 'senza posto', ...CONTEXT } },
    ] }, bob);
    expect(created.status).toBe(201);
    const outcomes = [];
    for (const item of created.body.items as Array<{ id: string }>) {
      const took = await post(`shared-environments-suggestions/${created.body.id}/items/${item.id}/take`, {});
      outcomes.push([took.status, (await prisma.suggestionItem.findUniqueOrThrow({ where: { id: item.id } })).status]);
    }
    expect(outcomes.sort()).toEqual([[200, 'taken'], [200, 'taken'], [400, 'pending'], [400, 'pending'], [400, 'pending']]);
    expect(await prisma.highlight.findFirst({ where: { userId: alice.id } })).toMatchObject(CONTEXT);
    expect(await prisma.annotation.findFirst({ where: { userId: alice.id } })).toMatchObject({ content: 'con', ...CONTEXT });
  });
});
