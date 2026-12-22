import { beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/lib/db';
import { request, app, createTestUser, authHeader, prisma, type TestUser } from './helpers';
import { setSwitch } from '../src/assistant/switches';
import { delegatedToken } from './oauth/oauthHelpers';
import { CONDIZIONI_PROVA } from '../src/lingo/condizioniProva';

const BASE = '/api/lingo/simulazioni/tracce';
const TEXT = 'Tizio acquista da Caio un bene che si rivela difettoso. '.repeat(3);

/** As an administrator switches it: `GET /features`' few seconds of memory are cleared too. */
async function switchTraces(enabled: boolean) {
  const admin = await prisma.user.findFirstOrThrow();
  await setSwitch('lingo_traces', enabled, admin.id);
}

const SUMMARY_KEYS = ['difficolta', 'fonteTraccia', 'id', 'materia', 'origine', 'sottoTipoAtto', 'tipoProva', 'titolo'];

// The answer key carries a marker that must never appear in any response.
async function makeTraccia(overrides: Partial<Prisma.LingoTracciaUncheckedCreateInput> = {}) {
  return prisma.lingoTraccia.create({
    data: {
      materia: 'DIRITTO_CIVILE',
      tipoProva: 'ATTO_GIUDIZIARIO',
      sottoTipoAtto: 'comparsa_risposta',
      titolo: 'Traccia di prova',
      testoTraccia: TEXT,
      normeRiferimento: ['SEGRETO-NORME'],
      questioniForma: ['SEGRETO-FORMA'],
      questioniSostanza: ['SEGRETO-SOSTANZA'],
      fonteTraccia: 'sessione_2005',
      ...overrides,
    },
  });
}

describe('the switch lingo_traces', () => {
  it('answers 404 on every route while lingo_traces is off', async () => {
    const alice = await createTestUser('lingo-switch');
    const traccia = await makeTraccia();
    await switchTraces(true);
    expect((await request(app).get(BASE).set(authHeader(alice))).status).toBe(200);

    await switchTraces(false);
    expect((await request(app).get(BASE).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).get(`${BASE}/${traccia.id}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).get('/api/features')).body).toMatchObject({ lingoTraces: false });

    await switchTraces(true);
    expect((await request(app).get('/api/features')).body).toMatchObject({ lingoTraces: true });
  });
});

describe('GET /api/lingo/simulazioni/tracce', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('lingo-alice');
    await switchTraces(true);
  });

  it('answers 401 without a token', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
  });

  it('lists the active traces, newest session first, with a total and no text', async () => {
    await makeTraccia({ titolo: 'Civile 2005', fonteTraccia: 'sessione_2005' });
    await makeTraccia({ titolo: 'Penale 2006', materia: 'DIRITTO_PENALE', fonteTraccia: 'sessione_2006' });
    await makeTraccia({ titolo: 'Civile 2006', fonteTraccia: 'sessione_2006' });

    const response = await request(app).get(BASE).set(authHeader(alice));

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(3);
    expect(response.body.items.map((t: { titolo: string }) => t.titolo)).toEqual(['Civile 2006', 'Penale 2006', 'Civile 2005']);
    for (const item of response.body.items) {
      expect(Object.keys(item).sort()).toEqual(SUMMARY_KEYS);
    }
  });

  it('says where each trace comes from, whatever its source', async () => {
    await makeTraccia({ titolo: 'Ministero', fonteTraccia: 'sessione_2005' });
    await makeTraccia({ titolo: 'Recente', fonteTraccia: 'sessione_2024' });
    await makeTraccia({ titolo: 'Scuola', fonteTraccia: 'scuola_forense' });
    await makeTraccia({ titolo: 'Originale', fonteTraccia: 'creata_validata' });

    const response = await request(app).get(BASE).set(authHeader(alice));

    const byTitle = Object.fromEntries(response.body.items.map((t: { titolo: string; origine: unknown; fonteTraccia: string }) => [t.titolo, t]));
    expect(byTitle.Ministero.origine).toEqual({ etichetta: 'Ministero della giustizia, sessione 2005', sessione: 2005, daAttualizzare: true, raccolta: null, avviso: null });
    expect(byTitle.Recente.origine).toMatchObject({ sessione: 2024, daAttualizzare: false });
    expect(byTitle.Scuola.origine).toEqual({ etichetta: 'Scuola forense', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
    expect(byTitle.Originale.origine).toEqual({ etichetta: 'Traccia originale di LexCraft', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
    // The raw source stays in the answer beside the derived origin.
    expect(byTitle.Scuola.fonteTraccia).toBe('scuola_forense');
    expect(response.body.items[0]).not.toHaveProperty('condizioni');
  });

  it('marks a text from a third-party collection and names the collection, without answering the columns themselves', async () => {
    await makeTraccia({
      titolo: 'Terzi',
      fonteTraccia: 'sessione_2015',
      testoFonte: 'TERZI',
      raccoltaNome: '[PROVA] Raccolta',
      raccoltaUrl: 'https://example.test/raccolta',
    });

    const list = await request(app).get(BASE).set(authHeader(alice));
    const [item] = list.body.items;
    expect(Object.keys(item).sort()).toEqual(SUMMARY_KEYS);
    expect(item.origine).toEqual({
      etichetta: 'Esame di avvocato, sessione 2015',
      sessione: 2015,
      daAttualizzare: true,
      raccolta: { nome: '[PROVA] Raccolta', url: 'https://example.test/raccolta' },
      avviso: 'Testo da una raccolta di terzi, non verificato sul testo ufficiale',
    });

    const detail = await request(app).get(`${BASE}/${item.id}`).set(authHeader(alice));
    expect(detail.body).not.toHaveProperty('testoFonte');
    expect(detail.body).not.toHaveProperty('raccoltaUrl');
    expect(detail.body.origine).toMatchObject({ avviso: 'Testo da una raccolta di terzi, non verificato sul testo ufficiale' });
  });

  it('lists the sessions with no written test beside the traces', async () => {
    const response = await request(app).get(BASE).set(authHeader(alice));
    expect(response.body.sessioniSenzaScritto).toEqual(
      [2022, 2021, 2020].map((sessione) => ({ sessione, nota: 'Nessuna prova scritta (orale rafforzato)' }))
    );
  });

  it('filters by subject, kind of test and kind of act', async () => {
    await makeTraccia({ titolo: 'A' });
    await makeTraccia({ titolo: 'B', materia: 'DIRITTO_PENALE', sottoTipoAtto: 'appello_penale' });
    await makeTraccia({ titolo: 'C', tipoProva: 'PARERE_MOTIVATO', sottoTipoAtto: 'parere_motivato' });

    const titles = async (query: string) => {
      const response = await request(app).get(`${BASE}?${query}`).set(authHeader(alice));
      expect(response.status).toBe(200);
      return response.body.items.map((t: { titolo: string }) => t.titolo).sort();
    };

    expect(await titles('materia=DIRITTO_PENALE')).toEqual(['B']);
    expect(await titles('tipoProva=PARERE_MOTIVATO')).toEqual(['C']);
    expect(await titles('sottoTipoAtto=appello_penale')).toEqual(['B']);
    expect(await titles('materia=DIRITTO_CIVILE&tipoProva=ATTO_GIUDIZIARIO')).toEqual(['A']);
  });

  it('pages the results and says how many there are in all', async () => {
    for (let i = 1; i <= 5; i++) await makeTraccia({ titolo: `Traccia ${i}`, fonteTraccia: `sessione_200${i}` });

    const response = await request(app).get(`${BASE}?limit=2&offset=2`).set(authHeader(alice));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ total: 5, limit: 2, offset: 2 });
    expect(response.body.items).toHaveLength(2);
  });

  it('gives a page of 50 by default', async () => {
    const response = await request(app).get(BASE).set(authHeader(alice));
    expect(response.body).toMatchObject({ items: [], total: 0, limit: 50, offset: 0 });
  });

  it('hides the inactive traces', async () => {
    await makeTraccia({ titolo: 'Visibile' });
    await makeTraccia({ titolo: 'Ritirata', attiva: false });

    const response = await request(app).get(BASE).set(authHeader(alice));

    expect(response.body.total).toBe(1);
    expect(response.body.items.map((t: { titolo: string }) => t.titolo)).toEqual(['Visibile']);
  });

  it('never serialises the answer key', async () => {
    await makeTraccia();
    const response = await request(app).get(BASE).set(authHeader(alice));
    expect(JSON.stringify(response.body)).not.toContain('SEGRETO');
    for (const key of ['normeRiferimento', 'questioniForma', 'questioniSostanza']) {
      expect(response.body.items[0]).not.toHaveProperty(key);
    }
  });

  it.each([
    ['an unknown subject', 'materia=DIRITTO_TRIBUTARIO'],
    ['an unknown kind of test', 'tipoProva=ORALE'],
    ['a kind of act that is not a slug', 'sottoTipoAtto=Comparsa%20Risposta'],
    ['a limit of 0', 'limit=0'],
    ['a limit of 101', 'limit=101'],
    ['a limit that is not a number', 'limit=abc'],
    ['a negative offset', 'offset=-1'],
    ['an offset past any bank', 'offset=100001'],
    ['an absurd offset', 'offset=1e20'],
  ])('answers 400 for %s', async (_label, query) => {
    const response = await request(app).get(`${BASE}?${query}`).set(authHeader(alice));
    expect(response.status).toBe(400);
  });
});

describe('GET /api/lingo/simulazioni/tracce/:id', () => {
  let alice: TestUser;
  beforeEach(async () => {
    alice = await createTestUser('lingo-bob');
    await switchTraces(true);
  });

  it('answers 401 without a token', async () => {
    const traccia = await makeTraccia();
    expect((await request(app).get(`${BASE}/${traccia.id}`)).status).toBe(401);
  });

  it('gives the trace with its text', async () => {
    const traccia = await makeTraccia({ titolo: 'Con testo', difficolta: 4 });

    const response = await request(app).get(`${BASE}/${traccia.id}`).set(authHeader(alice));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: traccia.id, titolo: 'Con testo', difficolta: 4, testoTraccia: TEXT });
    expect(Object.keys(response.body).sort()).toEqual([...SUMMARY_KEYS, 'condizioni', 'testoTraccia'].sort());
  });

  it('never serialises the answer key', async () => {
    const traccia = await makeTraccia();
    const response = await request(app).get(`${BASE}/${traccia.id}`).set(authHeader(alice));
    expect(JSON.stringify(response.body)).not.toContain('SEGRETO');
    for (const key of ['normeRiferimento', 'questioniForma', 'questioniSostanza']) {
      expect(response.body).not.toHaveProperty(key);
    }
  });

  it('says where the trace comes from and under what conditions the real test is taken', async () => {
    const traccia = await makeTraccia({ fonteTraccia: 'sessione_2005' });

    const response = await request(app).get(`${BASE}/${traccia.id}`).set(authHeader(alice));

    expect(response.body.origine).toEqual({ etichetta: 'Ministero della giustizia, sessione 2005', sessione: 2005, daAttualizzare: true, raccolta: null, avviso: null });
    expect(response.body.condizioni).toEqual(CONDIZIONI_PROVA);
    expect(response.body.condizioni.durataOre).toBe(CONDIZIONI_PROVA.durataOre);
    expect(response.body.fonteTraccia).toBe('sessione_2005');
  });

  it('answers 404 for an inactive trace, as for one that does not exist', async () => {
    const inactive = await makeTraccia({ attiva: false });
    const hidden = await request(app).get(`${BASE}/${inactive.id}`).set(authHeader(alice));
    const missing = await request(app).get(`${BASE}/00000000-0000-4000-8000-000000000000`).set(authHeader(alice));
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(hidden.body).toEqual(missing.body);
  });

  it('answers 404 for an id that is not even an id', async () => {
    const response = await request(app).get(`${BASE}/abc`).set(authHeader(alice));
    expect(response.status).toBe(404);
  });
});

describe('a connected application and the traces', () => {
  let alice: TestUser;
  const bearer = async (scope: string) => ({ Authorization: `Bearer ${(await delegatedToken(alice, scope)).apiToken}` });
  beforeEach(async () => {
    alice = await createTestUser('lingo-app');
    await switchTraces(true);
  });

  it('lets a connected application with lingo:traces:read list and read a trace', async () => {
    const traccia = await makeTraccia({ titolo: 'Per l’applicazione' });
    const reader = await bearer('lingo:traces:read');

    const list = await request(app).get(BASE).set(reader);
    expect(list.status).toBe(200);
    expect(list.body.items.map((t: { titolo: string }) => t.titolo)).toEqual(['Per l’applicazione']);

    const detail = await request(app).get(`${BASE}/${traccia.id}`).set(reader);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: traccia.id, testoTraccia: TEXT });
    expect(JSON.stringify([list.body, detail.body])).not.toContain('SEGRETO');
  });

  it('refuses a connected application without the scope with 403', async () => {
    const traccia = await makeTraccia();
    const noScope = await bearer('dossier:read');

    const list = await request(app).get(BASE).set(noScope);
    const detail = await request(app).get(`${BASE}/${traccia.id}`).set(noScope);
    expect(list.status).toBe(403);
    expect(list.body.error).toBe('insufficient_scope');
    expect(detail.status).toBe(403);
  });

  it('costs one point for each of the two reads', async () => {
    const traccia = await makeTraccia();
    const reader = await bearer('dossier:read lingo:traces:read');
    const remaining = async () => (await request(app).get('/api/oauth/quota').set(reader)).body.points.remaining;

    const before = await remaining();
    await request(app).get(BASE).set(reader);
    expect(before - (await remaining())).toBe(1);
    await request(app).get(`${BASE}/${traccia.id}`).set(reader);
    expect(before - (await remaining())).toBe(2);
  });
});
