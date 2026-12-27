import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma as appPrisma } from '../src/lib/prisma';
import { app, authHeader, createTestUser, prisma, request, type TestUser } from './helpers';

const ART = 'codice-civile::art::2043';
const DECISION = 'cassazione:civile:20943:2022::art::';
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute));

describe('POST /annotations/search — one\'s own notes and highlights (G-877)', () => {
  let alice: TestUser;
  beforeEach(async () => { alice = await createTestUser('notes-alice'); });
  afterEach(() => vi.restoreAllMocks());

  const search = (body: Record<string, unknown>, user = alice) =>
    request(app).post('/api/annotations/search').set(authHeader(user)).send(body);
  const note = (content: string, minute: number, more: Record<string, unknown> = {}, user = alice) =>
    prisma.annotation.create({ data: { userId: user.id, normaKey: ART, content, createdAt: at(minute), ...more } });
  const highlight = (text: string, minute: number, more: Record<string, unknown> = {}, user = alice) =>
    prisma.highlight.create({ data: { userId: user.id, normaKey: DECISION, text, startOffset: 5, endOffset: 5 + text.length, createdAt: at(minute), ...more } });

  it('finds notes and highlights, of norms and of decisions, newest first, with the words marked', async () => {
    await note('Nesso di causalità: verificare il concorso', 1, { textContext: 'cagiona ad altri', position: 30 });
    await highlight('del nesso di causalità tra la cosa e il danno', 2, { color: 'green' });
    await note('Altro', 3);

    const res = await search({ words: 'NESSO causalita' }).expect(200);

    expect(res.body.next).toBeNull();
    expect(res.body.items).toMatchObject([
      { kind: 'highlight', normaKey: DECISION, color: 'green', passage: null, createdAt: at(2).toISOString() },
      { kind: 'note', normaKey: ART, color: null, passage: { text: 'cagiona ad altri', ranges: [] } },
    ]);
    const { text, ranges } = res.body.items[1].text;
    expect(ranges.map(([from, to]: [number, number]) => text.slice(from, to))).toEqual(['Nesso', 'causalità']);
  });

  it('finds a note by the words of its passage, alone or with its own', async () => {
    await note('verificare', 1, { textContext: 'cagiona ad altri', position: 30 });
    expect((await search({ words: 'cagiona' }).expect(200)).body.items).toHaveLength(1);
    expect((await search({ words: 'verificare altri' }).expect(200)).body.items).toHaveLength(1);
    expect((await search({ words: 'verificare dolo' }).expect(200)).body.items).toHaveLength(0);
  });

  it('never gives another person\'s rows: not by words, not in the list, not with their place in a cursor', async () => {
    const bob = await createTestUser('notes-bob');
    const theirs = await note('segreto di Bob', 5, {}, bob);
    await highlight('segreto di Bob', 6, {}, bob);
    await note('di Alice', 1);

    expect((await search({ words: 'segreto' }).expect(200)).body).toEqual({ items: [], next: null });
    expect((await search({}).expect(200)).body.items.map((i: { text: { text: string } }) => i.text.text)).toEqual(['di Alice']);
    const from = await search({ cursor: `${at(9).getTime()}.note.${theirs.id}` }).expect(200);
    expect(JSON.stringify(from.body)).not.toContain('Bob');
    // A user named in the body is nobody.
    expect((await search({ words: 'segreto', userId: bob.id }).expect(200)).body.items).toEqual([]);
  });

  it('asks for a session', async () => {
    await request(app).post('/api/annotations/search').set('X-VisuaLex-Client', 'web').send({}).expect(401);
  });

  it('leaves out what an assistant proposed, as GET /highlights does', async () => {
    await highlight('nesso proposto', 1, {
      createdByClientId: 'client-1', createdByClientName: 'Claude', dossierItemId: '5b1f0c3e-2d4a-4e8b-9c7f-1a2b3c4d5e6f',
      assistantText: 'nesso proposto', assistantStartOffset: 5,
    });
    expect((await search({ words: 'nesso' }).expect(200)).body.items).toEqual([]);
    expect((await search({}).expect(200)).body.items).toEqual([]);
  });

  it('goes through every row once, page by page, rows of one instant included, and past the end gives nothing', async () => {
    for (let i = 0; i < 4; i += 1) {
      await note(`nota ${i}`, 1);
      await highlight(`passo ${i}`, 1);
      await note(`nota tarda ${i}`, 10 + i);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { body: { items: Array<{ id: string }>; next: string | null } } = await search({ limit: 5, ...(cursor ? { cursor } : {}) }).expect(200);
      seen.push(...res.body.items.map((i) => i.id));
      cursor = res.body.next;
      pages += 1;
    } while (cursor && pages < 10);
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
    expect(pages).toBe(3);
    // The furthest instant a cursor can name is one the databases take.
    expect((await search({ cursor: '253402300799999.note.a' }).expect(200)).body.items).toHaveLength(12);
    expect((await search({ cursor: '0.highlight.0' }).expect(200)).body).toEqual({ items: [], next: null });
  });

  it('goes past the rows it reads at once', async () => {
    await prisma.annotation.createMany({
      data: Array.from({ length: 450 }, (_, i) => ({ userId: alice.id, normaKey: ART, content: `riga ${i}`, createdAt: at(30) })),
    });
    await note('ago nel pagliaio', 1);
    const res = await search({ words: 'ago' }).expect(200);
    expect(res.body.items).toHaveLength(1);
  });

  it('stops after a bounded reading and hands back where it stopped', async () => {
    await prisma.annotation.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({ userId: alice.id, normaKey: ART, content: 'x '.repeat(25_000), createdAt: at(20 + (i % 10)) })),
    });
    await note('ago nel pagliaio', 1);
    const first = await search({ words: 'ago' }).expect(200);
    expect(first.body.items).toEqual([]);
    expect(first.body.next).not.toBeNull();
    let last = first;
    for (let i = 0; i < 10 && last.body.next; i += 1) last = await search({ words: 'ago', cursor: last.body.next }).expect(200);
    expect(last.body.items).toHaveLength(1);
    expect(last.body.next).toBeNull();
  });

  it('runs two searches of one person at a time, five texts each, whatever they send at once, and keeps nobody else waiting', async () => {
    const bob = await createTestUser('notes-turns-bob');
    await note('nesso di Bob', 1, {}, bob);
    await prisma.annotation.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({ userId: alice.id, normaKey: ART, content: `riga ${i}`, createdAt: at(i) })),
    });
    let together = 0;
    let most = 0;
    let texts = 0;
    const real = appPrisma.annotation.findMany.bind(appPrisma.annotation);
    vi.spyOn(appPrisma.annotation, 'findMany').mockImplementation(((args: { where: { userId: string; id?: { in: string[] } } }) => {
      if (args.where.userId !== alice.id || !args.where.id?.in) return real(args as never);
      together += 1;
      most = Math.max(most, together);
      texts = Math.max(texts, args.where.id.in.length);
      return new Promise((resolve) => { setTimeout(resolve, 20); }).then(() => real(args as never)).finally(() => { together -= 1; });
    }) as never);

    const all = Promise.all(Array.from({ length: 20 }, () => search({ words: 'riga' })));
    const other = await search({ words: 'nesso' }, bob);
    const statuses = (await all).map((res) => res.status);

    expect(other.body.items).toHaveLength(1);
    expect(most).toBe(2);
    expect(texts).toBe(5);
    // Two run and six wait; the web's own pace never gets here.
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(8);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(new Set(statuses)).toEqual(new Set([200, 429]));
    // Every turn was given back.
    expect((await search({ words: 'riga' })).body.items).toHaveLength(12);
  });

  it('gives a hostile text back as it is, and takes signs for signs', async () => {
    await note('<img src=x onerror=alert(1)> nesso %_', 1);
    expect((await search({ words: 'nesso' }).expect(200)).body.items[0].text.text).toBe('<img src=x onerror=alert(1)> nesso %_');
    expect((await search({ words: '%' }).expect(200)).body.items).toEqual([]);
    expect((await search({ words: '.*' }).expect(200)).body.items).toEqual([]);
  });

  it('refuses words too long, a NUL, a limit and a cursor out of shape, and never repeats or logs the words', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    const long = await search({ words: `Rossi${'a'.repeat(200)}` }).expect(400);
    expect(long.body.error).toBe('too_long');
    const nul = await search({ words: 'Rossi\u0000' }).expect(400);
    await search({ limit: 51 }).expect(400);
    await search({ limit: 0 }).expect(400);
    await search({ cursor: 'Rossi' }).expect(400);
    await search({ cursor: '253402300800000.note.a' }).expect(400);
    await search({ cursor: "1.note.a'; --" }).expect(400);
    await search({ words: 'Rossi' }).expect(200);
    expect(JSON.stringify([long.body, nul.body])).not.toContain('Rossi');
    expect(JSON.stringify(logs.flatMap((spy) => spy.mock.calls))).not.toContain('Rossi');
  });
});
