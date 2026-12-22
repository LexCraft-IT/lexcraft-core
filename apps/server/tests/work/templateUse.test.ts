import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, addParty, addSubject, app, authHeader, changesOf, fixClock, handEvent, lawyer, made, onLocalFile, prisma, request, resetClockAfterEach, selfMember, type Lawyer } from './support';

/**
 * Using a template through the routes (spec 2026-12-10 §5.2, §6, §7, §11): the preview, the document made from it, the
 * copy, the export. Invented names only.
 */

const CANARY = 'CANARIO';
const field = (name: string) => ({ type: 'field', name });
const ask = (label: string) => ({ type: 'ask', label });
const body = (...content: unknown[]) => ({ schemaVersion: 1, content: [{ type: 'paragraph', style: 'text', content }] });

resetClockAfterEach();

describe.skipIf(!onLocalFile)('using a template', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-templates-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  const template = async (api: Lawyer, text: unknown, extra: Record<string, unknown> = {}) => {
    const res = await api.post('/document-templates', { name: 'Diffida', body: text, ...extra });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  };
  const preview = (api: Lawyer, id: string, use: Record<string, unknown>) => api.post(`/document-templates/${id}/preview`, use);
  const valuesOf = (answer: { fields: Array<{ name: string; value: string | null }> }) => Object.fromEntries(answer.fields.map((row) => [row.name, row.value]));
  const words = async (api: Lawyer, id: string) => {
    const res = await request(app).get(`/api/work/documents/${id}/content`).set(authHeader(api.user)).buffer(true).parse((answer, done) => {
      const parts: Buffer[] = [];
      answer.on('data', (chunk: Buffer) => parts.push(chunk));
      answer.on('end', () => done(null, Buffer.concat(parts)));
    });
    return Buffer.from(unzipSync(res.body as Buffer)['word/document.xml']).toString('utf8');
  };
  const eventsOf = async (api: Lawyer, type: string) => (await prisma.workActivity.findMany({ where: { type, register: { userId: api.user.id } }, orderBy: { createdAt: 'asc' } })).map((row) => row.data as Record<string, unknown>);

  it('reads each field from its one place: the signer, the parties in their order, the proceeding, the event', async () => {
    fixClock('2026-12-10T09:00:00Z');
    const api = await lawyer();
    const { practice, proceeding } = await made(api, { name: 'Bianchi contro Verdi' }, { docketNumber: '123/2026', section: 'II', subject: 'Vendita', valueCents: 1234567 });
    const event = await handEvent(api, proceeding.code, '2027-03-01', { title: 'Prima udienza', time: '09:30' });
    const anna = await addSubject(api, 'Anna Bianchi', { taxCode: 'BNCNNA80A41F205X', address: 'via Roma 1\n20100 Milano' });
    const bruno = await addSubject(api, 'Bruno Bianchi');
    const gone = await addSubject(api, 'Carlo Bianchi');
    await addParty(api, practice.code, anna, 'client');
    await addParty(api, practice.code, bruno, 'client');
    const out = await addParty(api, practice.code, gone, 'client');
    await api.del(`/parties/${out.id}?version=${out.version}`);
    await addParty(api, practice.code, await addSubject(api, 'Dario Verdi'), 'counterparty');
    await addParty(api, practice.code, await addSubject(api, 'Verdi S.r.l.'), 'counterparty', { proceeding: proceeding.code });
    await addParty(api, practice.code, await addSubject(api, 'Avv. Elena Neri', { pec: 'neri@pec.example.invalid' }), 'counterparty_lawyer');
    const giulia = await addMember(api, 'Avv. Giulia Sala', { bar: 'Milano', title: 'Avv.' });
    const self = await selfMember(api);
    const version = (await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code, register: { userId: api.user.id } } })).version;
    expect((await api.patch(`/practices/${practice.code}`, { responsibleMemberId: self, version })).status).toBe(200);

    const names = ['studio.nome', 'avvocato.nome', 'avvocato.foro', 'cliente.nome', 'cliente.indirizzo', 'cliente.pec', 'clienti.nomi', 'controparte.nome', 'controparti.nomi', 'avvocato_controparte.nome', 'avvocato_controparte.pec', 'pratica.codice', 'pratica.titolo', 'procedimento.ufficio', 'procedimento.ruolo_generale', 'procedimento.valore', 'evento.titolo', 'evento.data', 'evento.ora', 'oggi'];
    const { id } = await template(api, body(...names.map(field)));
    const whole = (await preview(api, id, { practice: practice.code })).body;
    expect(valuesOf(whole)).toMatchObject({
      'studio.nome': 'avvocato', 'avvocato.nome': 'avvocato', 'cliente.nome': 'Anna Bianchi', 'cliente.indirizzo': 'via Roma 1\n20100 Milano', 'cliente.pec': null, 'clienti.nomi': 'Anna Bianchi e Bruno Bianchi', 'controparte.nome': 'Dario Verdi',
      'avvocato_controparte.nome': 'Avv. Elena Neri', 'avvocato_controparte.pec': 'neri@pec.example.invalid', 'pratica.codice': practice.code, 'pratica.titolo': 'Bianchi contro Verdi', 'procedimento.ufficio': null, 'evento.data': null, oggi: '10 dicembre 2026',
    });
    expect(whole).toMatchObject({ clients: 2, counterparties: 1, number: 1, approved: true, proposedName: `Diffida ${practice.code}.docx` });
    // An event brings its proceeding, whose own parties come first; another member signs.
    const chosen = (await preview(api, id, { practice: practice.code, event: event.code, signer: giulia })).body;
    expect(valuesOf(chosen)).toMatchObject({
      'avvocato.nome': 'Avv. Giulia Sala', 'avvocato.foro': 'Milano', 'controparte.nome': 'Verdi S.r.l.', 'controparti.nomi': 'Verdi S.r.l. e Dario Verdi', 'procedimento.ufficio': 'Tribunale di Roma',
      'procedimento.ruolo_generale': '123/2026', 'procedimento.valore': '€ 12.345,67', 'evento.titolo': 'Prima udienza', 'evento.data': '1° marzo 2027', 'evento.ora': '9:30',
    });
  });

  it('never signs with a lawyer who left, with the name the app gave, or with a judge nobody sees any more', async () => {
    const api = await lawyer('profilo-locale');
    const { practice, proceeding } = await made(api);
    const { id } = await template(api, body(field('avvocato.nome'), field('avvocato.foro'), field('studio.nome'), field('giudice.nome')));
    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: practice.code, register: { userId: api.user.id } } });
    const responsible = (memberId: string) => prisma.workPractice.update({ where: { id: row.id }, data: { responsibleMemberId: memberId } });
    const read = async (use: Record<string, unknown> = {}) => valuesOf((await preview(api, id, { practice: practice.code, proceeding: proceeding.code, ...use })).body);
    // A file made by the release before may still hold the judge's written name, which no page shows.
    await prisma.workProceeding.updateMany({ where: { code: proceeding.code, practiceId: row.id }, data: { judge: 'Dott. Vecchio' } });
    await responsible(await selfMember(api));
    expect(await read()).toEqual({ 'avvocato.nome': null, 'avvocato.foro': null, 'studio.nome': null, 'giudice.nome': null });
    const giulia = await addMember(api, 'Giulia Sala', { bar: 'Milano', title: 'Avv.' });
    await responsible(giulia);
    expect(await read()).toMatchObject({ 'avvocato.nome': 'Avv. Giulia Sala', 'avvocato.foro': 'Milano' });
    expect((await api.patch(`/members/${giulia}`, { state: 'left', version: 1 })).status).toBe(200);
    expect(await read()).toMatchObject({ 'avvocato.nome': null, 'avvocato.foro': null });
    expect((await preview(api, id, { practice: practice.code, signer: giulia })).status).toBe(400);
  });

  it('makes a document with its gaps in yellow, the template named on its version, and an event without a word of it', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    await addParty(api, practice.code, await addSubject(api, `${CANARY} cliente`), 'client');
    const { id } = await template(api, body({ type: 'text', text: 'Gentile ' }, field('cliente.nome'), field('cliente.pec'), ask(`${CANARY} somma`), ask('Termine')), { name: `${CANARY} modello`, folder: 'Corrispondenza' });
    const use = { practice: practice.code, proceeding: proceeding.code, answers: [{ ask: `${CANARY} somma`, value: `${CANARY} <100> {{oggi}}` }] };
    const shown = (await preview(api, id, use)).body;
    expect(shown.asks).toEqual([{ ask: `${CANARY} somma`, value: `${CANARY} <100> {{oggi}}` }, { ask: 'Termine', value: null }]);
    expect(await prisma.workDocument.count()).toBe(0);

    const res = await api.post('/documents/from-template', { ...use, template: id, number: shown.number });
    expect(res.status).toBe(201);
    expect(res.body.missing).toEqual({ fields: ['cliente.pec'], asks: ['Termine'] });
    expect(res.body.document).toMatchObject({ name: shown.proposedName, folder: 'Corrispondenza', type: 'word', preview: 'docx', currentVersion: 1, proceeding: { code: proceeding.code }, versions: [{ number: 1, template: { id, name: `${CANARY} modello`, number: 1 } }] });
    const xml = await words(api, res.body.document.id);
    expect(xml).toContain(`${CANARY} cliente`);
    expect(xml).toContain(`${CANARY} &lt;100&gt; {{oggi}}`);
    expect(xml).toContain('[manca: PEC del cliente]');
    expect(xml).toContain('[manca: Termine]');

    expect(await eventsOf(api, 'document_generated')).toMatchObject([{ result: 'done', template: 'firm', proceeding: true, eventType: null, signer: false, filled: ['cliente.nome'], missing: ['cliente.pec'], asksAnswered: 1, asksLeft: 1, clients: 1, counterparties: 0, nameChanged: false, folderChanged: false }]);
    expect(await eventsOf(api, 'template_previewed')).toHaveLength(1);
    expect(await eventsOf(api, 'document_imported')).toEqual([]);
    const told = JSON.stringify([await prisma.workActivity.findMany({ where: { register: { userId: api.user.id } }, select: { data: true } }), await changesOf('document', practice.code), await changesOf('document-template', '')]);
    expect(told).not.toContain(CANARY);
    expect(told).not.toContain(id);
  });

  it('refuses a template that changed since the preview, a foreign question, and leaves nothing behind', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const other = await made(api);
    const { id } = await template(api, body(ask('Somma')));
    await api.patch(`/document-templates/${id}`, { body: body(ask('Altro')), version: 1 });
    const files = readdirSync(dir).length;
    const send = (extra: Record<string, unknown>) => api.post('/documents/from-template', { practice: practice.code, template: id, number: 2, ...extra });
    // The answer is to the question the first version asked.
    expect((await send({ number: 1, answers: [{ ask: 'Somma', value: '10' }] })).body.error).toBe('template_changed');
    const foreign = await send({ answers: [{ ask: CANARY, value: CANARY }] });
    expect([foreign.status, foreign.text.includes(CANARY)]).toEqual([400, false]);
    expect((await send({ proceeding: other.proceeding.code })).status).toBe(400);
    expect((await send({ practice: 'P-999' })).status).toBe(404);
    expect((await send({ signer: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    expect((await send({ folder: 'a/b/c/d/e' })).status).toBe(400);
    expect((await send({ name: ' ' })).status).toBe(400);
    expect((await send({ name: '.DOCX ' })).status).toBe(400);
    expect(await prisma.workDocument.count()).toBe(0);
    expect(readdirSync(dir)).toHaveLength(files);
    expect((await eventsOf(api, 'document_generated')).map((event) => event.result)).toEqual(['template_changed', 'invalid', 'invalid', 'not_found', 'invalid', 'invalid', 'invalid', 'invalid']);
    const named = await send({ name: 'Lettera', folder: 'Uscita', date: '2026-12-01' });
    expect(named.body.document).toMatchObject({ name: 'Lettera.docx', folder: 'Uscita', date: '2026-12-01' });
    expect((await send({ name: ' Lettera due .DOCX ' })).body.document.name).toBe('Lettera due.docx');
  });

  it('offers the app’s templates first, to use and to copy, never to change; their documents say nobody approved them', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    await template(api, body(ask('Somma')), { name: 'A mio modo' });
    const list = (await api.get('/document-templates')).body.templates;
    expect(list.map((row: { origin: string }) => row.origin)).toEqual([...Array.from({ length: 6 }, () => 'lexcraft'), 'firm']);
    const key = 'lexcraft.diffida';
    const own = (await api.get(`/document-templates/${key}`)).body;
    expect(own).toMatchObject({ id: key, origin: 'lexcraft', approvedOn: null, versions: [], source: { licence: 'Apache-2.0' } });
    expect((await api.patch(`/document-templates/${key}`, { name: 'x', version: 1 })).body.error).toBe('template_builtin');
    expect((await api.del(`/document-templates/${key}?version=1`)).body.error).toBe('template_builtin');
    expect((await api.get('/document-templates/lexcraft.niente')).status).toBe(404);

    expect((await preview(api, key, { practice: practice.code })).body.approved).toBe(false);
    const document = (await api.post('/documents/from-template', { practice: practice.code, template: key, number: 1 })).body.document;
    expect(document.versions[0].template).toEqual({ id: key, name: 'Diffida di pagamento', number: 1 });
    expect(await words(api, document.id)).toContain('da approvare');

    const copy = (await api.post(`/document-templates/${key}/copy`, { name: 'La mia diffida' })).body;
    expect(copy).toMatchObject({ origin: 'firm', name: 'La mia diffida', copiedFrom: key, body: own.body, source: null });
    expect(await eventsOf(api, 'template_saved')).toContainEqual(expect.objectContaining({ how: 'copy', copiedFrom: key }));
    // A copy nobody touched has the same words nobody approved; once changed, they are the firm's.
    const untouched = (await api.post('/documents/from-template', { practice: practice.code, template: copy.id, number: 1 })).body.document;
    expect(await words(api, untouched.id)).toContain('da approvare');
    const changed = (await api.patch(`/document-templates/${copy.id}`, { body: body(ask('Somma')), version: 1 })).body;
    const mine = (await api.post('/documents/from-template', { practice: practice.code, template: copy.id, number: changed.currentVersion })).body.document;
    expect(await words(api, mine.id)).not.toContain('da approvare');
    expect((await api.post('/documents/from-template', { practice: 'P-999', template: key, number: 1, proceeding: 'P-999-A' })).status).toBe(404);
    expect((await eventsOf(api, 'document_generated')).at(-1)).toMatchObject({ result: 'not_found', template: key, proceeding: true });
    // Gone for good, its documents no longer name it.
    await api.del(`/document-templates/${copy.id}?version=2`);
    await api.del(`/document-templates/${copy.id}/permanent?version=3`);
    expect((await api.get(`/documents/${mine.id}`)).body.versions[0].template).toBeNull();
  });

  it('exports the text alone, and refuses while it holds what this computer knows of somebody', async () => {
    const api = await lawyer();
    await addSubject(api, 'Mario Rossi', { taxCode: 'RSSMRA80A01F205X', address: 'via Garibaldi 12, Torino', phone: '011 5550100' });
    await addMember(api, 'Avv. Giulia Sala', { pec: 'sala@pec.example.invalid' });
    await addSubject(api, 'Mario De Luca');
    await addSubject(api, 'Maria Grazia Neri');
    await addSubject(api, 'Alfa S.r.l.', { phone: '+39 02 1234567' });
    const { hasLogo: _hasLogo, ...look } = (await api.get('/letterhead')).body;
    await api.put('/letterhead', { ...look, above: [{ text: 'Corso Venezia 9 - tel. 02 7654321', align: 'left', bold: false }] });
    const clean = await template(api, body({ type: 'text', text: 'Gentile ' }, field('cliente.nome'), ask('Somma')), { description: 'Primo sollecito', folder: 'Corrispondenza' });
    const file = await api.get(`/document-templates/${clean.id}/export`);
    expect([file.status, file.body]).toEqual([200, { format: 'lexcraft-template', formatVersion: 1, name: 'Diffida', description: 'Primo sollecito', body: body({ type: 'text', text: 'Gentile ' }, field('cliente.nome'), ask('Somma')) }]);
    const t = (value: string, marks?: string[]) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
    const found = async (...content: unknown[]) => {
      const { id } = await template(api, body(...content));
      const res = await api.get(`/document-templates/${id}/export`);
      return res.status === 200 ? null : res.body;
    };
    const one = await found(t('Egr. Sig. ROSSI,  '), t('Mario', ['bold']));
    expect(one).toEqual({ detail: expect.any(String), error: 'template_names_people', places: [{ where: 'text', block: 0, kind: 'name' }] });
    for (const [text, kind] of [['rssmra80a01f205x', 'code'], ['VRDLGU75C15H501Z', 'code'], ['P.IVA 12345678901', 'code'], ['IT60 X054 2811 1010 0000 0123 456', 'code'], ['in Via Garibaldi 12 Torino', 'address'], ['tel. 011-5550100', 'contact'], ['altri@example.invalid', 'contact'], ["l'Avv. Giulia Sala", 'name'],
      ['De Luca Mario', 'name'], ['NERI Maria Grazia', 'name'], ['la Alfa Srl', 'name'], ['RSS MRA 80A01 F205X', 'code'], ['02 1234567', 'contact'], ['021234567', 'contact'], ['DE89 3704 0044 0532 0130 00 presso la banca', 'code'],
      ['via Garibaldi 12, Roma', 'address'], ['Corso Venezia 9', 'address'], ['0039 02 7654321', 'contact']] as const) {
      expect((await found(t(text)))?.places, text).toEqual([{ where: 'text', block: 0, kind }]);
    }
    expect(await found(ask('Indirizzo di Mario Rossi'))).not.toBeNull();
    await addMember(api, 'Luca Porta', { shortName: 'Porta' });
    for (const plain of ['La somma di Euro 1.000,00 è dovuta ai sensi dell’art. 1219 c.c.', 'si apre la porta della sala riunioni', 'D.Lgs. 231/2002 e D.M. 55/2014, R.G. 1234/2026, GU 12 del 2024', "l'Avvocato e il titolare effettivo dello Studio"]) expect(await found(t(plain)), plain).toBeNull();
    // No spaces for 300 thousand characters: answered at once.
    const start = performance.now();
    await found(...Array.from({ length: 14 }, () => t('a.b-c'.repeat(3_900))));
    expect(performance.now() - start).toBeLessThan(5_000);
    for (const key of ['procura-giudizio', 'comparsa', 'incarico', 'diffida-imprese']) expect((await api.get(`/document-templates/lexcraft.${key}/export`)).status, key).toBe(200);
    expect((await eventsOf(api, 'template_exported'))[0]).toEqual({ result: 'done', template: 'firm', name: 0, code: 0, contact: 0, address: 0 });
    expect(JSON.stringify(await eventsOf(api, 'template_exported'))).not.toMatch(/Rossi|Sala/i);
  });
});
