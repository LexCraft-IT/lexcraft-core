import { beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';

// The Forum's licence accepted once per version (T209, plan C4, `src/forum/licence.ts`): a glossa, a reply or a
// comment asks for the current CONTRIBUTO_COMMUNITY the first time, and keeps the version it was written under.

const GLOSSA = {
  normaKey: 'codice-civile--art-2043', articleId: '2043', articleLabel: '2043', version: 'vigente',
  title: 'Come si applica questa norma?', body: 'Vorrei confrontarmi su questo articolo.',
};
const current = () => prisma.lingoTestoVersione.findFirstOrThrow({ where: { chiave: 'CONTRIBUTO_COMMUNITY' }, orderBy: { versione: 'desc' } });

describe('the Forum’s licence', () => {
  let alice: TestUser;
  let bob: TestUser;
  const post = (who: TestUser, body: object) => request(app).post('/api/article-discussions').set(authHeader(who)).send(body);
  const reply = (who: TestUser, threadId: string, body: object) => request(app).post(`/api/article-discussions/${threadId}/comments`).set(authHeader(who)).send(body);

  beforeEach(async () => {
    alice = await createTestUser('lic-alice');
    bob = await createTestUser('lic-bob');
  });

  it('asks for the current text before a first glossa, writes nothing, then keeps the version', async () => {
    const text = await current();
    expect(text.corpo).toContain('(CC BY 4.0,');
    const asked = await post(alice, GLOSSA);
    expect(asked.status).toBe(409);
    expect(asked.body.richiedeTesto).toMatchObject({ id: text.id, chiave: 'CONTRIBUTO_COMMUNITY', versione: text.versione, corpo: text.corpo });
    expect(await prisma.articleThread.count()).toBe(0);
    const written = await post(alice, { ...GLOSSA, accettoTestoId: text.id });
    expect(written.status).toBe(201);
    expect((await prisma.articleThread.findUniqueOrThrow({ where: { id: written.body.id } })).licenceTextId).toBe(text.id);
    // Accepted once: the next glossa needs no id.
    const again = await post(alice, GLOSSA);
    expect(again.status).toBe(201);
    expect(await prisma.lingoAccettazioneTesto.count({ where: { utenteId: alice.id } })).toBe(1);
  });

  it('asks a replier too, and keeps the version on the reply', async () => {
    const text = await current();
    const threadId = (await post(alice, { ...GLOSSA, accettoTestoId: text.id })).body.id as string;
    expect((await reply(bob, threadId, { body: 'Condivido.' })).status).toBe(409);
    // A refused reply writes nothing: no reply, no notification, no acceptance.
    expect(await prisma.articleComment.count()).toBe(0);
    expect(await prisma.forumNotification.count()).toBe(0);
    expect(await prisma.lingoAccettazioneTesto.count({ where: { utenteId: bob.id } })).toBe(0);
    const written = await reply(bob, threadId, { body: 'Condivido.', accettoTestoId: text.id });
    expect(written.status).toBe(201);
    expect((await prisma.articleComment.findUniqueOrThrow({ where: { id: written.body.id } })).licenceTextId).toBe(text.id);
  });

  it('refuses a superseded or unknown id with the current text, and asks again after a new version', async () => {
    const v = await current();
    expect((await post(alice, { ...GLOSSA, accettoTestoId: 'no-such-version' })).status).toBe(409);
    await post(alice, { ...GLOSSA, accettoTestoId: v.id });
    const next = await prisma.lingoTestoVersione.create({ data: { chiave: 'CONTRIBUTO_COMMUNITY', versione: v.versione + 1, titolo: 'T', corpo: 'C', conferma: 'Ok', azione: 'Pubblica' } });
    const stale = await post(alice, { ...GLOSSA, accettoTestoId: v.id });
    expect(stale.status).toBe(409);
    expect(stale.body.richiedeTesto.id).toBe(next.id);
    // A superseded id records no acceptance of anything.
    expect(await prisma.lingoAccettazioneTesto.count({ where: { utenteId: alice.id, testoId: next.id } })).toBe(0);
    expect(await prisma.lingoAccettazioneTesto.count({ where: { utenteId: alice.id } })).toBe(1);
  });

  it('leaves what was published before as it was, and asks nothing for an edit', async () => {
    const old = await prisma.articleThread.create({ data: { ...GLOSSA, version: 'vigente', userId: alice.id } });
    const edited = await request(app).patch(`/api/article-discussions/${old.id}`).set(authHeader(alice)).send({ body: 'Testo nuovo della glossa.' });
    expect(edited.status).toBe(200);
    expect((await prisma.articleThread.findUniqueOrThrow({ where: { id: old.id } })).licenceTextId).toBeNull();
  });

  it('gives the daily point back when the text must be accepted', async () => {
    for (let i = 0; i < 12; i++) expect((await post(bob, GLOSSA)).status).toBe(409);
    expect((await post(bob, { ...GLOSSA, accettoTestoId: (await current()).id })).status).toBe(201);
  });
});
