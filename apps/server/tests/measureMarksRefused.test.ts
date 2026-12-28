import { beforeEach, describe, expect, it } from 'vitest';
import { app, authHeader, communityLicenceForNewUsers, createSharedEnv, createTestUser, prisma, request, type TestUser } from './helpers';

// No note, highlight or gloss is stored on a measure of an authority until its context and its text's fingerprint have
// columns (design 2026-12-28-marks-on-every-act §4): written, brought by a study import, taken from the Forum.
communityLicenceForNewUsers();

const PAGE = 'garante_privacy:docweb:9990001';
const KEYS = [PAGE, 'garante_privacy:2023-03-30:112', 'consob:pagina:avviso-1'];
const SAID = /non si possono ancora salvare/;

describe('marks on a measure', () => {
  let alice: TestUser;
  let bob: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('measure-marks-alice');
    bob = await createTestUser('measure-marks-bob');
  });
  const stored = async (userId: string) => [
    await prisma.annotation.count({ where: { userId } }), await prisma.highlight.count({ where: { userId } }), await prisma.articleThread.count({ where: { userId } }),
  ];

  it.each(KEYS)('are refused with a sentence on %s, and nothing is stored', async (key) => {
    const answers = [
      await request(app).post('/api/highlights').set(authHeader(alice)).send({ normaKey: `${key}::art::`, text: 'dati', color: 'yellow', startOffset: 3, endOffset: 7 }),
      await request(app).post('/api/annotations').set(authHeader(alice)).send({ normaKey: `${key}::art::`, content: 'libera' }),
      await request(app).post('/api/annotations').set(authHeader(alice)).send({ normaKey: `${key}::art::`, content: 'ancorata', textContext: 'dati', position: 3 }),
      // with an article id the key would be taken for an article's
      await request(app).post('/api/article-discussions').set(authHeader(alice)).send({ normaKey: key, articleId: '1', title: 'Sul provvedimento', body: 'Una domanda.' }),
      await request(app).post('/api/article-discussions').set(authHeader(alice)).send({ normaKey: key, articleId: '', title: 'Sul provvedimento', body: 'Una domanda.' }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).toMatch(SAID);
    }
    expect(await stored(alice.id)).toEqual([0, 0, 0]);
  });

  it('are none when read, not an error', async () => {
    const listed = await request(app).get('/api/article-discussions').set(authHeader(alice)).query({ normaKey: PAGE, articleId: '1' });
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual([]);
    const marks = await request(app).get('/api/highlights').set(authHeader(alice)).query({ normaKeyPrefix: PAGE });
    expect([marks.status, marks.body]).toEqual([200, []]);
  });

  it('leave a study import, counted, and the rest goes in', async () => {
    const other = { normaKey: 'codice-civile--2043', articleId: '2043' };
    const content = {
      dossiers: [{ title: 'Prova', items: [{ id: 'n1', type: 'norma', data: { tipo_atto: 'codice civile', numero_articolo: '2043' } }] }],
      quickNorms: [],
      annotations: [{ normaKey: PAGE, articleId: '', text: 'sul provvedimento' }, { ...other, text: 'sul 2043' }],
      highlights: [{ normaKey: PAGE, articleId: '', text: 'dati', color: 'yellow', startOffset: 3 }, { ...other, text: 'fatto', color: 'yellow', startOffset: 3 }],
    };
    const env = await request(app).post('/api/shared-environments').set(authHeader(alice)).send({ title: 'Prova', category: 'civil', content });
    expect(env.status).toBe(201);
    const res = await request(app).post(`/api/shared-environments/${env.body.id}/download`).set(authHeader(bob)).send({ addNotes: true, addHighlights: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ notes: { added: 1, skipped: 1 }, highlights: { added: 1, skipped: 1 } });
    expect(await stored(bob.id)).toEqual([1, 1, 0]);
  });

  it('keep a suggestion pending when taken', async () => {
    const envId = (await createSharedEnv(alice)).id;
    const created = await request(app).post(`/api/shared-environments/${envId}/suggestions`).set(authHeader(bob)).send({ items: [
      { itemType: 'annotation', payload: { normaKey: PAGE, articleId: '', text: 'Nota proposta' } },
      { itemType: 'highlight', payload: { normaKey: PAGE, articleId: '', anchorText: 'dati', startOffset: 3 } },
    ] });
    expect(created.status).toBe(201);
    for (const item of created.body.items as Array<{ id: string }>) {
      const took = await request(app).post(`/api/shared-environments-suggestions/${created.body.id}/items/${item.id}/take`).set(authHeader(alice));
      expect(took.status).toBe(400);
      expect(JSON.stringify(took.body)).toMatch(SAID);
      expect((await prisma.suggestionItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('pending');
    }
    expect(await stored(alice.id)).toEqual([0, 0, 0]);
  });
});
