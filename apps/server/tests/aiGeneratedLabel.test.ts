import { beforeEach, describe, expect, it } from 'vitest';
import type { LingoGiudizio } from '../src/lib/db';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { buildExercises } from '../src/lingo/lessons';
import { trashLingoCards, restoreTrashEntry } from '../src/trash/trash';

// «Generata con l'IA» and the validation's numbers (spec 2026-12-23-ai-generated-label-design §1–§3).

const URN = 'urn:nir:stato:regio.decreto:1942-03-16;262:2~art1453';

describe('the AI label and the validation’s numbers', () => {
  let alice: TestUser;
  let bob: TestUser;
  let judge: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('ai-alice');
    bob = await createTestUser('ai-bob');
    judge = await createTestUser('ai-judge');
    await prisma.user.update({ where: { id: judge.id }, data: { lingoValidatore: true } });
  });
  const get = (who: TestUser, url: string) => request(app).get(url).set(authHeader(who));
  const makeCard = (extra: Record<string, unknown> = {}) =>
    prisma.lingoCard.create({
      data: {
        autoreId: alice.id, materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione', domanda: 'Quando?', risposta: 'Se grave.', stato: 'PROPOSTA_COMMUNITY', generataConIa: true,
        ancore: { create: [{ normaKey: 'codice_civile', articleId: 'art_1453', urn: URN, aknFingerprint: 'a'.repeat(64), isPrimary: true }] },
        ...extra,
      },
    });
  const votes = async (cardId: string, ...giudizi: LingoGiudizio[]) => {
    for (const [i, giudizio] of giudizi.entries()) {
      const voter = await createTestUser(`ai-voter-${i}`);
      await prisma.lingoValidazioneCard.create({ data: { cardId, utenteId: voter.id, giudizio, motivazione: 'Il motivo riservato' } });
    }
  };

  it('counts the votes with the stored threshold on the public list and page, and names nobody', async () => {
    const card = await makeCard();
    await votes(card.id, 'APPROVATA', 'MIGLIORABILE');
    await prisma.lingoImpostazione.upsert({ where: { chiave: 'SOGLIA_APPROVAZIONI' }, create: { chiave: 'SOGLIA_APPROVAZIONI', valore: 3 }, update: { valore: 3 } });
    const expected = { generataConIa: true, validazione: { favorevoli: 1, soglia: 3, migliorabili: 1, errate: 0 }, punteggio: 0 };
    const list = await get(bob, '/api/lingo/comunita');
    expect(list.body.cards).toMatchObject([expected]);
    expect(JSON.stringify(list.body)).not.toMatch(/ai-voter|motivo riservato/);
    expect((await get(bob, `/api/lingo/comunita/${card.id}`)).body).toMatchObject(expected);
  });

  it('labels the card in the validators’ queue, with no count of the votes', async () => {
    const card = await makeCard();
    await votes(card.id, 'APPROVATA');
    const [queued] = (await get(judge, '/api/lingo/validazione/coda')).body.cards;
    expect(queued).toMatchObject({ id: card.id, generataConIa: true });
    expect(queued).not.toHaveProperty('validazione');
    expect(queued).not.toHaveProperty('approvazioni');
  });

  it('keeps the label once validated, under the article and in the review of who studies it', async () => {
    const card = await makeCard({ stato: 'VALIDATA' });
    await votes(card.id, 'APPROVATA', 'APPROVATA');
    const validazione = { favorevoli: 2, soglia: 2, migliorabili: 0, errate: 0 };
    expect((await get(bob, `/api/lingo/articolo?urn=${encodeURIComponent(URN)}`)).body.cards).toMatchObject([{ comunita: true, generataConIa: true, approvazioni: 2, validazione }]);
    await prisma.lingoSchedaAggiunta.create({ data: { utenteId: bob.id, cardId: card.id } });
    expect((await get(bob, '/api/lingo/srs/sessione')).body.cards).toMatchObject([{ id: card.id, comunita: true, generataConIa: true, validazione }]);
  });

  it('the author reads both on their own card, and cannot set or clear the label', async () => {
    const card = await makeCard();
    expect((await get(alice, `/api/lingo/cards/${card.id}`)).body).toMatchObject({ generataConIa: true, validazione: { favorevoli: 0, soglia: 2 } });
    const draft = await makeCard({ stato: 'BOZZA_PERSONALE' });
    expect((await get(alice, `/api/lingo/cards/${draft.id}`)).body.validazione).toBeNull();
    const body = { materia: 'DIRITTO_CIVILE', istituto: 'X', domanda: 'X?', risposta: 'X.', ancore: [] };
    const patch = (extra: object) => request(app).patch(`/api/lingo/cards/${draft.id}`).set(authHeader(alice)).send({ ...body, ...extra });
    expect((await patch({ generataConIa: false })).status).toBe(400);
    expect((await patch({})).body.generataConIa).toBe(true);
  });

  it('survives the trash, and travels in the account’s export', async () => {
    const draft = await makeCard({ stato: 'BOZZA_PERSONALE' });
    const { trashId } = await trashLingoCards(alice.id, [draft.id], { clientId: null, clientName: null, grantId: null });
    await restoreTrashEntry(alice.id, trashId!);
    expect((await prisma.lingoCard.findUniqueOrThrow({ where: { id: draft.id } })).generataConIa).toBe(true);
    const exported = await get(alice, '/api/auth/export');
    expect(JSON.stringify(exported.body)).toContain('"generataConIa":true');
  });

  it('marks a lesson’s exercise built on such a card, and no other', () => {
    const cards = ['uno', 'due', 'tre', 'quattro', 'cinque'].map((word, i) => ({ domanda: `Domanda ${word}?`, risposta: `Risposta ${word} abbastanza lunga`, istituto: word, norma: null, generataConIa: i === 0 }));
    for (let round = 0; round < 20; round++) {
      for (const exercise of buildExercises(cards)) {
        if (exercise.tipo === 'abbina') continue;
        const built = exercise.domanda === cards[0].domanda || (exercise.tipo === 'vero-falso' && exercise.affermazione === cards[0].risposta);
        expect(exercise.generataConIa ?? false).toBe(built);
      }
    }
  });

  it('a published dossier: only an administrator labels it, and a new version keeps the label', async () => {
    const content = { dossiers: [], quickNorms: [], customAliases: [], annotations: [], highlights: [] };
    const published = await request(app).post('/api/shared-environments').set(authHeader(alice)).send({ title: 'Un dossier', category: 'civil', content });
    expect(published.body.aiGenerated).toBe(false);
    const id = published.body.id as string;
    const label = (who: TestUser, body: object) => request(app).put(`/api/admin/shared-environments/${id}/ai-generated`).set(authHeader(who)).send(body);
    expect((await label(alice, { aiGenerated: true })).status).toBe(403);
    await prisma.user.update({ where: { id: judge.id }, data: { isAdmin: true } });
    expect((await label(judge, { aiGenerated: 'si' })).status).toBe(400);
    expect((await label(judge, { aiGenerated: true })).body).toEqual({ id, aiGenerated: true });
    expect((await get(bob, `/api/shared-environments/${id}`)).body.aiGenerated).toBe(true);
    const next = await request(app).put(`/api/shared-environments/${id}`).set(authHeader(alice)).send({ content, versionMode: 'coexist' });
    expect(next.body).toMatchObject({ aiGenerated: true });
    expect(next.body.id).not.toBe(id);
    expect((await request(app).put('/api/admin/shared-environments/nessuno/ai-generated').set(authHeader(judge)).send({ aiGenerated: true })).status).toBe(404);
  });

  it('the newsroom’s AI dossiers are signed with its profile’s name, as its cards are; nobody else’s profile is shown', async () => {
    const profile = (who: TestUser, pseudonym: string) =>
      request(app).put('/api/forum/profile').set(authHeader(who)).send({ identity: 'pseudonym', pseudonym, qualification: 'altro', materie: [] });
    expect((await profile(alice, 'LexCraft')).status).toBe(400);
    await prisma.user.update({ where: { id: judge.id }, data: { isAdmin: true, lingoValidatore: false } });
    expect((await profile(judge, 'LexCraft')).status).toBe(400);
    await prisma.forumProfile.create({ data: { userId: judge.id, identity: 'pseudonym', pseudonym: 'LexCraft', qualification: 'altro', materie: [] } });
    expect((await profile(alice, 'aquila')).status).toBe(200);

    const item = (userId: string, title: string, aiGenerated: boolean) =>
      prisma.sharedEnvironment.create({ data: { userId, title, aiGenerated, category: 'civil', tags: [], content: { dossiers: [], quickNorms: [], annotations: [], highlights: [] } } });
    const desk = await item(judge.id, 'Della redazione', true);
    await item(judge.id, 'Dell’amministratore', false);
    await item(alice.id, 'Di Alice', true);
    const list = await get(bob, '/api/shared-environments');
    expect(Object.fromEntries(list.body.data.map((d: { title: string; user: object }) => [d.title, d.user]))).toEqual({
      'Della redazione': { id: judge.id, username: 'LexCraft' },
      'Dell’amministratore': { id: judge.id, username: 'ai-judge' },
      'Di Alice': { id: alice.id, username: 'ai-alice' },
    });
    expect((await get(bob, `/api/shared-environments/${desk.id}`)).body.user).toEqual({ id: judge.id, username: 'LexCraft' });
    expect(JSON.stringify(list.body)).not.toMatch(/aquila|isAdmin|forumProfile/);
  });
});
