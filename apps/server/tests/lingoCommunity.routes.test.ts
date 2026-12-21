import type { LingoCardStato } from '../src/lib/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { reviewScope } from '../src/lingo/reviewQueue';
import { deleteUserAccount } from '../src/lingo/deleteUserAccount';
import { delegated } from './delegatedHelper';

// The community's cards (T209, spec 2026-12-19-learn-community-cards-design §4.2–§4.6, §4.4b, §4.4c): the public
// list and page, votes, reports, additions to one's review, and what others' use forbids the author.

const URN = 'urn:nir:stato:regio.decreto:1942-03-16;262:2~art1453';
const notice = (versione: number) => prisma.lingoTestoVersione.findFirstOrThrow({ where: { chiave: 'PROPOSTA_SCHEDA', versione } });

async function makeCard(author: TestUser | null, stato: LingoCardStato, extra: Record<string, unknown> = {}) {
  const v2 = await notice(2);
  const proposed = stato !== 'BOZZA_PERSONALE';
  return prisma.lingoCard.create({
    data: {
      autoreId: author?.id ?? null,
      materia: 'DIRITTO_CIVILE',
      istituto: 'Risoluzione',
      domanda: 'Quando si risolve il contratto?',
      risposta: 'Per inadempimento non di scarsa importanza.',
      stato,
      propostaTestoId: proposed ? v2.id : null,
      senzaDatiPersonaliIl: proposed ? new Date() : null,
      ancore: { create: [{ normaKey: 'codice_civile', articleId: 'art_1453', urn: URN, aknFingerprint: 'a'.repeat(64), isPrimary: true }] },
      ...extra,
    },
  });
}

describe('the community’s cards', () => {
  let alice: TestUser;
  let bob: TestUser;
  let mod: TestUser;
  const as = (who: TestUser) => authHeader(who);
  const list = (who: TestUser, query = '') => request(app).get(`/api/lingo/comunita${query}`).set(as(who));
  const vote = (who: TestUser, id: string, valore: number) => request(app).put(`/api/lingo/comunita/${id}/voto`).set(as(who)).send({ valore });
  const report = (who: TestUser, id: string, body: unknown = { motivo: 'dati_personali', dettagli: 'Un nome di cliente' }) =>
    request(app).post(`/api/lingo/comunita/${id}/segnala`).set(as(who)).send(body as object);
  const add = (who: TestUser, id: string) => request(app).post(`/api/lingo/comunita/${id}/aggiungi`).set(as(who));

  beforeEach(async () => {
    alice = await createTestUser('com-alice');
    bob = await createTestUser('com-bob');
    mod = await createTestUser('com-mod');
    await prisma.user.update({ where: { id: mod.id }, data: { forumModerator: true } });
  });

  describe('reading', () => {
    it('lists proposed and validated cards, never drafts, archived or hidden ones, with author, licence and the reader’s state', async () => {
      const proposed = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      const validated = await makeCard(alice, 'VALIDATA', { formato: 'VERO_FALSO', vero: true });
      await makeCard(alice, 'BOZZA_PERSONALE');
      await makeCard(alice, 'ARCHIVIATA');
      await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'dati_personali' });
      const response = await list(bob);
      expect(response.status).toBe(200);
      expect(response.body.cards.map((c: { id: string }) => c.id).sort()).toEqual([proposed.id, validated.id].sort());
      expect(response.body.cards[0]).toMatchObject({ autore: { name: 'com-alice', identity: 'username' }, licenza: 'CC BY 4.0', punteggio: 0, mioVoto: 0, aggiunta: false, mia: false });
      expect(JSON.stringify(response.body)).not.toContain(alice.id);
    });

    it('does not name the author of a card proposed under the first notice, and gives its licence', async () => {
      const v1 = await notice(1);
      await makeCard(alice, 'VALIDATA', { propostaTestoId: v1.id });
      const [card] = (await list(bob)).body.cards;
      expect(card.autore).toMatchObject({ name: 'autore non indicato', identity: 'hidden' });
      expect(card.licenza).toBe('CC BY-SA 4.0');
    });

    it('names a deleted author «utente cancellato»', async () => {
      await makeCard(null, 'VALIDATA');
      expect((await list(bob)).body.cards[0].autore.name).toBe('utente cancellato');
    });

    it('filters by state, format and text, and orders by score', async () => {
      const one = await makeCard(alice, 'PROPOSTA_COMMUNITY', { istituto: 'Caparra' });
      const two = await makeCard(alice, 'VALIDATA', { formato: 'COMPLETAMENTO', domanda: 'La [[caparra]] confirmatoria' });
      await vote(bob, two.id, 1);
      expect((await list(bob, '?stato=proposta')).body.cards.map((c: { id: string }) => c.id)).toEqual([one.id]);
      expect((await list(bob, '?formato=COMPLETAMENTO')).body.cards.map((c: { id: string }) => c.id)).toEqual([two.id]);
      expect((await list(bob, '?q=caparra')).body.cards).toHaveLength(2);
      expect((await list(bob, '?ordine=votate')).body.cards[0]).toMatchObject({ id: two.id, punteggio: 1, mioVoto: 1 });
    });

    it('reads one public card; a hidden one only for its author and the moderators', async () => {
      const hidden = await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      const draft = await makeCard(alice, 'BOZZA_PERSONALE');
      expect((await request(app).get(`/api/lingo/comunita/${hidden.id}`).set(as(bob))).status).toBe(404);
      expect((await request(app).get(`/api/lingo/comunita/${draft.id}`).set(as(bob))).status).toBe(404);
      expect((await request(app).get(`/api/lingo/comunita/${draft.id}`).set(as(mod))).status).toBe(404);
      expect((await request(app).get(`/api/lingo/comunita/${hidden.id}`).set(as(alice))).body.nascosta).toMatchObject({ motivo: 'spam' });
      expect((await request(app).get(`/api/lingo/comunita/${hidden.id}`).set(as(mod))).status).toBe(200);
    });

    it('is closed to an exchanged token and to anyone signed out', async () => {
      const card = await makeCard(alice, 'VALIDATA');
      expect((await request(app).get('/api/lingo/comunita')).status).toBe(401);
      const asApp = await delegated(bob, 'lingo:cards:read');
      expect((await request(app).get('/api/lingo/comunita').set(asApp)).status).toBe(403);
      expect((await request(app).get(`/api/lingo/comunita/${card.id}`).set(asApp)).status).toBe(403);
      expect((await request(app).put(`/api/lingo/comunita/${card.id}/voto`).set(asApp).send({ valore: 1 })).status).toBe(403);
    });

    it('pages through the list', async () => {
      for (let i = 0; i < 3; i++) await makeCard(alice, 'VALIDATA', { istituto: `I${i}` });
      const first = await list(bob, '?limit=2');
      expect(first.body.cards).toHaveLength(2);
      expect(first.body.nextOffset).toBe(2);
      const second = await list(bob, '?limit=2&offset=2');
      expect(second.body.cards).toHaveLength(1);
      expect(second.body.nextOffset).toBeNull();
      expect(new Set([...first.body.cards, ...second.body.cards].map((c: { id: string }) => c.id)).size).toBe(3);
    });
  });

  describe('votes', () => {
    it('keeps the score as the sum of the votes, through a change, a withdrawal and an account’s deletion', async () => {
      const card = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      const carol = await createTestUser('com-carol');
      expect((await vote(bob, card.id, 1)).body).toEqual({ punteggio: 1, mioVoto: 1 });
      expect((await vote(carol, card.id, 1)).body.punteggio).toBe(2);
      expect((await vote(bob, card.id, -1)).body.punteggio).toBe(0);
      expect((await vote(bob, card.id, 0)).body.punteggio).toBe(1);
      await deleteUserAccount(carol.id);
      expect((await prisma.lingoCard.findUniqueOrThrow({ where: { id: card.id } })).punteggio).toBe(0);
    });

    it('refuses a vote on one’s own card, on a draft, on a hidden card, and a value outside ±1', async () => {
      const own = await makeCard(bob, 'VALIDATA');
      const draft = await makeCard(alice, 'BOZZA_PERSONALE');
      const hidden = await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      expect((await vote(bob, own.id, 1)).status).toBe(409);
      expect((await vote(bob, draft.id, 1)).status).toBe(404);
      expect((await vote(bob, hidden.id, 1)).status).toBe(404);
      expect((await vote(bob, (await makeCard(alice, 'VALIDATA')).id, 2)).status).toBe(400);
    });
  });

  describe('reports', () => {
    it('stores a report with a copy of the card, once per person', async () => {
      const card = await makeCard(alice, 'VALIDATA');
      expect((await report(bob, card.id)).status).toBe(201);
      const stored = await prisma.lingoSegnalazioneCard.findFirstOrThrow({ where: { cardId: card.id } });
      expect(stored).toMatchObject({ utenteId: bob.id, motivo: 'dati_personali', stato: 'pending' });
      expect(stored.testoSegnalato).toContain('Quando si risolve il contratto?');
      expect((await report(bob, card.id)).status).toBe(409);
    });

    it('refuses one’s own card, an unknown reason, and outlives the card', async () => {
      const card = await makeCard(alice, 'VALIDATA');
      expect((await report(alice, card.id)).status).toBe(409);
      expect((await report(bob, card.id, { motivo: 'antipatica' })).status).toBe(400);
      await report(bob, card.id);
      await prisma.lingoCard.delete({ where: { id: card.id } });
      expect(await prisma.lingoSegnalazioneCard.count({ where: { cardId: card.id } })).toBe(1);
    });
  });

  describe('one’s review', () => {
    const inScope = async (who: TestUser, cardId: string) =>
      (await prisma.lingoCard.count({ where: { AND: [{ id: cardId }, reviewScope(who.id, [], null)] } })) === 1;

    it('takes an added card into the review, a proposal too, and lets it go when hidden or taken out', async () => {
      const card = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      expect(await inScope(bob, card.id)).toBe(false);
      expect((await add(bob, card.id)).body).toEqual({ aggiunta: true });
      expect(await inScope(bob, card.id)).toBe(true);
      expect((await list(bob)).body.cards[0].aggiunta).toBe(true);
      await prisma.lingoCard.update({ where: { id: card.id }, data: { nascostaIl: new Date(), nascostaMotivo: 'spam' } });
      expect(await inScope(bob, card.id)).toBe(false);
      expect(await inScope(alice, card.id)).toBe(true);
      await prisma.lingoCard.update({ where: { id: card.id }, data: { nascostaIl: null, nascostaMotivo: null } });
      await request(app).delete(`/api/lingo/comunita/${card.id}/aggiungi`).set(as(bob));
      expect(await inScope(bob, card.id)).toBe(false);
    });

    it('refuses to add one’s own card, a draft or a hidden card', async () => {
      expect((await add(bob, (await makeCard(bob, 'VALIDATA')).id)).status).toBe(409);
      expect((await add(bob, (await makeCard(alice, 'BOZZA_PERSONALE')).id)).status).toBe(404);
      expect((await add(bob, (await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'spam' })).id)).status).toBe(404);
    });

    it('keeps a hidden validated card out of the subjects switched on', async () => {
      const card = await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      expect(await prisma.lingoCard.count({ where: { AND: [{ id: card.id }, reviewScope(bob.id, ['DIRITTO_CIVILE'], null)] } })).toBe(0);
    });
  });

  describe('others’ data on a card (§4.4b)', () => {
    it('refuses to withdraw a proposal someone added, and removes it without the author’s name instead', async () => {
      const card = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      await add(bob, card.id);
      const withdrawn = await request(app).post(`/api/lingo/cards/${card.id}/ritira`).set(as(alice));
      expect(withdrawn.status).toBe(409);
      expect(withdrawn.body.detail).toContain('Puoi toglierla');
      const removed = await request(app).post(`/api/lingo/cards/${card.id}/togli`).set(as(alice));
      expect(removed.body).toMatchObject({ esito: 'senza_nome' });
      expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({ autoreId: null, stato: 'PROPOSTA_COMMUNITY' });
      expect(await prisma.lingoSchedaAggiunta.count({ where: { cardId: card.id } })).toBe(1);
    });

    it('leaves a proposal someone added without the author’s name when the author removes all their contributions', async () => {
      const card = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      const alone = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      await add(bob, card.id);
      const response = await request(app).post('/api/auth/contributions/remove').set(as(alice)).send({ password: 'test-password' });
      expect(response.status).toBe(200);
      expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({ autoreId: null, stato: 'PROPOSTA_COMMUNITY' });
      expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: alone.id } })).toMatchObject({ autoreId: alice.id, stato: 'BOZZA_PERSONALE' });
    });

    it('withdraws a proposal nobody uses, clearing its declaration', async () => {
      const card = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      expect((await request(app).post(`/api/lingo/cards/${card.id}/ritira`).set(as(alice))).status).toBe(200);
      expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({ stato: 'BOZZA_PERSONALE', senzaDatiPersonaliIl: null, propostaTestoId: null });
    });
  });

  describe('proposing (§4.5)', () => {
    const propose = (id: string, body: object) => request(app).post(`/api/lingo/cards/${id}/proponi`).set(as(alice)).send(body);

    it('asks for the declaration every time and stores when it was given', async () => {
      const card = await makeCard(alice, 'BOZZA_PERSONALE');
      const v2 = await notice(2);
      expect((await propose(card.id, { accettoTestoId: v2.id })).status).toBe(400);
      expect((await propose(card.id, { accettoTestoId: v2.id, senzaDatiPersonali: false })).status).toBe(400);
      expect((await propose(card.id, { accettoTestoId: v2.id, senzaDatiPersonali: true })).status).toBe(200);
      const stored = await prisma.lingoCard.findUniqueOrThrow({ where: { id: card.id } });
      expect(stored).toMatchObject({ stato: 'PROPOSTA_COMMUNITY', propostaTestoId: v2.id });
      expect(stored.senzaDatiPersonaliIl).toBeInstanceOf(Date);
    });

    it('does not publish again a card the moderators hid', async () => {
      const card = await makeCard(alice, 'BOZZA_PERSONALE', { nascostaIl: new Date(), nascostaMotivo: 'dati_personali' });
      const response = await propose(card.id, { accettoTestoId: (await notice(2)).id, senzaDatiPersonali: true });
      expect(response.status).toBe(409);
      expect(response.body.detail).toContain('moderatori');
    });
  });

  describe('the validators and the reader', () => {
    it('gives the validators the score and the open reports, the hidden cards left out', async () => {
      await prisma.user.update({ where: { id: mod.id }, data: { lingoValidatore: true } });
      const liked = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      const plain = await makeCard(alice, 'PROPOSTA_COMMUNITY');
      await makeCard(alice, 'PROPOSTA_COMMUNITY', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      await vote(bob, liked.id, 1);
      await report(bob, plain.id);
      const queue = await request(app).get('/api/lingo/validazione/coda').set(as(mod));
      expect(queue.body.cards.map((c: { id: string; punteggio: number; segnalazioniAperte: number }) => [c.id, c.punteggio, c.segnalazioniAperte])).toEqual([
        [liked.id, 1, 0],
        [plain.id, 0, 1],
      ]);
    });

    it('refuses a validator’s vote on a hidden card, even from a queue read before', async () => {
      await prisma.user.update({ where: { id: mod.id }, data: { lingoValidatore: true } });
      const hidden = await makeCard(alice, 'PROPOSTA_COMMUNITY', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      const response = await request(app).post(`/api/lingo/validazione/${hidden.id}`).set(as(mod)).send({ giudizio: 'APPROVATA' });
      expect(response.status).toBe(404);
      expect(await prisma.lingoValidazioneCard.count({ where: { cardId: hidden.id } })).toBe(0);
    });

    it('leaves a hidden validated card out of the panel under the article', async () => {
      await makeCard(alice, 'VALIDATA', { nascostaIl: new Date(), nascostaMotivo: 'spam' });
      const shown = await makeCard(alice, 'VALIDATA');
      const panel = await request(app).get('/api/lingo/articolo').query({ urn: `https://www.normattiva.it/uri-res/N2Ls?${URN}` }).set(as(bob));
      expect(panel.status).toBe(200);
      expect(panel.body.cards.map((c: { id: string }) => c.id)).toEqual([shown.id]);
    });

    it('exports the person’s votes, reports and additions, without the card’s copy', async () => {
      const card = await makeCard(alice, 'VALIDATA');
      await vote(bob, card.id, -1);
      await report(bob, card.id);
      await add(bob, card.id);
      const { data } = (await request(app).get('/api/auth/export').set(as(bob))).body;
      expect(data.lingoVotiComunita).toEqual([expect.objectContaining({ cardId: card.id, valore: -1 })]);
      expect(data.lingoSegnalazioniCard).toEqual([expect.objectContaining({ cardId: card.id, motivo: 'dati_personali', stato: 'pending' })]);
      expect(data.lingoSegnalazioniCard[0]).not.toHaveProperty('testoSegnalato');
      expect(data.lingoSchedeAggiunte).toEqual([expect.objectContaining({ cardId: card.id })]);
    });
  });
});
