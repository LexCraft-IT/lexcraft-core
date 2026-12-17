import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { isFlat, parseDocument, renderDocument } from '../../src/work/folder/frontMatter';
import { ROOT_ENTRIES, layoutFolder, practiceFolder, type FolderFile } from '../../src/work/folder/layout';
import { AGENTS_MD, README_MD } from '../../src/work/folder/guide';
import { KEYS, KINDS, SCHEMA_FILES, schemaFor } from '../../src/work/folder/keys';
import type { EventData, FolderModel, PracticeData } from '../../src/work/folder/model';
import { pinsFrom } from '../../src/work/folder/writer';
import { MAX_NAME, resolveInside, safeName, uniqueNames } from '../../src/work/folder/names';

/**
 * The practice folder's layout, names and files (spec §8.1), from a model in memory: no database, no disk. The tests of the
 * writer and of the wiring are in folderWrite.test.ts.
 */

const event = (over: Partial<EventData> = {}): EventData => ({
  code: 'E-0001', version: 1, proceeding: 'P-001-A', type: 'hearing', title: 'Prima udienza', date: '2027-03-10', time: '09:30', origin: null, rule: null,
  manualOverride: null, computedDate: null, effectiveDate: '2027-03-10', daysLeft: 5, ruleValidated: null, marks: [], mode: null, peremptory: false,
  responsible: null, noticeDays: null, toVerify: false, notes: null, status: 'to_do', alarm: null, doneDate: null, recheckOn: null, hearingOutcome: null,
  channel: null, receiptsComplete: false, receiptsArchived: false, receiptsArchivedOn: null, receivedAtTime: null, expectedAmountCents: null,
  paidAmountCents: null, openTaskIds: [], open: true, ...over,
});

const ARTICLE = 'Art. 1453.  Risolubilità del contratto\r\nNei contratti con prestazioni corrispettive...\n\n  comma due \u00a0con spazio unificatore.';

const practice = (over: Partial<PracticeData> = {}): PracticeData => ({
  code: 'P-001', version: 1, title: 'Rossi c. Mondo S.r.l.',
  parties: [{ role: 'client', label: null, name: 'Rossi' }, { role: 'counterparty', label: null, name: 'Mondo S.r.l.' }, { role: 'other', label: 'custode', name: 'Verdi' }],
  responsible: 'Avv. Bianchi', collaborator: null, status: 'active', outcome: null, quoteStatus: null, quoteAmountCents: 150050, notes: 'Appunti sulla pratica.',
  insolvencyProcedure: false, nextEventCode: 'E-0001', nextEventDate: '2027-03-10', alarm: null,
  proceedings: [{ code: 'P-001-A', version: 1, type: 'Giudizio ordinario', rite: null, degree: null, subject: 'Risoluzione', clientRole: null, court: 'Tribunale di Roma', section: null, docketNumber: '123/2027', decisionNumber: null, valueCents: 1000000, valueIndeterminable: false, costsAwardedCents: null, costsCollectedCents: null, status: 'open', outcome: null, notes: null, summerSuspension: 'yes', parties: [{ role: 'judge', label: null, name: 'Dott. Neri' }] }],
  events: [event(), event({ code: 'E-0002', type: 'deadline', title: 'Comparsa: "conclusionale" # 2', date: null, origin: 'E-0001', rule: 'CPC-190-C1', computedDate: '2027-04-09', effectiveDate: '2027-04-09', ruleValidated: true, marks: ['spostato dal sabato'], openTaskIds: ['t-1'] })],
  tasks: [{ id: 't-1', title: 'Preparare la comparsa', description: 'Da fare **presto**.', parentId: null, priority: 2, plannedDate: '2027-04-01', plannedTime: null, dueDate: '2027-04-09', dueTime: null, recurrence: null, completedOn: null, eventCode: 'E-0002', responsible: 'Avv. Bianchi' }],
  diary: [{ id: 'd1', date: '2027-01-05', author: 'Avv. Bianchi', text: 'Colloquio con il cliente.', kind: 'note' }],
  notesFree: [{ id: 'n-1', title: 'Appunto', text: 'Una nota libera.', aboutSourceId: 's-1' }],
  anchoredNotes: [{ id: 'a-1', sourceId: 's-1', citation: 'art. 1453 c.c.', passage: 'Nei contratti con prestazioni corrispettive', text: 'Vedi Cass. 1/2020.' }],
  sources: [{ id: 's-1', kind: 'norm', citation: 'art. 1453 c.c.', text: ARTICLE }, { id: 's-2', kind: 'decision', citation: 'Cass. civ., sent. n. 1/2020', text: null }],
  highlights: [{ sourceId: 's-1', text: 'prestazioni corrispettive', color: 'yellow', note: null }],
  documents: [{ name: 'procura.pdf', version: 1, addedOn: '2027-01-02' }],
  ...over,
});

const model = (practices: PracticeData[] = [practice()]): FolderModel => ({
  today: '2027-03-05', practices,
  week: [{ code: 'E-0001', practice: 'P-001', title: 'Prima udienza', type: 'hearing', effectiveDate: '2027-03-10', daysLeft: 5, alarm: null, status: 'to_do' }],
  month: { first: '2027-03-01', last: '2027-04-11', events: [{ code: 'E-0001', practice: 'P-001', title: 'Prima udienza', type: 'hearing', effectiveDate: '2027-03-10', daysLeft: 5, alarm: null, status: 'to_do' }] },
  alarms: [], rules: [{ code: 'CPC-190-C1', description: 'Comparsa conclusionale', reference: 'art. 190 c.p.c.', direction: 'forward', quantity: 60, unit: 'days', validated: true }],
});

const byPath = (files: FolderFile[]) => new Map(files.map((file) => [file.path, file]));

describe('the layout (spec §8.1)', () => {
  const { files, dirs } = layoutFolder(model());
  const at = byPath(files);

  it('has the guides, the schemas, the views and, per practice, one file per thing', () => {
    expect([...at.keys()].sort()).toEqual([
      'AGENTS.md', 'CLAUDE.md', 'README.md',
      '_lexcraft/conflitti.md',
      ...KINDS.map((kind) => `_lexcraft/schema/${SCHEMA_FILES[kind]}`),
      'Scadenzario/Allarmi.md', 'Scadenzario/Mese.md', 'Scadenzario/Regole.md', 'Scadenzario/Settimana.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Compiti/t-1.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Diario.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Documenti.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Eventi/E-0001.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Eventi/E-0002.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Fonti/art. 1453 c.c.md',
      'Note ancorate/Nota su art. 1453 c.c.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/Note/Appunto.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/P-001-A.md',
      'Pratiche/P-001 Rossi c. Mondo S.r.l/P-001.md',
    ].sort());
    expect(dirs).toEqual(expect.arrayContaining(['_lexcraft', '_lexcraft/schema', 'Scadenzario', 'Pratiche', 'Pratiche/P-001 Rossi c. Mondo S.r.l/Note', 'Pratiche/P-001 Rossi c. Mondo S.r.l/Fonti']));
  });

  // T201: «Cancella anche le cartelle delle pratiche» removes, at the root, only these names (the shell, LEXCRAFT_WIPE).
  it('writes nothing at the root but the entries it names as its own', () => {
    const top = new Set([...files.map((file) => file.path), ...dirs].map((entry) => entry.split('/')[0]));
    expect([...top].sort()).toEqual([...ROOT_ENTRIES].sort());
  });

  it('names the folder by code and short title, or by code alone when the setting says so', () => {
    expect(practiceFolder({ code: 'P-007', title: 'Verdi / Neri: causa' }, 'titles')).toBe('P-007 Verdi Neri causa');
    expect(practiceFolder({ code: 'P-007', title: 'Verdi' }, 'codes')).toBe('P-007');
    const codes = layoutFolder(model(), 'codes').files.map((file) => file.path).filter((p) => p.startsWith('Pratiche/'));
    expect(codes.every((p) => p.startsWith('Pratiche/P-001/'))).toBe(true);
    // No name of a client reaches a path with the codes setting, notes included.
    expect(codes.join('\n')).not.toMatch(/Rossi|Mondo|Appunto/);
    // A source with no citation, named by the title the lawyer typed, does not reach a path with codes either.
    const typed = practice({ sources: [{ id: 's-9', kind: 'norm', citation: 'Contratto Rossi', cited: false, text: 'Testo.' }], anchoredNotes: [], highlights: [], notesFree: [] });
    const paths = layoutFolder(model([typed]), 'codes').files.map((file) => file.path);
    expect(paths.join('\n')).not.toContain('Rossi');
    expect(paths).toContain('Pratiche/P-001/Fonti/fonte-s9.md');
  });

  it('writes every md as flat YAML front matter that the yaml parser reads back to what was written', () => {
    for (const file of files.filter((f) => f.path.endsWith('.md') && f.owner !== 'source' && f.entity !== 'guide')) {
      const parsed = parseDocument(file.content);
      expect(isFlat(parsed.front), file.path).toBe(true);
      // Parsing the YAML block alone, by the library, gives the same mapping.
      const block = file.content.split('\n').slice(1, file.content.split('\n').indexOf('---', 1)).join('\n');
      expect(YAML.parse(block, { schema: 'core' }) ?? {}).toEqual(parsed.front);
    }
    const written = { codice: 'P-009', cliente: 'Verdi: "il" # cliente', stato: 'yes', data: '2027-03-10', ora: '09:30', importo: 1500.5, ok: true, vuoto: null, elenco: ['a', 'b: c'] };
    const back = parseDocument(renderDocument(written, 'Corpo\n\nsecondo'));
    expect(back.front).toEqual(written);
    expect(back.body).toBe('Corpo\n\nsecondo\n');
  });

  it('keeps civil days and times as plain text and wikilinks quoted', () => {
    const e = at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Eventi/E-0002.md')!;
    expect(e.content).toContain('calcolato_da: "[[E-0001]]"');
    expect(e.content).toContain('procedimento: "[[P-001-A]]"');
    expect(e.content).toContain('pratica: "[[P-001]]"');
    expect(e.content).toContain('regola: CPC-190-C1');
    const front = parseDocument(e.content).front;
    expect(front).toMatchObject({ calcolato_da: '[[E-0001]]', calcolato_data: '2027-04-09', regola: 'CPC-190-C1', calcolato_compiti_aperti: ['[[t-1]]'], titolo: 'Comparsa: "conclusionale" # 2' });
    const hearing = parseDocument(at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Eventi/E-0001.md')!.content).front;
    expect(hearing).toMatchObject({ data: '2027-03-10', ora: '09:30', calcolato_giorni_mancanti: 5 });
  });

  it('marks what the app computes with calcolato_, and only that', () => {
    for (const kind of KINDS) {
      for (const key of Object.keys(KEYS[kind])) {
        if (key.startsWith('calcolato_')) expect(KEYS[kind][key].description, `${kind}.${key}`).toMatch(/^Computed\./);
        else expect(KEYS[kind][key].description, `${kind}.${key}`).not.toMatch(/^Computed\./);
      }
    }
    const e = parseDocument(at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Eventi/E-0002.md')!.content).front;
    expect(Object.keys(e).filter((key) => key.startsWith('calcolato_')).sort()).toEqual(['calcolato_allarme', 'calcolato_compiti_aperti', 'calcolato_da', 'calcolato_data', 'calcolato_data_effettiva', 'calcolato_giorni_mancanti', 'calcolato_regola_validata', 'calcolato_segnalazioni']);
  });

  it('keeps money as euros and the practice body as the lawyer wrote it, with the app blocks marked', () => {
    const p = at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/P-001.md')!;
    expect(parseDocument(p.content).front).toMatchObject({ codice: 'P-001', responsabile: 'Avv. Bianchi', importo_preventivo: 1500.5, titolo: 'Rossi c. Mondo S.r.l.' });
    // Parties, never the old text keys: computed, as «role: name», in their order.
    expect(parseDocument(p.content).front.calcolato_parti).toEqual(['Cliente: Rossi', 'Controparte: Mondo S.r.l.', 'custode: Verdi']);
    for (const old of ['cliente', 'controparte', 'avvocato_controparte', 'pec_avvocato_controparte']) expect(parseDocument(p.content).front).not.toHaveProperty(old);
    const proc = parseDocument(at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/P-001-A.md')!.content).front;
    expect(proc).not.toHaveProperty('giudice');
    expect(proc.calcolato_parti).toEqual(['Giudice: Dott. Neri']);
    expect(parseDocument(at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Compiti/t-1.md')!.content).front.responsabile).toBe('Avv. Bianchi');
    const body = parseDocument(p.content).body;
    expect(body.startsWith('Appunti sulla pratica.')).toBe(true);
    expect(body).toContain('<!-- lexcraft:begin procedimenti -->');
    expect(body).toContain('[[P-001-A]]');
    expect(body).toContain('[[art. 1453 c.c]]');
    expect(body).toContain('«prestazioni corrispettive» (yellow)');
  });

  it('writes an anchored note in the common folder, with the passage, the article and the practices read-only and the note in the body', () => {
    const note = at.get('Note ancorate/Nota su art. 1453 c.c.md')!;
    const parsed = parseDocument(note.content);
    expect(parsed.front).toEqual({ id: 'a-1', fonte: 'art. 1453 c.c.', passaggio: 'Nei contratti con prestazioni corrispettive', calcolato_pratiche: ['[[P-001]]'] });
    expect(parsed.body).toBe('Vedi Cass. 1/2020.\n');
    expect(KEYS['anchored-note'].passaggio.description).toMatch(/^Read-only/);
    expect(KEYS['anchored-note'].fonte.description).toMatch(/^Read-only/);
    expect(KEYS['anchored-note'].calcolato_pratiche.description).toMatch(/^Computed/);
    expect(dirs).toContain('Note ancorate');
    expect(dirs.some((dir) => dir.endsWith('/Note ancorate'))).toBe(false);
    // The practice links to it from its own file, in a block the app writes.
    const practiceFile = at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/P-001.md')!.content;
    expect(practiceFile).toContain('<!-- lexcraft:begin note-ancorate -->');
    expect(practiceFile).toContain('- [[Nota su art. 1453 c.c]] · «Nei contratti con prestazioni corrispettive»');
  });

  it('writes one file for a note whose article two practices hold, and links to it from both', () => {
    const second = practice({ code: 'P-002', title: 'Altra pratica', proceedings: [], events: [], tasks: [], diary: [], notesFree: [], documents: [], nextEventCode: null, nextEventDate: null, anchoredNotes: [{ id: 'a-1', sourceId: 's-9', citation: 'art. 1453 cod. civ.', passage: 'Nei contratti con prestazioni corrispettive', text: 'Vedi Cass. 1/2020.' }] });
    const { files } = layoutFolder({ ...model(), practices: [practice(), second] });
    const anchored = files.filter((file) => file.entity === 'anchored-note');
    expect(anchored.map((file) => file.path)).toEqual(['Note ancorate/Nota su art. 1453 c.c.md']);
    expect(parseDocument(anchored[0].content).front.calcolato_pratiche).toEqual(['[[P-001]]', '[[P-002]]']);
    for (const code of ['P-001', 'P-002']) expect(files.find((file) => file.entity === 'practice' && file.code === code)!.content).toContain('[[Nota su art. 1453 c.c]]');
    // With the codes setting no word of the lawyer's is in its name.
    expect(layoutFolder({ ...model(), practices: [practice(), second] }, 'codes').files.filter((file) => file.entity === 'anchored-note').map((file) => file.path)).toEqual(['Note ancorate/A-a1.md']);
  });

  it('writes a source as its stored text and nothing else, read-only', () => {
    const source = at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Fonti/art. 1453 c.c.md')!;
    expect(source.content).toBe(ARTICLE);
    expect(source.owner).toBe('source');
    // A decision has no stored text: no file, only a line in the practice.
    expect([...at.keys()].some((p) => p.includes('Cass. civ.'))).toBe(false);
  });

  it('gives every kind a JSON Schema in English that names its keys and the app’s empty-means-none', () => {
    for (const kind of KINDS) {
      const schema = JSON.parse(at.get(`_lexcraft/schema/${SCHEMA_FILES[kind]}`)!.content) as { properties: Record<string, { description: string }>; additionalProperties: boolean };
      expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(Object.keys(KEYS[kind])));
      for (const key of Object.keys(KEYS[kind])) expect(schema.properties[key].description, `${kind}.${key}`).toMatch(/^[A-Z]/);
      expect(schema).toEqual(JSON.parse(JSON.stringify(schemaFor(kind))));
    }
  });

  it('writes the diary append-only in date order, one entry per heading, and an empty conflicts list', () => {
    const diary = parseDocument(at.get('Pratiche/P-001 Rossi c. Mondo S.r.l/Diario.md')!.content).body;
    expect(diary).toContain('## 2027-01-05 · nota');
    expect(parseDocument(at.get('_lexcraft/conflitti.md')!.content).body).toContain('Nessun conflitto');
  });

  it('is the same text on a second run (nothing to rewrite)', () => {
    expect(layoutFolder(model()).files).toEqual(files);
  });
});

describe('AGENTS.md (spec §8.6, §8.5)', () => {
  it('opens by saying the folder is plain text and that an agent sends what it reads to its provider', () => {
    const [first] = AGENTS_MD.split('\n');
    expect(first).toMatch(/testo semplice/);
    expect(first).toMatch(/fornitore del proprio modello/);
  });

  it('says what may be edited and what never, and to validate against the schemas', () => {
    expect(AGENTS_MD).toMatch(/Cosa si può modificare[\s\S]*calcolato_[\s\S]*nuovo-[\s\S]*in fondo/);
    // With the read-back, the guides say that an edit is read and applied, and where a refused one is listed.
    expect(AGENTS_MD).toContain('rilegge');
    expect(README_MD).toContain('conflitti.md');
    expect(`${AGENTS_MD}${README_MD}`).not.toContain('vista in sola lettura');
    expect(AGENTS_MD).toMatch(/Cosa non si tocca mai[\s\S]*Fonti\/[\s\S]*passaggio[\s\S]*_lexcraft\//);
    expect(AGENTS_MD).toMatch(/_lexcraft\/schema\//);
    const files = byPath(layoutFolder(model()).files);
    expect(files.get('AGENTS.md')!.content).toBe(AGENTS_MD);
    expect(files.get('CLAUDE.md')!.content).toMatch(/AGENTS\.md/);
    expect(files.get('README.md')!.content.split('\n')[0]).toMatch(/testo semplice/);
  });
});

describe('names that become paths', () => {
  const BAD = ['../../etc/passwd', '..\\..\\Windows', 'a/b', 'a\\b', '..', '.', '...', 'con', 'CON.txt', 'nul', 'lpt1', 'x\u0000y', 'x\ny', 'tab\tnome', '  ', '', 'a: b|c?d*e<f>g"h', 'nome.', ' nome ', '.nascosto', 'a\u202Eb', '[[link]] #tag ^id', 'x'.repeat(500), '😀'.repeat(200)];

  it.each(BAD)('turns %j into a single safe segment', (bad) => {
    const name = safeName(bad);
    expect(name.length).toBeGreaterThan(0);
    expect(Array.from(name).length).toBeLessThanOrEqual(MAX_NAME);
    expect(name).not.toMatch(/[\\/:*?"<>|[\]#^\u0000-\u001f]/);
    expect(name).not.toMatch(/^\.|\.$|^\s|\s$/);
    expect(name).not.toBe('..');
    expect(name).not.toMatch(/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i);
    // It stays inside a root, as a file and as a folder.
    expect(() => resolveInside('/tmp/lexcraft-root', `Pratiche/${name}/${name}.md`)).not.toThrow();
  });

  it('refuses a path that leaves the root, however it is spelt', () => {
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/Windows', 'a//b', 'a/./b', '', 'a\\b', 'a\u0000b']) {
      expect(() => resolveInside('/tmp/lexcraft-root', bad), bad).toThrow();
    }
    // The joined path is the platform's own: back slashes and a drive on Windows.
    expect(resolveInside('/tmp/lexcraft-root', 'Pratiche/P-001/P-001.md')).toBe(path.resolve('/tmp/lexcraft-root', 'Pratiche', 'P-001', 'P-001.md'));
  });

  it('gives two notes with the same title two names, each with its own id, in any order', () => {
    const a = uniqueNames([{ key: 'id-aaaaaa1', base: 'Nota' }, { key: 'id-bbbbbb2', base: 'nota' }, { key: 'id-cccccc3', base: 'Altra' }]);
    expect(a.get('id-aaaaaa1')).not.toBe(a.get('id-bbbbbb2'));
    expect(a.get('id-cccccc3')).toBe('Altra');
    expect(layoutFolder(model([practice({ title: '../../x' })])).files.every((file) => !file.path.includes('..'))).toBe(true);
  });
});

describe('names kept from an earlier run (pins)', () => {
  const diaryOf = (entries: Array<{ id: string; text: string }>) => {
    const plan = layoutFolder(model([practice({ diary: entries.map((entry) => ({ ...entry, date: '2027-01-05', author: null, kind: 'note' })) })]));
    return parseDocument(plan.files.find((file) => file.path.endsWith('/Diario.md'))!.content).body;
  };

  it('keeps the entries of one day in the order they were written, not the order of their ids', () => {
    const body = diaryOf([{ id: 'zzz', text: 'PRIMA' }, { id: 'aaa', text: 'SECONDA' }, { id: 'mmm', text: 'TERZA' }]);
    expect(body.indexOf('PRIMA')).toBeLessThan(body.indexOf('SECONDA'));
    expect(body.indexOf('SECONDA')).toBeLessThan(body.indexOf('TERZA'));
  });

  it('puts the folder, the files and every link that names them at the pinned names, from one table', () => {
    const pins = { folders: new Map([['P-001', 'P-001 Titolo vecchio']]), stems: new Map([['note:n-1', 'Nome vecchio'], ['source:s-1', 'art. 1453 vecchio'], ['anchored-note:a-1', 'Mia nota ancorata']]) };
    const { files } = layoutFolder(model(), 'titles', pins);
    const paths = files.map((file) => file.path);
    expect(paths).toContain('Pratiche/P-001 Titolo vecchio/Note/Nome vecchio.md');
    expect(paths).toContain('Pratiche/P-001 Titolo vecchio/Fonti/art. 1453 vecchio.md');
    const anchored = files.find((file) => file.entity === 'anchored-note')!;
    expect(anchored.path).toBe('Note ancorate/Mia nota ancorata.md');
    expect(files.find((file) => file.entity === 'practice')!.content).toContain('[[Mia nota ancorata]]');
    expect(parseDocument(files.find((file) => file.entity === 'note')!.content).front.riferita_a).toBe('[[art. 1453 vecchio]]');
    expect(files.find((file) => file.entity === 'practice')!.content).toContain('[[art. 1453 vecchio]]');
  });

  it('gives a name a pinned item keeps to nobody else, in any case', () => {
    const names = uniqueNames([{ key: 'a', base: 'Memoria' }, { key: 'b', base: 'Bozza' }, { key: 'c', base: 'bozza' }], new Map([['a', 'Bozza']]));
    expect(names.get('a')).toBe('Bozza');
    expect(new Set([...names.values()].map((name) => name.toLowerCase())).size).toBe(3);
  });

  it('takes a name over only if it has the style in force: no title ever returns under codes', () => {
    const records = [
      { path: 'Pratiche/P-001 Rossi/P-001.md', entity: 'practice', code: 'P-001', fingerprint: 'x', content: '' },
      { path: 'Pratiche/P-001 Rossi/Note/Bozza.md', entity: 'note', code: 'n-12345678-aaaa', fingerprint: 'x', content: '' },
      { path: 'Pratiche/P-001 Rossi/Fonti/art. 1 c.c.md', entity: 'source', code: 's-1', fingerprint: 'x', content: '' },
      { path: 'Pratiche/P-002/P-002.md', entity: 'practice', code: 'P-002', fingerprint: 'x', content: '' },
      { path: 'Pratiche/P-002/Note/N-n1234567.md', entity: 'note', code: 'n-12345678-bbbb', fingerprint: 'x', content: '' },
    ];
    const titles = pinsFrom(records, 'titles');
    expect([...titles.folders!]).toEqual([['P-001', 'P-001 Rossi']]);
    expect([...titles.stems!.keys()].sort()).toEqual(['note:n-12345678-aaaa', 'source:s-1']);
    const codes = pinsFrom(records, 'codes');
    expect([...codes.folders!]).toEqual([['P-002', 'P-002']]);
    expect([...codes.stems!.keys()].sort()).toEqual(['note:n-12345678-bbbb', 'source:s-1']);
  });
});
