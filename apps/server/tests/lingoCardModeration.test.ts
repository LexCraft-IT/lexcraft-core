import { beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { sweepCommunity } from '../src/forum/sweep';

// The moderation of Learn's community cards (T209, spec 2026-12-19-learn-community-cards-design §4.7): the Forum's
// moderators decide on reported cards, hide them and show them again; every act is logged; the reports' copies and
// words go by the Forum's retention.

async function card(author: TestUser, materia: 'DIRITTO_CIVILE' | 'DIRITTO_PENALE' = 'DIRITTO_CIVILE') {
  return prisma.lingoCard.create({
    data: { autoreId: author.id, materia, istituto: 'Risoluzione', domanda: 'D', risposta: 'R', stato: 'VALIDATA', senzaDatiPersonaliIl: new Date() },
  });
}

describe('moderating the community’s cards', () => {
  let alice: TestUser;
  let bob: TestUser;
  let mod: TestUser;
  let penalista: TestUser;
  const as = (who: TestUser) => authHeader(who);
  const report = (who: TestUser, cardId: string) =>
    request(app).post(`/api/lingo/comunita/${cardId}/segnala`).set(as(who)).send({ motivo: 'dati_personali', dettagli: 'Nome del cliente' });
  const queue = (who: TestUser, status = 'pending') => request(app).get(`/api/moderation/card-reports?status=${status}`).set(as(who));
  const resolve = (who: TestUser, cardId: string, body: object) => request(app).post(`/api/moderation/card-reports/${cardId}/resolve`).set(as(who)).send(body);
  const moderate = (who: TestUser, cardId: string, body: object) => request(app).patch(`/api/moderation/cards/${cardId}`).set(as(who)).send(body);

  beforeEach(async () => {
    alice = await createTestUser('mc-alice');
    bob = await createTestUser('mc-bob');
    mod = await createTestUser('mc-mod');
    penalista = await createTestUser('mc-pen');
    await prisma.user.update({ where: { id: mod.id }, data: { forumModerator: true } });
    await prisma.forumSubjectRole.create({ data: { userId: penalista.id, materia: 'DIRITTO_PENALE', role: 'moderator' } });
  });

  it('shows the reported cards to the moderators of their subject, never the reporter', async () => {
    const civil = await card(alice);
    const penal = await card(alice, 'DIRITTO_PENALE');
    await report(bob, civil.id);
    await report(bob, penal.id);
    expect((await queue(bob)).status).toBe(403);
    const all = await queue(mod);
    expect(all.body.data.map((g: { cardId: string }) => g.cardId)).toEqual([civil.id, penal.id]);
    expect(all.body.data[0].reports[0]).toMatchObject({ motivo: 'dati_personali', dettagli: 'Nome del cliente', testoSegnalato: expect.stringContaining('Risoluzione') });
    expect(JSON.stringify(all.body)).not.toContain(bob.id);
    expect((await queue(penalista)).body.data.map((g: { cardId: string }) => g.cardId)).toEqual([penal.id]);
    expect((await resolve(penalista, civil.id, { action: 'dismiss', reason: 'Non mia' })).status).toBe(403);
  });

  it('hides a card on a report, closes the reports and logs the act; the card leaves the public list', async () => {
    const reported = await card(alice);
    await report(bob, reported.id);
    expect((await resolve(mod, reported.id, { action: 'hide', reason: 'Contiene un nome' })).status).toBe(400);
    const done = await resolve(mod, reported.id, { action: 'hide', category: 'dati_personali', reason: 'Contiene un nome' });
    expect(done.body).toEqual({ closed: 1, status: 'resolved' });
    expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: reported.id } })).toMatchObject({ nascostaMotivo: 'dati_personali' });
    expect(await prisma.forumModerationLog.findFirst({ where: { targetKind: 'card', targetId: reported.id, action: 'hide' } })).not.toBeNull();
    expect((await request(app).get('/api/lingo/comunita').set(as(bob))).body.cards).toEqual([]);
    expect((await resolve(mod, reported.id, { action: 'dismiss', reason: 'Di nuovo' })).status).toBe(404);
  });

  it('only dismisses the reports of a card gone for good', async () => {
    const gone = await card(alice);
    await report(bob, gone.id);
    await prisma.lingoCard.delete({ where: { id: gone.id } });
    expect((await queue(mod)).body.data[0]).toMatchObject({ cardId: gone.id, deleted: true, card: null });
    expect((await resolve(mod, gone.id, { action: 'hide', category: 'spam', reason: 'Spam' })).status).toBe(409);
    expect((await resolve(mod, gone.id, { action: 'dismiss', reason: 'Non c’è più' })).body).toEqual({ closed: 1, status: 'dismissed' });
  });

  it('shows a hidden card again, with a reason, and refuses what is already so', async () => {
    const hidden = await card(alice);
    expect((await moderate(mod, hidden.id, { hidden: true, category: 'spam', reason: 'Pubblicità' })).status).toBe(200);
    expect((await moderate(mod, hidden.id, { hidden: true, category: 'spam', reason: 'Ancora' })).status).toBe(409);
    expect((await moderate(bob, hidden.id, { hidden: false, reason: 'Lo mostro io' })).status).toBe(403);
    const shown = await moderate(mod, hidden.id, { hidden: false, reason: 'Era un errore' });
    expect(shown.body.nascosta).toBeNull();
    expect(await prisma.forumModerationLog.count({ where: { targetKind: 'card', targetId: hidden.id } })).toBe(2);
  });

  it('keeps a subject’s moderator to their subject, a card gone for good to the whole Community’s', async () => {
    const civil = await card(alice);
    expect((await moderate(penalista, civil.id, { hidden: true, category: 'spam', reason: 'Pubblicità' })).status).toBe(403);
    await report(bob, civil.id);
    await prisma.lingoCard.delete({ where: { id: civil.id } });
    expect((await resolve(penalista, civil.id, { action: 'dismiss', reason: 'Non c’è più' })).status).toBe(403);
  });

  it('never hides or reads a private draft nobody reported, and shows a withdrawn hidden card again without its text', async () => {
    const draft = await prisma.lingoCard.create({ data: { autoreId: alice.id, materia: 'DIRITTO_CIVILE', istituto: 'Privata', domanda: 'D', risposta: 'R' } });
    expect((await moderate(mod, draft.id, { hidden: true, category: 'spam', reason: 'Pubblicità' })).status).toBe(404);
    const withdrawn = await prisma.lingoCard.create({ data: { autoreId: alice.id, materia: 'DIRITTO_CIVILE', istituto: 'Ritirata', domanda: 'D', risposta: 'R', nascostaIl: new Date(), nascostaMotivo: 'spam' } });
    const shown = await moderate(mod, withdrawn.id, { hidden: false, reason: 'Era un errore' });
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual({ id: withdrawn.id, nascosta: null });
  });

  it('erases a closed report’s copy after 90 days and its words after 12 months', async () => {
    const reported = await card(alice);
    await report(bob, reported.id);
    await resolve(mod, reported.id, { action: 'dismiss', reason: 'Va bene così' });
    const closedAt = (await prisma.lingoSegnalazioneCard.findFirstOrThrow({ where: { cardId: reported.id } })).risoltaIl!;
    await sweepCommunity(new Date(closedAt.getTime() + 91 * 86_400_000));
    expect(await prisma.lingoSegnalazioneCard.findFirstOrThrow({ where: { cardId: reported.id } })).toMatchObject({
      testoSegnalato: null, dettagli: 'Nome del cliente', notaRisoluzione: 'Va bene così',
    });
    await sweepCommunity(new Date(closedAt.getTime() + 366 * 86_400_000));
    expect(await prisma.lingoSegnalazioneCard.findFirstOrThrow({ where: { cardId: reported.id } })).toMatchObject({
      dettagli: null, notaRisoluzione: null, motivo: 'dati_personali', stato: 'dismissed',
    });
  });
});
