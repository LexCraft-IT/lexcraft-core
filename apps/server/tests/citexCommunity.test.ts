import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { SourceUnavailable } from '../src/norms/resolveReference';
import { FORGET_BACKOFF } from '../src/citex/community';

const DEFAULT_BACKOFF = [...FORGET_BACKOFF.ms];
import { app, authHeader, createTestUser, prisma, request, type TestUser, communityLicenceForNewUsers } from './helpers';

// The Forum's licence is not this file's subject: everyone it makes has accepted it (T209).
communityLicenceForNewUsers();

/**
 * Glosse and replies are handed to citex when they are written and taken back when they leave (spec
 * docs/superpowers/specs/2026-12-17-citex-everywhere-design.md §5): the Python API's two internal routes, called after
 * the commit, never failing the write, never logging a text. The Python API is replaced by a recorder here.
 */
const api = vi.hoisted(() => ({
  calls: [] as { path: string; body: Record<string, unknown> }[], down: false,
  events: [] as string[], delays: {} as Record<string, number>, failures: 0,
}));

vi.mock('../src/norms/resolveReference', async (original) => ({
  ...(await original<typeof import('../src/norms/resolveReference')>()),
  postLegalApi: vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (!path.startsWith('/citations_')) throw new Error(`unexpected call to ${path}`);
    api.calls.push({ path, body });
    api.events.push(`start ${path}`);
    if (api.delays[path]) await new Promise((resolve) => setTimeout(resolve, api.delays[path]));
    api.events.push(`end ${path}`);
    if (api.failures > 0) {
      api.failures -= 1;
      throw new (await import('../src/norms/resolveReference')).SourceUnavailable('down');
    }
    if (api.down) throw new (await import('../src/norms/resolveReference')).SourceUnavailable('down');
    return path === '/citations_register'
      ? { status: 200, data: { sha256: sha(String(body.text)) } }
      : { status: 200, data: { forgotten: true } };
  }),
}));

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const registered = () => api.calls.filter((c) => c.path === '/citations_register').map((c) => c.body.text);
const forgotten = () => api.calls.filter((c) => c.path === '/citations_forget').map((c) => c.body.sha256);
/** The calls are made in the background, after the answer. */
const settled = async (calls: number) => vi.waitFor(() => expect(api.calls.length).toBeGreaterThanOrEqual(calls));
const quiet = () => new Promise((resolve) => setTimeout(resolve, 50));

const ARTICLE = { normaKey: 'codice-civile--art-1453', articleId: '1453' };
const GLOSSA = 'Secondo me vale l’art. 2043 c.c.';
const REPLY = 'Concordo, vedi anche l’art. 1218 c.c.';

describe('citex on the glosse and the replies', () => {
  let alice: TestUser;
  let bob: TestUser;
  let owner: TestUser;
  const as = (user: TestUser) => authHeader(user);

  beforeEach(async () => {
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    api.calls.length = 0;
    api.events.length = 0;
    api.delays = {};
    api.failures = 0;
    api.down = false;
    FORGET_BACKOFF.ms = [0, 0, 0];
    alice = await createTestUser('citex-alice');
    bob = await createTestUser('citex-bob');
    owner = await createTestUser('citex-owner');
    await prisma.user.update({ where: { id: owner.id }, data: { isAdmin: true } });
  });

  async function glossa(author: TestUser, body = GLOSSA) {
    const res = await request(app).post('/api/article-discussions').set(as(author)).send({ ...ARTICLE, title: 'Titolo della glossa', body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }
  async function reply(author: TestUser, threadId: string, body = REPLY, parentId?: string) {
    const res = await request(app).post(`/api/article-discussions/${threadId}/comments`).set(as(author)).send({ body, parentId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }
  const hideThread = (id: string) =>
    request(app).patch(`/api/moderation/threads/${id}`).set(as(owner)).send({ hidden: true, category: 'offensivo', reason: 'Prova' });
  const showThread = (id: string) =>
    request(app).patch(`/api/moderation/threads/${id}`).set(as(owner)).send({ hidden: false, reason: 'Ripristino' });
  const hideReply = (id: string) =>
    request(app).patch(`/api/moderation/comments/${id}`).set(as(owner)).send({ hidden: true, category: 'offensivo', reason: 'Prova' });
  const showReply = (id: string) =>
    request(app).patch(`/api/moderation/comments/${id}`).set(as(owner)).send({ hidden: false, reason: 'Ripristino' });

  it('registers a glossa and a reply when they are written', async () => {
    const threadId = await glossa(alice);
    await settled(1);
    expect(api.calls[0]).toEqual({ path: '/citations_register', body: { text: GLOSSA } });
    await reply(bob, threadId);
    await settled(2);
    expect(registered()).toEqual([GLOSSA, REPLY]);
  });

  it('registers nothing for a write that fails', async () => {
    const threadId = await glossa(alice);
    await settled(1);
    api.calls.length = 0;
    expect((await request(app).post(`/api/article-discussions/${threadId}/comments`).set(as(bob)).send({ body: '' })).status).toBe(400);
    expect((await request(app).post('/api/article-discussions').set(as(alice)).send({ ...ARTICLE, body: 'x' })).status).toBe(400);
    await quiet();
    expect(api.calls).toEqual([]);
  });

  it('forgets the old text and registers the new one when an edit changes it, and does nothing when it does not', async () => {
    const threadId = await glossa(alice);
    const replyId = await reply(bob, threadId);
    await settled(2);
    api.calls.length = 0;

    const edited = await request(app).patch(`/api/article-discussions/${threadId}`).set(as(alice)).send({ body: 'Ripensandoci, art. 2059 c.c.' });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    await settled(2);
    expect(forgotten()).toEqual([sha(GLOSSA)]);
    expect(registered()).toEqual(['Ripensandoci, art. 2059 c.c.']);
    // Forgetting goes first: the old text never outlives the new one's registration.
    expect(api.calls.map((c) => c.path)).toEqual(['/citations_forget', '/citations_register']);

    api.calls.length = 0;
    expect((await request(app).patch(`/api/article-discussions/${threadId}`).set(as(alice)).send({ title: 'Un altro titolo' })).status).toBe(200);
    expect((await request(app).patch(`/api/article-discussions/${threadId}`).set(as(alice)).send({ body: 'Ripensandoci, art. 2059 c.c.' })).status).toBe(200);
    expect((await request(app).patch(`/api/article-discussion-comments/${replyId}`).set(as(bob)).send({ body: REPLY })).status).toBe(200);
    await quiet();
    expect(api.calls).toEqual([]);

    expect((await request(app).patch(`/api/article-discussion-comments/${replyId}`).set(as(bob)).send({ body: 'Ho cambiato idea' })).status).toBe(200);
    await settled(2);
    expect([forgotten(), registered()]).toEqual([[sha(REPLY)], ['Ho cambiato idea']]);
  });

  it('forgets the old text of a reply edited under a hidden glossa and registers nothing, and reads the new one when the glossa is shown', async () => {
    const threadId = await glossa(alice);
    const replyId = await reply(bob, threadId, 'Prima della modifica');
    await settled(2);
    expect((await hideThread(threadId)).status).toBe(200);
    await settled(4);
    api.calls.length = 0;
    const edited = await request(app).patch(`/api/article-discussion-comments/${replyId}`).set(as(bob)).send({ body: 'Dopo la modifica' });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    await settled(1);
    await quiet();
    expect(forgotten()).toEqual([sha('Prima della modifica')]);
    expect(registered()).toEqual([]);
    api.calls.length = 0;
    expect((await showThread(threadId)).status).toBe(200);
    await settled(2);
    expect(registered().sort()).toEqual([GLOSSA, 'Dopo la modifica'].sort());
  });

  it('forgets what the author deletes: a glossa and its own replies, or only the text of one emptied', async () => {
    const alone = await glossa(alice, 'Da sola');
    await reply(alice, alone, 'Mi rispondo');
    const answered = await glossa(alice, 'Con risposte');
    const answer = await reply(bob, answered, 'Risposta di Bob');
    await settled(4);
    api.calls.length = 0;

    expect((await request(app).delete(`/api/article-discussions/${alone}`).set(as(alice))).body).toEqual({ outcome: 'deleted' });
    await settled(2);
    expect(forgotten().sort()).toEqual([sha('Da sola'), sha('Mi rispondo')].sort());

    api.calls.length = 0;
    expect((await request(app).delete(`/api/article-discussions/${answered}`).set(as(alice))).body).toEqual({ outcome: 'emptied' });
    await settled(1);
    await quiet();
    expect(forgotten()).toEqual([sha('Con risposte')]);                    // Bob's reply stays public

    api.calls.length = 0;
    expect((await request(app).delete(`/api/article-discussion-comments/${answer}`).set(as(bob))).body).toEqual({ outcome: 'deleted' });
    await settled(1);
    expect(forgotten()).toEqual([sha('Risposta di Bob')]);
  });

  it('forgets a text a failed deletion did not remove: nothing', async () => {
    const threadId = await glossa(alice);
    await settled(1);
    api.calls.length = 0;
    expect((await request(app).delete(`/api/article-discussions/${threadId}`).set(as(bob))).status).toBe(403);
    await quiet();
    expect(api.calls).toEqual([]);
  });

  it('forgets every text under a glossa a moderator hides and reads the visible ones again when it is shown', async () => {
    const threadId = await glossa(alice);
    const first = await reply(bob, threadId, 'Prima risposta');
    await reply(bob, threadId, 'Seconda risposta');
    await settled(3);
    expect((await hideReply(first)).status).toBe(200);
    await settled(4);
    expect(forgotten()).toEqual([sha('Prima risposta')]);
    api.calls.length = 0;

    expect((await hideThread(threadId)).status).toBe(200);
    await settled(3);
    expect(forgotten().sort()).toEqual([sha(GLOSSA), sha('Prima risposta'), sha('Seconda risposta')].sort());

    api.calls.length = 0;
    expect((await showThread(threadId)).status).toBe(200);
    await settled(2);
    await quiet();
    expect(registered().sort()).toEqual([GLOSSA, 'Seconda risposta'].sort());       // the hidden reply stays hidden

    // A reply shown again under a hidden glossa is not public.
    api.calls.length = 0;
    await hideThread(threadId);
    await settled(3);
    api.calls.length = 0;
    expect((await showReply(first)).status).toBe(200);
    await quiet();
    expect(api.calls).toEqual([]);
    await showThread(threadId);
    await settled(3);
    expect(registered().sort()).toEqual([GLOSSA, 'Prima risposta', 'Seconda risposta'].sort());
  });

  it('forgets what a report’s «hide» decision hides, and what an administrator empties', async () => {
    const threadId = await glossa(alice);
    const replyId = await reply(bob, threadId, 'Testo segnalato');
    await settled(2);
    api.calls.length = 0;
    expect((await request(app).post(`/api/article-discussion-comments/${replyId}/report`).set(as(alice)).send({ reason: 'spam' })).status).toBe(204);
    const resolved = await request(app).post(`/api/moderation/reports/comment/${replyId}/resolve`).set(as(owner))
      .send({ action: 'hide', category: 'spam', reason: 'Spam' });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    await settled(1);
    expect(forgotten()).toEqual([sha('Testo segnalato')]);

    // A glossa whose author is gone, emptied by an administrator on that person’s request.
    const orphan = await glossa(bob, 'Di una persona che se n’è andata');
    await prisma.articleThread.update({ where: { id: orphan }, data: { userId: null } });
    await settled(2);
    api.calls.length = 0;
    const emptied = await request(app).post(`/api/moderation/thread/${orphan}/empty`).set(as(owner)).send({ reason: 'Richiesta di cancellazione' });
    expect(emptied.status, JSON.stringify(emptied.body)).toBe(200);
    await settled(1);
    expect(forgotten()).toEqual([sha('Di una persona che se n’è andata')]);
  });

  it('reads a reply again when the owners uphold the appeal against its hiding', async () => {
    const profile = await request(app).put('/api/forum/profile').set(as(bob))
      .send({ identity: 'real_name', realName: 'Roberto Neri', qualification: 'avvocato', materie: ['DIRITTO_CIVILE'] });
    expect(profile.status, JSON.stringify(profile.body)).toBe(200);
    const threadId = await glossa(alice);
    const replyId = await reply(bob, threadId, 'Era una citazione');
    await settled(2);
    expect((await hideReply(replyId)).status).toBe(200);
    const appeal = await request(app).post('/api/forum/appeals').set(as(bob)).send({ kind: 'comment', itemId: replyId, text: 'Citavo una sentenza.' });
    expect(appeal.status, JSON.stringify(appeal.body)).toBe(201);
    await settled(3);
    api.calls.length = 0;
    const decided = await request(app).post(`/api/moderation/appeals/${appeal.body.id}/decide`).set(as(owner)).send({ action: 'uphold', reason: 'Era una citazione' });
    expect(decided.body).toEqual({ status: 'upheld' });
    await settled(1);
    expect(registered()).toEqual(['Era una citazione']);
  });

  it('forgets everything «togli i miei contributi» removes, after it has committed', async () => {
    const alone = await glossa(alice, 'Sola');
    await reply(alice, alone, 'Mia risposta');
    const answered = await glossa(alice, 'Con risposta di Bob');
    await reply(bob, answered, 'Risposta di Bob');
    await settled(4);
    api.calls.length = 0;
    const res = await request(app).post('/api/auth/contributions/remove').set(as(alice)).send({ password: 'test-password' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await settled(3);
    expect(forgotten().sort()).toEqual([sha('Sola'), sha('Mia risposta'), sha('Con risposta di Bob')].sort());
    expect(registered()).toEqual([]);
  });

  it('never fails a write when the Python API is down, and logs the outcome without the text', async () => {
    api.down = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const threadId = await glossa(alice, 'Testo riservatissimo dello studio');
      await settled(1);
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      expect((await request(app).patch(`/api/article-discussions/${threadId}`).set(as(alice)).send({ body: 'Altro testo riservato' })).status).toBe(200);
      await vi.waitFor(() => expect(warn.mock.calls.length).toBeGreaterThanOrEqual(3));
      const written = JSON.stringify(warn.mock.calls);
      expect(written).not.toMatch(/riservat/i);
      expect(written).toContain('[citex]');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the calls themselves', () => {
  beforeEach(() => {
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    api.calls.length = 0;
    api.events.length = 0;
    api.delays = {};
    api.failures = 0;
    api.down = false;
    FORGET_BACKOFF.ms = [0, 0, 0];
  });

  it('try a forget again up to three times, wait as long as the backoff says, and log the outcome once without the text', async () => {
    const { forgetCitations } = await import('../src/citex/community');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.down = true;
    expect(await forgetCitations('Testo da dimenticare')).toBe('failed');
    expect(api.calls.map((c) => c.path)).toEqual(Array(4).fill('/citations_forget'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).toContain('4 attempts');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/dimenticare/);

    // It stops at the first answer: a failure that clears is not logged at all.
    warn.mockClear();
    api.calls.length = 0;
    const { postLegalApi } = await import('../src/norms/resolveReference');
    vi.mocked(postLegalApi).mockImplementationOnce(async (path, body) => {
      api.calls.push({ path, body: body as Record<string, unknown> });
      throw new SourceUnavailable('down');
    });
    api.down = false;
    expect(await forgetCitations('Testo da dimenticare')).toBe('forgotten');
    expect(api.calls).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('wait 1 s, 5 s and 30 s by default', async () => {
    expect(DEFAULT_BACKOFF).toEqual([1_000, 5_000, 30_000]);
    FORGET_BACKOFF.ms = DEFAULT_BACKOFF;
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { forgetCitations } = await import('../src/citex/community');
      api.down = true;
      const done = forgetCitations('Testo');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(api.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(api.calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.calls).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(api.calls).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(await done).toBe('failed');
      expect(api.calls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('say the SHA-256 of the UTF-8 bytes, in lower-case hexadecimal', async () => {
    const { citationsFingerprint, forgetCitations, registerCitations } = await import('../src/citex/community');
    const text = 'Perché l’art. 7 — è «così»: 😀';
    expect(citationsFingerprint(text)).toBe(sha(text));
    expect(citationsFingerprint(text)).toMatch(/^[0-9a-f]{64}$/);
    expect(await registerCitations(text)).toBe('registered');
    expect(await forgetCitations(text)).toBe('forgotten');
    expect(api.calls.at(-1)).toEqual({ path: '/citations_forget', body: { sha256: citationsFingerprint(text) } });
  });

  it('reach the Python API in the order they were asked for the same text, and do not make other texts wait', async () => {
    const { forgetCitations, registerCitations } = await import('../src/citex/community');
    api.delays = { '/citations_register': 40, '/citations_forget': 20 };
    // Created, deleted and written again in quick succession: three requests that cross on the way.
    const first = registerCitations('Testo A');
    const second = forgetCitations('Testo A');
    const third = registerCitations('Testo A');
    const other = registerCitations('Testo B');
    await vi.waitFor(() => expect(api.events.filter((e) => e === 'start /citations_register')).toHaveLength(2));
    expect(api.events.slice(0, 2)).toEqual(['start /citations_register', 'start /citations_register']);   // A and B side by side
    expect(await Promise.all([first, second, third, other])).toEqual(['registered', 'forgotten', 'registered', 'registered']);
    const ofA = api.calls.filter((c) => c.body.text === 'Testo A' || c.body.sha256 === sha('Testo A')).map((c) => c.path);
    expect(ofA).toEqual(['/citations_register', '/citations_forget', '/citations_register']);
    // Never two calls of the same text at once.
    let running = 0;
    for (const event of api.events.filter((e) => !e.includes('Testo B'))) running += event.startsWith('start') ? 1 : -1;
    expect(running).toBe(0);
  });

  it('keep a forget’s retries in the text’s chain: a register waits for them', async () => {
    const { forgetCitations, registerCitations } = await import('../src/citex/community');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.failures = 4;                                                     // the forget and its three retries
    const forgetting = forgetCitations('Testo C');
    const registering = registerCitations('Testo C');
    expect(await forgetting).toBe('failed');
    expect(await registering).toBe('registered');
    expect(api.calls.map((c) => c.path)).toEqual([...Array(4).fill('/citations_forget'), '/citations_register']);
    warn.mockRestore();
  });

  it('are no-ops while CITEX_COMMUNITY_CALLS is off, which is how the suite runs', async () => {
    const { forgetCitations, registerCitations } = await import('../src/citex/community');
    process.env.CITEX_COMMUNITY_CALLS = 'off';
    expect([await registerCitations('x'), await forgetCitations('x')]).toEqual(['skipped', 'skipped']);
    expect(api.calls).toEqual([]);
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    expect(await registerCitations('x')).toBe('registered');
  });

  it('send nothing for an empty text and never throw', async () => {
    const { forgetCitations, registerCitations } = await import('../src/citex/community');
    expect([await registerCitations(''), await forgetCitations('')]).toEqual(['skipped', 'skipped']);
    expect(api.calls).toEqual([]);
    api.down = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect([await registerCitations('x'), await forgetCitations('x')]).toEqual(['failed', 'failed']);
    warn.mockRestore();
    expect(SourceUnavailable).toBeDefined();
  });

  it('collect a write’s effects and ask for them once: forgets first, and a text both forgotten and registered stays', async () => {
    const { CitationEffects } = await import('../src/citex/community');
    const effects = new CitationEffects();
    effects.replace('prima', 'dopo');
    effects.replace('stesso', 'stesso');
    effects.forget('torna');
    effects.register('torna');
    effects.forget('');
    effects.register(null);
    await effects.flush();
    expect(api.calls.map((c) => [c.path, c.body])).toEqual([
      ['/citations_forget', { sha256: sha('prima') }],
      ['/citations_register', { text: 'dopo' }],
      ['/citations_register', { text: 'torna' }],
    ]);
    await effects.flush();
    expect(api.calls).toHaveLength(3);                                      // nothing left to ask
  });
});
