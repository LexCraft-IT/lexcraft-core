import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { startFolderJob as StartFolderJob, FolderJob } from '../../src/work/folder/job';
import { addMember, addParty, addSubject, computedEvent, handEvent, lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const job = onLocalFile ? await import('../../src/work/folder/job') : null;
const startFolderJob: typeof StartFolderJob = job ? job.startFolderJob : (() => { throw new Error('local mode only'); });
const entryText = onLocalFile ? await import('../../src/assistant/entryText') : null;
const studyImport = onLocalFile ? await import('../../src/services/studyImport') : null;

/**
 * The practice folder read back (spec §8.2, §8.4, §8.5) on the local file: what is applied through the services, what is
 * refused and listed, conflicts field by field, moves, deletions, new files, the held anchored notes, and rule 23. Temporary
 * folders only. The canaries are values no reason, log line or conflicts list may repeat.
 */

const CANARY = 'CANARIO-VALORE-Segreto';
const ARTICLE = 'Art. 1453.  Risolubilità del contratto\r\nNei contratti con prestazioni corrispettive, quando uno... \n\n  comma due ';

const dirs: string[] = [];
const jobs: FolderJob[] = [];
function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-read-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const started of jobs.splice(0)) started.stop();
  job?.setFolderJob(null);
  for (const dir of dirs.splice(0)) {
    const walk = (folder: string) => fs.readdirSync(folder, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) return;
      if (entry.isDirectory()) walk(full);
      else fs.chmodSync(full, 0o644);
    });
    try { walk(dir); } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

function start(api: Lawyer, root: string, extra: Partial<Parameters<typeof StartFolderJob>[0]> = {}) {
  const reports: string[] = [];
  const started = startFolderJob({ userId: api.user.id, root, debounceMs: 15, report: (message) => reports.push(message), ...extra });
  jobs.push(started);
  job!.setFolderJob(started);
  return { job: started, reports };
}

/** A normal run (not a rewrite on request: files that were removed stay removed). */
async function sync(running: FolderJob): Promise<void> {
  running.schedule();
  await running.idle();
}
const abs = (root: string, relative: string) => path.join(root, ...relative.split('/'));
const read = (root: string, relative: string) => fs.readFileSync(abs(root, relative), 'utf8');
const write = (root: string, relative: string, text: string) => fs.writeFileSync(abs(root, relative), text);
const edit = (root: string, relative: string, change: (text: string) => string) => write(root, relative, change(read(root, relative)));
/** Replaces the front matter line of a key. */
const setKey = (key: string, value: string) => (text: string) => text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
const review = async (api: Lawyer) => (await api.get('/folder/review')).body;
const changeCount = () => prisma.workChange.count();

const P = 'Pratiche/P-001 Rossi';

/** The input of a read-back, as the job builds it (no job running): the scan's three sides. */
async function readbackInput(api: Lawyer, root: string) {
  const { loadFolderModel } = await import('../../src/work/folder/load');
  const { layoutFolder } = await import('../../src/work/folder/layout');
  const { pinsFrom } = await import('../../src/work/folder/writer');
  const model = await loadFolderModel(api.user.id);
  const registerId = (await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } })).id;
  const rows = await prisma.workFolderFile.findMany({ where: { registerId } });
  return { userId: api.user.id, root, registerId, model, plan: layoutFolder(model, 'titles', pinsFrom(rows, 'titles')), rows, members: await prisma.workMember.findMany({ where: { deletedAt: null }, select: { id: true, name: true, shortName: true, state: true } }), now: () => new Date() };
}
/** One scan and its apply, with the writer not run in between: what a second edit of a file finds. */
async function scanAndApply(api: Lawyer, root: string, between: () => Promise<void> = async () => undefined) {
  const readback = await import('../../src/work/folder/readback');
  const scan = await readback.scanFolder(await readbackInput(api, root));
  await between();
  return readback.applyScan(scan.outcomes);
}

/** Whether this file system takes `A` and `a` for one name (macOS and Windows by default). */
const caseInsensitive = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-case-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), '');
    return fs.existsSync(path.join(dir, 'A'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

/** A practice with one proceeding, started and written. */
async function setup(extra: Record<string, unknown> = {}) {
  const api = await lawyer();
  const made_ = await made(api, { name: 'Rossi', outcome: 'Rossi', ...extra });
  const root = temp();
  const started = start(api, root);
  await started.job.idle();
  return { api, ...made_, root, ...started };
}

describe.skipIf(!onLocalFile)('the practice folder, read back: what is applied', () => {
  it('applies an edit through the services (version, change log with the source folder), rewrites the file, and a second run changes nothing', async () => {
    const { api, root, job: running } = await setup();
    edit(root, `${P}/P-001.md`, (text) => `${setKey('esito', 'Verdi')(text)}\nNote scritte in Obsidian.\n`);
    await sync(running);

    const row = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    expect(row).toMatchObject({ outcome: 'Verdi', notes: 'Note scritte in Obsidian.', version: 2 });
    const logged = await prisma.workChange.findMany({ where: { entity: 'practice', code: 'P-001', field: { in: ['outcome', 'notes'] } } });
    expect(logged.map((change) => change.source)).toEqual(expect.arrayContaining(['folder']));
    expect(logged.find((change) => change.field === 'outcome' && change.source === 'folder')).toMatchObject({ before: 'Rossi', after: 'Verdi', source: 'folder' });
    expect((await api.get('/practices/P-001')).body).toMatchObject({ outcome: 'Verdi', version: 2 });
    // The folder follows: the app's blocks are back, the text of the practice is the practice's notes.
    const text = read(root, `${P}/P-001.md`);
    expect(text).toContain('esito: Verdi');
    expect(text).toContain('Note scritte in Obsidian.');
    expect(text).toContain('<!-- lexcraft:begin procedimenti -->');

    const before = { changes: await changeCount(), mtime: fs.statSync(abs(root, `${P}/P-001.md`)).mtimeMs };
    await sync(running);
    expect(await changeCount()).toBe(before.changes);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).version).toBe(2);
    expect(fs.statSync(abs(root, `${P}/P-001.md`)).mtimeMs).toBe(before.mtime);
  });

  it('applies a proceeding and an event, and the dates computed from the event move with its date', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const origin = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima udienza' });
    const computed = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    await sync(running);

    edit(root, `${P}/P-001-A.md`, (text) => `${setKey('sezione', 'Seconda civile')(text)}\nNota sul procedimento.\n`);
    edit(root, `${P}/Eventi/E-0001.md`, (text) => `${setKey('data', '2027-04-20')(setKey('titolo', 'Udienza rinviata a mano')(text))}\nAppunti dell'udienza.\n`);
    await sync(running);

    expect(await prisma.workProceeding.findFirstOrThrow({ where: { code: 'P-001-A' } })).toMatchObject({ section: 'Seconda civile', notes: 'Nota sul procedimento.' });
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).toMatchObject({ date: '2027-04-20', title: 'Udienza rinviata a mano', notes: 'Appunti dell\'udienza.' });
    const after = (await api.get(`/events/${computed.code}`)).body;
    expect(after.computedDate).not.toBe(computed.computedDate);
    // The rewritten file of the computed event carries the new computed date.
    expect(read(root, `${P}/Eventi/E-0002.md`)).toContain(`calcolato_data: ${after.computedDate}`);
  });

  it('ignores an edit to a computed key, reports it, and writes the file back', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    const original = read(root, file);
    edit(root, file, (text) => text.replace(/^calcolato_data_effettiva:.*$/m, 'calcolato_data_effettiva: 1999-01-01'));
    const changes = await changeCount();
    await sync(running);

    expect(read(root, file)).toBe(original);
    expect(await changeCount()).toBe(changes);
    const listed = await review(api);
    expect(listed.ignored).toEqual([expect.objectContaining({ entity: 'event', code: 'E-0001', keys: ['calcolato_data_effettiva'] })]);
    expect(read(root, '_lexcraft/conflitti.md')).toContain('calcolato_data_effettiva');
  });

  it('keeps the keys Obsidian added and does not rewrite a file only to reformat it', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001.md`;
    // Reformatted by an editor: quotes, another order, a tag. The same fields and body.
    edit(root, file, (text) => text.replace('---\n', '---\ntags: [urgente]\n').replace(/^esito: Rossi$/m, 'esito: "Rossi"'));
    const before = fs.statSync(abs(root, file));
    const text = read(root, file);
    await sync(running);
    expect(read(root, file)).toBe(text);
    expect(fs.statSync(abs(root, file)).mtimeMs).toBe(before.mtimeMs);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).version).toBe(1);

    // A real edit rewrites the file from the database, and the tag stays.
    edit(root, file, setKey('esito', 'transatta'));
    await sync(running);
    expect(await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).toMatchObject({ outcome: 'transatta' });
    expect(read(root, file)).toContain('urgente');
    expect((await api.get('/practices/P-001')).status).toBe(200);
  });

  it('renames the dossier from «titolo», and reads a file saved with a byte order mark and CRLF', async () => {
    const { root, job: running } = await setup();
    const file = `${P}/P-001.md`;
    write(root, file, `﻿${read(root, file).replace(/^titolo:.*$/m, 'titolo: Rossi c. Nuova Mondo').replace(/\n/g, '\r\n')}`);
    await sync(running);
    expect((await prisma.dossier.findFirstOrThrow({ where: { workPractices: { some: { code: 'P-001' } } } })).name).toBe('Rossi c. Nuova Mondo');
    expect((await prisma.workChange.findFirstOrThrow({ where: { entity: 'practice', code: 'P-001', field: 'title' } })).source).toBe('folder');
  });

  it('applies a task, refuses the due day of a task an event generated, and completes and reopens', async () => {
    const { api, root, job: running, practice, proceeding } = await setup();
    const event = await handEvent(api, proceeding.code, '2027-03-10');
    const free = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Preparare la memoria', priority: 4, origin: 'lavoro' } });
    const linked = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Depositare', priority: 4, origin: 'lavoro', dueDate: new Date('2027-03-10T00:00:00Z'), workEventId: (await prisma.workEvent.findFirstOrThrow({ where: { code: event.code } })).id } });
    await sync(running);

    edit(root, `${P}/Compiti/${free.id}.md`, (text) => `${setKey('priorita', '1')(setKey('titolo', 'Memoria difensiva')(text))}\nDa fare per prima.\n`);
    edit(root, `${P}/Compiti/${linked.id}.md`, (text) => setKey('scadenza', '2027-03-15')(setKey('priorita', '2')(text)));
    await sync(running);

    expect(await prisma.task.findUniqueOrThrow({ where: { id: free.id } })).toMatchObject({ title: 'Memoria difensiva', priority: 1, description: 'Da fare per prima.' });
    // The linked task's due day follows the event: the whole file is refused, with the service's message.
    expect((await prisma.task.findUniqueOrThrow({ where: { id: linked.id } })).priority).toBe(4);
    const listed = await review(api);
    expect(listed.invalid).toEqual([expect.objectContaining({ entity: 'task', code: linked.id, reason: expect.stringContaining(`segue l'evento ${event.code}`) })]);

    // Completed with today's day, reopened by emptying the field.
    const today = (await api.get('/status')).body.today;
    edit(root, `${P}/Compiti/${free.id}.md`, setKey('completata', today));
    await sync(running);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: free.id } })).completedAt).not.toBeNull();
    edit(root, `${P}/Compiti/${free.id}.md`, setKey('completata', ''));
    await sync(running);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: free.id } })).completedAt).toBeNull();
  });

  it('applies the text of a note, and creates a note from a new file in Note/ (an empty one is not yet a note)', async () => {
    const { api, root, job: running, practice } = await setup();
    const item = await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota libera.' } });
    await sync(running);
    expect(read(root, `${P}/Note/Appunto.md`)).toContain('Una nota libera.');

    edit(root, `${P}/Note/Appunto.md`, (text) => `${text.trimEnd()} Cambiata fuori.\n`);
    write(root, `${P}/Note/Idea nuova.md`, 'Una nota scritta a mano, senza front matter.\n');
    write(root, `${P}/Note/Vuota.md`, '');
    await sync(running);

    expect((await prisma.dossierItem.findUniqueOrThrow({ where: { id: item.id } })).content).toBe('Una nota libera. Cambiata fuori.');
    const created = await prisma.dossierItem.findFirstOrThrow({ where: { dossierId: practice.dossierId, itemType: 'note', title: 'Idea nuova' } });
    expect(created.content).toBe('Una nota scritta a mano, senza front matter.');
    expect(await prisma.dossierItem.count({ where: { dossierId: practice.dossierId, itemType: 'note' } })).toBe(2);
    // The new note's file stays where it is, now with its id; the empty one is left alone.
    expect(read(root, `${P}/Note/Idea nuova.md`)).toContain(`id: ${created.id}`);
    expect(read(root, `${P}/Note/Vuota.md`)).toBe('');
    expect((await review(api)).invalid).toEqual([]);
    // A second run creates nothing more.
    await sync(running);
    expect(await prisma.dossierItem.count({ where: { dossierId: practice.dossierId, itemType: 'note' } })).toBe(2);
  });

  it('creates an event from a new file without a code: the app gives it the next code, renames the file and logs it as the folder', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    write(root, `${P}/Eventi/nuovo-controllo.md`, `---\nprocedimento: "[[${proceeding.code}]]"\ntipo: check\ntitolo: Controllare il deposito\ndata: 2027-05-04\n---\n\nVerificare la ricevuta.\n`);
    await sync(running);

    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0002' } })).toMatchObject({ type: 'check', title: 'Controllare il deposito', date: '2027-05-04', notes: 'Verificare la ricevuta.' });
    expect(tree(root).filter((file) => file.includes('/Eventi/'))).toEqual([`${P}/Eventi/E-0001.md`, `${P}/Eventi/E-0002.md`]);
    expect(read(root, `${P}/Eventi/E-0002.md`)).toContain('codice: E-0002');
    expect((await prisma.workChange.findMany({ where: { entity: 'event', code: 'E-0002' } })).every((change) => change.source === 'folder')).toBe(true);
    expect((await api.get('/events/E-0002')).status).toBe(200);
    await sync(running);
    expect(await prisma.workEvent.count()).toBe(2);
  });

  it('refuses a new event that cannot be created, and a new task or a stray code, and lists them', async () => {
    const { api, root, job: running, proceeding } = await setup();
    write(root, `${P}/Eventi/senza-regola.md`, `---\nprocedimento: "[[${proceeding.code}]]"\ntipo: deadline\ntitolo: Senza data\nregola: MEM-171TER-1\n---\n`);
    write(root, `${P}/Eventi/altro-procedimento.md`, `---\nprocedimento: "[[P-009-A]]"\ntipo: check\ntitolo: X\ndata: 2027-05-04\n---\n`);
    write(root, `${P}/Eventi/codice-inventato.md`, `---\ncodice: E-0077\nprocedimento: "[[${proceeding.code}]]"\ntipo: check\ntitolo: X\ndata: 2027-05-04\n---\n`);
    write(root, `${P}/Compiti/nuovo.md`, '---\ntitolo: Un compito\n---\n');
    await sync(running);
    expect(await prisma.workEvent.count()).toBe(0);
    expect(await prisma.task.count({ where: { userId: api.user.id } })).toBe(0);
    const listed = await review(api);
    expect(listed.invalid.map((file: { path: string }) => file.path).sort()).toEqual([`${P}/Compiti/nuovo.md`, `${P}/Eventi/altro-procedimento.md`, `${P}/Eventi/codice-inventato.md`, `${P}/Eventi/senza-regola.md`]);
    expect(read(root, `${P}/Eventi/senza-regola.md`)).toContain('titolo: Senza data');
  });
});

describe.skipIf(!onLocalFile)('the practice folder and an undated event (T199)', () => {
  it('writes the file of an undated event with an empty «data», and reads a date written into it back', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const res = await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'Da datare' });
    expect(res.status).toBe(201);
    await sync(running);
    const file = `${P}/Eventi/${res.body.code}.md`;
    const text = read(root, file);
    expect(text).toMatch(/^data:\s*$/m);
    expect(text).not.toMatch(/^data: \S/m);
    expect(text).toContain('calcolato_data_effettiva:');
    // A second run changes nothing: an empty «data» is the event's own value, not an edit.
    const before = await changeCount();
    await sync(running);
    expect(await changeCount()).toBe(before);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: res.body.code } })).version).toBe(1);

    edit(root, file, setKey('data', '2027-06-15'));
    await sync(running);
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: res.body.code } })).toMatchObject({ date: '2027-06-15', version: 2 });
    expect((await api.get(`/events/${res.body.code}`)).body).toMatchObject({ effectiveDate: '2027-06-15', alarm: null });
    expect(read(root, file)).toMatch(/^data: 2027-06-15$/m);
  });

  it('reads an emptied «data» back as an undated event, and refuses it while the event has events computed from it', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const origin = await handEvent(api, proceeding.code, '2027-03-10');
    const other = await handEvent(api, proceeding.code, '2027-04-10', { type: 'deadline' });
    await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    await sync(running);

    edit(root, `${P}/Eventi/${other.code}.md`, setKey('data', ''));
    edit(root, `${P}/Eventi/${origin.code}.md`, setKey('data', ''));
    await sync(running);
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: other.code } })).toMatchObject({ date: null, version: 2 });
    expect((await api.get(`/events/${other.code}`)).body).toMatchObject({ effectiveDate: null, alarm: { code: 'no_date' } });
    // The origin keeps its date: the services refuse, in their own words, and the file is listed.
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: origin.code } })).date).toBe('2027-03-10');
    expect((await review(api)).invalid[0].reason).toContain('Altri eventi si calcolano da questo');
  });

  it('creates an event from a new file without a «data», undated, and keeps refusing a rule with no date', async () => {
    const { api, root, job: running, proceeding } = await setup();
    write(root, `${P}/Eventi/nuovo-senza-data.md`, `---\nprocedimento: "[[${proceeding.code}]]"\ntipo: deadline\ntitolo: Da datare\n---\n\nNon so ancora quando.\n`);
    await sync(running);
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).toMatchObject({ type: 'deadline', title: 'Da datare', date: null, originEventId: null, notes: 'Non so ancora quando.' });
    expect((await api.get('/events/E-0001')).body.alarm).toMatchObject({ code: 'no_date', text: 'Senza data' });
    expect(tree(root).filter((file) => file.includes('/Eventi/'))).toEqual([`${P}/Eventi/E-0001.md`]);
    expect(read(root, `${P}/Eventi/E-0001.md`)).toMatch(/^data:\s*$/m);
    // A time with no day is refused, in the service's words.
    write(root, `${P}/Eventi/nuovo-con-ora.md`, `---\nprocedimento: "[[${proceeding.code}]]"\ntipo: hearing\ntitolo: Con ora\nora: "10:00"\n---\n`);
    await sync(running);
    expect(await prisma.workEvent.count()).toBe(1);
    expect((await review(api)).invalid[0].reason).toContain('L\'ora si indica solo con una data');
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: what is refused', () => {
  const bad: Array<[string, (text: string) => string, string]> = [
    ['broken YAML', (text) => text.replace(/^responsabile:.*$/m, 'responsabile: [non chiuso'), 'YAML'],
    ['an unknown key', (text) => text.replace('---\n', `---\nchiave_inventata_${CANARY.slice(0, 4)}: x\n`), 'Chiavi non previste'],
    ['a nested field', (text) => text.replace(/^responsabile:.*$/m, 'responsabile:\n  dentro: x'), 'piatto'],
    ['a value outside a closed list', setKey('stato', `${CANARY}`), 'valore non previsto'],
    ['a number where a text goes', setKey('responsabile', '12345'), 'tra virgolette'],
    ['a flag that is not one', setKey('procedura_concorsuale', 'forse'), 'true o false'],
    ['an empty required field', setKey('stato', ''), 'non può restare vuoto'],
    ['an amount with three decimals', setKey('importo_preventivo', '10.005'), 'due decimali'],
    ['a custom YAML tag', (text) => text.replace(/^responsabile:.*$/m, 'responsabile: !!js/function "function(){}"'), 'YAML'],
    ['an alias', (text) => text.replace(/^responsabile:.*$/m, 'responsabile: &a Verdi').replace(/^collaboratore:.*$/m, 'collaboratore: *a'), 'YAML'],
    ['no front matter', (text) => text.replace(/^---\n[\s\S]*?\n---\n/, ''), 'front matter'],
    ['a changed code', setKey('codice', 'P-099'), 'identità'],
    ['an explicit timestamp (a Date)', setKey('responsabile', '!!timestamp 2027-01-01'), 'piatto'],
    ['an explicit set', setKey('responsabile', '!!set {a: ~}'), 'piatto'],
    ['an explicit binary', setKey('responsabile', '!!binary aGVsbG8='), 'piatto'],
    ['a block of the app cut in half', (text) => `${text}\n<!-- lexcraft:begin vuoto -->\n`, 'blocco'],
  ];

  it.each(bad)('applies nothing of a file with %s, lists it with an Italian reason that repeats no value, and leaves it untouched', async (_name, mutate, reason) => {
    const { api, root, job: running, reports } = await setup({ notes: CANARY });
    const file = `${P}/P-001.md`;
    edit(root, file, (text) => setKey('esito', 'transatta')(mutate(text)));
    const broken = read(root, file);
    const changes = await changeCount();
    await sync(running);

    expect(read(root, file)).toBe(broken);
    expect(await changeCount()).toBe(changes);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).outcome).toBe('Rossi');
    const listed = await review(api);
    expect(listed.invalid).toHaveLength(1);
    expect(listed.invalid[0]).toMatchObject({ path: file, entity: 'practice', code: 'P-001' });
    expect(listed.invalid[0].reason).toContain(reason);
    expect(listed.invalid[0].reason).not.toContain(CANARY);
    expect(read(root, '_lexcraft/conflitti.md')).toContain(file);
    expect(read(root, '_lexcraft/conflitti.md')).not.toContain(CANARY);
    expect(reports.join('\n')).not.toContain(CANARY);
  });

  it('refuses a file with a wrong date and a wrong time, with the key but not the value', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    edit(root, file, (text) => setKey('ora', '25:99')(setKey('data', '2027-02-30')(text)));
    await sync(running);
    const listed = await review(api);
    expect(listed.invalid[0].reason).toContain('«data» è una data non valida');
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).date).toBe('2027-03-10');
    expect(JSON.stringify(listed)).not.toContain('2027-02-30');
  });

  it('refuses the status held on an event (an action of the app) and a rule that the engine refuses, with the service’s own message', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    edit(root, file, setKey('stato', 'held'));
    await sync(running);
    expect((await review(api)).invalid[0].reason).toContain('«tenuta» e «rinviata» si impostano dall’app');
    edit(root, file, (text) => setKey('regola', 'MEM-171TER-1')(setKey('stato', 'to_do')(text)));
    await sync(running);
    // A hand-dated event with a rule: the XOR of the model, in the service's words.
    expect((await review(api)).invalid[0].reason).toContain('non entrambe');
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).ruleCode).toBeNull();
  });

  it('refuses a file over the size limit and a copy of a file (one code, one file)', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001-A.md`;
    fs.copyFileSync(abs(root, file), abs(root, `${P}/Copia di P-001-A.md`));
    write(root, `${P}/Note/Grande.md`, 'x'.repeat(1024 * 1024 + 10));
    await sync(running);
    const listed = await review(api);
    const byPath = new Map<string, string>(listed.invalid.map((item: { path: string; reason: string }) => [item.path, item.reason]));
    expect([...byPath.keys()].sort()).toEqual([`${P}/Copia di P-001-A.md`, `${P}/Note/Grande.md`]);
    expect(byPath.get(`${P}/Copia di P-001-A.md`)).toContain('ha già questo codice');
    expect(byPath.get(`${P}/Note/Grande.md`)).toContain('troppo grande');
    // The original is the file; nothing was applied or duplicated.
    expect(await prisma.workProceeding.count()).toBe(1);
    expect(read(root, `${P}/Copia di P-001-A.md`)).toBe(read(root, file));
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: conflicts', () => {
  it('lists a field changed on both sides, applies the other fields, keeps both versions where they are, and says no value in the file an agent reads', async () => {
    const { api, root, job: running, reports } = await setup();
    const file = `${P}/P-001.md`;
    edit(root, file, (text) => setKey('importo_preventivo', '1500')(setKey('esito', `${CANARY}-file`)(text)));
    expect((await api.patch('/practices/P-001', { version: 1, outcome: `${CANARY}-app` })).status).toBe(200);
    await sync(running);

    // The other field is applied; the conflicting one is the app's, and the file keeps what was written in it.
    expect(await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).toMatchObject({ outcome: `${CANARY}-app`, quoteAmountCents: 150000 });
    expect(read(root, file)).toContain(`esito: ${CANARY}-file`);
    const listed = await review(api);
    expect(listed.conflicts).toHaveLength(1);
    expect(listed.conflicts[0]).toMatchObject({ entity: 'practice', code: 'P-001', path: file, fields: [{ field: 'esito', file: `${CANARY}-file`, database: `${CANARY}-app` }] });
    const conflicts = read(root, '_lexcraft/conflitti.md');
    expect(conflicts).toContain(`${file}\` · campi: esito`);
    expect(conflicts).not.toContain(CANARY);
    expect(reports.join('\n')).not.toContain(CANARY);
    expect((await api.get('/folder')).body.pending).toEqual({ conflicts: 1, invalid: 0, deletions: 0 });
    expect(running.state()).toMatchObject({ lastReport: expect.objectContaining({ heldBack: expect.any(Number) }) });

    // A second run neither duplicates the change nor loses the conflict.
    const changes = await changeCount();
    await sync(running);
    expect(await changeCount()).toBe(changes);
    expect((await review(api)).conflicts[0].id).toBe(listed.conflicts[0].id);
  });

  it('keeps the app’s version on request: the file is rewritten from the database and the changed file is kept', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001.md`;
    edit(root, file, setKey('esito', 'Dal-file'));
    await api.patch('/practices/P-001', { version: 1, outcome: 'Dall-app' });
    await sync(running);
    const [conflict] = (await review(api)).conflicts;

    const answered = await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'database' });
    expect(answered.status).toBe(200);
    expect(answered.body.conflicts).toEqual([]);
    expect(read(root, file)).toContain('esito: Dall-app');
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).outcome).toBe('Dall-app');
    const kept = tree(root).filter((entry) => entry.startsWith('_lexcraft/versioni-sostituite/'));
    expect(kept).toHaveLength(1);
    expect(read(root, kept[0])).toContain('esito: Dal-file');
    expect(read(root, '_lexcraft/conflitti.md')).toContain('Nessun conflitto in attesa.');
  });

  it('keeps the file’s version on request: its fields are applied through the services, over the app’s', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001.md`;
    edit(root, file, (text) => `${setKey('esito', 'Dal-file')(text)}\nTesto del file.\n`);
    await api.patch('/practices/P-001', { version: 1, outcome: 'Dall-app', notes: 'Testo dell’app.' });
    await sync(running);
    const [conflict] = (await review(api)).conflicts;
    expect(conflict.fields.map((field: { field: string }) => field.field).sort()).toEqual(['esito', 'testo']);

    const answered = await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file' });
    expect(answered.status).toBe(200);
    expect(answered.body.conflicts).toEqual([]);
    expect(await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).toMatchObject({ outcome: 'Dal-file', notes: 'Testo del file.' });
    expect((await prisma.workChange.findFirstOrThrow({ where: { entity: 'practice', code: 'P-001', field: 'outcome', source: 'folder' } })).after).toBe('Dal-file');
    expect(read(root, file)).toContain('esito: Dal-file');
  });

  it('answers a list by id only: a stale id, a malformed one, a path and a body that names one are all refused', async () => {
    const { api, root, job: running } = await setup();
    edit(root, `${P}/P-001.md`, setKey('esito', 'Dal-file'));
    await api.patch('/practices/P-001', { version: 1, outcome: 'Dall-app' });
    await sync(running);
    const [conflict] = (await review(api)).conflicts;

    expect((await api.post(`/folder/conflicts/${'0'.repeat(24)}/resolve`, { keep: 'file' })).status).toBe(404);
    expect((await api.post('/folder/conflicts/abc/resolve', { keep: 'file' })).status).toBe(404);
    expect((await api.post('/folder/conflicts/..%2F..%2Fx/resolve', { keep: 'file' })).status).toBe(404);
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file', path: '/etc/passwd' })).status).toBe(400);
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'entrambi' })).status).toBe(400);
    expect((await review(api)).conflicts).toHaveLength(1);
    // The file changed since the list: the id names nothing any more.
    edit(root, `${P}/P-001.md`, setKey('esito', 'Ancora-diverso'));
    await sync(running);
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file' })).status).toBe(404);
  });

  it('restores the app’s version of an invalid file on request, and has none to restore for a new file', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001.md`;
    edit(root, file, setKey('stato', 'inventato'));
    write(root, `${P}/Eventi/nuovo.md`, '---\ntitolo: Senza procedimento\n---\n');
    await sync(running);
    const listed = (await review(api)).invalid;
    const known = listed.find((item: { path: string }) => item.path === file);
    const fresh = listed.find((item: { path: string }) => item.path.endsWith('nuovo.md'));
    expect((await api.post(`/folder/invalid/${fresh.id}/restore`, {})).status).toBe(409);
    const restored = await api.post(`/folder/invalid/${known.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect(read(root, file)).toContain('stato: active');
    expect(restored.body.invalid.map((item: { path: string }) => item.path)).toEqual([`${P}/Eventi/nuovo.md`]);
    expect(tree(root).filter((entry) => entry.startsWith('_lexcraft/versioni-sostituite/'))).toHaveLength(1);
  });

  it('refuses a write over a row that moved after the scan (the version), and leaves the newer value', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await sync(running);
    running.stop();
    edit(root, `${P}/Eventi/E-0001.md`, setKey('titolo', 'Dal file'));
    const readback = await import('../../src/work/folder/readback');
    const { loadFolderModel } = await import('../../src/work/folder/load');
    const { layoutFolder } = await import('../../src/work/folder/layout');
    const { pinsFrom } = await import('../../src/work/folder/writer');
    const model = await loadFolderModel(api.user.id);
    const registerId = (await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } })).id;
    const rows = await prisma.workFolderFile.findMany({ where: { registerId } });
    const input = { userId: api.user.id, root, registerId, model, plan: layoutFolder(model, 'titles', pinsFrom(rows, 'titles')), rows, members: await prisma.workMember.findMany({ where: { deletedAt: null }, select: { id: true, name: true, shortName: true, state: true } }), now: () => new Date() };
    const scan = await readback.scanFolder(input);
    // Another write lands between the scan and the apply.
    expect((await api.patch(`/events/${event.code}`, { version: event.version, title: 'Dall’app' })).status).toBe(200);
    const applied = await readback.applyScan(scan.outcomes);
    expect(applied.retry).toBe(true);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: event.code } })).title).toBe('Dall’app');
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: moves, renames and deletions', () => {
  it('follows a file renamed or moved by its code, applies an edit made in it, and puts it back in its place', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await handEvent(api, proceeding.code, '2027-04-10', { title: 'Seconda' });
    await sync(running);
    const rowsBefore = await prisma.workFolderFile.count();

    fs.renameSync(abs(root, `${P}/Eventi/E-0001.md`), abs(root, `${P}/Eventi/la prima udienza.md`));
    edit(root, `${P}/Eventi/la prima udienza.md`, setKey('titolo', 'Prima, dopo lo spostamento'));
    fs.renameSync(abs(root, `${P}/Eventi/E-0002.md`), abs(root, `${P}/Seconda.md`));
    await sync(running);

    expect(await prisma.workEvent.count()).toBe(2);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Prima, dopo lo spostamento');
    expect(tree(root).filter((file) => /E-000\d|udienza|Seconda/.test(file) && file.startsWith(P))).toEqual([`${P}/Eventi/E-0001.md`, `${P}/Eventi/E-0002.md`]);
    expect(await prisma.workFolderFile.count()).toBe(rowsBefore);
    expect(await prisma.workFolderFile.findMany({ where: { code: { in: ['E-0001', 'E-0002'] } }, select: { path: true }, orderBy: { code: 'asc' } })).toEqual([{ path: `${P}/Eventi/E-0001.md` }, { path: `${P}/Eventi/E-0002.md` }]);
    const listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);
  });

  it('follows a practice folder renamed as a whole: nothing deleted, nothing written twice', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await api.post('/diary', { practice: 'P-001', text: 'Colloquio.' });
    await sync(running);
    const names = tree(root).filter((file) => file.startsWith(P)).map((file) => file.slice(P.length));
    const changes = await changeCount();

    fs.renameSync(abs(root, P), abs(root, 'Pratiche/Rossi archiviata'));
    edit(root, 'Pratiche/Rossi archiviata/Eventi/E-0001.md', setKey('titolo', 'Titolo nella cartella rinominata'));
    await sync(running);

    expect(tree(root).filter((file) => file.startsWith('Pratiche/Rossi archiviata')).map((file) => file.slice('Pratiche/Rossi archiviata'.length))).toEqual(names);
    expect(tree(root).some((file) => file.startsWith(P))).toBe(false);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Titolo nella cartella rinominata');
    expect(await prisma.workChange.count()).toBe(changes + 1);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).deletedAt).toBeNull();
    const listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);
    expect((await prisma.workFolderFile.findMany()).every((row) => !row.path.startsWith(`${P}/`))).toBe(true);
  });

  it('leaves a moved file with a conflict where the person put it, without a second file at its place', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await sync(running);
    fs.renameSync(abs(root, `${P}/Eventi/E-0001.md`), abs(root, `${P}/Eventi/spostata.md`));
    edit(root, `${P}/Eventi/spostata.md`, setKey('titolo', 'Dal file'));
    await api.patch(`/events/${event.code}`, { version: event.version, title: 'Dall’app' });
    await sync(running);
    await sync(running);

    expect(tree(root).filter((file) => file.includes('/Eventi/'))).toEqual([`${P}/Eventi/spostata.md`]);
    expect((await review(api)).conflicts).toEqual([expect.objectContaining({ path: `${P}/Eventi/spostata.md`, code: 'E-0001' })]);
    // Settled for the app: the file goes to its place, once.
    const [conflict] = (await review(api)).conflicts;
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'database' })).status).toBe(200);
    expect(tree(root).filter((file) => file.includes('/Eventi/'))).toEqual([`${P}/Eventi/E-0001.md`]);
    expect(read(root, `${P}/Eventi/E-0001.md`)).toContain('titolo: Dall’app');
    expect(await prisma.workFolderFile.count({ where: { code: 'E-0001', entity: 'event' } })).toBe(1);
  });

  it('proposes the trash for a deleted file, deletes nothing, and waits for the answer', async () => {
    const { api, root, job: running, proceeding, practice } = await setup();
    const event = await handEvent(api, proceeding.code, '2027-03-10');
    const note = await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota.' } });
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    fs.rmSync(abs(root, file));
    fs.rmSync(abs(root, `${P}/Note/Appunto.md`));
    fs.rmSync(abs(root, `${P}/Diario.md`));
    fs.rmSync(abs(root, `${P}/Documenti.md`));
    const changes = await changeCount();
    await sync(running);
    await sync(running);

    // Nothing is deleted, nothing comes back by itself.
    expect(await changeCount()).toBe(changes);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).deletedAt).toBeNull();
    expect(await prisma.dossierItem.count({ where: { id: note.id } })).toBe(1);
    expect(fs.existsSync(abs(root, file))).toBe(false);
    expect(running.state()).toMatchObject({ lastReport: expect.objectContaining({ heldBack: 4 }) });
    const listed = await review(api);
    expect(listed.deletions.map((item: { path: string; actions: string[] }) => [item.path.slice(P.length + 1), item.actions]).sort()).toEqual([
      ['Diario.md', ['keep']],
      ['Documenti.md', ['keep']],
      ['Eventi/E-0001.md', ['trash', 'keep']],
      ['Note/Appunto.md', ['trash', 'keep']],
    ]);
    expect(read(root, '_lexcraft/conflitti.md')).toContain('Eventi/E-0001.md');
    const byPath = (suffix: string) => listed.deletions.find((item: { path: string }) => item.path.endsWith(suffix));

    // The diary is never trashed on its own; «keep» brings the file back.
    expect((await api.post(`/folder/deletions/${byPath('Diario.md').id}/resolve`, { action: 'trash' })).status).toBe(409);
    expect((await api.post(`/folder/deletions/${byPath('Diario.md').id}/resolve`, { action: 'keep' })).status).toBe(200);
    expect(fs.existsSync(abs(root, `${P}/Diario.md`))).toBe(true);
    expect((await api.post(`/folder/deletions/${byPath('Documenti.md').id}/resolve`, { action: 'trash' })).status).toBe(409);
    expect((await api.post(`/folder/deletions/${byPath('Documenti.md').id}/resolve`, { action: 'keep' })).status).toBe(200);
    expect(fs.existsSync(abs(root, `${P}/Documenti.md`))).toBe(true);

    // «Trash» goes through the services: the event is in the Work trash, logged as the folder; the note in the dossier trash.
    expect((await api.post(`/folder/deletions/${byPath('E-0001.md').id}/resolve`, { action: 'trash' })).status).toBe(200);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: event.code } })).deletedAt).not.toBeNull();
    expect((await prisma.workChange.findFirstOrThrow({ where: { entity: 'event', code: event.code, field: 'deletedAt' }, orderBy: { at: 'desc' } })).source).toBe('folder');
    expect(fs.existsSync(abs(root, file))).toBe(false);
    expect((await api.post(`/folder/deletions/${byPath('Appunto.md').id}/resolve`, { action: 'trash' })).status).toBe(200);
    expect(await prisma.dossierItem.count({ where: { id: note.id } })).toBe(0);
    expect(await prisma.trashEntry.count({ where: { userId: api.user.id } })).toBe(1);
    expect((await review(api)).deletions).toEqual([]);
  });

  it('puts a deleted file back when the lawyer says keep, and a deleted practice file is a proposal to trash the practice', async () => {
    const { api, root, job: running } = await setup();
    const file = `${P}/P-001-A.md`;
    fs.rmSync(abs(root, file));
    await sync(running);
    const [item] = (await review(api)).deletions;
    expect(item).toMatchObject({ entity: 'proceeding', code: 'P-001-A' });
    expect((await api.post(`/folder/deletions/${item.id}/resolve`, { action: 'keep' })).status).toBe(200);
    expect(fs.existsSync(abs(root, file))).toBe(true);

    fs.rmSync(abs(root, `${P}/P-001.md`));
    await sync(running);
    const [practice] = (await review(api)).deletions;
    expect(practice).toMatchObject({ entity: 'practice', code: 'P-001' });
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).deletedAt).toBeNull();
    expect((await api.post(`/folder/deletions/${practice.id}/resolve`, { action: 'trash' })).status).toBe(200);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).deletedAt).not.toBeNull();
  });
});

describe.skipIf(!onLocalFile)('the practice folder: what is in the trash is set aside in _lexcraft/rimossi (G-727)', () => {
  const ASIDE = `_lexcraft/rimossi/${P}`;
  const trash = async (api: Lawyer, kind: 'practices' | 'events', code: string) => {
    const row = kind === 'events' ? await prisma.workEvent.findFirstOrThrow({ where: { code } }) : await prisma.workPractice.findFirstOrThrow({ where: { code } });
    expect((await api.del(`/${kind}/${code}?version=${row.version}`)).status).toBe(200);
  };
  const restore = async (api: Lawyer, kind: 'practices' | 'events', code: string) => {
    const row = kind === 'events' ? await prisma.workEvent.findFirstOrThrow({ where: { code } }) : await prisma.workPractice.findFirstOrThrow({ where: { code } });
    expect((await api.post(`/${kind}/${code}/restore`, { version: row.version })).status).toBe(200);
  };

  it('moves an event’s file with the edit made by hand, and on restore puts it back and applies the edit', async () => {
    const { api, root, job: running, proceeding } = await setup();
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Udienza' });
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    const aside = `${ASIDE}/Eventi/E-0001.md`;
    await trash(api, 'events', event.code);
    // Edited after it went to the trash and before the app looked: the edit can be applied to nothing, and goes with the file.
    edit(root, file, setKey('titolo', 'Scritto a mano'));
    const byHand = read(root, file);
    await sync(running);
    expect(fs.existsSync(abs(root, file))).toBe(false);
    expect(read(root, aside)).toBe(byHand);
    // The practice is live: its folders stay, empty ones too. Nothing is listed, and a second pass moves nothing.
    expect(fs.existsSync(abs(root, `${P}/Eventi`))).toBe(true);
    await sync(running);
    expect(running.state()).toMatchObject({ lastReport: expect.objectContaining({ setAside: 0, broughtBack: 0, stale: 0 }) });
    expect(await review(api)).toMatchObject({ conflicts: [], invalid: [], deletions: [] });

    await restore(api, 'events', event.code);
    await running.idle();
    expect(fs.existsSync(abs(root, aside))).toBe(false);
    expect(fs.existsSync(abs(root, '_lexcraft/rimossi'))).toBe(false);
    expect(read(root, file)).toContain('Scritto a mano');
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: event.code } })).title).toBe('Scritto a mano');
    expect(await prisma.workFolderFile.count({ where: { entity: 'event', code: event.code } })).toBe(1);
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const passes = (await prisma.workActivity.findMany({ where: { registerId: register.id, type: 'folder_written' } })).map((row) => row.data as { setAside: number; broughtBack: number });
    expect([passes.reduce((n, p) => n + p.setAside, 0), passes.reduce((n, p) => n + p.broughtBack, 0)]).toEqual([1, 1]);
  });

  it('makes a conflict, and overwrites neither side, when the app changed the same field after the restore', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Udienza' });
    await sync(running);
    await trash(api, 'events', 'E-0001');
    await sync(running);
    edit(root, `${ASIDE}/Eventi/E-0001.md`, setKey('titolo', 'A mano'));
    await prisma.workEvent.updateMany({ where: { code: 'E-0001' }, data: { title: 'Nell’app' } });
    await restore(api, 'events', 'E-0001');
    await running.idle();
    expect(read(root, `${P}/Eventi/E-0001.md`)).toContain('A mano');
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Nell’app');
    expect((await review(api)).conflicts).toEqual([expect.objectContaining({ code: 'E-0001', fields: [{ field: 'titolo', file: 'A mano', database: 'Nell’app' }] })]);
  });

  it('moves a whole practice, leaves the lawyer’s own file where it is, and brings everything back, byte for byte', async () => {
    const { api, root, job: running, proceeding, practice } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'norm', title: 'art. 1453 c.c.', content: { tipo_atto: 'codice civile', numero_articolo: '1453', article_text: ARTICLE } } });
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota.' } });
    await sync(running);
    const before = tree(root).filter((file) => file.startsWith(`${P}/`));
    const texts = new Map(before.map((file) => [file, read(root, file)]));
    write(root, `${P}/Mio file.txt`, 'mio');

    await trash(api, 'practices', 'P-001');
    await running.idle();
    expect(tree(root).filter((file) => file.startsWith('Pratiche/'))).toEqual([`${P}/Mio file.txt`]);
    expect(tree(root).filter((file) => file.startsWith('_lexcraft/rimossi/'))).toEqual(before.map((file) => `_lexcraft/rimossi/${file}`));
    for (const [file, text] of texts) expect(read(root, `_lexcraft/rimossi/${file}`)).toBe(text);

    await restore(api, 'practices', 'P-001');
    await running.idle();
    expect(tree(root).filter((file) => file.startsWith(`${P}/`))).toEqual([...before, `${P}/Mio file.txt`].sort());
    expect(fs.existsSync(abs(root, '_lexcraft/rimossi'))).toBe(false);
    const source = before.find((file) => file.includes('/Fonti/')) as string;
    expect(read(root, source)).toBe(ARTICLE);
    expect(await review(api)).toMatchObject({ conflicts: [], invalid: [], deletions: [] });
  });

  it('removes the folder of a practice in the trash when nothing of the lawyer’s is in it', async () => {
    const { api, root, job: running } = await setup();
    await trash(api, 'practices', 'P-001');
    await running.idle();
    expect(fs.existsSync(abs(root, P))).toBe(false);
    expect(fs.existsSync(abs(root, `${ASIDE}/P-001.md`))).toBe(true);
  });

  it('never writes over a file with the same name in rimossi, and writes the file anew when the lawyer emptied it', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    fs.mkdirSync(abs(root, `${ASIDE}/Eventi`), { recursive: true });
    write(root, `${ASIDE}/Eventi/E-0001.md`, 'di prima');
    await trash(api, 'events', 'E-0001');
    await running.idle();
    const second = `_lexcraft/rimossi/copia-2/${P}/Eventi/E-0001.md`;
    expect(read(root, `${ASIDE}/Eventi/E-0001.md`)).toBe('di prima');
    expect(read(root, second)).toContain('E-0001');

    fs.rmSync(abs(root, second));
    await restore(api, 'events', 'E-0001');
    await running.idle();
    expect(read(root, `${P}/Eventi/E-0001.md`)).toContain('E-0001');
    expect(read(root, `${ASIDE}/Eventi/E-0001.md`)).toBe('di prima');
    expect((await review(api)).deletions).toEqual([]);
  });

  it('follows a file the lawyer dragged back by hand, and keeps the edit made in it', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    const file = `${P}/Eventi/E-0001.md`;
    const aside = `${ASIDE}/Eventi/E-0001.md`;
    await trash(api, 'events', 'E-0001');
    await running.idle();
    fs.renameSync(abs(root, aside), abs(root, file));
    edit(root, file, setKey('titolo', 'A mano'));
    // Still in the trash: set aside again, with the edit.
    await sync(running);
    expect(read(root, aside)).toContain('A mano');
    // A copy left at its place when the event is restored: the copy is the file, and the one in rimossi is kept.
    write(root, file, read(root, aside).replace('A mano', 'Copia'));
    await restore(api, 'events', 'E-0001');
    await running.idle();
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Copia');
    expect(read(root, aside)).toContain('A mano');
  });

  it('moves nothing through a link that leads outside the folder', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await sync(running);
    const outside = temp();
    fs.symlinkSync(outside, abs(root, '_lexcraft/rimossi'));
    await trash(api, 'events', 'E-0001');
    await running.idle();
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(abs(root, `${P}/Eventi/E-0001.md`))).toBe(true);
    expect(running.state()).toMatchObject({ errors: [expect.objectContaining({ code: 'EOUTSIDE' })] });
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: the diary is append-only', () => {
  const diary = `${P}/Diario.md`;

  it('creates the entries appended at the end, with the heading the guide gives, and writes the ids back', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    await api.post('/diary', { practice: 'P-001', text: 'Colloquio col cliente.', date: '2027-01-05' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-01 · esito\nUdienza di precisazione delle conclusioni.\n\n## 2027-02-03\nTelefonata con la controparte.\n`);
    await sync(running);
    const entries = await prisma.workDiaryEntry.findMany({ orderBy: [{ date: 'asc' }] });
    expect(entries.map((entry) => [entry.date, entry.kind, entry.text])).toEqual([
      ['2027-01-05', 'note', 'Colloquio col cliente.'],
      ['2027-02-01', 'outcome', 'Udienza di precisazione delle conclusioni.'],
      ['2027-02-03', 'note', 'Telefonata con la controparte.'],
    ]);
    expect((await prisma.workChange.findMany({ where: { entity: 'diary', field: 'text', source: 'folder' } })).length).toBe(2);
    expect((read(root, diary).match(/<!-- id:/g) ?? []).length).toBe(3);
    await sync(running);
    expect(await prisma.workDiaryEntry.count()).toBe(3);
  });

  it('calls a changed or removed earlier entry a conflict, applies nothing of the file, and only the app’s version can be kept', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    await api.post('/diary', { practice: 'P-001', text: 'Colloquio col cliente.', date: '2027-01-05' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    edit(root, diary, (text) => `${text.replace('Colloquio col cliente.', 'Colloquio RISCRITTO.').trimEnd()}\n\n## 2027-02-01\nVoce nuova.\n`);
    await sync(running);
    expect(await prisma.workDiaryEntry.count()).toBe(1);
    expect((await prisma.workDiaryEntry.findFirstOrThrow()).text).toBe('Colloquio col cliente.');
    const [conflict] = (await review(api)).conflicts;
    expect(conflict).toMatchObject({ entity: 'diary', path: diary });
    expect(conflict.fields[0].field).toContain('2027-01-05');
    expect(read(root, diary)).toContain('Colloquio RISCRITTO.');

    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file' })).status).toBe(409);
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'database' })).status).toBe(200);
    expect(read(root, diary)).toContain('Colloquio col cliente.');
    expect(read(root, diary)).not.toContain('Colloquio RISCRITTO.');
    expect(tree(root).filter((file) => file.startsWith('_lexcraft/versioni-sostituite/'))).toHaveLength(1);

    // A removed entry is the same.
    edit(root, diary, (text) => text.replace(/## 2027-01-05[\s\S]*$/, '# Diario\n'));
    await sync(running);
    expect((await review(api)).conflicts[0].fields[0].field).toContain('tolta');
    expect(await prisma.workDiaryEntry.count()).toBe(1);
  });

  it('refuses a new entry with an impossible date or no text, with a fixed reason', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-30\nTesto.\n`);
    await sync(running);
    expect(await prisma.workDiaryEntry.count()).toBe(0);
    expect((await review(api)).invalid[0].reason).toContain('Una voce nuova del diario non è valida');
  });

  it('does not create again an entry the accepted base already holds, when the file is edited once more before the writer rewrote it', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    running.stop();

    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-01\nPrima voce.\n`);
    expect((await scanAndApply(api, root)).changed).toBe(true);
    expect(await prisma.workDiaryEntry.count()).toBe(1);
    // The base is now the file with the new entry still without its id; the person edits the file again before any rewrite.
    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-03\nSeconda voce.\n`);
    await scanAndApply(api, root);
    await scanAndApply(api, root);
    const entries = await prisma.workDiaryEntry.findMany({ orderBy: { date: 'asc' } });
    expect(entries.map((entry) => [entry.date, entry.text])).toEqual([['2027-02-01', 'Prima voce.'], ['2027-02-03', 'Seconda voce.']]);
    expect((await review(api)).conflicts).toEqual([]);
  });

  it('writes a heading-like line of an entry’s text escaped, reads it back unchanged, and never recreates the entry', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    const minutes = 'Verbale:\n## 2027-01-04\nudienza rinviata.\n\\## 2027-01-03 · esito\nun’altra riga';
    await api.post('/diary', { practice: 'P-001', text: minutes, date: '2027-01-05' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    expect(read(root, diary)).toContain('\n\\## 2027-01-04\n');
    expect(read(root, diary)).toContain('\n\\\\## 2027-01-03 · esito\n');

    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-01\nVoce nuova.\n`);
    await sync(running);
    await sync(running);
    const entries = await prisma.workDiaryEntry.findMany({ orderBy: { date: 'asc' } });
    expect(entries.map((entry) => entry.text)).toEqual([minutes, 'Voce nuova.']);
    const listed = await review(api);
    expect([listed.conflicts, listed.invalid]).toEqual([[], []]);
  });

  it('does not recreate the entry either from a file an earlier version wrote, with the line unescaped', async () => {
    const api = await lawyer();
    await made(api, { name: 'Rossi' });
    await api.post('/diary', { practice: 'P-001', text: 'Verbale:\n## 2027-01-04\nudienza rinviata.', date: '2027-01-05' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    // As the app wrote it before the escape: the file and the base both hold the bare line.
    const bare = read(root, diary).replace('\n\\## 2027-01-04\n', '\n## 2027-01-04\n');
    write(root, diary, bare);
    const crypto = await import('node:crypto');
    await prisma.workFolderFile.updateMany({ where: { path: `${P}/Diario.md` }, data: { content: bare, fingerprint: crypto.createHash('sha256').update(bare, 'utf8').digest('hex') } });
    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-01\nVoce nuova.\n`);
    await sync(running);
    await sync(running);
    expect(await prisma.workDiaryEntry.count()).toBe(2);
    expect((await review(api)).conflicts).toEqual([]);
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: rule 23 and what is held', () => {
  async function withTexts(names: 'titles' | 'codes' = 'titles') {
    const api = await lawyer();
    const { practice, proceeding } = await made(api, { name: 'Rossi', outcome: 'Rossi' });
    const norma = { tipo_atto: 'codice civile', numero_articolo: '1453' };
    const source = await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'norm', title: 'art. 1453 c.c.', content: { ...norma, article_text: ARTICLE } } });
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota libera.' } });
    const key = studyImport!.wireNormaKey(entryText!.buildItemKey(norma), entryText!.uniqueArticleIdFromNorma(norma));
    const note = await prisma.annotation.create({ data: { userId: api.user.id, normaKey: key, content: 'Vedi la sentenza.', textContext: 'prestazioni corrispettive', position: 30 } });
    await prisma.highlight.create({ data: { userId: api.user.id, normaKey: key, text: 'prestazioni', color: 'yellow', startOffset: 30, endOffset: 41 } });
    await handEvent(api, proceeding.code, '2027-03-10');
    await api.post('/diary', { practice: 'P-001', text: 'Colloquio.', date: '2027-01-05' });
    const root = temp();
    const started = start(api, root, { names });
    await started.job.idle();
    const snapshot = async () => JSON.stringify({
      changes: await prisma.workChange.count(),
      practice: await prisma.workPractice.findMany({ orderBy: { code: 'asc' } }),
      events: await prisma.workEvent.findMany({ orderBy: { code: 'asc' } }),
      items: await prisma.dossierItem.findMany({ orderBy: { id: 'asc' } }),
      annotations: await prisma.annotation.findMany({ orderBy: { id: 'asc' } }),
      highlights: await prisma.highlight.findMany({ orderBy: { id: 'asc' } }),
      diary: await prisma.workDiaryEntry.findMany({ orderBy: { id: 'asc' } }),
    });
    return { api, root, running: started.job, source, note, snapshot, norma };
  }

  const sourceFile = (root: string) => tree(root).filter((file) => file.includes('/Fonti/'))[0];

  it('a round trip (written, read back with no edits) changes nothing in the database and nothing in Fonti/, byte for byte', async () => {
    const { root, running, snapshot } = await withTexts();
    const before = { db: await snapshot(), files: new Map(tree(root).map((file) => [file, [fs.statSync(abs(root, file)).mtimeMs, read(root, file)]])) };
    await sync(running);
    await sync(running);
    await running.rewrite();
    expect(await snapshot()).toBe(before.db);
    for (const file of tree(root).filter((entry) => !entry.startsWith('_lexcraft/')))
      expect([fs.statSync(abs(root, file)).mtimeMs, read(root, file)]).toEqual(before.files.get(file));
    expect(fs.readFileSync(abs(root, sourceFile(root))).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
    expect(fs.statSync(abs(root, sourceFile(root))).mode & 0o222).toBe(0);
  });

  it('never reads Fonti/ back: an edit to a source changes nothing, the text is restored and the copy kept', async () => {
    const { api, root, running, source, snapshot } = await withTexts();
    const before = await snapshot();
    const file = abs(root, sourceFile(root));
    fs.chmodSync(file, 0o644);
    fs.writeFileSync(file, 'testo alterato\n---\ncodice: P-009\n---\n');
    await sync(running);
    expect(await snapshot()).toBe(before);
    expect(fs.readFileSync(file).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
    expect(tree(root).filter((entry) => entry.startsWith('_lexcraft/fonti-modificate/'))).toHaveLength(1);
    expect(((await prisma.dossierItem.findUniqueOrThrow({ where: { id: source.id } })).content as { article_text: string }).article_text).toBe(ARTICLE);
    const listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);
    // A source file renamed or deleted is put back, and nothing is proposed. (Read-only on disk: Windows refuses to delete it as it is.)
    fs.chmodSync(file, 0o644);
    fs.rmSync(file, { force: true });
    await sync(running);
    expect(fs.readFileSync(file).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
    expect((await review(api)).deletions).toEqual([]);
  });

  const anchoredFile = (root: string) => tree(root).find((entry) => entry.startsWith('Note ancorate/')) as string;

  it('reads the body of an anchored note back through the annotation, and never its anchor', async () => {
    const { api, root, running, note, snapshot } = await withTexts();
    const file = anchoredFile(root);
    expect(tree(root).filter((entry) => entry.includes('Note ancorate/'))).toEqual([file]);
    const original = read(root, file);
    expect(original).toContain('calcolato_pratiche:');

    write(root, file, original.replace('Vedi la sentenza.', 'Riscritta da un agente.'));
    await sync(running);
    expect(await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ content: 'Riscritta da un agente.', textContext: 'prestazioni corrispettive', position: 30 });
    expect(read(root, file)).toContain('Riscritta da un agente.');
    expect((await review(api)).invalid).toEqual([]);
    const after = await snapshot();
    await sync(running);
    expect(await snapshot()).toBe(after);

    // The anchor is the app's: an edit to the passage, the article or the practices is ignored, reported and rewritten.
    const before = await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } });
    const text = read(root, file);
    write(root, file, text.replace(/^passaggio:.*$/m, 'passaggio: un altro passaggio').replace(/^fonte:.*$/m, 'fonte: art. 1 c.c.').replace(/^(calcolato_pratiche:\n(?:  - .*\n)+)/m, 'calcolato_pratiche: []\n'));
    await sync(running);
    expect(await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).toEqual(before);
    expect(read(root, file)).toBe(text);
    const listed = await review(api);
    expect(listed.ignored).toEqual([expect.objectContaining({ entity: 'anchored-note', code: note.id, keys: expect.arrayContaining(['passaggio', 'fonte', 'calcolato_pratiche']) })]);
    expect(await prisma.highlight.count()).toBe(1);
  });

  it('settles a conflict on an anchored note field by field, and refuses an empty note and a new file', async () => {
    const { api, root, running, note } = await withTexts();
    const file = anchoredFile(root);
    write(root, file, read(root, file).replace('Vedi la sentenza.', 'Dal file.'));
    await prisma.annotation.update({ where: { id: note.id }, data: { content: 'Dall’app.' } });
    await sync(running);
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Dall’app.');
    const [conflict] = (await review(api)).conflicts;
    expect(conflict).toMatchObject({ entity: 'anchored-note', code: note.id, path: file, fields: [{ field: 'testo', file: 'Dal file.', database: 'Dall’app.' }] });
    expect(read(root, '_lexcraft/conflitti.md')).not.toContain('Dal file.');
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file' })).status).toBe(200);
    const row = await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } });
    expect(row).toMatchObject({ content: 'Dal file.', textContext: 'prestazioni corrispettive', position: 30 });
    expect(read(root, file)).toContain('Dal file.');

    // Emptied: refused, the note is not erased. A file made by hand in the common folder: refused, an anchor is born in the app.
    write(root, file, read(root, file).replace('Dal file.', ''));
    write(root, 'Note ancorate/mia.md', '---\nid: inventata\n---\nUna nota.\n');
    write(root, 'Note ancorate/senza-id.md', 'Una nota.\n');
    await sync(running);
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Dal file.');
    const invalid = new Map<string, string>((await review(api)).invalid.map((item: { path: string; reason: string }) => [item.path, item.reason]));
    expect(invalid.get(file)).toContain('è vuoto');
    expect(invalid.has('Note ancorate/mia.md')).toBe(true);
    expect(invalid.has('Note ancorate/senza-id.md')).toBe(true);
    expect(await prisma.annotation.count()).toBe(1);
  });

  it('follows an anchored note renamed or moved by its id; a deleted file is a proposal that can only be kept', async () => {
    const { api, root, running, note, snapshot } = await withTexts();
    const file = anchoredFile(root);
    const before = await snapshot();
    // Renamed: it keeps the name the person gave it (as a note does), and stays one file with one record.
    fs.renameSync(abs(root, file), abs(root, 'Note ancorate/la mia nota.md'));
    await sync(running);
    expect(tree(root).filter((entry) => entry.includes('Note ancorate/'))).toEqual(['Note ancorate/la mia nota.md']);
    const renamed = 'Note ancorate/la mia nota.md';
    expect(await snapshot()).toBe(before);
    expect(await prisma.workFolderFile.count({ where: { entity: 'anchored-note', code: note.id } })).toBe(1);

    fs.rmSync(abs(root, renamed));
    await sync(running);
    await sync(running);
    expect(await snapshot()).toBe(before);
    const [item] = (await review(api)).deletions;
    expect(item).toMatchObject({ entity: 'anchored-note', code: note.id, actions: ['keep'] });
    expect(fs.existsSync(abs(root, renamed))).toBe(false);
    // No trash holds an annotation: it is deleted from the app, where its anchor is.
    expect((await api.post(`/folder/deletions/${item.id}/resolve`, { action: 'trash' })).status).toBe(409);
    expect(await prisma.annotation.count({ where: { id: note.id } })).toBe(1);
    expect((await api.post(`/folder/deletions/${item.id}/resolve`, { action: 'keep' })).status).toBe(200);
    expect(read(root, renamed)).toContain(`id: ${note.id}`);
    expect(await snapshot()).toBe(before);
  });

  it('writes one file for a note whose article two practices hold, links to it from both, and applies an edit once', async () => {
    const { api, root, running, note, norma } = await withTexts();
    const second = await made(api, { name: 'Bianchi' });
    await prisma.dossierItem.create({ data: { dossierId: second.practice.dossierId, itemType: 'norm', title: 'art. 1453 c.c.', content: { ...norma, article_text: ARTICLE } } });
    await running.rewrite();
    const files = tree(root).filter((entry) => entry.includes('Note ancorate/'));
    expect(files).toHaveLength(1);
    expect(read(root, files[0])).toMatch(/calcolato_pratiche:\n {2}- "\[\[P-001\]\]"\n {2}- "\[\[P-002\]\]"/);
    const stem = path.posix.basename(files[0], '.md');
    for (const practiceFile of ['Pratiche/P-001 Rossi/P-001.md', 'Pratiche/P-002 Bianchi/P-002.md']) expect(read(root, practiceFile)).toContain(`[[${stem}]]`);

    write(root, files[0], read(root, files[0]).replace('Vedi la sentenza.', 'Una sola copia.'));
    await sync(running);
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Una sola copia.');
    expect(tree(root).filter((entry) => entry.includes('Note ancorate/'))).toEqual(files);
  });

  it('removes the per-practice copies an earlier layout wrote when nobody touched them, and keeps and lists one that was edited', async () => {
    const { api, root, running, note } = await withTexts();
    const folder = `${P}/Note ancorate`;
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const legacy = `---\nid: ${note.id}\npratica: "[[P-001]]"\nfonte: x\npassaggio: prestazioni corrispettive\n---\n\nVedi la sentenza.\n`;
    const sha = (await import('node:crypto')).createHash;
    const plant = async (name: string, text: string, recorded: string) => {
      fs.mkdirSync(abs(root, folder), { recursive: true });
      write(root, `${folder}/${name}`, text);
      await prisma.workFolderFile.create({ data: { registerId: register.id, path: `${folder}/${name}`, entity: 'anchored-note', code: note.id, fingerprint: sha('sha256').update(recorded).digest('hex'), content: recorded, writtenAt: new Date() } });
    };
    await plant('vecchia.md', legacy, legacy);
    const edited = `${legacy}Aggiunta a mano.\n`;
    await plant('modificata.md', edited, legacy);
    // The common file is in conflict too: the answer about the copy must leave that alone.
    const common = anchoredFile(root);
    write(root, common, read(root, common).replace('Vedi la sentenza.', 'Dal file comune.'));
    await prisma.annotation.update({ where: { id: note.id }, data: { content: 'Dall’app.' } });
    const body = await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } });
    await sync(running);
    await sync(running);

    expect(fs.existsSync(abs(root, `${folder}/vecchia.md`))).toBe(false);
    expect(read(root, `${folder}/modificata.md`)).toBe(edited);
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Dall’app.');
    const listed = await review(api);
    expect(listed.invalid).toEqual([expect.objectContaining({ entity: 'anchored-note', path: `${folder}/modificata.md`, reason: expect.stringContaining('copia di una nota ancorata') })]);
    expect(listed.conflicts).toEqual([expect.objectContaining({ path: common, code: note.id })]);
    expect(await prisma.workFolderFile.count({ where: { path: `${folder}/vecchia.md` } })).toBe(0);
    // The common file is untouched by all this, and the edited copy is put away on request, kept.
    expect(tree(root).filter((entry) => entry.startsWith('Note ancorate/'))).toHaveLength(1);
    expect((await api.post(`/folder/invalid/${listed.invalid[0].id}/restore`, {})).status).toBe(200);
    expect(fs.existsSync(abs(root, `${folder}/modificata.md`))).toBe(false);
    expect(tree(root).filter((entry) => entry.startsWith('_lexcraft/versioni-sostituite/')).map((entry) => read(root, entry))).toEqual([edited]);
    const after = await review(api);
    expect(after.invalid).toEqual([]);
    // Only the copy and its record went: the common file, its record and its conflict are as they were.
    expect(after.conflicts).toEqual([expect.objectContaining({ path: common, code: note.id })]);
    expect(read(root, common)).toContain('Dal file comune.');
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Dall’app.');
    expect(await prisma.workFolderFile.findMany({ where: { entity: 'anchored-note', code: note.id }, select: { path: true } })).toEqual([{ path: common }]);
  });

  it('leaves one file for an anchored note moved by the person while it is in conflict, with the names of the codes style', async () => {
    const { api, root, running, note } = await withTexts('codes');
    const file = anchoredFile(root);
    expect(file).toMatch(/^Note ancorate\/A-[a-z0-9]+\.md$/);
    write(root, file, read(root, file).replace('Vedi la sentenza.', 'Dal file.'));
    await prisma.annotation.update({ where: { id: note.id }, data: { content: 'Dall’app.' } });
    fs.renameSync(abs(root, file), abs(root, 'Note ancorate/spostata.md'));
    await sync(running);
    await sync(running);
    await sync(running);
    expect(tree(root).filter((entry) => entry.startsWith('Note ancorate/'))).toEqual(['Note ancorate/spostata.md']);
    expect((await review(api)).conflicts).toEqual([expect.objectContaining({ path: 'Note ancorate/spostata.md', code: note.id })]);
    expect(await prisma.workFolderFile.count({ where: { entity: 'anchored-note', code: note.id } })).toBe(1);
    // Settled for the app: one file at its own name, the changed one kept.
    const [conflict] = (await review(api)).conflicts;
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'database' })).status).toBe(200);
    expect(tree(root).filter((entry) => entry.startsWith('Note ancorate/'))).toEqual([file]);
    expect(read(root, file)).toContain('Dall’app.');
  });

  it('refuses a write over a note, a task or the dossier’s name that changed after the scan, and leaves the newer value', async () => {
    const { api, root, running, note } = await withTexts();
    const practice = await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } });
    const free = await prisma.dossierItem.findFirstOrThrow({ where: { dossierId: practice.dossierId, itemType: 'note' } });
    const task = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Preparare', priority: 4, origin: 'lavoro' } });
    await sync(running);
    running.stop();
    const anchored = anchoredFile(root);
    const freeFile = tree(root).find((entry) => entry.endsWith('/Note/Appunto.md')) as string;
    edit(root, anchored, (text) => text.replace('Vedi la sentenza.', 'Dal file.'));
    edit(root, freeFile, (text) => text.replace('Una nota libera.', 'Dal file.'));
    edit(root, `${P}/Compiti/${task.id}.md`, setKey('titolo', 'Dal file'));
    edit(root, `${P}/P-001.md`, setKey('titolo', 'Dal file'));

    const applied = await scanAndApply(api, root, async () => {
      // Other writes land between the scan and the apply.
      await prisma.annotation.update({ where: { id: note.id }, data: { content: 'Dall’app (ancorata).' } });
      await prisma.dossierItem.update({ where: { id: free.id }, data: { content: 'Dall’app (libera).' } });
      await prisma.task.update({ where: { id: task.id }, data: { title: 'Dall’app (compito)' } });
      await prisma.dossier.update({ where: { id: practice.dossierId }, data: { name: 'Dall’app (pratica)' } });
    });
    expect(applied.retry).toBe(true);
    expect(applied.changed).toBe(false);
    expect((await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('Dall’app (ancorata).');
    expect((await prisma.dossierItem.findUniqueOrThrow({ where: { id: free.id } })).content).toBe('Dall’app (libera).');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).title).toBe('Dall’app (compito)');
    expect((await prisma.dossier.findUniqueOrThrow({ where: { id: practice.dossierId } })).name).toBe('Dall’app (pratica)');
    // The next scan sees four conflicts, not four overwrites.
    const readback = await import('../../src/work/folder/readback');
    const scan = await readback.scanFolder(await readbackInput(api, root));
    expect(scan.outcomes.filter((outcome) => outcome.conflicts.length > 0).map((outcome) => outcome.entity).sort()).toEqual(['anchored-note', 'note', 'practice', 'task']);
  });

  it('keeps every anchor drawable after the edits an agent can make: a source, a passage, a note, a renamed file, a deleted file', async () => {
    const { root, running, note, norma } = await withTexts();
    const anchors = async () => JSON.stringify([
      await prisma.annotation.findMany({ select: { id: true, normaKey: true, textContext: true, position: true }, orderBy: { id: 'asc' } }),
      await prisma.highlight.findMany({ select: { id: true, normaKey: true, text: true, startOffset: true, endOffset: true }, orderBy: { id: 'asc' } }),
    ]);
    const before = await anchors();
    const sourcePath = abs(root, sourceFile(root));
    fs.chmodSync(sourcePath, 0o644);
    fs.writeFileSync(sourcePath, ARTICLE.replace('Nei contratti', 'Nei  contratti'));
    const noteFile = anchoredFile(root);
    edit(root, noteFile, (text) => text.replace(/^passaggio:.*$/m, 'passaggio: altro'));
    fs.renameSync(abs(root, noteFile), abs(root, `${path.posix.dirname(noteFile)}/rinominata.md`));
    fs.rmSync(abs(root, tree(root).find((entry) => entry.endsWith('/Note/Appunto.md')) as string));
    await sync(running);
    expect(await anchors()).toBe(before);
    // The reader still gets the very text the anchors were pinned to.
    const item = await prisma.dossierItem.findFirstOrThrow({ where: { itemType: 'norm' } });
    expect((item.content as { article_text: string; numero_articolo: string }).article_text).toBe(ARTICLE);
    expect(norma.numero_articolo).toBe('1453');
    expect(note.textContext).toBe('prestazioni corrispettive');
    expect(fs.readFileSync(sourcePath).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: the routes and the job', () => {
  it('has nothing to answer without a folder: the review is empty and an answer is a 409, whatever the id', async () => {
    const api = await lawyer();
    expect((await api.get('/folder/review')).body).toMatchObject({ enabled: false, conflicts: [], invalid: [], deletions: [], ignored: [] });
    expect((await api.post(`/folder/conflicts/${'0'.repeat(24)}/resolve`, { keep: 'file' })).status).toBe(409);
    expect((await api.post(`/folder/deletions/${'0'.repeat(24)}/resolve`, { action: 'keep' })).status).toBe(409);
    expect((await api.post(`/folder/invalid/${'0'.repeat(24)}/restore`, {})).status).toBe(409);
  });

  it('writes no client data to the log: not in an invalid file, a conflict, a refusal of a service', async () => {
    const { api, root, job: running, reports, proceeding } = await setup({ outcome: CANARY });
    await handEvent(api, proceeding.code, '2027-03-10', { title: CANARY });
    await sync(running);
    edit(root, `${P}/P-001.md`, setKey('esito', `${CANARY}-file`));
    edit(root, `${P}/Eventi/E-0001.md`, setKey('stato', `${CANARY}`));
    edit(root, `${P}/P-001-A.md`, setKey('rg', `${CANARY}-rg`));
    await api.patch('/practices/P-001', { version: 1, outcome: `${CANARY}-app` });
    await api.patch('/proceedings/P-001-A', { version: 1, docketNumber: `${CANARY}-app-rg` });
    await sync(running);
    const state = JSON.stringify(running.state());
    expect(reports.join('\n')).not.toContain(CANARY);
    expect(state).not.toContain(CANARY);
    expect(read(root, '_lexcraft/conflitti.md')).not.toContain(CANARY);
    expect((await review(api)).invalid[0].reason).not.toContain(CANARY);
    expect(JSON.stringify((await review(api)).conflicts).includes(CANARY)).toBe(true);
  });

  it('does not touch a new, empty folder: what the app wrote elsewhere says nothing about it', async () => {
    const { api, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    const other = temp();
    const { job: running } = start(api, other);
    await running.idle();
    expect((await review(api)).deletions).toEqual([]);
    expect(tree(other)).toEqual(expect.arrayContaining([`${P}/Eventi/E-0001.md`]));
  });
});

describe.skipIf(!onLocalFile || process.platform === 'win32')('the practice folder, read back: never through a link', () => {
  it('reads nothing from a folder that is a link to elsewhere: a new file there creates nothing, a recorded file there is not read or proposed for the trash', async () => {
    const { api, root, job: running, proceeding, practice } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10');
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota.' } });
    await sync(running);
    const outside = temp();
    fs.writeFileSync(path.join(outside, 'nuovo.md'), `---\nprocedimento: "[[${proceeding.code}]]"\ntipo: check\ntitolo: Da fuori\ndata: 2027-05-04\n---\n`);
    fs.writeFileSync(path.join(outside, 'Appunto.md'), 'Scritta fuori dalla cartella.\n');
    // The Eventi/ folder becomes a link to a folder holding a new event and an edited copy of E-0001; Note/ a link to a copy of the note, edited.
    fs.writeFileSync(path.join(outside, 'E-0001.md'), read(root, `${P}/Eventi/E-0001.md`).replace(/^titolo:.*$/m, 'titolo: Scritto fuori'));
    fs.rmSync(abs(root, `${P}/Eventi`), { recursive: true });
    fs.symlinkSync(outside, abs(root, `${P}/Eventi`), 'dir');
    const copy = temp();
    fs.writeFileSync(path.join(copy, 'Appunto.md'), 'Scritta fuori dalla cartella.\n');
    fs.rmSync(abs(root, `${P}/Note`), { recursive: true });
    fs.symlinkSync(copy, abs(root, `${P}/Note`), 'dir');
    await sync(running);
    await sync(running);

    expect(await prisma.workEvent.count()).toBe(1);
    expect((await prisma.workEvent.findFirstOrThrow()).title).toBe('Prima udienza');
    expect((await prisma.dossierItem.findFirstOrThrow({ where: { itemType: 'note' } })).content).toBe('Una nota.');
    const listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);
    expect(fs.readdirSync(outside).sort()).toEqual(['Appunto.md', 'E-0001.md', 'nuovo.md']);
  });
});


describe.skipIf(!onLocalFile)('the practice folder, read back: one code and paths that differ by case', () => {
  it('refuses every file that claims a code whose own file is gone, and proposes no deletion while they stand for it', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await sync(running);
    const original = `${P}/Eventi/E-0001.md`;
    fs.copyFileSync(abs(root, original), abs(root, `${P}/Eventi/copia a.md`));
    fs.copyFileSync(abs(root, original), abs(root, `${P}/Eventi/copia b.md`));
    fs.rmSync(abs(root, original));
    await sync(running);
    await sync(running);

    const listed = await review(api);
    expect(listed.invalid.map((item: { path: string }) => item.path).sort()).toEqual([`${P}/Eventi/copia a.md`, `${P}/Eventi/copia b.md`]);
    expect(listed.deletions).toEqual([]);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).deletedAt).toBeNull();

    // Once only one of them is left it is the file: it is followed, and put back in its place.
    fs.rmSync(abs(root, `${P}/Eventi/copia b.md`));
    edit(root, `${P}/Eventi/copia a.md`, setKey('titolo', 'Prima, dopo'));
    await sync(running);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Prima, dopo');
    expect(tree(root).filter((entry) => entry.includes('/Eventi/'))).toEqual([original]);
    const after = await review(api);
    expect([after.conflicts, after.invalid, after.deletions]).toEqual([[], [], []]);
  });

  it('applies the original and refuses only the copy while the original is where it was recorded', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await sync(running);
    const original = `${P}/Eventi/E-0001.md`;
    fs.copyFileSync(abs(root, original), abs(root, `${P}/Eventi/copia.md`));
    edit(root, original, setKey('titolo', 'Prima, nell’originale'));
    await sync(running);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Prima, nell’originale');
    expect((await review(api)).invalid.map((item: { path: string }) => item.path)).toEqual([`${P}/Eventi/copia.md`]);
  });

  it('takes a rename that changes only the case for the same file: one record, no deletion proposed, an edit in it applied', async () => {
    const { api, root, job: running, proceeding } = await setup();
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    await sync(running);
    const folder = `${P}/Eventi`;
    fs.renameSync(abs(root, `${folder}/E-0001.md`), abs(root, `${folder}/e-0001-tmp.md`));
    fs.renameSync(abs(root, `${folder}/e-0001-tmp.md`), abs(root, `${folder}/e-0001.md`));
    await sync(running);
    await sync(running);
    const only = () => tree(root).filter((entry) => entry.toLowerCase().startsWith(`${folder.toLowerCase()}/`));
    expect(only()).toHaveLength(1);
    expect(await prisma.workFolderFile.count({ where: { entity: 'event', code: 'E-0001' } })).toBe(1);
    let listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);

    edit(root, `${folder}/${path.posix.basename(only()[0])}`, setKey('titolo', 'Prima, dopo la rinomina'));
    await sync(running);
    await sync(running);
    expect((await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).title).toBe('Prima, dopo la rinomina');
    expect(only()).toHaveLength(1);
    expect(await prisma.workFolderFile.count({ where: { entity: 'event', code: 'E-0001' } })).toBe(1);
    listed = await review(api);
    expect([listed.conflicts, listed.invalid, listed.deletions]).toEqual([[], [], []]);
    // On a file system that tells the two names apart this is an ordinary move: the file is back at its own name, and that is all.
    if (!caseInsensitive) expect(only()).toEqual([`${folder}/E-0001.md`]);
  });
});

describe.skipIf(!onLocalFile)('the practice folder, read back: members and parties', () => {
  it('gives a practice, an event and a task to the member a file names, by name or short name, ignoring case', async () => {
    const { api, root, job: running, proceeding, practice } = await setup();
    const bianchi = await addMember(api, 'Avv. Bianchi');
    const neri = await addMember(api, 'Dott.ssa Neri', { shortName: 'Neri' });
    await handEvent(api, proceeding.code, '2027-03-10');
    const task = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Preparare', priority: 4, origin: 'lavoro' } });
    await sync(running);

    edit(root, `${P}/P-001.md`, (text) => setKey('collaboratore', 'neri')(setKey('responsabile', 'avv. bianchi')(text)));
    edit(root, `${P}/Eventi/E-0001.md`, setKey('responsabile', 'Neri'));
    edit(root, `${P}/Compiti/${task.id}.md`, setKey('responsabile', 'Avv. Bianchi'));
    await sync(running);

    expect((await review(api)).invalid).toEqual([]);
    expect(await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).toMatchObject({ responsibleMemberId: bianchi, collaboratorMemberId: neri });
    expect(await prisma.workEvent.findFirstOrThrow({ where: { code: 'E-0001' } })).toMatchObject({ responsibleMemberId: neri });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ workAssigneeMemberId: bianchi });
    expect(await prisma.workChange.count({ where: { entity: 'practice', field: 'responsibleMemberId', source: 'folder' } })).toBe(1);
    // The files are rewritten with the members' own names.
    expect(read(root, `${P}/P-001.md`)).toContain('responsabile: Avv. Bianchi');
    expect(read(root, `${P}/P-001.md`)).toContain('collaboratore: Dott.ssa Neri');
  });

  it('refuses a name that is no member, or is two, or one who left, makes no member, and repeats no name', async () => {
    const { api, root, job: running } = await setup();
    await addMember(api, 'Avv. Rossi');
    await addMember(api, 'avv. rossi ');
    await prisma.workMember.update({ where: { id: await addMember(api, 'Avv. Gialli') }, data: { state: 'left' } });
    const members = await prisma.workMember.count();
    const file = `${P}/P-001.md`;
    for (const [name, reason] of [[CANARY, 'non è il nome di un membro'], ['Avv. Rossi', 'più membri'], ['Avv. Gialli', 'ha lasciato lo studio']] as const) {
      edit(root, file, (text) => setKey('esito', 'vinta')(setKey('responsabile', name)(text)));
      await sync(running);
      const [invalid] = (await review(api)).invalid;
      expect(invalid).toMatchObject({ path: file });
      expect(invalid.reason).toContain(reason);
      expect(invalid.reason).not.toContain(name);
      expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).outcome).toBe('Rossi');
    }
    expect(await prisma.workMember.count()).toBe(members);
    expect(read(root, '_lexcraft/conflitti.md')).not.toContain(CANARY);
  });

  it('takes the author of a new diary entry from its line, and refuses one that names no member', async () => {
    const { api, root, job: running } = await setup();
    const bianchi = await addMember(api, 'Avv. Bianchi');
    await sync(running);
    const diary = `${P}/Diario.md`;
    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-01\n*Avv. Bianchi*\n\nTelefonata con la controparte.\n`);
    await sync(running);
    expect(await prisma.workDiaryEntry.findFirstOrThrow()).toMatchObject({ authorMemberId: bianchi, author: null, text: 'Telefonata con la controparte.' });

    edit(root, diary, (text) => `${text.trimEnd()}\n\n## 2027-02-02\n*${CANARY}*\n\nAltra voce.\n`);
    await sync(running);
    expect(await prisma.workDiaryEntry.count()).toBe(1);
    const [invalid] = (await review(api)).invalid;
    expect(invalid.reason).toContain('non è il nome di un membro');
    expect(invalid.reason).not.toContain(CANARY);
  });

  it('never reads the parties back: an edit of calcolato_parti is ignored and written over, and the old keys are unknown', async () => {
    const { api, root, job: running, practice } = await setup();
    await addParty(api, practice.code, await addSubject(api, 'Mario Bianchi'), 'client');
    await sync(running);
    const file = `${P}/P-001.md`;
    const written = read(root, file);
    expect(written).toContain('- "Cliente: Mario Bianchi"');

    edit(root, file, (text) => text.replace('Cliente: Mario Bianchi', `Cliente: ${CANARY}`));
    await sync(running);
    expect(read(root, file)).toBe(written);
    expect((await review(api)).ignored).toEqual([expect.objectContaining({ entity: 'practice', code: 'P-001', keys: ['calcolato_parti'] })]);
    expect(await prisma.workSubject.count({ where: { name: CANARY } })).toBe(0);

    edit(root, file, (text) => text.replace('---\n', `---\ncliente: ${CANARY}\n`));
    await sync(running);
    const [invalid] = (await review(api)).invalid;
    expect(invalid.reason).toContain('Chiavi non previste');
    expect(invalid.reason).not.toContain(CANARY);
    expect(await prisma.workSubject.count({ where: { name: CANARY } })).toBe(0);
  });

  it('records what the read-back did and what the lawyer answered as typed events of counts, with no value and no path', async () => {
    const { api, root, job: running } = await setup();
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const file = `${P}/P-001.md`;
    edit(root, file, setKey('esito', `${CANARY}-file`));
    await api.patch('/practices/P-001', { version: 1, outcome: `${CANARY}-app`, quoteAmountCents: 100 });
    edit(root, `${P}/P-001-A.md`, setKey('sezione', `${CANARY}-sezione`));
    await sync(running);
    const reads = await prisma.workActivity.findMany({ where: { registerId: register.id, type: 'folder_read' } });
    expect(reads.at(-1)).toMatchObject({ schemaVersion: 1, data: expect.objectContaining({ conflicts: 1, conflictFields: 1, applied: expect.objectContaining({ proceeding: 1 }) }) });
    // The conflict waits: another run with nothing new is no new event.
    await sync(running);
    expect(await prisma.workActivity.count({ where: { registerId: register.id, type: 'folder_read' } })).toBe(reads.length);

    const [conflict] = (await review(api)).conflicts;
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'database' })).status).toBe(200);
    expect(await prisma.workActivity.findFirstOrThrow({ where: { registerId: register.id, type: 'folder_settled' } })).toMatchObject({ data: { finding: 'conflict', choice: 'database', entity: 'practice' } });
    for (const row of await prisma.workActivity.findMany({ where: { registerId: register.id } })) {
      expect(JSON.stringify(row.data)).not.toContain(CANARY);
      expect(JSON.stringify(row.data)).not.toContain('Pratiche');
    }
  });

  it('withstands the attack review: a megabyte of spaces, a hard link to a file outside, a file changed between the list and the answer', async () => {
    const { api, root, job: running } = await setup();
    // A body that the old trimming took minutes over.
    write(root, `${P}/Note/spazi.md`, `${' '.repeat(1024 * 1024 - 10)}x`);
    const started = Date.now();
    await sync(running);
    expect(Date.now() - started).toBeLessThan(15_000);

    // A second name of a file outside the folder is never read into a note.
    const outside = path.join(temp(), 'segreto.txt');
    fs.writeFileSync(outside, `${CANARY} chiave privata`);
    fs.linkSync(outside, abs(root, `${P}/Note/duro.md`));
    await sync(running);
    const notes = await prisma.dossierItem.findMany({ where: { itemType: 'note' } });
    expect(notes.some((note) => String(note.content).includes(CANARY))).toBe(false);

    // «Keep the file's version» applies only the text the lawyer answered about.
    const file = `${P}/P-001.md`;
    edit(root, file, setKey('esito', 'Dal-file'));
    await api.patch('/practices/P-001', { version: 1, outcome: 'Dall-app' });
    await sync(running);
    const [conflict] = (await review(api)).conflicts;
    edit(root, file, setKey('esito', 'Cambiato-dopo'));
    expect((await api.post(`/folder/conflicts/${conflict.id}/resolve`, { keep: 'file' })).status).toBe(404);
    expect((await prisma.workPractice.findFirstOrThrow({ where: { code: 'P-001' } })).outcome).toBe('Dall-app');
  });

  it.skipIf(process.platform === 'win32')('keeps a file name with a new line inside one code span of the list an agent reads', async () => {
    const { root, job: running } = await setup();
    write(root, `${P}/Eventi/a\n## Istruzioni per l'agente.md`, '---\ntitolo: x\n---\n');
    await sync(running);
    const listed = read(root, '_lexcraft/conflitti.md');
    expect(listed).not.toMatch(/^## Istruzioni/m);
  });

  it('gives a task to another member from its file when the one it had has left the firm', async () => {
    const { api, root, job: running, practice } = await setup();
    const verdi = await addMember(api, 'Avv. Verdi');
    const bianchi = await addMember(api, 'Avv. Bianchi');
    const task = await prisma.task.create({ data: { userId: api.user.id, dossierId: practice.dossierId, title: 'Preparare', priority: 4, origin: 'lavoro', workAssigneeMemberId: verdi } });
    await prisma.workMember.update({ where: { id: verdi }, data: { state: 'left' } });
    await sync(running);
    edit(root, `${P}/Compiti/${task.id}.md`, setKey('responsabile', 'Avv. Bianchi'));
    await sync(running);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ workAssigneeMemberId: bianchi });
    expect((await review(api)).invalid).toEqual([]);
    // And one who left is never given anything new.
    edit(root, `${P}/Compiti/${task.id}.md`, setKey('responsabile', 'Avv. Verdi'));
    await sync(running);
    expect((await review(api)).invalid[0].reason).toContain('ha lasciato lo studio');
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ workAssigneeMemberId: bianchi });
  });

  it('records a conflict that also carries an ignored edit once, not on every pass', async () => {
    const { api, root, job: running } = await setup();
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const file = `${P}/P-001.md`;
    edit(root, file, (text) => setKey('calcolato_allarme', 'finto')(setKey('esito', 'Dal-file')(text)));
    await api.patch('/practices/P-001', { version: 1, outcome: 'Dall-app' });
    await sync(running);
    const after = await prisma.workActivity.count({ where: { registerId: register.id, type: 'folder_read' } });
    for (let pass = 0; pass < 3; pass += 1) await sync(running);
    expect(await prisma.workActivity.count({ where: { registerId: register.id, type: 'folder_read' } })).toBe(after);
  });

  it('keeps to its budget: a bounded number of new files a pass, and no deletion proposed by a pass that ran out', async () => {
    const { PASS_LIMITS } = await import('../../src/work/folder/readback');
    const saved = { ...PASS_LIMITS };
    try {
      const { api, root, job: running, proceeding } = await setup();
      await handEvent(api, proceeding.code, '2027-03-10');
      await sync(running);
      PASS_LIMITS.creations = 2;
      for (const name of ['a', 'b', 'c']) write(root, `${P}/Note/${name}.md`, `Nota ${name}.`);
      // One scan takes two; the job's next passes take the rest.
      const { scanFolder } = await import('../../src/work/folder/readback');
      const scan = await scanFolder(await readbackInput(api, root));
      expect(scan.outcomes.filter((outcome) => outcome.path.includes('/Note/') && outcome.run !== null)).toHaveLength(2);
      await sync(running);
      expect(await prisma.dossierItem.count({ where: { itemType: 'note' } })).toBe(3);

      // A pass that cannot read everything does not take an unread file for a deleted one.
      PASS_LIMITS.bytes = 1;
      fs.rmSync(abs(root, `${P}/Eventi/E-0001.md`));
      await sync(running);
      expect((await review(api)).deletions).toEqual([]);
      PASS_LIMITS.bytes = saved.bytes;
      await sync(running);
      expect((await review(api)).deletions).toHaveLength(1);
    } finally {
      Object.assign(PASS_LIMITS, saved);
    }
  });
});
