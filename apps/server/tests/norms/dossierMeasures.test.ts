import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from '../helpers';

// The measures of the authorities in a dossier (design 2026-12-12-authorities-soft-law §7). The
// Python API is stubbed: /parse_decision as tests/test_measure_citation.py pins it (a measure is
// read first, as `provvedimento`), /fetch_measure in the shapes its resolver answers. The numbers
// are the golden file's (`measures`) or fictional.
const API = 'http://legal-api.test';
const originalLegalApiUrl = process.env.LEGAL_API_URL;
const GARANTE = 'Garante per la protezione dei dati personali';
const garante = (reference: Record<string, unknown>) => ({ provvedimento: { autorita: 'garante_privacy', ...reference } });
const consob = (reference: Record<string, unknown>) => ({ provvedimento: { autorita: 'consob', ...reference } });

const READINGS: Record<string, unknown> = {
  'Garante privacy, provv. n. 112/2023': garante({ numero: '112', anno: 2023 }),
  'Garante privacy, provv. 30 marzo 2023, n. 112': garante({ numero: '112', data: '2023-03-30' }),
  'Consob, comunicazione n. 13/25 del 4 luglio 2025': consob({ tipo: 'comunicazione', numero: '13/25', data: '2025-07-04' }),
  'delibera Consob n. 23623': consob({ tipo: 'delibera', numero: '23623' }),
  'doc. web n. 1712680': garante({ docweb: 1712680 }),
  'Garante privacy, provv. n. 9999/2023': garante({ numero: '9999', anno: 2023 }),
  'Garante privacy, doc. web 42': garante({ docweb: 42 }),
  'Garante privacy, doc. web n. 1990002': garante({ docweb: 1990002 }),
  'Consob, comunicazione n. 1/25': consob({ tipo: 'comunicazione', numero: '1/25' }),
  'Consob, comunicazione n. 0117520': consob({ tipo: 'comunicazione', numero: '0117520' }),
  'Garante privacy, provv. n. 77/2023': garante({ numero: '77', anno: 2023 }),
  'Garante privacy, provv. n. 55/2023': garante({ numero: '55', anno: 2023 }),
  'delibera Consob n. 24000': consob({ tipo: 'delibera', numero: '24000' }),
  'Cass. civ., sez. un., n. 31310/2024': { riferimento: { corte: 'cassazione', archivio: 'civile', sezione: 'U', numero: 31310, anno: 2024 } },
  // words the measures' reader refuses (no year) reach the decisions' reader, which names the authority
  'Garante privacy, provv. n. 112': { corte_non_supportata: GARANTE },
  // the API of the release before answered the authority's name beside the reference: the measure is read first
  'Garante privacy, provv. n. 112 del 2023': { provvedimento: { autorita: 'garante_privacy', numero: '112', anno: 2023 }, corte_non_supportata: GARANTE },
};

const found = (identita: unknown, attributi: unknown): [number, unknown] =>
  [200, { esito: 'trovata', autorita: 'x', identita, attributi, testo: { testo: 'non conservato' }, intestazione: 'VEDI ANCHE', fonte: { nome: 'f', url: 'u' } }];

let calls: Record<string, number> = {};
let measureBodies: Record<string, unknown>[] = [];

function stubPythonApi() {
  calls = {};
  measureBodies = [];
  const count = (path: string) => (calls[path] = (calls[path] ?? 0) + 1);
  nock(API).post('/parse_decision').times(100).reply((_uri: string, body: { citazioni: string[] }) => {
    count('/parse_decision');
    return [200, { risultati: body.citazioni.map((c) => READINGS[c] ?? { non_riconosciuta: true }) }];
  });
  nock(API).post('/fetch_decision').times(100).reply(() => {
    count('/fetch_decision');
    return [200, { esito: 'trovata', identita: { corte: 'cassazione', archivio: 'civile', numero: 31310, anno: 2024 },
      attributi: { sezione: 'U', tipo: 'sentenza', data_deposito: '2024-12-06' }, testo: {}, fonte: {}, avvisi: [] }];
  });
  nock(API).post('/fetch_measure').times(100).reply((_uri: string, body: Record<string, unknown>) => {
    count('/fetch_measure');
    measureBodies.push(body);
    const { autorita, numero, docweb, pagina } = body;
    if (autorita === 'garante_privacy' && numero === '112') {
      // the source's own title names a person: it must never be stored
      return found({ autorita, numero: '112', data: '2023-03-30' },
        { titolo: 'Ordinanza ingiunzione nei confronti di Tizio Caio', data: '2023-03-30', tipologia: 'Prescrizioni del Garante', docweb: 9870832 });
    }
    if (autorita === 'consob' && numero === '13/25') {
      return found({ autorita, tipo: 'comunicazione', numero: '13/25', data: '2025-07-04' },
        { titolo: 'Comunicazione n. 13/25 del 4 luglio 2025 - …', data: '2025-07-04', pagina: 'comunicazione-n-13-25-del-4-luglio-2025', data_pubblicazione: '2025-07-07' });
    }
    if (autorita === 'consob' && numero === '23623') {
      return found({ autorita, tipo: 'delibera', numero: '23623', data: '2025-07-02' },
        { titolo: 'Delibera n. 23623', data: '2025-07-02', pagina: 'delibera-n-23623', data_pubblicazione: '2025-07-05' });
    }
    if (autorita === 'consob' && numero === '24000') {
      // a publication date in the future: the field is dropped, the measure kept
      return found({ autorita, tipo: 'delibera', numero: '24000', data: '2025-07-02' },
        { data: '2025-07-02', pagina: 'delibera-n-24000', data_pubblicazione: '2999-01-01' });
    }
    // a document read and without a number: no identity
    // G-752: a document with no register number, identified by its web document and its day
    if (docweb === 1712680) return found({ autorita, docweb, data: '2010-04-08' }, { titolo: 'Provvedimento in materia di videosorveglianza - 8 aprile 2010', data: '2010-04-08', docweb });
    // a document that bears no day (an FAQ): read, no identity
    if (docweb === 1990002) return found(null, { titolo: 'FAQ', docweb });
    // G-753: a CONSOB document with no number, by its page
    if (pagina === 'avviso-consob-del-9-maggio-2025-1') {
      return found({ autorita, pagina, genere: 'avviso', data: '2025-05-09' }, { titolo: 'Avviso Consob del 9 maggio 2025 …', data: '2025-05-09', pagina, data_pubblicazione: '2025-05-09' });
    }
    if (docweb === 42) return [404, { esito: 'non_trovata', motivo: 'non_disponibile' }];
    if (numero === '9999') return [404, { esito: 'non_trovata', motivo: 'inesistente' }];
    if (numero === '1/25') return [404, { esito: 'non_trovata', motivo: 'non_verificabile' }];
    if (numero === '0117520') {
      return [200, { esito: 'ambigua', candidati: ['2024-12-11', '2025-12-11'].map((data) => (
        { identita: { autorita, tipo: 'comunicazione', numero: '0117520', data }, attributi: { titolo: 'x', pagina: 'c-0117520' } })) }];
    }
    if (numero === '77') return [503, { esito: 'fonte_non_raggiungibile', fonte: 'garante_privacy' }];
    // an identity the item schema refuses: never stored, and never a 400 for the whole call
    if (numero === '55') return found({ autorita, numero: '55', data: '1990-01-01' }, {});
    return [404, { esito: 'non_trovata', motivo: 'inesistente' }];
  });
}

async function add(user: TestUser, dossierId: string, references: string[]) {
  return request(app).post(`/api/dossiers/${dossierId}/decisions`).set(authHeader(user)).send({ references });
}
const outcomes = (response: { body: { results: { outcome: string }[] } }) => response.body.results.map((r) => r.outcome);

beforeAll(() => nock.activate());
afterAll(() => nock.restore());

describe('the measures of the authorities in a dossier', () => {
  let alice: TestUser;
  let dossierId: string;
  beforeEach(async () => {
    process.env.LEGAL_API_URL = API;
    stubPythonApi();
    alice = await createTestUser('measures-alice');
    dossierId = (await request(app).post('/api/dossiers').set(authHeader(alice)).send({ name: 'Prova' })).body.id;
  });
  afterEach(() => {
    nock.cleanAll();
    if (originalLegalApiUrl === undefined) delete process.env.LEGAL_API_URL;
    else process.env.LEGAL_API_URL = originalLegalApiUrl;
  });

  it('stores a Garante and a CONSOB measure as `provvedimento` items, cited by the server', async () => {
    const response = await add(alice, dossierId, ['Garante privacy, provv. n. 112/2023', 'Consob, comunicazione n. 13/25 del 4 luglio 2025']);
    expect(response.status).toBe(200);
    expect(response.body.results).toEqual([
      expect.objectContaining({ reference: 'Garante privacy, provv. n. 112/2023', outcome: 'added',
        citation: 'Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]' }),
      expect.objectContaining({ reference: 'Consob, comunicazione n. 13/25 del 4 luglio 2025', outcome: 'added',
        citation: 'Consob, comunicazione 4 luglio 2025, n. 13/25' }),
    ]);
    const items = await prisma.dossierItem.findMany({ where: { dossierId }, orderBy: { position: 'asc' } });
    expect(items.map((i) => i.itemType)).toEqual(['provvedimento', 'provvedimento']);
    // Only what the item schema admits: no text, no title of the source (it names a person), no kind.
    expect(items[0].content).toEqual({
      autorita: 'garante_privacy', numero: '112', data: '2023-03-30', docweb: 9870832,
      etichetta: 'Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]',
    });
    expect(items[0].title).toBe('Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]');
    expect(items[1].content).toEqual({
      autorita: 'consob', tipo: 'comunicazione', numero: '13/25', data: '2025-07-04',
      pagina: 'comunicazione-n-13-25-del-4-luglio-2025', data_pubblicazione: '2025-07-07',
      etichetta: 'Consob, comunicazione 4 luglio 2025, n. 13/25',
    });
    expect(JSON.stringify(items)).not.toContain('Tizio');
    expect(response.body.results.map((r: { itemId: string }) => r.itemId)).toEqual(items.map((i) => i.id));
    // the reference goes to the source as the reader wrote it; the court's name beside it is not sent on
    expect(measureBodies).toEqual([
      { autorita: 'garante_privacy', numero: '112', anno: 2023 },
      { autorita: 'consob', tipo: 'comunicazione', numero: '13/25', data: '2025-07-04' },
    ]);
    expect(calls['/fetch_decision']).toBeUndefined();
    const read = await request(app).get(`/api/dossiers/${dossierId}`).set(authHeader(alice));
    expect(read.body.items.map((i: { citation: string }) => i.citation)).toEqual([
      'Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]', 'Consob, comunicazione 4 luglio 2025, n. 13/25']);
  });

  it('stores a measure once, however it is cited, in the call and in the dossier', async () => {
    const first = await add(alice, dossierId, ['Garante privacy, provv. n. 112/2023', 'Garante privacy, provv. 30 marzo 2023, n. 112']);
    expect(outcomes(first)).toEqual(['added', 'already_present']);
    const second = await add(alice, dossierId, ['Garante privacy, provv. 30 marzo 2023, n. 112', 'delibera Consob n. 23623']);
    expect(outcomes(second)).toEqual(['already_present', 'added']);
    expect(second.body.results[0].citation).toBe('Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]');
    expect(await prisma.dossierItem.count({ where: { dossierId } })).toBe(2);
  });

  it('stores a decision and a measure in one call, each as its own kind of item', async () => {
    const response = await add(alice, dossierId, ['Cass. civ., sez. un., n. 31310/2024', 'delibera Consob n. 23623']);
    expect(outcomes(response)).toEqual(['added', 'added']);
    const items = await prisma.dossierItem.findMany({ where: { dossierId }, orderBy: { position: 'asc' } });
    expect(items.map((i) => [i.itemType, i.title])).toEqual([
      ['sentenza', 'Cass. civ., sez. un., sent. 6 dicembre 2024, n. 31310'],
      ['provvedimento', 'Consob, delibera 2 luglio 2025, n. 23623'],
    ]);
  });

  it('drops a publication date in the future and keeps the measure', async () => {
    expect(outcomes(await add(alice, dossierId, ['delibera Consob n. 24000']))).toEqual(['added']);
    const [item] = await prisma.dossierItem.findMany({ where: { dossierId } });
    expect(item.content).not.toHaveProperty('data_pubblicazione');
  });

  it('stores a Garante document with no register number by its web document (G-752)', async () => {
    const response = await add(alice, dossierId, ['doc. web n. 1712680']);
    expect(response.body.results).toEqual([expect.objectContaining({
      outcome: 'added', citation: 'Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]' })]);
    const [item] = await prisma.dossierItem.findMany({ where: { dossierId } });
    expect(item.content).toEqual({ autorita: 'garante_privacy', docweb: 1712680, data: '2010-04-08',
      etichetta: 'Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]' });
    expect(outcomes(await add(alice, dossierId, ['doc. web n. 1712680']))).toEqual(['already_present']);
  });

  it('keeps a CONSOB document with no number added from a search result, by its page (G-753)', async () => {
    const added = await request(app).post(`/api/dossiers/${dossierId}/items`).set(authHeader(alice)).send({
      itemType: 'provvedimento', title: 'x',
      content: { autorita: 'consob', pagina: 'avviso-consob-del-9-maggio-2025-1', genere: 'avviso', data: '2025-05-09', etichetta: '-' } });
    expect(added.status).toBe(201);
    const [item] = await prisma.dossierItem.findMany({ where: { dossierId } });
    expect(item.title).toBe('Consob, avviso 9 maggio 2025');
  });

  it('reads a document that bears no day and does not store it', async () => {
    const response = await add(alice, dossierId, ['Garante privacy, doc. web n. 1990002']);
    expect(response.body.results).toEqual([expect.objectContaining({
      outcome: 'not_storable', detail: expect.stringContaining('senza numero né data') })]);
    expect(await prisma.dossierItem.count({ where: { dossierId } })).toBe(0);
  });

  it('never says a measure does not exist when the source did not say so', async () => {
    const response = await add(alice, dossierId, [
      'Garante privacy, provv. n. 9999/2023', 'Garante privacy, doc. web 42', 'Consob, comunicazione n. 1/25',
      'Garante privacy, provv. n. 77/2023', 'Garante privacy, provv. n. 55/2023']);
    expect(outcomes(response)).toEqual(['does_not_exist', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
    expect(response.body.results[0].detail).toBe('La fonte non conosce questo provvedimento.');
    expect(response.body.results[1].detail).toContain('non mostra questo documento');
    expect(response.body.results[2].detail).toContain('aggiungi la data');
    expect(response.body.results[4].detail).toContain('non sa ancora conservare');
    expect(await prisma.dossierItem.count({ where: { dossierId } })).toBe(0);
  });

  it('names the candidates of an ambiguous number by their citations', async () => {
    const response = await add(alice, dossierId, ['Consob, comunicazione n. 0117520']);
    expect(response.body.results[0]).toEqual(expect.objectContaining({
      outcome: 'ambiguous',
      candidates: ['Consob, comunicazione 11 dicembre 2024, n. 0117520', 'Consob, comunicazione 11 dicembre 2025, n. 0117520'],
      detail: expect.stringContaining('Indica la data'),
    }));
  });

  it('reads the measure before a court\'s name sent beside it', async () => {
    expect(outcomes(await add(alice, dossierId, ['Garante privacy, provv. n. 112 del 2023']))).toEqual(['added']);
  });

  it('still names the authority for words its reader cannot resolve', async () => {
    const response = await add(alice, dossierId, ['Garante privacy, provv. n. 112']);
    expect(response.body.results[0]).toEqual(expect.objectContaining({ outcome: 'court_not_supported', court: 'Garante per la protezione dei dati personali' }));
    expect(calls['/fetch_measure']).toBeUndefined();
  });

  it('adds the measure on the page without asking its source, so also while a kept copy stands in for it', async () => {
    // n. 77: asked, its source does not answer. The page sends what it shows, a text just read or a copy alike.
    const added = await request(app).post(`/api/dossiers/${dossierId}/items`).set(authHeader(alice)).send({
      itemType: 'provvedimento', title: 'x', content: { autorita: 'garante_privacy', numero: '77', data: '2023-03-30', docweb: 9990001, etichetta: '-' } });
    expect(added.status).toBe(201);
    expect(calls['/fetch_measure']).toBeUndefined();
    expect(await prisma.dossierItem.count({ where: { dossierId } })).toBe(1);
  });

  it('checks a `provvedimento` item like any other write: the label is the server\'s, the content closed', async () => {
    const add1 = await request(app).post(`/api/dossiers/${dossierId}/items`).set(authHeader(alice)).send({
      itemType: 'provvedimento', title: 'un titolo qualsiasi',
      content: { autorita: 'garante_privacy', numero: '231', data: '2021-06-10', docweb: 9677876, etichetta: 'un\'etichetta qualsiasi' } });
    expect(add1.status).toBe(201);
    const [item] = await prisma.dossierItem.findMany({ where: { dossierId } });
    expect(item.title).toBe('Garante privacy, provv. 10 giugno 2021, n. 231 [doc. web n. 9677876]');
    expect((item.content as { etichetta: string }).etichetta).toBe(item.title);

    const refused = await request(app).post(`/api/dossiers/${dossierId}/items`).set(authHeader(alice)).send({
      itemType: 'provvedimento', title: 'x', content: { autorita: 'garante_privacy', numero: '231', data: '2021-06-10', testo: 'IL GARANTE', etichetta: '-' } });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain('Contenuto del provvedimento non valido');

    // an update keeps it a measure: a note's text in its place is refused, a star is kept
    const asNote = await request(app).put(`/api/dossiers/${dossierId}/items/${item.id}`).set(authHeader(alice)).send({ content: 'una nota' });
    expect(asNote.status).toBe(400);
    const starred = await request(app).put(`/api/dossiers/${dossierId}/items/${item.id}`).set(authHeader(alice)).send({
      title: 'un altro titolo', content: { ...(item.content as object), _dossierMeta: { important: true } } });
    expect(starred.status).toBe(200);
    const after = await prisma.dossierItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.title).toBe('Garante privacy, provv. 10 giugno 2021, n. 231 [doc. web n. 9677876]');
    expect((after.content as { _dossierMeta: unknown })._dossierMeta).toEqual({ important: true });
  });

  it('moves a measure to the trash and back, named by its citation', async () => {
    await add(alice, dossierId, ['delibera Consob n. 23623']);
    const [item] = await prisma.dossierItem.findMany({ where: { dossierId } });
    const removed = await request(app).delete(`/api/dossiers/${dossierId}/items/${item.id}`).set(authHeader(alice));
    expect(removed.status).toBe(200);
    const trash = await request(app).get('/api/trash').set(authHeader(alice));
    expect(JSON.stringify(trash.body)).toContain('Consob, delibera 2 luglio 2025, n. 23623');
    const restored = await request(app).post(`/api/trash/${removed.body.trashId}/restore`).set(authHeader(alice)).send({});
    expect(restored.status).toBe(200);
    const back = await prisma.dossierItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(back.itemType).toBe('provvedimento');
  });
});
