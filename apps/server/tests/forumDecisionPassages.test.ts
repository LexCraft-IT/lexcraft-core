import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser, communityLicenceForNewUsers } from './helpers';
import { checkThreadPassage, passageLands } from '../src/forum/passageCheck';
import { isPassageWithheld } from '../src/forum/views';

// Shared passages of court decisions (spec docs/superpowers/specs/2026-12-21-decision-passages-design.md): the short
// glossa, its label, the feed's «Passaggi delle sentenze», and the server's check of the quotation (D7).

communityLicenceForNewUsers();
beforeAll(() => nock.activate());
afterAll(() => nock.restore());

const API = 'http://legal-api.test';
const KEY = 'cassazione:civile:12345:2024';
const MOTIVAZIONE = 'La Corte osserva quanto segue. Va enunciato il seguente principio di diritto: il termine decorre dalla notifica. Le spese seguono la soccombenza.';
const QUOTE = 'il termine decorre dalla notifica';
const START = MOTIVAZIONE.indexOf(QUOTE);
const PASSAGE = { quote: QUOTE, start: START, prefix: MOTIVAZIONE.slice(START - 32, START), suffix: MOTIVAZIONE.slice(START + QUOTE.length, START + QUOTE.length + 32) };
const found = (motivazione: string) => ({
  esito: 'trovata', identita: { corte: 'cassazione', archivio: 'civile', numero: 12345, anno: 2024 }, attributi: {},
  testo: { epigrafe: null, motivazione, dispositivo: null },
});

describe('passageLands: the web panel’s rule', () => {
  const at = (projection: string, quote: string, start: number, prefix = '', suffix = '') => passageLands(projection, { quote, start, prefix, suffix });

  it('finds the words at their offset, or moved with only whitespace changed', () => {
    expect(at(MOTIVAZIONE, QUOTE, START)).toBe(true);
    expect(at(`Premessa. ${MOTIVAZIONE}`, QUOTE, START)).toBe(true);
    expect(at(MOTIVAZIONE.replace('decorre dalla', 'decorre  dalla'), QUOTE, START)).toBe(true);
  });

  it('does not find words changed, obscured or empty', () => {
    expect(at(MOTIVAZIONE.replace('notifica', 'comunicazione'), QUOTE, START)).toBe(false);
    expect(at(MOTIVAZIONE, '   ', 0)).toBe(false);
  });

  it('among repeated words, takes the one whose context agrees, and none on a tie', () => {
    const text = 'prima parte: la regola vale. seconda parte: la regola vale.';
    expect(at(text, 'la regola vale', 99, 'seconda parte: ', '.')).toBe(true);
    expect(at(text, 'la regola vale', 99, '', '')).toBe(false);
  });
});

describe('isPassageWithheld with the server’s check (D7)', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  const base = { targetKind: 'decision', passageQuote: 'parole', passageReleasedAt: null, userId: 'author', passageCheck: null, passageCheckedAt: null };
  const reader = { id: 'reader', isAdmin: false };
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  it('shows a quotation found in the last seven days, withholds every other', () => {
    expect(isPassageWithheld(base, reader, now)).toBe(true);
    expect(isPassageWithheld({ ...base, passageCheck: 'present', passageCheckedAt: daysAgo(1) }, reader, now)).toBe(false);
    expect(isPassageWithheld({ ...base, passageCheck: 'present', passageCheckedAt: daysAgo(7) }, reader, now)).toBe(false);
    expect(isPassageWithheld({ ...base, passageCheck: 'present', passageCheckedAt: daysAgo(7.01) }, reader, now)).toBe(true);
    expect(isPassageWithheld({ ...base, passageCheck: 'gone', passageCheckedAt: daysAgo(0) }, reader, now)).toBe(true);
    expect(isPassageWithheld({ ...base, passageCheck: 'unread', passageCheckedAt: daysAgo(0) }, reader, now)).toBe(true);
  });

  it('keeps the author, the admins and an admin’s release as they were', () => {
    expect(isPassageWithheld(base, { id: 'author', isAdmin: false }, now)).toBe(false);
    expect(isPassageWithheld(base, { id: 'x', isAdmin: true }, now)).toBe(false);
    expect(isPassageWithheld({ ...base, passageReleasedAt: daysAgo(30) }, reader, now)).toBe(false);
    expect(isPassageWithheld({ ...base, targetKind: 'article' }, reader, now)).toBe(false);
  });
});

describe('shared passages of a decision', () => {
  let alice: TestUser;
  let bob: TestUser;
  const originalApi = process.env.LEGAL_API_URL;

  beforeEach(async () => {
    alice = await createTestUser('passages-alice');
    bob = await createTestUser('passages-bob');
  });

  afterEach(() => {
    nock.cleanAll();
    process.env.PASSAGE_CHECKS = 'off';
    if (originalApi === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalApi;
  });

  const share = (user: TestUser, extra: Record<string, unknown> = {}) =>
    request(app).post('/api/article-discussions').set(authHeader(user)).send({ normaKey: KEY, articleId: '', passage: PASSAGE, ...extra });
  const feed = (user: TestUser, query: Record<string, string> = {}) =>
    request(app).get('/api/article-discussions/feed').set(authHeader(user)).query(query);

  describe('the short glossa', () => {
    it('takes a decision’s passage with a label and no words of the author’s, or one line', async () => {
      const bare = await share(alice, { label: 'massima' });
      expect(bare.status).toBe(201);
      expect(bare.body).toMatchObject({ title: '', body: '', passageLabel: 'massima' });
      const line = await share(alice, { label: 'principio', body: 'Utile per i termini di impugnazione.' });
      expect(line.status).toBe(201);
      expect(line.body).toMatchObject({ body: 'Utile per i termini di impugnazione.', passageLabel: 'principio' });
      const unlabelled = await share(alice);
      expect(unlabelled.status).toBe(201);
      expect(unlabelled.body.passageLabel).toBeNull();
    });

    it('refuses what is not a decision’s passage, a bad label and a line of one or two characters', async () => {
      expect((await share(alice, { label: 'massima', passage: undefined, title: 'Una domanda', body: 'Che ne pensate?' })).status).toBe(400);
      expect((await share(alice, { label: 'altro' })).status).toBe(400);
      expect((await share(alice, { body: 'ok' })).status).toBe(400);
      const onArticle = await request(app).post('/api/article-discussions').set(authHeader(alice)).send({
        normaKey: 'codice_civile', articleId: '2043', passage: { quote: 'qualunque fatto', start: 0, prefix: '', suffix: '' }, label: 'utile',
      });
      expect(onArticle.status).toBe(400);
      const emptyOnArticle = await request(app).post('/api/article-discussions').set(authHeader(alice)).send({
        normaKey: 'codice_civile', articleId: '2043', passage: { quote: 'qualunque fatto', start: 0, prefix: '', suffix: '' },
      });
      expect(emptyOnArticle.status).toBe(400);
    });

    it('lets its author change the label and empty the line, and only there', async () => {
      const created = (await share(alice, { label: 'utile', body: 'Una riga.' })).body;
      const edited = await request(app).patch(`/api/article-discussions/${created.id}`).set(authHeader(alice))
        .send({ label: 'massima', body: '' });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.body).toMatchObject({ passageLabel: 'massima', body: '' });
      expect(edited.body.editedAt).not.toBeNull();
      const cleared = await request(app).patch(`/api/article-discussions/${created.id}`).set(authHeader(alice)).send({ label: null });
      expect(cleared.body.passageLabel).toBeNull();

      const general = (await request(app).post('/api/article-discussions').set(authHeader(alice)).send({
        normaKey: KEY, articleId: '', title: 'Una domanda', body: 'Che ne pensate?',
      })).body;
      const noLabel = await request(app).patch(`/api/article-discussions/${general.id}`).set(authHeader(alice)).send({ label: 'utile' });
      expect(noLabel.status).toBe(400);
      const noBody = await request(app).patch(`/api/article-discussions/${general.id}`).set(authHeader(alice)).send({ body: '' });
      expect(noBody.status).toBe(400);
    });

    it('is refused by the database with a label or a check off a decision’s passage', async () => {
      const general = (await request(app).post('/api/article-discussions').set(authHeader(alice)).send({
        normaKey: KEY, articleId: '', title: 'Una domanda', body: 'Che ne pensate?',
      })).body;
      await expect(prisma.articleThread.update({ where: { id: general.id }, data: { passageLabel: 'massima' } })).rejects.toThrow();
      await expect(prisma.articleThread.update({ where: { id: general.id }, data: { passageCheck: 'present', passageCheckedAt: new Date() } })).rejects.toThrow();
      const shared = (await share(alice)).body;
      await expect(prisma.articleThread.update({ where: { id: shared.id }, data: { passageLabel: 'altro' } })).rejects.toThrow();
      await expect(prisma.articleThread.update({ where: { id: shared.id }, data: { passageCheck: 'present' } })).rejects.toThrow();
    });

    it('loses its label when its author empties it', async () => {
      const created = (await share(alice, { label: 'massima' })).body;
      await request(app).post(`/api/article-discussions/${created.id}/comments`).set(authHeader(bob)).send({ body: 'Una risposta.' });
      const emptied = await request(app).delete(`/api/article-discussions/${created.id}`).set(authHeader(alice));
      expect(emptied.status).toBeLessThan(300);
      expect(await prisma.articleThread.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ body: '', passageLabel: null });
    });

    it('gives the reader’s panel the label, the line and the votes', async () => {
      await share(alice, { label: 'massima', body: 'Una riga.' });
      const listed = await request(app).get('/api/article-discussions/passages').set(authHeader(bob)).query({ normaKey: KEY, articleId: '' });
      expect(listed.status).toBe(200);
      expect(listed.body.data[0]).toMatchObject({ label: 'massima', excerpt: 'Una riga.', score: 0 });
    });
  });

  describe('the feed’s «Passaggi delle sentenze»', () => {
    it('lists the decisions’ glosse with a passage, the most voted first, by label', async () => {
      const massima = (await share(alice, { label: 'massima' })).body;
      const utile = (await share(alice, { label: 'utile' })).body;
      await request(app).post('/api/article-discussions').set(authHeader(alice)).send({ normaKey: KEY, articleId: '', title: 'Senza passo', body: 'Una domanda.' });
      await request(app).post(`/api/article-discussions/${massima.id}/vote`).set(authHeader(bob));

      const all = await feed(bob, { passages: 'true' });
      expect(all.status).toBe(200);
      expect(all.body.data.map((row: { id: string }) => row.id)).toEqual([massima.id, utile.id]);
      expect(all.body.data[0]).toMatchObject({ passageLabel: 'massima', passage: { quote: null, start: START, withheld: true } });

      const recent = await feed(bob, { passages: 'true', sort: 'recent' });
      expect(recent.body.data.map((row: { id: string }) => row.id)).toEqual([utile.id, massima.id]);
      const byLabel = await feed(bob, { passages: 'true', label: 'massima' });
      expect(byLabel.body.data.map((row: { id: string }) => row.id)).toEqual([massima.id]);
    });

    it('refuses a label without the passages, and the passages of an article', async () => {
      expect((await feed(bob, { label: 'massima' })).status).toBe(400);
      expect((await feed(bob, { passages: 'true', kind: 'article' })).status).toBe(400);
      expect((await feed(bob, { passages: 'maybe' })).status).toBe(400);
      expect((await feed(bob, { passages: 'false' })).status).toBe(400);
    });

    it('shows the quotation to others while the last check found it', async () => {
      const shared = (await share(alice, { label: 'massima' })).body;
      await prisma.articleThread.update({ where: { id: shared.id }, data: { passageCheck: 'present', passageCheckedAt: new Date() } });
      const row = (await feed(bob, { passages: 'true' })).body.data[0];
      expect(row.passage).toEqual({ quote: QUOTE, start: START, withheld: false });
      const thread = await request(app).get(`/api/article-discussions/${shared.id}`).set(authHeader(bob));
      expect(thread.body).toMatchObject({ passageWithheld: false, passageLabel: 'massima', passage: { quote: QUOTE } });

      await prisma.articleThread.update({ where: { id: shared.id }, data: { passageCheck: 'gone', passageCheckedAt: new Date() } });
      expect((await feed(bob, { passages: 'true' })).body.data[0].passage).toEqual({ quote: null, start: START, withheld: true });
    });
  });

  describe('the check against the decision’s text', () => {
    const check = async (answer: () => [number, unknown]) => {
      process.env.LEGAL_API_URL = API;
      // Shared with the checks off, so that only the call below reads the decision.
      const shared = (await prisma.articleThread.findFirst({ where: { userId: alice.id } }))
        ?? (await prisma.articleThread.findUniqueOrThrow({ where: { id: (await share(alice)).body.id } }));
      process.env.PASSAGE_CHECKS = 'on';
      nock(API).post('/fetch_decision').reply(answer);
      const outcome = await checkThreadPassage(shared.id);
      const row = await prisma.articleThread.findUniqueOrThrow({ where: { id: shared.id } });
      return { outcome, row };
    };

    it('stores «present» when the words are in the text', async () => {
      const { outcome, row } = await check(() => [200, found(MOTIVAZIONE)]);
      expect(outcome).toBe('present');
      expect(row.passageCheck).toBe('present');
      expect(row.passageCheckedAt).not.toBeNull();
    });

    it('stores «gone» when the court changed the words or no longer has the decision', async () => {
      expect((await check(() => [200, found(MOTIVAZIONE.replace('notifica', 'XXX'))])).outcome).toBe('gone');
      expect((await check(() => [404, { esito: 'non_trovata' }])).outcome).toBe('gone');
    });

    it('stores «unread» when the source does not answer, which withholds as «gone» does', async () => {
      const { outcome, row } = await check(() => [502, { detail: 'down' }]);
      expect(outcome).toBe('unread');
      expect(row.passageCheck).toBe('unread');
    });

    it('asks the Python API for the decision of the key, and does nothing when off', async () => {
      process.env.LEGAL_API_URL = API;
      const shared = (await share(alice)).body;
      process.env.PASSAGE_CHECKS = 'off';
      expect(await checkThreadPassage(shared.id)).toBeNull();
      process.env.PASSAGE_CHECKS = 'on';
      let asked: unknown = null;
      nock(API).post('/fetch_decision').reply((_uri: string, body: unknown) => { asked = body; return [200, found(MOTIVAZIONE)]; });
      await checkThreadPassage(shared.id);
      expect(asked).toEqual({ corte: 'cassazione', archivio: 'civile', numero: 12345, anno: 2024 });
    });

    it('never overwrites the finding of a check begun later', async () => {
      process.env.LEGAL_API_URL = API;
      const shared = (await share(alice)).body;
      const later = new Date();
      await prisma.articleThread.update({ where: { id: shared.id }, data: { passageCheck: 'gone', passageCheckedAt: later } });
      process.env.PASSAGE_CHECKS = 'on';
      nock(API).post('/fetch_decision').reply(() => [200, found(MOTIVAZIONE)]);
      await checkThreadPassage(shared.id, () => new Date(later.getTime() - 1000));
      expect(await prisma.articleThread.findUniqueOrThrow({ where: { id: shared.id } })).toMatchObject({ passageCheck: 'gone', passageCheckedAt: later });
    });

    it('runs after a passage is shared, never for a glossa without one', async () => {
      process.env.LEGAL_API_URL = API;
      process.env.PASSAGE_CHECKS = 'on';
      nock(API).post('/fetch_decision').times(5).reply(() => [200, found(MOTIVAZIONE)]);
      const shared = (await share(alice, { label: 'massima' })).body;
      const general = (await request(app).post('/api/article-discussions').set(authHeader(alice)).send({
        normaKey: KEY, articleId: '', title: 'Una domanda', body: 'Che ne pensate?',
      })).body;
      await expect.poll(async () => (await prisma.articleThread.findUniqueOrThrow({ where: { id: shared.id } })).passageCheck).toBe('present');
      expect((await prisma.articleThread.findUniqueOrThrow({ where: { id: general.id } })).passageCheck).toBeNull();
    });
  });
});
