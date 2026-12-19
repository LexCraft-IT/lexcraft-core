import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';

// The community's cards, data and formats (T209, spec 2026-12-19-learn-community-cards-design §3.1, §3.2, §4.1,
// §4.6, §5): true/false and fill-in-the-blank cards, cards about a decision or about no source, and the review's
// grade decided by the check.

// The decisions' resolver is the dossier's, tested there (tests/norms/dossierDecisions.test.ts): here it answers
// from a table, so that the cards' rules are what is tested.
vi.mock('../src/norms/resolveDecisions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/norms/resolveDecisions')>();
  return {
    ...original,
    resolveDecisionReferences: vi.fn(async (references: string[]) =>
      references.map((reference) => {
        if (reference === 'Corte cost. n. 71/2020') {
          return { outcome: 'resolved', key: 'corte_costituzionale:71:2020', decision: { corte: 'corte_costituzionale', numero: 71, anno: 2020, tipo: 'sentenza', data_deposito: '2020-04-24' } };
        }
        if (reference === 'Garante, provv. n. 1/2021') return { outcome: 'resolved', key: 'garante:1:2021', measure: { autorita: 'garante' } };
        if (reference === 'Cass. giù') return { outcome: 'unavailable', detail: 'Fonte non raggiungibile: riprova più tardi.' };
        return { outcome: 'does_not_exist', detail: 'Sentenza non trovata.' };
      }),
    ),
  };
});

const API = 'http://legal-api.test';
const originalLegalApiUrl = process.env.LEGAL_API_URL;
const CC = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262';

function stubNorms() {
  nock(API).post('/parse_query').times(50).reply((_u: string, body: { query: string }) => {
    const m = /^art\. (\d+) c\.c\.$/.exec(body.query);
    return [200, m ? { parsed: { act_type: 'codice civile', article: m[1] }, recognized: true } : { parsed: null, recognized: false }];
  });
  nock(API).post('/fetch_norma_data').times(50).reply((_u: string, body: { article: string }) => [200, {
    norma_data: [{ tipo_atto: 'codice civile', tipo_atto_reale: 'regio decreto', data: '1942-03-16', numero_atto: '262', numero_articolo: body.article, allegato: '2', url: CC, urn: `${CC}:2~art${body.article}`, versione: null, data_versione: null }],
  }]);
  nock(API).post('/fetch_act_fingerprints').times(50).reply(() => [200, {
    available: true, fingerprints: { '1455': { fingerprint: 'b'.repeat(64), date: null } },
    parts: [{ name: 'CODICE CIVILE', fingerprints: { '1455': { fingerprint: 'b'.repeat(64), date: null } } }], count: 1,
  }]);
  nock(API).post('/fetch_tree').times(50).reply(() => [200, { articles: [{ allegato: '2', numero: '1455' }] }]);
}

const BASE = { materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione per inadempimento' };
const VF = { ...BASE, formato: 'VERO_FALSO', vero: false, domanda: 'Si può risolvere per un inadempimento di scarsa importanza.', risposta: 'No: art. 1455 c.c.' };
const CLOZE = { ...BASE, formato: 'COMPLETAMENTO', domanda: 'Non si risolve per un inadempimento di [[scarsa]] importanza (art. [[1455]] c.c.).' };

describe('the cards’ formats and sources', () => {
  let alice: TestUser;
  beforeAll(() => nock.activate());
  afterAll(() => nock.restore());
  beforeEach(async () => {
    process.env.LEGAL_API_URL = API;
    stubNorms();
    alice = await createTestUser('formats-alice');
  });
  afterEach(() => {
    nock.cleanAll();
    if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalLegalApiUrl;
  });

  const create = (cards: unknown[]) => request(app).post('/api/lingo/cards').set(authHeader(alice)).send({ cards });
  const createdId = async (card: unknown) => {
    const response = await create([card]);
    expect(response.status).toBe(200);
    expect(response.body.results[0]).toMatchObject({ outcome: 'created' });
    return response.body.results[0].id as string;
  };

  it('creates a card about an institute alone, with no source and no call to the sources', async () => {
    const id = await createdId({ ...BASE, domanda: 'Che cos’è la risoluzione?', risposta: 'Lo scioglimento del contratto.' });
    const card = await prisma.lingoCard.findUniqueOrThrow({ where: { id }, include: { ancore: true, sentenze: true } });
    expect(card).toMatchObject({ formato: 'DOMANDA_RISPOSTA', vero: null });
    expect(card.ancore).toEqual([]);
    expect(card.sentenze).toEqual([]);
  });

  it('creates a true/false card with its truth, and refuses one without it or a question card with one', async () => {
    const id = await createdId(VF);
    expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id } })).toMatchObject({ formato: 'VERO_FALSO', vero: false });
    const refused = await create([{ ...VF, vero: undefined }, { ...BASE, domanda: 'D', risposta: 'R', vero: true }]);
    expect(refused.body.results.map((r: { outcome: string }) => r.outcome)).toEqual(['refused', 'refused']);
    expect(refused.body.results[0].detail).toContain('dice se l’affermazione è vera');
  });

  it('fills a fill-in-the-blank card’s answer from its gaps, and refuses a text without gaps', async () => {
    const id = await createdId(CLOZE);
    expect((await prisma.lingoCard.findUniqueOrThrow({ where: { id } })).risposta).toBe('Non si risolve per un inadempimento di scarsa importanza (art. 1455 c.c.).');
    const refused = await create([{ ...CLOZE, domanda: 'Nessuna lacuna qui.' }]);
    expect(refused.body.results[0]).toMatchObject({ outcome: 'refused' });
    expect(refused.body.results[0].detail).toContain('almeno una lacuna');
  });

  it('anchors a card to a decision, with its key and citation, and refuses a measure or a decision not found', async () => {
    const id = await createdId({ ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Corte cost. n. 71/2020' }, { riferimento: 'Corte cost. n. 71/2020' }] });
    const card = await prisma.lingoCard.findUniqueOrThrow({ where: { id }, include: { ancore: true, sentenze: true } });
    expect(card.ancore).toEqual([]);
    expect(card.sentenze).toEqual([expect.objectContaining({ decisionKey: 'corte_costituzionale:71:2020', etichetta: expect.stringContaining('71') })]);
    const refused = await create([
      { ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Garante, provv. n. 1/2021' }] },
      { ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Cass. inesistente' }] },
    ]);
    expect(refused.body.results[0].detail).toContain('non a provvedimenti');
    expect(refused.body.results[1].detail).toContain('Sentenza non trovata');
  });

  it('answers 503 when the only source asked is down, and creates nothing', async () => {
    const response = await create([{ ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Cass. giù' }] }]);
    expect(response.status).toBe(503);
    expect(await prisma.lingoCard.count({ where: { autoreId: alice.id } })).toBe(0);
  });

  it('serialises the new fields and replaces the decisions on an edit', async () => {
    const id = await createdId({ ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Corte cost. n. 71/2020' }] });
    const read = await request(app).get(`/api/lingo/cards/${id}`).set(authHeader(alice));
    expect(read.body).toMatchObject({ formato: 'DOMANDA_RISPOSTA', vero: null, nascosta: null, sentenze: [{ decisionKey: 'corte_costituzionale:71:2020' }] });
    const edited = await request(app).patch(`/api/lingo/cards/${id}`).set(authHeader(alice)).send({ ...VF });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ formato: 'VERO_FALSO', vero: false, sentenze: [], ancore: [] });
  });

  it('keeps a card’s decisions through the trash', async () => {
    const id = await createdId({ ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Corte cost. n. 71/2020' }] });
    const trashed = await request(app).post('/api/lingo/cards/trash').set(authHeader(alice)).send({ cardIds: [id] });
    expect(trashed.status).toBe(200);
    const item = await prisma.trashEntry.findFirstOrThrow({ where: { userId: alice.id } });
    const restored = await request(app).post(`/api/trash/${item.id}/restore`).set(authHeader(alice));
    expect(restored.status).toBeLessThan(300);
    expect((await prisma.lingoCardSentenza.findMany({ where: { cardId: id } })).map((s) => s.decisionKey)).toEqual(['corte_costituzionale:71:2020']);
  });

  it('counts decisions in the references a call may check', async () => {
    const refs = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ riferimento: `art. ${from + i} c.c.` }));
    const decisions = Array.from({ length: 5 }, (_, i) => ({ riferimento: `Cass. civ. ${i + 1}/2024` }));
    const response = await create([{ ...BASE, domanda: 'D', risposta: 'R', ancore: refs(10, 1000), sentenze: decisions }, { ...BASE, domanda: 'D', risposta: 'R', ancore: refs(6, 2000) }]);
    expect(response.status).toBe(400);
  });

  it('exports a card’s decisions with the card', async () => {
    const id = await createdId({ ...BASE, domanda: 'D', risposta: 'R', sentenze: [{ riferimento: 'Corte cost. n. 71/2020' }] });
    const exported = await request(app).get('/api/auth/export').set(authHeader(alice));
    expect(exported.status).toBe(200);
    const card = exported.body.data.lingoCards.find((c: { id: string }) => c.id === id);
    expect(card.sentenze).toEqual([expect.objectContaining({ decisionKey: 'corte_costituzionale:71:2020' })]);
  });

  it('builds the short lessons from question-and-answer cards only', async () => {
    await prisma.lingoPreferenzeStudio.create({ data: { utenteId: alice.id, materieComunita: ['DIRITTO_CIVILE'] } });
    for (let i = 0; i < 6; i++) {
      await prisma.lingoCard.create({ data: { autoreId: alice.id, ...BASE, istituto: `I${i}`, formato: 'VERO_FALSO', vero: true, domanda: `D${i}`, risposta: `R${i}`, stato: 'VALIDATA' } });
    }
    const response = await request(app).post('/api/lingo/lezioni').set(authHeader(alice)).send({ materia: 'DIRITTO_CIVILE' });
    expect(response.status).toBe(409);
    expect(response.body.detail).toContain('ne hai 0');
  });

  describe('the review of a checkable card (§5)', () => {
    const grade = (body: unknown) => request(app).post('/api/lingo/srs/revisioni').set(authHeader(alice)).send(body);

    it('grades a wrong true/false answer «Di nuovo», whatever was sent, and records it', async () => {
      const cardId = await createdId(VF);
      const response = await grade({ cardId, rating: 4, risposta: { vero: true } });
      expect(response.status).toBe(200);
      expect(response.body.esito).toEqual({ esatta: false });
      expect(await prisma.lingoRevisioneSRS.findFirstOrThrow({ where: { cardId } })).toMatchObject({ rating: 1, esatta: false });
    });

    it('takes the person’s 2–4 for a right answer and refuses 1', async () => {
      const cardId = await createdId(VF);
      expect((await grade({ cardId, rating: 1, risposta: { vero: false } })).status).toBe(400);
      const response = await grade({ cardId, rating: 3, risposta: { vero: false } });
      expect(response.status).toBe(200);
      expect(await prisma.lingoRevisioneSRS.findFirstOrThrow({ where: { cardId } })).toMatchObject({ rating: 3, esatta: true });
    });

    it('checks each gap of a fill-in-the-blank card', async () => {
      const cardId = await createdId(CLOZE);
      expect((await grade({ cardId, rating: 3, risposta: { lacune: ['scarsa'] } })).status).toBe(400);
      const response = await grade({ cardId, rating: 3, risposta: { lacune: ['Scarsa', '1453'] } });
      expect(response.body.esito).toEqual({ esatta: false, lacune: [true, false] });
      expect(await prisma.lingoRevisioneSRS.findFirstOrThrow({ where: { cardId } })).toMatchObject({ rating: 1, esatta: false });
    });

    it('keeps whether the answer was right through the trash', async () => {
      const cardId = await createdId(VF);
      await grade({ cardId, rating: 3, risposta: { vero: false } });
      await request(app).post('/api/lingo/cards/trash').set(authHeader(alice)).send({ cardIds: [cardId] });
      const item = await prisma.trashEntry.findFirstOrThrow({ where: { userId: alice.id } });
      expect((await request(app).post(`/api/trash/${item.id}/restore`).set(authHeader(alice))).status).toBeLessThan(300);
      expect(await prisma.lingoRevisioneSRS.findFirstOrThrow({ where: { cardId } })).toMatchObject({ rating: 3, esatta: true });
    });

    it('refuses an answer for a question card and a missing one for a checkable card', async () => {
      const question = await createdId({ ...BASE, domanda: 'D', risposta: 'R' });
      expect((await grade({ cardId: question, rating: 3, risposta: { vero: true } })).status).toBe(400);
      const response = await grade({ cardId: question, rating: 3 });
      expect(response.status).toBe(200);
      expect(await prisma.lingoRevisioneSRS.findFirstOrThrow({ where: { cardId: question } })).toMatchObject({ rating: 3, esatta: null });
      const vf = await createdId(VF);
      expect((await grade({ cardId: vf, rating: 3 })).status).toBe(400);
      expect((await grade({ cardId: vf, rating: 3, risposta: { lacune: ['x'] } })).status).toBe(400);
    });
  });
});
