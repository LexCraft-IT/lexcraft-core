import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { delegated } from './delegatedHelper';
import { resolveDecisionReferences } from '../src/norms/resolveDecisions';

// Several cards saved in one call name up to 20 references, and the reader takes 10 citations per call
// (`/parse_decision`, services/visualex/app.py): more were answered 400 and told to the user as a source that is down.

const API = 'http://legal-api.test';
const originalLegalApiUrl = process.env.LEGAL_API_URL;
const cost = (numero: number) => `Corte cost. n. ${numero}/2021`;

let asked: string[][] = [];
/** A citation whose group the reader fails to read. */
let failsOn: string | null = null;

function stubReader() {
  nock(API).post('/parse_decision').times(50).reply((_uri: string, body: { citazioni: string[] }) => {
    asked.push(body.citazioni);
    if (body.citazioni.length < 1 || body.citazioni.length > 10) return [400, { esito: 'richiesta_non_valida', errori: { citazioni: 'attese da 1 a 10 citazioni' } }];
    if (failsOn && body.citazioni.includes(failsOn)) return [503, { error: 'down' }];
    return [200, { risultati: body.citazioni.map((c) => ({ riferimento: { corte: 'corte_costituzionale', numero: Number(/n\. (\d+)/.exec(c)![1]), anno: 2021 } })) }];
  });
  nock(API).post('/fetch_decision').times(50).reply((_uri: string, { numero, anno }: { numero: number; anno: number }) => [200, {
    esito: 'trovata', identita: { corte: 'corte_costituzionale', numero, anno }, attributi: { tipo: 'sentenza', data_deposito: '2021-06-01' },
    testo: {}, fonte: { nome: 'f' }, avvisi: [],
  }]);
}

const cards = [0, 1, 2].map((i) => ({
  materia: 'DIRITTO_CIVILE', istituto: 'Risoluzione', domanda: `Domanda ${i + 1}?`, risposta: 'Risposta.',
  sentenze: [1, 2, 3, 4, 5].map((j) => ({ riferimento: cost(100 + i * 5 + j) })),
}));

describe('cards saved together with more than ten decisions in all', () => {
  let alice: TestUser;
  beforeAll(() => nock.activate());
  afterAll(() => nock.restore());
  beforeEach(async () => {
    process.env.LEGAL_API_URL = API;
    asked = [];
    failsOn = null;
    stubReader();
    alice = await createTestUser('many-decisions');
  });
  afterEach(() => {
    nock.cleanAll();
    if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalLegalApiUrl;
  });

  const expectSaved = async (res: { status: number; body: unknown }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await prisma.lingoCardSentenza.count()).toBe(15);
    expect(asked.map((group) => group.length).sort((a, b) => a - b)).toEqual([5, 10]);
  };

  it('from the page', async () => {
    await expectSaved(await request(app).post('/api/lingo/cards').set(authHeader(alice)).send({ cards }));
  });

  it('from a connected application (the MCP server)', async () => {
    await expectSaved(await request(app).post('/api/lingo/cards').set(await delegated(alice, 'lingo:cards:write')).send({ cards }));
  });

  it('keeps the order, and a group that fails leaves the others resolved', async () => {
    const references = Array.from({ length: 12 }, (_, i) => cost(201 + i));
    expect((await resolveDecisionReferences(references)).map((r) => r.key)).toEqual(references.map((_, i) => `corte_costituzionale:${201 + i}:2021`));
    failsOn = cost(212);
    expect((await resolveDecisionReferences(references)).map((r) => r.outcome)).toEqual([...Array(10).fill('resolved'), 'unavailable', 'unavailable']);
  });
});
