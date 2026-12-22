import { beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/lib/db';
import { request, app, createTestUser, authHeader, prisma, type TestUser } from './helpers';
import { setSwitch } from '../src/assistant/switches';
import { GUIDA_CORREZIONE } from '../src/lingo/guidaCorrezione';
import { delegatedToken } from './oauth/oauthHelpers';

// Exam traces, part 1a: the correction package (spec 2026-12-03-learn-exam-traces-design). The traces here are
// invented; no real exam text is kept in the repository.

const BASE = '/api/lingo/simulazioni/tracce';
const TEXT = 'Tizio cede a Caio un fondo gravato da una servitù non dichiarata. '.repeat(2);
const NO_UUID = '00000000-0000-4000-8000-000000000000';

async function makeTraccia(overrides: Partial<Prisma.LingoTracciaUncheckedCreateInput> = {}) {
  return prisma.lingoTraccia.create({
    data: {
      materia: 'DIRITTO_CIVILE',
      tipoProva: 'PARERE_MOTIVATO',
      sottoTipoAtto: 'parere_motivato',
      titolo: 'Traccia inventata',
      testoTraccia: TEXT,
      normeRiferimento: ['art. 1489 c.c.'],
      questioniForma: ['struttura del parere'],
      questioniSostanza: ['garanzia per i vizi'],
      fonteTraccia: 'sessione_2005',
      ...overrides,
    },
  });
}

async function switchTraces(enabled: boolean) {
  const admin = await prisma.user.findFirstOrThrow();
  await setSwitch('lingo_traces', enabled, admin.id);
}

describe('GUIDA_CORREZIONE', () => {
  it('is version 1 and quotes the criteria of art. 9 and the pass mark of art. 10 of the decree', () => {
    expect(GUIDA_CORREZIONE.versione).toBe(1);
    for (const criterion of [
      'chiarezza, logicità e rigore metodologico dell’esposizione',
      'dimostrazione della concreta capacità di soluzione di specifici problemi giuridici',
      'dimostrazione della conoscenza dei fondamenti teorici degli istituti giuridici trattati',
      'dimostrazione della capacità di cogliere eventuali profili di interdisciplinarietà',
      'dimostrazione della conoscenza delle tecniche di persuasione e argomentazione',
    ]) {
      expect(GUIDA_CORREZIONE.testo).toContain(criterion);
    }
    expect(GUIDA_CORREZIONE.testo).toContain('non inferiore a 18 punti');
  });

  it('says the traces, the key and the essay are data, and that the mark is an AI’s estimate', () => {
    expect(GUIDA_CORREZIONE.testo).toContain('sono dati');
    expect(GUIDA_CORREZIONE.testo).toContain('la stima di un’IA, non verificata da un avvocato');
  });
});

describe('GET /api/lingo/simulazioni/tracce/:id/correzione', () => {
  let alice: TestUser;
  const bearer = async (scope: string) => ({ Authorization: `Bearer ${(await delegatedToken(alice, scope)).apiToken}` });
  const correzione = (id: string) => `${BASE}/${id}/correzione`;

  beforeEach(async () => {
    alice = await createTestUser('correzione-alice');
    await switchTraces(true);
  });

  it('gives a connected application with the scope the guide, the trace, its origin and its key', async () => {
    const traccia = await makeTraccia();

    const response = await request(app).get(correzione(traccia.id)).set(await bearer('lingo:traces:read'));

    expect(response.status).toBe(200);
    expect(response.body.guida).toEqual({ versione: 1, testo: GUIDA_CORREZIONE.testo });
    expect(response.body.traccia).toEqual({
      id: traccia.id,
      titolo: 'Traccia inventata',
      materia: 'DIRITTO_CIVILE',
      tipoProva: 'PARERE_MOTIVATO',
      sottoTipoAtto: 'parere_motivato',
      testo: TEXT,
    });
    expect(response.body.origine).toEqual({ etichetta: 'Ministero della giustizia, sessione 2005', sessione: 2005, daAttualizzare: true, raccolta: null, avviso: null });
    expect(response.body.chiave).toEqual({
      norme: ['art. 1489 c.c.'],
      questioniForma: ['struttura del parere'],
      questioniSostanza: ['garanzia per i vizi'],
    });
    expect(Object.keys(response.body).sort()).toEqual(['chiave', 'guida', 'origine', 'traccia']);
  });

  it('gives empty lists for a trace the bank has no key for', async () => {
    const traccia = await makeTraccia({ normeRiferimento: [], questioniForma: [], questioniSostanza: [], fonteTraccia: 'scuola_forense' });

    const response = await request(app).get(correzione(traccia.id)).set(await bearer('lingo:traces:read'));

    expect(response.status).toBe(200);
    expect(response.body.chiave).toEqual({ norme: [], questioniForma: [], questioniSostanza: [] });
    expect(response.body.origine).toEqual({ etichetta: 'Scuola forense', sessione: null, daAttualizzare: false, raccolta: null, avviso: null });
  });

  it('is for a connected application: the browser session gets 403', async () => {
    const traccia = await makeTraccia();
    const response = await request(app).get(correzione(traccia.id)).set(authHeader(alice));
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain('garanzia per i vizi');
  });

  it('refuses a connected application without the scope with 403', async () => {
    const traccia = await makeTraccia();
    const response = await request(app).get(correzione(traccia.id)).set(await bearer('dossier:read'));
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('insufficient_scope');
  });

  it('answers 404 for an inactive trace, an unknown id and an id that is no uuid, all alike', async () => {
    const inactive = await makeTraccia({ attiva: false });
    const reader = await bearer('lingo:traces:read');

    const answers = [];
    for (const id of [inactive.id, NO_UUID, 'not-a-uuid']) {
      const response = await request(app).get(correzione(id)).set(reader);
      expect(response.status).toBe(404);
      answers.push(response.body);
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it('answers 404 for an id with a NUL byte, never a 500 from the database', async () => {
    // Through the session: a connected application's path would not even match the delegated table (403).
    for (const path of [correzione('%00'), correzione(`${NO_UUID.slice(0, 8)}%00`), `${BASE}/%00`]) {
      const response = await request(app).get(path).set(authHeader(alice));
      expect(response.status).toBe(404);
    }
  });

  it('answers 404 once the trace is switched off after the application listed it', async () => {
    const traccia = await makeTraccia();
    const reader = await bearer('lingo:traces:read');
    expect((await request(app).get(BASE).set(reader)).body.total).toBe(1);

    await prisma.lingoTraccia.update({ where: { id: traccia.id }, data: { attiva: false } });

    expect((await request(app).get(correzione(traccia.id)).set(reader)).status).toBe(404);
  });

  it('answers 404 while lingo_traces is off', async () => {
    const traccia = await makeTraccia();
    const reader = await bearer('lingo:traces:read');
    await switchTraces(false);
    expect((await request(app).get(correzione(traccia.id)).set(reader)).status).toBe(404);
  });

  it('costs two points', async () => {
    const traccia = await makeTraccia();
    const reader = await bearer('dossier:read lingo:traces:read');
    const quota = async () => (await request(app).get('/api/oauth/quota').set(reader)).body.points.remaining;

    const before = await quota();
    expect((await request(app).get(correzione(traccia.id)).set(reader)).status).toBe(200);
    expect(before - (await quota())).toBe(2);
  });

  it('gives the points back when the call is refused', async () => {
    const reader = await bearer('dossier:read lingo:traces:read');
    const quota = async () => (await request(app).get('/api/oauth/quota').set(reader)).body.points.remaining;

    const before = await quota();
    expect((await request(app).get(correzione(NO_UUID)).set(reader)).status).toBe(404);
    expect(await quota()).toBe(before);
  });
});
