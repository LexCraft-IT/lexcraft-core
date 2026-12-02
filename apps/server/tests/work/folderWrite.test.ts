import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { startFolderJob as StartFolderJob, FolderJob } from '../../src/work/folder/job';
import { handEvent, lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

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
    const { practice, proceeding } = await made(api, { name: 'Rossi c. Mondo', client: CANARIES[0] });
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
    expect(read(root, 'Pratiche/P-001 Rossi c. Mondo/P-001.md')).toContain(`cliente: ${CANARIES[0]}`);
    expect(read(root, 'Pratiche/P-001 Rossi c. Mondo/Diario.md')).toContain('Colloquio col cliente.');

    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id, kind: 'main' } });
    const rows = await prisma.workFolderFile.findMany({ where: { registerId: register.id } });
    expect(rows.map((row) => row.path).sort()).toEqual(files.filter((file) => !file.startsWith('_lexcraft/fonti-modificate/')));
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
    await running.rewrite();
    expect(read(root, sources[0])).toBe(`${ARTICLE} (nuova versione)`);
    expect(fs.statSync(file).mode & 0o222).toBe(0);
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
    const anchored = read(root, `Pratiche/P-001 Note/Note ancorate/${note.id}.md`);
    expect(anchored).toContain('passaggio: prestazioni corrispettive');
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

    if (process.platform === 'win32') return;
    // A link inside the folder to a folder outside: nothing is written through it.
    const outside = temp();
    const note = path.join(root, 'Pratiche', fs.readdirSync(path.join(root, 'Pratiche'))[0], 'Note');
    fs.rmSync(note, { recursive: true, force: true });
    fs.symlinkSync(outside, note, 'dir');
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
    const { proceeding } = await made(api, { name: CANARIES[2], client: CANARIES[0], counterparty: CANARIES[1], notes: CANARIES[3] });
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: CANARIES[2], notes: CANARIES[3] });
    // The root is a file: nothing can be written.
    const parent = temp();
    const root = path.join(parent, 'non-una-cartella');
    fs.writeFileSync(root, 'sono un file');
    const { job: running, reports } = start(api, root);
    await running.idle();
    expect(running.state()).toMatchObject({ enabled: true, failure: expect.any(String) });

    const answer = await api.patch(`/events/${event.code}`, { version: event.version, title: `${CANARIES[2]} bis` });
    expect(answer.status).toBe(200);
    await running.idle();
    expect(reports.length).toBeGreaterThan(0);
    for (const line of reports) {
      for (const canary of CANARIES) expect(line).not.toContain(canary);
      expect(line).not.toContain(parent);
    }

    // A working folder with the same data: still nothing of it in the messages.
    const good = temp();
    const second = start(api, good);
    await second.job.idle();
    for (const line of second.reports) for (const canary of CANARIES) expect(line).not.toContain(canary);
  });
});
