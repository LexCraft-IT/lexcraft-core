import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma, createTestUser } from './helpers';
import { importLingoCards } from '../src/lingo/importCards';

// A source that refuses us (403, 429) is never asked again by the newsroom's command: on 24 December 2026 a site shut
// every program out after a night of ours. Nothing is mocked but the Python API.

const API = 'http://legal-api.test';
const CC = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262';
const AGAIN = '2026-12-24T11:40:00Z';
const originalLegalApiUrl = process.env.LEGAL_API_URL;
const asked: Record<string, number> = {};

/** The Python API, with one route answering as it does when the source behind it refused us. */
function api(refusing: Record<string, [number, object]>) {
  const answers: Record<string, (body: Record<string, any>) => [number, object]> = {
    '/parse_query': () => [200, { parsed: { act_type: 'codice civile', article: '1455' }, recognized: true }],
    '/fetch_norma_data': () => [200, { norma_data: [{ tipo_atto: 'codice civile', tipo_atto_reale: 'regio decreto', data: '1942-03-16', numero_atto: '262', numero_articolo: '1455', allegato: null, url: CC, urn: `${CC}~art1455`, versione: null, data_versione: null }] }],
    '/fetch_act_fingerprints': () => [200, { available: true, fingerprints: { '1455': { fingerprint: 'b'.repeat(64), date: null } }, parts: [], count: 1 }],
    '/fetch_tree': () => [200, { articles: [{ allegato: null, numero: '1455' }] }],
    '/parse_decision': (body) => [200, { risultati: body.citazioni.map((c: string) => ({ riferimento: { corte: 'corte_costituzionale', numero: Number(/n\. (\d+)/.exec(c)![1]), anno: 2020 } })) }],
    '/fetch_decision': (body) => [200, { esito: 'trovata', identita: { corte: 'corte_costituzionale', numero: body.numero, anno: 2020 }, attributi: { tipo: 'sentenza', data_deposito: '2020-04-24' }, avvisi: [] }],
  };
  for (const [path, answer] of Object.entries(answers)) {
    nock(API).post(path).times(200).reply((_uri, body) => {
      asked[path] = (asked[path] ?? 0) + 1;
      return refusing[path] ?? answer(body as Record<string, any>);
    });
  }
}

const card = (i: number) => ({
  id: `CIV1-${i}`, materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione', tipo: 'CASO_APPLICATIVO', formato: 'DOMANDA_RISPOSTA',
  domanda: `Domanda ${i}?`, risposta: 'Risposta.', ancore: ['art. 1455 c.c.'], sentenze: [`Corte cost. n. ${i}/2020`],
});
const CARDS = Array.from({ length: 25 }, (_, i) => card(i + 1));

describe('publishing the newsroom’s cards when a source refuses us', () => {
  beforeAll(() => nock.activate());
  afterAll(() => nock.restore());
  beforeEach(async () => {
    process.env.LEGAL_API_URL = API;
    for (const path of Object.keys(asked)) delete asked[path];
    const desk = await createTestUser('redazione');
    const text = await prisma.lingoTestoVersione.findFirstOrThrow({ where: { chiave: 'PROPOSTA_SCHEDA' }, orderBy: { versione: 'desc' } });
    await prisma.lingoAccettazioneTesto.create({ data: { utenteId: desk.id, testoId: text.id } });
  });
  afterEach(() => {
    nock.cleanAll();
    if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalLegalApiUrl;
  });
  const run = () => importLingoCards(CARDS, { author: 'redazione', noPersonalData: true, apply: true, pauseMs: 1 });

  it('publishes them when nothing refuses', async () => {
    api({});
    expect(await run()).toMatchObject({ applied: true, problems: [] });
    expect(asked['/fetch_decision']).toBe(25);
  });

  it.each([
    ['a court', '/fetch_decision', 10, [503, { esito: 'fonte_non_raggiungibile', fonte: 'cassazione', riprova_alle: AGAIN }]],
    ['Normattiva, for the article', '/fetch_norma_data', 1, [503, { error: 'x', code: 'source_refused', retry_at: AGAIN }]],
    // once to say that the article exists (the tree answers instead), once for the card's anchor
    ['Normattiva, for the act’s index', '/fetch_act_fingerprints', 2, [200, { available: false, fingerprints: {}, parts: [], count: 0, code: 'source_refused', retry_at: AGAIN }]],
  ] as [string, string, number, [number, object]][])('stops at the first group, asks nothing again and writes nothing: %s', async (_what, path, calls, answer) => {
    api({ [path]: answer });
    const report = await run();
    expect(asked[path]).toBe(calls);
    expect(asked['/fetch_decision']).toBeLessThanOrEqual(10);
    expect(report.applied).toBe(false);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toContain('riprova dopo le 12:40. Il controllo si è fermato qui.');
    expect(await prisma.lingoCard.count()).toBe(0);
  });
});
