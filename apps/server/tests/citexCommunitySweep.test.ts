import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { SourceUnavailable } from '../src/norms/resolveReference';
import { maybeSweepCommunityCitations, publicFingerprints, resetNight, sweepCommunityCitations } from '../src/citex/communitySweep';
import { prisma as serverPrisma } from '../src/lib/prisma';
import { createTestUser, prisma } from './helpers';

/** The nightly comparison: exactly the public texts' fingerprints, once, whole, and never a text in the log. */
const api = vi.hoisted(() => ({
  calls: [] as { path: string; body: { sha256s: string[]; complete: boolean } }[],
  answer: { status: 200, data: { kept: 3, forgotten: 2 } } as { status: number; data: Record<string, unknown> } | 'down',
}));

vi.mock('../src/norms/resolveReference', async (original) => ({
  ...(await original<typeof import('../src/norms/resolveReference')>()),
  postLegalApi: vi.fn(async (path: string, body: { sha256s: string[]; complete: boolean }) => {
    api.calls.push({ path, body });
    if (api.answer === 'down') throw new (await import('../src/norms/resolveReference')).SourceUnavailable('down');
    return api.answer;
  }),
}));

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const ARTICLE = { normaKey: 'codice-civile--art-1453', articleId: '1453' };

async function seed() {
  const user = await createTestUser('citex-sweep');
  const thread = (body: string, extra: Record<string, unknown> = {}) =>
    prisma.articleThread.create({ data: { ...ARTICLE, title: 'T', body, userId: user.id, ...extra } });
  const comment = (threadId: string, body: string, extra: Record<string, unknown> = {}) =>
    prisma.articleComment.create({ data: { threadId, body, userId: user.id, ...extra } });
  const visible = await thread('Glossa pubblica');
  await thread('Glossa nascosta', { isHidden: true, hiddenReason: 'spam' });
  const hidden = await prisma.articleThread.findFirstOrThrow({ where: { body: 'Glossa nascosta' } });
  const emptied = await thread('', { title: '', deletedAt: new Date() });
  await comment(visible.id, 'Risposta pubblica');
  await comment(visible.id, 'Risposta nascosta', { isHidden: true, hiddenReason: 'spam' });
  await comment(visible.id, '', { deletedAt: new Date() });                          // emptied by its author
  await comment(hidden.id, 'Risposta sotto una glossa nascosta');
  await comment(emptied.id, 'Risposta sotto una glossa svuotata');                   // still public
  await prisma.articleThread.create({ data: { ...ARTICLE, title: 'T', body: 'Glossa cancellata dalla persona che se n’è andata', userId: null, isHidden: true, hiddenReason: 'spam' } });
  return ['Glossa pubblica', 'Risposta pubblica', 'Risposta sotto una glossa svuotata'];
}

describe('the nightly comparison of the community texts', () => {
  beforeEach(() => {
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    api.calls.length = 0;
    api.answer = { status: 200, data: { kept: 3, forgotten: 2 } };
    resetNight();
  });

  it('sends the fingerprints of exactly the public texts, once, as a complete list', async () => {
    const expected = await seed();
    expect([...await publicFingerprints()].sort()).toEqual(expected.map(sha).sort());
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const outcome = await sweepCommunityCitations();
    expect(outcome).toEqual({ status: 'done', sent: 3, kept: 3, forgotten: 2 });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].path).toBe('/citations_community_keep');
    expect(api.calls[0].body.complete).toBe(true);
    expect([...api.calls[0].body.sha256s].sort()).toEqual(expected.map(sha).sort());
    // Neither a hidden text, nor one under a hidden glossa, nor an emptied one, nor an orphan's hidden one.
    for (const gone of ['Glossa nascosta', 'Risposta nascosta', 'Risposta sotto una glossa nascosta', '']) {
      expect(api.calls[0].body.sha256s).not.toContain(sha(gone));
    }
    expect(log.mock.calls.flat().join(' ')).toMatch(/3 sent, 3 kept, 2 forgotten/);
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/pubblica/i);
    log.mockRestore();
  });

  it('sends an empty complete list when nothing is public: the Python API then forgets everything', async () => {
    await sweepCommunityCitations();
    expect(api.calls[0].body).toEqual({ sha256s: [], complete: true });
  });

  it('sends nothing when the calls are off, and in the desktop app', async () => {
    await seed();
    process.env.CITEX_COMMUNITY_CALLS = 'off';
    expect(await sweepCommunityCitations()).toEqual({ status: 'skipped' });
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    process.env.LEXCRAFT_MODE = 'local';
    try {
      expect(await sweepCommunityCitations()).toEqual({ status: 'skipped' });
    } finally {
      delete process.env.LEXCRAFT_MODE;
    }
    expect(api.calls).toEqual([]);
  });

  it('logs a failure and swallows it, never with a text', async () => {
    await seed();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.answer = 'down';
    expect(await sweepCommunityCitations()).toEqual({ status: 'failed' });
    api.answer = { status: 501, data: { error: 'the cache cannot be listed' } };
    expect(await sweepCommunityCitations()).toEqual({ status: 'failed' });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/pubblica|nascosta/i);
    expect(SourceUnavailable).toBeDefined();
    warn.mockRestore();
  });

  it('never sends a list it could not read whole: it would make the Python API delete what exists', async () => {
    await seed();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The glosse are read, then the replies' read fails: the list is half a list.
    const failing = vi.spyOn(serverPrisma.articleComment, 'findMany').mockRejectedValueOnce(new Error('connection lost: Risposta pubblica'));
    expect(await sweepCommunityCitations()).toEqual({ status: 'failed' });
    expect(api.calls).toEqual([]);
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/Risposta/);
    failing.mockRestore();
    warn.mockRestore();
  });

  it('runs once a night, Rome time, and again after a failure', async () => {
    const sweep = vi.fn(async () => ({ status: 'done', sent: 0, kept: 0, forgotten: 0 }) as const);
    const at = (iso: string) => new Date(iso);
    expect(await maybeSweepCommunityCitations(at('2026-12-18T12:00:00Z'), sweep)).toBeNull();      // 13:00 in Rome
    expect(await maybeSweepCommunityCitations(at('2026-12-18T01:30:00Z'), sweep)).toBeNull();      // 02:30
    expect(sweep).not.toHaveBeenCalled();
    expect(await maybeSweepCommunityCitations(at('2026-12-18T02:30:00Z'), sweep)).not.toBeNull();  // 03:30 CET
    expect(await maybeSweepCommunityCitations(at('2026-12-18T03:30:00Z'), sweep)).toBeNull();      // 04:30, already done tonight
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(await maybeSweepCommunityCitations(at('2026-12-19T02:30:00Z'), sweep)).not.toBeNull();  // the next night
    expect(sweep).toHaveBeenCalledTimes(2);
    // Summer time: 03:30 in Rome is 01:30 UTC.
    expect(await maybeSweepCommunityCitations(at('2026-07-10T01:30:00Z'), sweep)).not.toBeNull();
    expect(sweep).toHaveBeenCalledTimes(3);
    // A failed night is tried again at the next check.
    resetNight();
    const failing = vi.fn(async () => ({ status: 'failed' }) as const);
    await maybeSweepCommunityCitations(at('2026-12-20T02:30:00Z'), failing);
    await maybeSweepCommunityCitations(at('2026-12-20T02:50:00Z'), failing);
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

describe('the pages of the list', () => {
  beforeEach(() => {
    process.env.CITEX_COMMUNITY_CALLS = 'on';
  });

  it('stay whole when the row a page ended on is deleted before the next one is read', async () => {
    const user = await createTestUser('citex-pages');
    const bodies = Array.from({ length: 7 }, (_, n) => `Glossa numero ${n}`);
    const threads = [];
    for (const body of bodies) threads.push(await prisma.articleThread.create({ data: { ...ARTICLE, title: 'T', body, userId: user.id } }));
    // The replies hang on an emptied glossa: public, and no glossa of the list has one under it.
    const emptied = await prisma.articleThread.create({ data: { ...ARTICLE, title: '', body: '', userId: user.id, deletedAt: new Date() } });
    const replies = [];
    for (let n = 0; n < 7; n += 1) replies.push(await prisma.articleComment.create({ data: { threadId: emptied.id, body: `Risposta numero ${n}`, userId: user.id } }));

    // Each model's first page: the last row it returned is deleted before the second page is asked for.
    const deleted: string[] = [];
    for (const [model, rows] of [[serverPrisma.articleThread, threads], [serverPrisma.articleComment, replies]] as const) {
      const real = model.findMany.bind(model) as (args: unknown) => Promise<{ id: string; body: string }[]>;
      let calls = 0;
      vi.spyOn(model, 'findMany').mockImplementation((async (args: unknown) => {
        const page = await real(args);
        calls += 1;
        if (calls === 1 && page.length) {
          const last = page[page.length - 1];
          deleted.push(last.body);
          if (model === serverPrisma.articleThread) await prisma.articleThread.delete({ where: { id: last.id } });
          else await prisma.articleComment.delete({ where: { id: last.id } });
        }
        return page;
      }) as never);
      expect(rows.length).toBe(7);
    }
    const found = await publicFingerprints(3);
    vi.restoreAllMocks();
    const stillThere = [...bodies, ...replies.map((r) => r.body)].filter((body) => !deleted.includes(body));
    // Whatever the first page's last row was, every row that still exists is in the list.
    for (const body of stillThere) expect(found.has(sha(body)), body).toBe(true);
    expect(found.size).toBeGreaterThanOrEqual(stillThere.length);
  });
});
