import nock from 'nock';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { cardIdFromKey, importLingoCards, labelMatches } from '../src/lingo/importCards';
import { resolveDecisionReferences } from '../src/norms/resolveDecisions';
import { runImportCardsCli } from '../src/utils/importLingoCards';

// The newsroom's cards, published by a command (spec 2026-12-23-ai-generated-label-design §4).

let flaky = 0;
vi.mock('../src/norms/resolveDecisions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/norms/resolveDecisions')>();
  return {
    ...original,
    resolveDecisionReferences: vi.fn(async (references: string[]) =>
      references.map((reference) => {
        if (reference === 'Corte cost. n. 71/2020') {
          return { outcome: 'resolved', key: 'corte_costituzionale:71:2020', decision: { corte: 'corte_costituzionale', numero: 71, anno: 2020, tipo: 'sentenza', data_deposito: '2020-04-24' } };
        }
        // The reader's known trap: a citation of the plenary that resolves to a section's decision.
        if (reference === 'Cons. Stato, Ad. plen., n. 5/2018') {
          return { outcome: 'resolved', key: 'corte_costituzionale:5:2018', decision: { corte: 'corte_costituzionale', numero: 5, anno: 2018, tipo: 'sentenza', data_deposito: '2018-01-18' } };
        }
        if (reference === 'Corte cost. n. 9/2020' && ++flaky === 1) return { outcome: 'unavailable', detail: 'Fonte non raggiungibile: riprova più tardi.' };
        if (reference === 'Corte cost. n. 9/2020') return { outcome: 'resolved', key: 'corte_costituzionale:9:2020', decision: { corte: 'corte_costituzionale', numero: 9, anno: 2020, tipo: 'sentenza', data_deposito: '2020-01-24' } };
        const numbered = /^Corte cost\. n\. (1\d\d)\/2021$/.exec(reference);
        if (numbered) return { outcome: 'resolved', key: `corte_costituzionale:${numbered[1]}:2021`, decision: { corte: 'corte_costituzionale', numero: Number(numbered[1]), anno: 2021, tipo: 'sentenza', data_deposito: '2021-06-01' } };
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
    parts: [{ name: 'Disposizioni sulla legge in generale', fingerprints: { '1': { fingerprint: 'f'.repeat(64), date: null } } }, { name: 'CODICE CIVILE', fingerprints: { '1455': { fingerprint: 'b'.repeat(64), date: null } } }], count: 1,
  }]);
  nock(API).post('/fetch_tree').times(50).reply(() => [200, { articles: [{ allegato: '1', numero: '1' }, { allegato: '2', numero: '1455' }] }]);
}


const FIRST = {
  id: 'CIV1-01', gruppo: 'CIV1', materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione', tipo: 'CASO_APPLICATIVO', formato: 'DOMANDA_RISPOSTA',
  domanda: 'Quando non si risolve?', risposta: 'Per un inadempimento di scarsa importanza.', spiegazione: 'Art. 1455 c.c.',
  ancore: ['art. 1455 c.c.'], sentenze: ['Corte cost. n. 71/2020'],
};
const SECOND = { ...FIRST, id: 'CIV1-02', formato: 'VERO_FALSO', vero: false, domanda: 'Si risolve sempre.', risposta: 'Falso.', sentenze: [] };

describe('publishing the newsroom’s cards', () => {
  let desk: TestUser;
  let mod: TestUser;
  beforeAll(() => nock.activate());
  afterAll(() => nock.restore());
  beforeEach(async () => {
    process.env.LEGAL_API_URL = API;
    flaky = 0;
    stubNorms();
    desk = await createTestUser('redazione');
    mod = await createTestUser('moderatrice');
    await prisma.user.update({ where: { id: mod.id }, data: { forumModerator: true } });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
    if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalLegalApiUrl;
  });

  const accept = async () => {
    const text = await prisma.lingoTestoVersione.findFirstOrThrow({ where: { chiave: 'PROPOSTA_SCHEDA' }, orderBy: { versione: 'desc' } });
    await prisma.lingoAccettazioneTesto.create({ data: { utenteId: desk.id, testoId: text.id } });
  };
  const run = (card: unknown[], extra: Partial<Parameters<typeof importLingoCards>[1]> = {}) =>
    importLingoCards({ gruppi: {}, card }, { author: 'redazione', moderator: 'moderatrice', noPersonalData: true, apply: true, pauseMs: 1, ...extra });
  const oldCard = (extra: Record<string, unknown> = {}) =>
    prisma.lingoCard.create({ data: { materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione', domanda: 'Vecchia', risposta: 'Sbagliata', stato: 'PROPOSTA_COMMUNITY', ...extra } });

  it('a dry run checks the sources, says what each citation became, and writes nothing', async () => {
    await accept();
    const report = await run([FIRST, SECOND], { apply: false });
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ applied: false, created: ['CIV1-01', 'CIV1-02'], present: [], problems: [] });
    expect(report.decisions).toEqual([{ key: 'CIV1-01', cited: 'Corte cost. n. 71/2020', label: expect.stringContaining('n. 71') }]);
    expect(await prisma.lingoCard.count()).toBe(0);
  });

  it('publishes proposals labelled as AI, signed, anchored, past the daily limit; a second run adds nothing', async () => {
    await accept();
    const many = Array.from({ length: 25 }, (_, i) => ({ ...FIRST, id: `CIV9-${i + 1}`, domanda: `Domanda ${i + 1}?` }));
    expect(await run(many)).toMatchObject({ applied: true, problems: [] });
    expect(await prisma.lingoCard.count()).toBe(25);
    const card = await prisma.lingoCard.findUniqueOrThrow({ where: { id: cardIdFromKey('CIV9-1') }, include: { ancore: true, sentenze: true } });
    expect(card).toMatchObject({ autoreId: desk.id, stato: 'PROPOSTA_COMMUNITY', generataConIa: true, createdByClientId: null });
    expect(card.propostaTestoId).not.toBeNull();
    expect(card.senzaDatiPersonaliIl).not.toBeNull();
    expect(card.ancore).toMatchObject([{ articleId: 'art_1455', isPrimary: true }]);
    expect(card.sentenze).toHaveLength(1);

    const again = await run([...many, SECOND]);
    expect(again.created).toEqual(['CIV1-02']);
    expect(again.present).toHaveLength(25);
    expect(await prisma.lingoCard.count()).toBe(26);
  });

  it('stops without the author’s acceptance, without the declaration, or for an unknown author', async () => {
    expect((await run([FIRST])).problems.join()).toContain('non ha accettato la versione');
    await accept();
    expect((await run([FIRST], { noPersonalData: false })).problems.join()).toContain('--no-personal-data');
    expect((await run([FIRST], { author: 'nessuno' })).problems.join()).toContain('non esiste');
    expect(await prisma.lingoCard.count()).toBe(0);
  });

  it('writes nothing at all when one card has a source that does not hold, or the file is malformed', async () => {
    await accept();
    expect((await run([FIRST, { ...SECOND, ancore: ['boh'] }])).problems).toHaveLength(1);
    expect((await run([FIRST, FIRST])).problems.join()).toContain('ripetuta');
    expect((await run([FIRST, { ...SECOND, generata_con_ia: true }])).problems).toHaveLength(1);
    expect(await prisma.lingoCard.count()).toBe(0);
  });

  it('refuses a citation that resolves to another decision', async () => {
    await accept();
    expect((await run([{ ...FIRST, sentenze: ['Cons. Stato, Ad. plen., n. 5/2018'] }])).problems.join()).toContain('un’altra sentenza');
    expect(await prisma.lingoCard.count()).toBe(0);
    for (const [cited, label, same] of [
      ['Cass. civ., sez. un., n. 3925/2024', 'Cass. civ., sez. un., sent. 13 febbraio 2024, n. 3925', true],
      ['Cons. Stato, Ad. plen., n. 19/2020', 'Cons. Stato, ad. plen., 25 settembre 2020, n. 19', true],
      ['Cass. pen., n. 32582/2026', 'Cass. pen., sez. I, sent. dep. 1° settembre 2026, n. 32582', true],
      ['TAR Lazio, Roma, sent. n. 18255/2026', 'TAR Lazio, Roma, sez. IV-bis, sent. 18 novembre 2026, n. 18255', true],
      ['Corte cost. n. 7/2026', 'Corte cost., sent. 23 gennaio 2026, n. 7', true],
      // Another formation, number, court, seat or year; and the number cited found in the day.
      ['Cass. civ., n. 3925/2024', 'Cass. civ., sez. un., sent. 13 febbraio 2024, n. 3925', false],
      ['Cass. pen., n. 392/2024', 'Cass. pen., sez. I, sent. dep. 13 febbraio 2024, n. 3925', false],
      ['Cass. pen., n. 8105/2026', 'Cass. civ., sez. III, ord. 3 marzo 2026, n. 8105', false],
      ['TAR Lazio, Roma, sent. n. 7/2026', 'TAR Lazio, Latina, sez. I, sent. 18 novembre 2026, n. 7', false],
      ['Cons. Stato, Ad. plen., n. 10/2020', 'Cons. Stato, ad. plen., 10 luglio 2020, n. 14', false],
      ['Corte cost. n. 7/2026', 'Corte cost., sent. 7 maggio 2026, n. 95', false],
      ['Corte cost. n. 7/2026', 'Corte cost., sent. 7 maggio 2025, n. 7', false],
      ['sentenza Rossi', 'sentenza Rossi', false],
    ] as const) expect([cited, labelMatches(cited, label)]).toEqual([cited, same]);
  });

  it('never asks the reader for more decisions at once than it takes', async () => {
    await accept();
    vi.mocked(resolveDecisionReferences).mockClear();
    const heavy = Array.from({ length: 4 }, (_, i) => ({
      ...FIRST, id: `CIV8-${i + 1}`, domanda: `Domanda ${i + 1}?`,
      sentenze: Array.from({ length: 4 }, (_, j) => `Corte cost. n. ${100 + i * 4 + j}/2021`),
    }));
    expect(await run(heavy)).toMatchObject({ applied: true, problems: [] });
    const asked = vi.mocked(resolveDecisionReferences).mock.calls.map(([references]) => references.length);
    expect(Math.max(...asked)).toBeLessThanOrEqual(10);
    expect(asked.reduce((sum, n) => sum + n, 0)).toBe(16);
  });

  it('asks again a source that did not answer', async () => {
    await accept();
    expect(await run([{ ...FIRST, sentenze: ['Corte cost. n. 9/2020'] }])).toMatchObject({ applied: true, problems: [] });
    expect(flaky).toBe(2);
  });

  it('hides the old card with a reason in the log, by the moderator, with the new one in', async () => {
    await accept();
    const old = await oldCard();
    const row = { ...FIRST, sostituisce: old.id, motivo: 'La regola è cambiata.' };
    expect((await run([{ ...row, motivo: undefined }])).problems.join()).toContain('vanno insieme');
    expect((await run([row], { moderator: undefined })).problems.join()).toContain('--moderator');
    expect((await run([row], { moderator: 'redazione' })).problems.join()).toContain('non modera');
    expect((await prisma.lingoCard.findUniqueOrThrow({ where: { id: old.id } })).nascostaIl).toBeNull();

    expect((await run([row], { apply: false })).hidden).toEqual([{ id: old.id, key: 'CIV1-01', domanda: 'Vecchia' }]);
    expect(await prisma.lingoCard.count()).toBe(1);
    expect((await run([row])).hidden).toMatchObject([{ id: old.id }]);
    expect(await prisma.lingoCard.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ nascostaMotivo: 'altro' });
    expect(await prisma.forumModerationLog.findMany()).toMatchObject([
      { actorId: mod.id, action: 'hide', targetKind: 'card', targetId: old.id, reason: 'Sostituita da una versione corretta. La regola è cambiata.' },
    ]);
    // Again, after a moderator showed the old one again: their decision stands.
    await prisma.lingoCard.update({ where: { id: old.id }, data: { nascostaIl: null, nascostaMotivo: null } });
    expect((await run([row])).hidden).toEqual([]);
    expect((await prisma.lingoCard.findUniqueOrThrow({ where: { id: old.id } })).nascostaIl).toBeNull();
    expect(await prisma.forumModerationLog.count()).toBe(1);
  });

  it('never hides a card of another institute, a missing one, or anything when a new card is refused', async () => {
    await accept();
    const other = await oldCard({ istituto: 'Caparra' });
    const right = await oldCard();
    const motivo = 'Sostituita';
    expect((await run([{ ...FIRST, sostituisce: other.id, motivo }])).problems.join()).toContain('altro istituto');
    expect((await run([{ ...FIRST, sostituisce: cardIdFromKey('X'), motivo }])).problems.join()).toContain('non esiste');
    expect((await run([{ ...FIRST, sostituisce: right.id, motivo }, { ...SECOND, ancore: ['boh'] }])).problems).toHaveLength(1);
    expect(await prisma.lingoCard.count({ where: { nascostaIl: { not: null } } })).toBe(0);
  });

  it('a write that expires behind a lock is rolled back and tried again, with no double', async () => {
    await accept();
    const old = await oldCard();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM lingo_cards WHERE id = ${old.id} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await isLocked;
    const publishing = run([{ ...FIRST, sostituisce: old.id, motivo: 'Sostituita' }], { writeTimeoutMs: 1_000, pauseMs: 200 });
    setTimeout(release, 1_800);
    expect(await publishing).toMatchObject({ applied: true, hidden: [{ id: old.id }] });
    await holder;
    expect(await prisma.lingoCard.count()).toBe(2);
    expect(await prisma.forumModerationLog.count()).toBe(1);
  });

  it('signs the cards with a profile made with them, and never over another name', async () => {
    await accept();
    for (const signAs of ['x', ' LexCraft', 'Lex<b>Craft', 'L'.repeat(31)]) expect((await run([FIRST], { signAs })).problems.join()).toContain('non può essere uno pseudonimo');
    expect((await run([FIRST], { signAs: 'Moderatrice' })).problems.join()).toContain('è già il nome');
    expect((await run([FIRST], { signAs: 'LexCraft — Redazione', apply: false })).problems).toEqual([]);
    expect(await prisma.forumProfile.count()).toBe(0);
    expect(await run([FIRST], { signAs: 'LexCraft — Redazione' })).toMatchObject({ applied: true });
    const [card] = (await request(app).get('/api/lingo/comunita').set(authHeader(mod))).body.cards;
    expect(card.autore).toMatchObject({ name: 'LexCraft — Redazione', identity: 'pseudonym' });
    expect(await run([SECOND], { signAs: 'LexCraft — Redazione' })).toMatchObject({ applied: true });
    expect((await run([{ ...SECOND, id: 'CIV1-03' }], { signAs: 'Altro.nome' })).problems.join()).toContain('con un altro nome');
    expect(await prisma.forumProfile.count()).toBe(1);
  });

  it('who signs cannot validate, even as an administrator and a validator', async () => {
    await accept();
    await prisma.user.update({ where: { id: desk.id }, data: { isAdmin: true, lingoValidatore: true } });
    await run([FIRST]);
    const queue = await request(app).get('/api/lingo/validazione/coda').set(authHeader(desk));
    expect(queue.body.cards).toEqual([]);
    const vote = await request(app).post(`/api/lingo/validazione/${cardIdFromKey('CIV1-01')}`).set(authHeader(desk)).send({ giudizio: 'APPROVATA' });
    expect(vote.status).toBe(403);
  });

  it('the command line: 0 clean, 1 refused, 2 not started', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = await mkdtemp(path.join(tmpdir(), 'lingo-cards-'));
    try {
      const file = path.join(dir, 'card.json');
      await writeFile(file, JSON.stringify({ gruppi: {}, card: [FIRST] }));
      const cli = (...args: string[]) => runImportCardsCli(['node', 'importLingoCards', ...args]);
      expect(await cli(file)).toBe(2);
      expect(await cli(file, '--author', 'redazione', '--aply')).toBe(2);
      expect(await cli(file, '--author', 'redazione', '--no-personal-data', '--apply')).toBe(1);
      await accept();
      expect(await cli(file, '--author', 'redazione', '--no-personal-data')).toBe(0);
      expect(await prisma.lingoCard.count()).toBe(0);
      expect(await cli(file, '--author', 'redazione', '--no-personal-data', '--apply')).toBe(0);
      expect(await prisma.lingoCard.count()).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
