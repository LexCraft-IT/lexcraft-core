import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { startFolderJob as StartFolderJob, FolderJob } from '../../src/work/folder/job';
import { addMember, addParty, addSubject, handEvent, lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

// `src/work` refuses to load online (src/work/db.ts): the server job, which skips this file's tests, must not import it.
const job = onLocalFile ? await import('../../src/work/folder/job') : null;
const startFolderJob: typeof StartFolderJob = job ? job.startFolderJob : (() => { throw new Error('local mode only'); });
const entryText = onLocalFile ? await import('../../src/assistant/entryText') : null;
const studyImport = onLocalFile ? await import('../../src/services/studyImport') : null;

/**
 * The practice folder written by the app (spec §8, G-629) on the local file: what is written and where, the sources
 * byte for byte and read-only, nothing rewritten that did not change, nothing written outside the root, and a folder
 * that cannot be written never fails a write to Work. Temporary folders only.
 */

const CANARIES = ['CANARIO-CLIENTE-Rossi', 'CANARIO-CONTROPARTE-Bianchi', 'CANARIO-TITOLO-Memoria', 'CANARIO-NOTE-Verdi'];
// CRLF, a no-break space, two spaces and trailing space: a text a normaliser would change.
const ARTICLE = 'Art. 1453.  Risolubilità del contratto\r\nNei contratti con prestazioni corrispettive, quando uno... \n\n  comma due ';

const dirs: string[] = [];
const jobs: FolderJob[] = [];
function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-folder-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const started of jobs.splice(0)) started.stop();
  job?.setFolderJob(null);
  for (const dir of dirs.splice(0)) {
    // Read-only sources: make them writable so the temporary folder can go.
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

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const read = (root: string, relative: string) => fs.readFileSync(path.join(root, ...relative.split('/')), 'utf8');
/** Puts every file's mtime far in the past, so a rewrite shows. */
function age(root: string) {
  const past = new Date('2020-01-01T00:00:00Z');
  for (const file of tree(root)) fs.utimesSync(path.join(root, file), past, past);
}
const mtimes = (root: string) => new Map(tree(root).map((file) => [file, fs.statSync(path.join(root, file)).mtimeMs]));

async function withSource(api: Lawyer, dossierId: string, text = ARTICLE) {
  return prisma.dossierItem.create({
    data: { dossierId, itemType: 'norm', title: 'art. 1453 c.c.', content: { tipo_atto: 'codice civile', numero_articolo: '1453', article_text: text } },
  });
}

describe.skipIf(!onLocalFile)('the practice folder, written by the app', () => {
  it('writes the whole folder at start-up and records every file with its fingerprint and content', async () => {
    const api = await lawyer();
    const responsible = await addMember(api, 'Avv. Bianchi');
    const { practice, proceeding } = await made(api, { name: 'Rossi c. Mondo', responsibleMemberId: responsible });
    await addParty(api, practice.code, await addSubject(api, CANARIES[0]), 'client');
    await addParty(api, practice.code, await addSubject(api, 'Dott. Neri'), 'judge', { proceeding: proceeding.code });
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima udienza' });
    await api.post('/diary', { practice: practice.code, text: 'Colloquio col cliente.' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    const files = tree(root);
    expect(files).toEqual(expect.arrayContaining(['AGENTS.md', 'CLAUDE.md', 'README.md', '_lexcraft/conflitti.md', 'Scadenzario/Settimana.md', 'Scadenzario/Mese.md', 'Scadenzario/Allarmi.md', 'Scadenzario/Regole.md']));
    expect(files).toEqual(expect.arrayContaining([
      'Pratiche/P-001 Rossi c. Mondo/P-001.md', 'Pratiche/P-001 Rossi c. Mondo/P-001-A.md', 'Pratiche/P-001 Rossi c. Mondo/Eventi/E-0001.md', 'Pratiche/P-001 Rossi c. Mondo/Diario.md', 'Pratiche/P-001 Rossi c. Mondo/Documenti.md',
    ]));
    expect(files.filter((file) => file.startsWith('_lexcraft/schema/'))).toHaveLength(9);
    // Parties and members, never the old texts.
    const front = read(root, 'Pratiche/P-001 Rossi c. Mondo/P-001.md');
    expect(front).toContain(`calcolato_parti:\n  - "Cliente: ${CANARIES[0]}"`);
    expect(front).toContain('responsabile: Avv. Bianchi');
    expect(front).not.toMatch(/^(cliente|controparte|avvocato_controparte|pec_avvocato_controparte):/m);
    expect(read(root, 'Pratiche/P-001 Rossi c. Mondo/P-001-A.md')).toContain('calcolato_parti:\n  - "Giudice: Dott. Neri"');
    expect(read(root, 'Pratiche/P-001 Rossi c. Mondo/P-001-A.md')).not.toMatch(/^giudice:/m);
    expect(read(root, 'Pratiche/P-001 Rossi c. Mondo/Diario.md')).toContain('Colloquio col cliente.');
    // The event's own task (the impegno) is the event's file, never a task's too.
    expect(await prisma.task.count({ where: { userId: api.user.id, isEventTask: true } })).toBe(1);
    expect(files.filter((file) => file.includes('/Compiti/'))).toEqual([]);

    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const rows = await prisma.workFolderFile.findMany({ where: { registerId: register.id } });
    expect(rows.map((row) => row.path).sort()).toEqual(files.filter((file) => !file.startsWith('_lexcraft/fonti-modificate/')));
    // The pass is a typed event of counts (the granularity rule), and a pass that changes nothing is not one.
    const events = await prisma.workActivity.findMany({ where: { registerId: register.id, type: 'folder_written' } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ schemaVersion: 2, data: expect.objectContaining({ trigger: 'run', names: 'titles', practices: 1, written: files.length - 0, errors: 0, failed: false }) });
    expect(JSON.stringify(events[0].data)).not.toContain(CANARIES[0]);
    running.schedule();
    await running.idle();
    expect(await prisma.workActivity.count({ where: { registerId: register.id, type: 'folder_written' } })).toBe(1);
    for (const row of rows) {
      expect(row.content).toBe(read(root, row.path));
      expect(row.fingerprint).toBe(sha(row.content));
    }
    expect(rows.find((row) => row.path.endsWith('/Eventi/E-0001.md'))).toMatchObject({ entity: 'event', code: 'E-0001' });
  });

  it('writes a source byte for byte as stored, read-only on disk, and puts it back when it is changed', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Fonti' });
    await withSource(api, practice.dossierId);
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    const sources = tree(root).filter((file) => file.includes('/Fonti/'));
    expect(sources).toHaveLength(1);
    const file = path.join(root, ...sources[0].split('/'));
    expect(fs.readFileSync(file).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
    expect(fs.statSync(file).mode & 0o222).toBe(0);

    // Changed anyway (the owner of the file can chmod it): restored from the database, the changed copy kept.
    fs.chmodSync(file, 0o644);
    fs.writeFileSync(file, 'testo alterato');
    const state = await running.rewrite();
    expect(state.enabled && state.lastReport?.restored).toBe(1);
    expect(fs.readFileSync(file).equals(Buffer.from(ARTICLE, 'utf8'))).toBe(true);
    expect(fs.statSync(file).mode & 0o222).toBe(0);
    const kept = tree(root).filter((entry) => entry.startsWith('_lexcraft/fonti-modificate/'));
    expect(kept).toHaveLength(1);
    expect(read(root, kept[0])).toBe('testo alterato');

    // Rewritten only when the stored text changes, and read-only again.
    const item = await prisma.dossierItem.findFirstOrThrow({ where: { dossierId: practice.dossierId, itemType: 'norm' } });
    await prisma.dossierItem.update({ where: { id: item.id }, data: { content: { tipo_atto: 'codice civile', numero_articolo: '1453', article_text: `${ARTICLE} (nuova versione)` } } });
    const updated = await running.rewrite();
    expect(read(root, sources[0])).toBe(`${ARTICLE} (nuova versione)`);
    expect(fs.statSync(file).mode & 0o222).toBe(0);
    // An update of the stored text is not a tampering: no copy, nothing «restored».
    expect(updated.enabled && updated.lastReport?.restored).toBe(0);
    expect(tree(root).filter((entry) => entry.startsWith('_lexcraft/fonti-modificate/'))).toHaveLength(kept.length);
  });

  it('never rewrites a file that did not change, and writes only the ones that did', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api, { name: 'Stabile' });
    await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    const second = await handEvent(api, proceeding.code, '2027-05-20', { title: 'Seconda' });
    await withSource(api, practice.dossierId);
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    age(root);
    const before = mtimes(root);

    const state = await running.rewrite();
    expect(state.enabled && state.lastReport).toMatchObject({ written: 0, heldBack: 0, restored: 0 });
    expect(mtimes(root)).toEqual(before);

    expect((await api.patch(`/events/${second.code}`, { version: second.version, title: 'Seconda, spostata' })).status).toBe(200);
    await vi.waitFor(() => expect(read(root, 'Pratiche/P-001 Stabile/Eventi/E-0002.md')).toContain('Seconda, spostata'), { timeout: 5000 });
    await running.idle();
    const after = mtimes(root);
    const touched = [...after].filter(([file, time]) => time !== before.get(file)).map(([file]) => file).sort();
    expect(touched).toContain('Pratiche/P-001 Stabile/Eventi/E-0002.md');
    // The other event, the guides, the schemas, the source and the proceeding were left alone.
    for (const untouched of ['Pratiche/P-001 Stabile/Eventi/E-0001.md', 'AGENTS.md', 'Pratiche/P-001 Stabile/P-001-A.md', '_lexcraft/schema/evento.json']) expect(touched).not.toContain(untouched);
    expect(touched.some((file) => file.includes('/Fonti/'))).toBe(false);
  });

  it('follows a write to Work, and never writes over a file that was edited outside', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, { name: 'Modifiche' });
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    const file = 'Pratiche/P-001 Modifiche/Eventi/E-0001.md';
    const edited = read(root, file).replace('Prima', 'Prima (scritta in Obsidian)');
    fs.writeFileSync(path.join(root, file), edited);
    expect((await api.patch(`/events/${event.code}`, { version: event.version, title: 'Titolo dall’app' })).status).toBe(200);
    await vi.waitFor(() => expect(running.state()).toMatchObject({ lastReport: expect.objectContaining({ heldBack: 1 }) }), { timeout: 5000 });
    expect(read(root, file)).toBe(edited);

    // A file that was deleted does not come back by itself, but does when the lawyer asks for a rewrite.
    const gone = 'Pratiche/P-001 Modifiche/P-001-A.md';
    fs.rmSync(path.join(root, gone));
    await running.rewrite();
    expect(fs.existsSync(path.join(root, gone))).toBe(true);
  });

  it('writes the notes of the dossier and the anchored notes with the passage in front matter', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Note' });
    const norma = { tipo_atto: 'codice civile', numero_articolo: '1453' };
    await withSource(api, practice.dossierId);
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Appunto', content: 'Una nota libera.' } });
    const key = studyImport!.wireNormaKey(entryText!.buildItemKey(norma), entryText!.uniqueArticleIdFromNorma(norma));
    const note = await prisma.annotation.create({ data: { userId: api.user.id, normaKey: key, content: 'Vedi la sentenza.', textContext: 'prestazioni corrispettive', position: 30 } });
    await prisma.highlight.create({ data: { userId: api.user.id, normaKey: key, text: 'prestazioni', color: 'yellow', startOffset: 30, endOffset: 41 } });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();

    expect(read(root, 'Pratiche/P-001 Note/Note/Appunto.md')).toContain('Una nota libera.');
    // One file in the common folder, and no copy in the practice's own.
    const anchoredFiles = tree(root).filter((file) => file.includes('Note ancorate/'));
    expect(anchoredFiles).toHaveLength(1);
    expect(anchoredFiles[0].startsWith('Note ancorate/')).toBe(true);
    const anchored = read(root, anchoredFiles[0]);
    expect(anchored).toContain(`id: ${note.id}`);
    expect(anchored).toContain('passaggio: prestazioni corrispettive');
    expect(read(root, 'Pratiche/P-001 Note/P-001.md')).toContain(`[[${path.basename(anchoredFiles[0], '.md')}]]`);
    expect(anchored.endsWith('Vedi la sentenza.\n')).toBe(true);
    expect(read(root, 'Pratiche/P-001 Note/P-001.md')).toContain('«prestazioni» (yellow)');
    // The anchor itself is in the database only.
    expect(anchored).not.toContain('position');
    expect(await prisma.annotation.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ position: 30, textContext: 'prestazioni corrispettive' });
  });

  it('keeps a practice in its folder when the dossier is renamed, and names folders by code alone when told to', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Primo nome' });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    await prisma.dossier.update({ where: { id: practice.dossierId }, data: { name: 'Secondo nome' } });
    await running.rewrite();
    const folders = new Set(tree(root).filter((file) => file.startsWith('Pratiche/')).map((file) => file.split('/')[1]));
    expect([...folders]).toEqual(['P-001 Primo nome']);

    const codes = temp();
    const { job: byCode } = start(api, codes, { names: 'codes' });
    await byCode.idle();
    const names = new Set(tree(codes).filter((file) => file.startsWith('Pratiche/')).map((file) => file.split('/')[1]));
    expect([...names]).toEqual(['P-001']);
    expect(tree(codes).join('\n')).not.toMatch(/nome/);
  });

  it('keeps every write inside the folder: a hostile title, and a folder that is a link to elsewhere', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: '../../fuori/..\\..\\evil' });
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: '../../../evil-note', content: 'x' } });
    const parent = temp();
    const root = path.join(parent, 'cartella');
    const { job: running } = start(api, root);
    await running.idle();
    expect(fs.readdirSync(parent)).toEqual(['cartella']);
    for (const file of tree(root)) expect(file.split('/').every((segment) => segment !== '..')).toBe(true);
    expect(tree(root).some((file) => file.startsWith('Pratiche/P-001 '))).toBe(true);

    // A link inside the folder to a folder outside (a junction on Windows, which needs no rights): nothing is written through it.
    const outside = temp();
    const note = path.join(root, 'Pratiche', fs.readdirSync(path.join(root, 'Pratiche'))[0], 'Note');
    fs.rmSync(note, { recursive: true, force: true });
    fs.symlinkSync(outside, note, process.platform === 'win32' ? 'junction' : 'dir');
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Nuova', content: 'dentro il link' } });
    const state = await running.rewrite();
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(state.enabled && state.errors.map((error) => error.code)).toContain('EOUTSIDE');
  });

  it('is off without a folder: the routes say so, and no route takes a path', async () => {
    const api = await lawyer();
    await made(api, { name: 'Spenta' });
    expect((await api.get('/folder')).body).toEqual({ enabled: false });
    expect((await api.post('/folder/rewrite')).status).toBe(409);

    const root = temp();
    const elsewhere = temp();
    start(api, root);
    await jobs[0].idle();
    const state = await api.get('/folder');
    expect(state.status).toBe(200);
    expect(state.body).toMatchObject({ enabled: true, root: path.resolve(root), names: 'titles', failure: null, errors: [] });
    expect(state.body.lastReport.files).toBeGreaterThan(10);
    expect(typeof state.body.lastWrittenAt).toBe('string');
    // A path in a request is never read.
    const rewrite = await api.post('/folder/rewrite', { path: elsewhere, root: elsewhere });
    expect(rewrite.status).toBe(200);
    expect(rewrite.body.root).toBe(path.resolve(root));
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect((await api.get(`/folder?path=${encodeURIComponent(elsewhere)}`)).body.root).toBe(path.resolve(root));
  });

  it('never fails a write to Work because of the folder, and logs no client data', async () => {
    const api = await lawyer();
    const { practice: canary, proceeding } = await made(api, { name: CANARIES[2], notes: CANARIES[3] });
    await addParty(api, canary.code, await addSubject(api, CANARIES[0]), 'client');
    await addParty(api, canary.code, await addSubject(api, CANARIES[1]), 'counterparty');
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: CANARIES[2], notes: CANARIES[3] });
    // The root is a file: nothing can be written.
    const parent = temp();
    const root = path.join(parent, 'non-una-cartella');
    fs.writeFileSync(root, 'sono un file');
    const { job: running, reports } = start(api, root);
    await running.idle();
    expect(running.state()).toMatchObject({ enabled: true, failure: expect.any(String) });
    const told = reports.length;
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const recorded = await prisma.workActivity.count({ where: { registerId: register.id } });

    const answer = await api.patch(`/events/${event.code}`, { version: event.version, title: `${CANARIES[2]} bis` });
    expect(answer.status).toBe(200);
    await running.idle();
    expect(told).toBeGreaterThan(0);
    // The same trouble, pass after pass, is told once: not a line and an event a minute.
    running.schedule();
    await running.idle();
    expect(reports.length).toBe(told);
    expect(await prisma.workActivity.count({ where: { registerId: register.id } })).toBe(recorded);
    for (const line of reports) {
      for (const canary of CANARIES) expect(line).not.toContain(canary);
      expect(line).not.toContain(parent);
    }

    // A working folder with the same data: still nothing of it in the messages.
    const good = temp();
    const second = start(api, good);
    await second.job.idle();
    for (const line of second.reports) for (const canary of CANARIES) expect(line).not.toContain(canary);
    // The events say what failed by its code, and name nothing: no client's datum, no path.
    const events = await prisma.workActivity.findMany({ where: { registerId: register.id } });
    expect(events.some((row) => (row.data as { failed?: boolean; errors?: number }).failed || ((row.data as { errors?: number }).errors ?? 0) > 0)).toBe(true);
    for (const row of events) {
      const text = JSON.stringify(row.data);
      for (const canary of CANARIES) expect(text).not.toContain(canary);
      expect(text).not.toContain(parent);
    }
  });
});

const NOON = () => new Date('2027-01-01T12:00:00Z');
const outsideLink = (root: string, relative: string, target: string) => {
  fs.rmSync(path.join(root, ...relative.split('/')), { force: true });
  fs.symlinkSync(target, path.join(root, ...relative.split('/')));
};

describe.skipIf(!onLocalFile)('the practice folder: names, links and what was there before', () => {
  it('with codes after titles on the same folder, carries no title over: the files move to code names', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Rossi c. Mondo' });
    await addParty(api, practice.code, await addSubject(api, CANARIES[0]), 'client');
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Bozza Rossi', content: 'Testo della bozza.' } });
    const root = temp();
    const titled = start(api, root);
    await titled.job.idle();
    expect(tree(root).some((file) => file.includes('Rossi') || file.includes('Bozza'))).toBe(true);
    titled.job.stop();

    const codes = start(api, root, { names: 'codes' });
    await codes.job.idle();
    const files = tree(root).filter((file) => file.startsWith('Pratiche/'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    expect(files.filter((file) => /Rossi|Mondo|Bozza/.test(file))).toEqual([]);
    expect(files).toContain('Pratiche/P-001/P-001.md');
    expect(files.find((file) => file.startsWith('Pratiche/P-001/Note/'))).toMatch(/^Pratiche\/P-001\/Note\/N-[0-9a-zA-Z]+\.md$/);
    expect(read(root, files.find((file) => file.startsWith('Pratiche/P-001/Note/')) as string)).toContain('Testo della bozza.');
    // The old folder is gone, not left beside the new one.
    expect(fs.readdirSync(path.join(root, 'Pratiche'))).toEqual(['P-001']);
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const rows = await prisma.workFolderFile.findMany({ where: { registerId: register.id } });
    expect(rows.filter((row) => /Rossi|Bozza/.test(row.path))).toEqual([]);
  });

  it('leaves where it is a file a person edited when the style changes, and writes no second file for it', async () => {
    const api = await lawyer();
    await made(api, { name: 'Verdi' });
    const root = temp();
    const titled = start(api, root);
    await titled.job.idle();
    // Documenti.md is the lawyer's own list of links: editable, and never read back by the app.
    const edited = 'Pratiche/P-001 Verdi/Documenti.md';
    fs.writeFileSync(path.join(root, edited), `${read(root, edited)}\nAppunto mio.\n`);
    titled.job.stop();
    const codes = start(api, root, { names: 'codes' });
    await codes.job.idle();
    expect(read(root, edited)).toContain('Appunto mio.');
    // The files nobody touched moved to the code names; the edited one has no twin at its new place (one identity, one file).
    expect(tree(root)).toContain('Pratiche/P-001/P-001-A.md');
    expect(tree(root)).not.toContain('Pratiche/P-001/Documenti.md');
  });

  it('never reads, changes or replaces through a link at the file itself', async () => {
    if (process.platform === 'win32') return;
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Link' });
    await withSource(api, practice.dossierId);
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    const outside = path.join(temp(), 'fuori.txt');
    fs.writeFileSync(outside, 'CONTENUTO ESTERNO', { mode: 0o644 });
    const source = tree(root).find((file) => file.includes('/Fonti/')) as string;
    const event = 'Pratiche/P-001 Link/P-001-A.md';
    outsideLink(root, source, outside);
    outsideLink(root, event, outside);
    const state = await running.rewrite();
    expect(fs.readFileSync(outside, 'utf8')).toBe('CONTENUTO ESTERNO');
    expect(fs.statSync(outside).mode & 0o777).toBe(0o644);
    expect(state.enabled && state.errors.map((error) => error.code).sort()).toEqual(['ELINK', 'ELINK']);
    expect(fs.lstatSync(path.join(root, source)).isSymbolicLink()).toBe(true);
    // Nothing of the outside file was copied into the folder.
    for (const file of tree(root)) if (!fs.lstatSync(path.join(root, file)).isSymbolicLink()) expect(read(root, file)).not.toContain('CONTENUTO ESTERNO');
  });

  it('never makes a folder through a link in the path that leads outside', async () => {
    const api = await lawyer();
    await made(api, { name: 'Ponte' });
    const root = temp();
    const outside = temp();
    fs.symlinkSync(outside, path.join(root, 'Pratiche'), process.platform === 'win32' ? 'junction' : 'dir');
    const { job: running } = start(api, root);
    await running.idle();
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(running.state()).toMatchObject({ errors: expect.arrayContaining([expect.objectContaining({ code: 'EOUTSIDE' })]) });
  });

  it('gives a new note the name another note keeps, with its own id, and never two names alike in any case', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Nomi' });
    const first = await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Bozza', content: 'Prima nota.' } });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    expect(read(root, 'Pratiche/P-001 Nomi/Note/Bozza.md')).toContain('Prima nota.');
    // The first is renamed in the dossier; a second note takes the old title, a third the same in lower case.
    await prisma.dossierItem.update({ where: { id: first.id }, data: { title: 'Memoria' } });
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Bozza', content: 'Seconda nota.' } });
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'bozza', content: 'Terza nota.' } });
    await running.rewrite();
    const notes = tree(root).filter((file) => file.startsWith('Pratiche/P-001 Nomi/Note/'));
    expect(notes).toHaveLength(3);
    expect(new Set(notes.map((file) => file.toLowerCase())).size).toBe(3);
    expect(read(root, 'Pratiche/P-001 Nomi/Note/Bozza.md')).toContain('Prima nota.');
    expect(notes.map((file) => read(root, file)).join('\n')).toMatch(/Seconda nota\.[\s\S]*Terza nota\.|Terza nota\.[\s\S]*Seconda nota\./);
  });

  it('writes a link to the file that exists, with a second item of the same article', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Fonti doppie' });
    const norma = { tipo_atto: 'codice civile', numero_articolo: '1453' };
    await withSource(api, practice.dossierId);
    const key = studyImport!.wireNormaKey(entryText!.buildItemKey(norma), entryText!.uniqueArticleIdFromNorma(norma));
    const note = await prisma.annotation.create({ data: { userId: api.user.id, normaKey: key, content: 'Nota ancorata.', textContext: 'prestazioni', position: 30 } });
    const root = temp();
    const { job: running } = start(api, root);
    await running.idle();
    const before = tree(root).filter((file) => file.includes('/Fonti/'));
    expect(before).toHaveLength(1);
    // The same article again, later in the dossier: it takes a longer name, the first keeps its own.
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'norm', title: 'art. 1453 c.c.', position: 9, content: { tipo_atto: 'codice civile', numero_articolo: '1453', article_text: `${ARTICLE} bis` } } });
    await running.rewrite();
    const after = tree(root).filter((file) => file.includes('/Fonti/'));
    expect(after).toHaveLength(2);
    expect(after).toContain(before[0]);
    const links = (text: string) => [...text.matchAll(/\[\[([^\]]+)\]\]/g)].map((match) => match[1]);
    const anchoredFile = tree(root).find((file) => file.startsWith('Note ancorate/')) as string;
    expect(read(root, anchoredFile)).toContain(`id: ${note.id}`);
    const practiceFile = read(root, 'Pratiche/P-001 Fonti doppie/P-001.md');
    // Every link to a source names a file of Fonti/; the one to the anchored note names the file of the common folder.
    for (const target of links(practiceFile).filter((name) => /art\./.test(name) && name !== path.basename(anchoredFile, '.md'))) {
      expect(fs.existsSync(path.join(root, 'Pratiche/P-001 Fonti doppie/Fonti', `${target}.md`)), target).toBe(true);
    }
    expect(links(practiceFile)).toContain(path.basename(anchoredFile, '.md'));
    expect(links(practiceFile)).toContain(path.basename(before[0], '.md'));
  });

  it('keeps what was in a chosen folder before: a README of the lawyer’s is copied before the app writes its own', async () => {
    const api = await lawyer();
    await made(api, { name: 'Vault' });
    const root = temp();
    fs.mkdirSync(path.join(root, 'Scadenzario'));
    fs.writeFileSync(path.join(root, 'README.md'), 'IL MIO README\n');
    fs.writeFileSync(path.join(root, 'Scadenzario', 'Settimana.md'), 'LA MIA SETTIMANA\n');
    fs.writeFileSync(path.join(root, 'Mia nota.md'), 'una nota mia\n');
    const { job: running } = start(api, root);
    await running.idle();
    expect(read(root, 'README.md')).not.toContain('IL MIO README');
    const saved = tree(root).filter((file) => file.startsWith('_lexcraft/preesistenti/'));
    expect(saved).toHaveLength(2);
    expect(saved.map((file) => read(root, file)).sort()).toEqual(['IL MIO README\n', 'LA MIA SETTIMANA\n']);
    expect(read(root, 'Mia nota.md')).toBe('una nota mia\n');
    // The next runs add no copy.
    await running.rewrite();
    expect(tree(root).filter((file) => file.startsWith('_lexcraft/preesistenti/'))).toHaveLength(2);
  });

  // T201: «Cancella anche le cartelle delle pratiche» removes only what the manifest lists.
  it('lists for a wipe the files it wrote, never the lawyer\'s own or the copies of what was there before', async () => {
    const api = await lawyer();
    await made(api, { name: 'Vault' });
    const root = temp();
    fs.mkdirSync(path.join(root, 'Pratiche', 'Mie'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Pratiche', 'Mie', 'contratto.docx'), 'mio\n');
    fs.writeFileSync(path.join(root, 'README.md'), 'IL MIO README\n');
    fs.writeFileSync(path.join(root, 'Mia nota.md'), 'una nota mia\n');
    const { job: running } = start(api, root);
    await running.idle();
    const { folderWipeManifest } = await import('../../src/work/folder/wipeManifest');
    const manifest = await folderWipeManifest();
    const written = tree(root).filter((file) => !file.startsWith('_lexcraft/preesistenti/') && file !== 'Mia nota.md' && !file.startsWith('Pratiche/Mie/'));
    expect(manifest.files).toEqual(expect.arrayContaining(written));
    expect(manifest.files).toContain('README.md');
    for (const own of ['Mia nota.md', 'Pratiche/Mie/contratto.docx']) expect(manifest.files).not.toContain(own);
    expect(manifest.files.some((file) => file.startsWith('_lexcraft/preesistenti'))).toBe(false);
    // Every folder the layout made is named, to go when empty: a practice's empty «Compiti/» carries its title.
    const practiceDirs = fs.readdirSync(path.join(root, 'Pratiche')).filter((name) => name !== 'Mie').map((name) => `Pratiche/${name}`);
    expect(practiceDirs.length).toBeGreaterThan(0);
    for (const dir of practiceDirs) expect(manifest.empty).toEqual(expect.arrayContaining([dir, `${dir}/Compiti`, `${dir}/Eventi`, `${dir}/Note`, `${dir}/Fonti`]));
    expect(manifest.empty).not.toContain('Pratiche/Mie');
  });

  it('keeps two changed copies of a source made in the same instant, under different names', async () => {
    const api = await lawyer();
    const { practice } = await made(api, { name: 'Copie' });
    await withSource(api, practice.dossierId);
    const root = temp();
    const { job: running } = start(api, root, { now: NOON });
    await running.idle();
    const file = path.join(root, tree(root).find((entry) => entry.includes('/Fonti/')) as string);
    for (const text of ['prima alterazione', 'seconda alterazione']) {
      fs.chmodSync(file, 0o644);
      fs.writeFileSync(file, text);
      await running.rewrite();
    }
    const kept = tree(root).filter((entry) => entry.startsWith('_lexcraft/fonti-modificate/'));
    expect(kept).toHaveLength(2);
    expect(kept.map((entry) => read(root, entry)).sort()).toEqual(['prima alterazione', 'seconda alterazione']);
    expect(kept.every((entry) => entry.includes('P-001'))).toBe(true);
  });

  it('also writes after a change that did not go through /api/work, within the interval, and forgets the rows of files that are gone', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api, { name: 'Timer' });
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Da togliere' });
    const root = temp();
    const { job: running } = start(api, root, { debounceMs: 60_000, intervalMs: 40 });
    await running.idle();
    await prisma.dossierItem.create({ data: { dossierId: practice.dossierId, itemType: 'note', title: 'Fuori rotta', content: 'Scritta nel database, non da /api/work.' } });
    await vi.waitFor(() => expect(fs.existsSync(path.join(root, 'Pratiche/P-001 Timer/Note/Fuori rotta.md'))).toBe(true), { timeout: 5000 });

    // An event in the trash leaves the plan; its file is set aside, and its row goes when the person removes it from there.
    await prisma.workEvent.updateMany({ where: { code: event.code }, data: { deletedAt: new Date() } });
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const aside = `_lexcraft/rimossi/Pratiche/P-001 Timer/Eventi/${event.code}.md`;
    const rowOf = () => prisma.workFolderFile.findFirst({ where: { registerId: register.id, entity: 'event', code: event.code } });
    await running.rewrite();
    expect(fs.existsSync(path.join(root, `Pratiche/P-001 Timer/Eventi/${event.code}.md`))).toBe(false);
    expect((await rowOf())?.path).toBe(aside);
    fs.rmSync(path.join(root, aside));
    await running.rewrite();
    expect(await rowOf()).toBeNull();
  });
});

