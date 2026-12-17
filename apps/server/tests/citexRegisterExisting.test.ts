import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createTestUser, prisma } from './helpers';

/** The one-off command: the public texts written before citex read them, one at a time, counts only. */
const api = vi.hoisted(() => ({ calls: [] as { path: string; body: Record<string, unknown> }[], pendingOnce: new Set<string>(), mode: 'on' }));

vi.mock('../src/norms/resolveReference', async (original) => ({
  ...(await original<typeof import('../src/norms/resolveReference')>()),
  postLegalApi: vi.fn(async (path: string, body: Record<string, any>) => {
    api.calls.push({ path, body });
    if (path === '/citations_register') {
      return { status: 200, data: api.mode === 'off' ? { sha256: 'x', status: 'disabled' } : { sha256: 'x' } };
    }
    const sha = body.items[0].sha256 as string;
    if (api.pendingOnce.delete(sha)) return { status: 200, data: { items: [{ sha256: sha, status: 'pending', retry_after_ms: 1 }] } };
    return { status: 200, data: { items: [{ sha256: sha, status: 'ready' }] } };
  }),
}));

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const ARTICLE = { normaKey: 'codice-civile--art-1453', articleId: '1453' };

describe('registering the texts that were written before', () => {
  beforeEach(() => {
    process.env.CITEX_COMMUNITY_CALLS = 'on';
    api.calls.length = 0;
    api.pendingOnce.clear();
    api.mode = 'on';
  });

  async function seed() {
    const user = await createTestUser('citex-existing');
    const thread = (body: string, extra: Record<string, unknown> = {}) =>
      prisma.articleThread.create({ data: { ...ARTICLE, title: 'T', body, userId: user.id, ...extra } });
    const visible = await thread('Glossa pubblica');
    const hidden = await thread('Glossa nascosta', { isHidden: true });
    const emptied = await thread('', { title: '', deletedAt: new Date() });
    const comment = (threadId: string, body: string, extra: Record<string, unknown> = {}) =>
      prisma.articleComment.create({ data: { threadId, body, userId: user.id, ...extra } });
    await comment(visible.id, 'Risposta pubblica');
    await comment(visible.id, 'Risposta nascosta', { isHidden: true });
    await comment(hidden.id, 'Risposta sotto una glossa nascosta');
    await comment(emptied.id, 'Risposta sotto una glossa svuotata');
  }

  it('registers each public text once, waits for its reading, and counts', async () => {
    await seed();
    api.pendingOnce.add(sha('Risposta pubblica'));
    const { registerExisting } = await import('../src/citex/registerExisting');
    const counts = await registerExisting(0);
    expect(counts).toEqual({ texts: 3, read: 3, notRead: 0, failed: 0 });
    const registered = api.calls.filter((c) => c.path === '/citations_register').map((c) => c.body.text);
    expect(registered.sort()).toEqual(['Glossa pubblica', 'Risposta pubblica', 'Risposta sotto una glossa svuotata']);
    // One at a time: a text is read before the next one is registered.
    const order = api.calls.map((c) => (c.path === '/citations_register' ? 'R' : 'S'));
    expect(order.join('').replace(/S+/g, 'S')).toBe('RSRSRS');
    const asked = api.calls.find((c) => c.path === '/extract_citations_spans')!;
    expect(asked.body).toMatchObject({ contract: 'citations/1', items: [{ context: { surface: 'community' } }] });
  });

  it('stops when the surface is off', async () => {
    await seed();
    api.mode = 'off';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { registerExisting } = await import('../src/citex/registerExisting');
    const counts = await registerExisting(0);
    error.mockRestore();
    expect(counts.read).toBe(0);
    expect(api.calls.filter((c) => c.path === '/citations_register')).toHaveLength(1);
  });
});
