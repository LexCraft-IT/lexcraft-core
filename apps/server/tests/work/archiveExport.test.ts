import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AesZipReader } from '../../src/work/archive/aesZip';
import { archiveRow, extensionOf, practiceTasks } from '../../src/work/archive/rows';
import { archiveName, keychainLine } from '../../src/work/archive/lines';
import { passwordProblem, proposePhrase } from '../../src/work/archive/passwords';
import { PROFILE } from '../../src/work/archive/tables';
import { WORDS_IT } from '../../src/work/archive/wordsIt';
import { ACTIVITY } from '../../src/work/activity';
import { detachShellPicker } from '../../src/work/excel/pick';
import { addParty, addSubject, app, authHeader, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';
import { cleanFolders, fakeShell, readWorkbook, tempFolder, wait } from './support.excel';

/**
 * «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md): the password's rules and the phrase, the rows as the
 * archive holds them (pure); then, on the encrypted local file, the archive written through a fake shell and read back
 * with the strict reader. Everything here is [PROVA]: the canaries are names no archive's entry may carry.
 */

const PASSWORD = 'prova-abaco-lievito-mondo-sedia';
const CLIENT = 'CANARIO-CLIENTE-Rossi [PROVA]';
const DOCUMENT = 'CANARIO-Atto di citazione Rossi.pdf';
const ATTO = 'CANARIO-Comparsa Rossi.pdf';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Title ([PROVA] documento) >> endobj\n%%EOF\n');
const PDF2 = Buffer.from('%PDF-1.4\n1 0 obj << /Title ([PROVA] atto) >> endobj\n%%EOF\n');
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

describe('the password of an archive', () => {
  it('takes 16 characters or four words, and refuses the known and the repeated', () => {
    expect(passwordProblem('una-frase-di-prova-lunga')).toBeNull();
    expect(passwordProblem('Xk9!p2#Lm7$qR4@w')).toBeNull();
    expect(passwordProblem('gatto cane topo sole')).toBeNull();
    for (const short of ['', 'breve', 'Xk9!p2#Lm7$qR4@', 'gatto cane topo']) expect(passwordProblem(short)).toMatch(/corta|Scegliere/);
    for (const known of ['passwordpassword', '1234567890123456', 'abcdefghijklmnop', 'aaaaaaaaaaaaaaaaaaaa', 'gattogattogattogatto', 'Password-Password', 'gatto gatto gatto gatto'])
      expect(passwordProblem(known), known).not.toBeNull();
    expect(passwordProblem(' una-frase-di-prova-lunga')).toMatch(/spazi/);
    expect(passwordProblem('una\nfrase-di-prova-lunga')).toMatch(/carattere/);
  });

  it('proposes five words of the 2,048, plain letters, which pass the rules', () => {
    expect(WORDS_IT.length).toBe(2048);
    expect(new Set(WORDS_IT).size).toBe(2048);
    for (const word of WORDS_IT) expect(word).toMatch(/^[a-z]{4,9}$/);
    for (let i = 0; i < 50; i++) {
      const phrase = proposePhrase();
      const words = phrase.split('-');
      expect(words).toHaveLength(5);
      for (const word of words) expect(WORDS_IT).toContain(word);
      expect(passwordProblem(phrase)).toBeNull();
    }
    expect(proposePhrase(() => 0)).toBe('abaco-abaco-abaco-abaco-abaco');
  });

  it('proposes a name with the day and the time in Rome, nothing else', () => {
    expect(archiveName(new Date('2026-12-18T15:05:00Z'))).toBe('LexCraft-tutto-2026-12-18-1605.zip');
    expect(archiveName(new Date('2026-07-01T22:30:00Z'))).toBe('LexCraft-tutto-2026-07-02-0030.zip');
  });

  it('goes to the shell, if asked, as one line in base64', () => {
    expect(keychainLine('LexCraft-tutto-2026-12-18.zip', 'àèì frase')).toBe(
      `LEXCRAFT_ARCHIVE_PASSWORD name=${Buffer.from('LexCraft-tutto-2026-12-18.zip').toString('base64')} secret=${Buffer.from('àèì frase').toString('base64')}\n`,
    );
  });
});

describe('a row as the archive holds it', () => {
  const PROFILE_ID = '11111111-1111-4111-8111-111111111111';

  it('leaves the computer-bound key, nulls the links out of the archive, writes the profile as «<profile>»', () => {
    const dates = new Set<string>();
    const bytes = new Set<string>();
    const version = archiveRow('WorkDocumentVersion', { id: 'v', wrappedKey: Buffer.from('chiave'), createdAt: new Date('2026-12-18T10:00:00Z'), note: null }, PROFILE_ID, dates, bytes);
    expect(version).toEqual({ id: 'v', createdAt: '2026-12-18T10:00:00.000Z', note: null });
    expect([...dates]).toEqual(['createdAt']);
    const annotation = archiveRow('Annotation', { id: 'a', userId: PROFILE_ID, bookmarkId: 'b', originalAuthorId: 'other', content: PROFILE_ID }, PROFILE_ID, dates, bytes);
    expect(annotation).toEqual({ id: 'a', userId: PROFILE, bookmarkId: null, originalAuthorId: null, content: PROFILE });
    const task = archiveRow('Task', { id: 't', userId: PROFILE_ID, assigneeId: 'someone-else' }, PROFILE_ID, dates, bytes);
    expect(task).toEqual({ id: 't', userId: PROFILE, assigneeId: null });
    // Inside a JSON column too (a trash entry's payload holds its proposals' author).
    const trash = archiveRow('TrashEntry', { id: 'x', userId: PROFILE_ID, payload: { items: [{ proposedBy: PROFILE_ID, other: 'y' }] } }, PROFILE_ID, dates, bytes);
    expect(trash).toEqual({ id: 'x', userId: PROFILE, payload: { items: [{ proposedBy: PROFILE, other: 'y' }] } });
    const letterhead = archiveRow('WorkLetterhead', { id: 'l', logo: new Uint8Array([1, 2, 3]) }, PROFILE_ID, dates, bytes);
    expect(letterhead.logo).toBe('AQID');
    expect([...bytes]).toEqual(['logo']);
  });

  it('keeps the tasks of the practices with their subtasks and parents, and no other', () => {
    const all = [
      { id: 'a', dossierId: 'D', parentId: null, workEventId: null },
      { id: 'b', dossierId: null, parentId: 'a', workEventId: null },
      { id: 'c', dossierId: null, parentId: null, workEventId: null },
      { id: 'd', dossierId: null, parentId: 'c', workEventId: 'E' },
      { id: 'e', dossierId: null, parentId: null, workEventId: null },
    ];
    expect(practiceTasks(all, new Set(['D'])).map((task) => task.id)).toEqual(['a', 'b', 'c', 'd']);
    // A task made from an event, moved to a study dossier: kept, back in the general list, never pointing out of the archive.
    const moved = practiceTasks([{ id: 'm', dossierId: 'STUDIO', dossierItemId: 'I', parentId: null, workEventId: 'E' }], new Set(['D']));
    expect(moved).toEqual([{ id: 'm', dossierId: null, dossierItemId: null, parentId: null, workEventId: 'E' }]);
  });

  it('names a file by a few letters of its own extension', () => {
    expect(extensionOf('Atto di citazione.PDF')).toBe('pdf');
    expect(extensionOf('senza estensione')).toBe('bin');
    expect(extensionOf('strano.estensionelunga')).toBe('bin');
    expect(extensionOf('../../x.p7m')).toBe('p7m');
    // An ending that is not a known type may be a name, and the names of a zip are read without the password.
    expect(extensionOf('Procura Avv.Bianchi')).toBe('bin');
    expect(extensionOf('Ricorso_Sig.Rossi')).toBe('bin');
  });

  it('records counts and closed values only', () => {
    const data = { result: 'done', rows: 10, practices: 1, documents: 1, attiFiles: 1, kilobytes: 100, workbook: true, keychain: false, ms: 5 };
    expect(ACTIVITY.archive_exported.schema.safeParse(data).success).toBe(true);
    expect(ACTIVITY.archive_exported.schema.safeParse({ ...data, name: 'x.zip' }).success).toBe(false);
    expect(ACTIVITY.archive_exported.schema.safeParse({ ...data, result: 'archive_file_missing' }).success).toBe(true);
  });
});

// --- On the encrypted local file -----------------------------------------------------------------------------------------

describe.skipIf(!onLocalFile)('POST /api/work/archive/export', () => {
  let stores: string;
  beforeAll(() => {
    stores = fs.mkdtempSync(path.join(tempFolder('lexcraft-archive-stores'), 's-'));
    process.env.WORK_FILES_DIR = path.join(stores, 'work-files');
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
    process.env.PRATICA_FILES_DIR = path.join(stores, 'pratica-files');
    process.env.PRATICA_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    for (const key of ['WORK_FILES_DIR', 'WORK_FILES_KEY', 'PRATICA_FILES_DIR', 'PRATICA_FILES_KEY']) delete process.env[key];
    fs.rmSync(stores, { recursive: true, force: true });
  });
  afterEach(() => {
    detachShellPicker();
  });

  async function withData(api: Lawyer) {
    const { practice, proceeding } = await made(api);
    await addParty(api, practice.code, await addSubject(api, CLIENT), 'client');
    await api.get('/status');
    const document = await request(app).post('/api/work/documents').set(authHeader(api.user)).field('practice', practice.code).attach('file', PDF, DOCUMENT);
    expect(document.status).toBe(201);
    const atto = await request(app).post(`/api/dossiers/${practice.dossierId}/files`).set(authHeader(api.user)).attach('file', PDF2, ATTO);
    expect(atto.status).toBe(201);
    return { practice, proceeding };
  }

  async function exportTo(api: Lawyer, target: string | null, body: Record<string, unknown> = { password: PASSWORD }) {
    const shell = fakeShell();
    const answered = api.post('/archive/export', body).then((res) => res);
    await wait(() => shell.lines.length === 1, 'the pick line');
    expect(shell.pick().name).toMatch(/^LexCraft-tutto-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/);
    if (target === null) shell.cancel();
    else shell.choose(target);
    return { res: await answered, shell };
  }

  const events = async () => (await prisma.workActivity.findMany({ where: { type: 'archive_exported' }, orderBy: { createdAt: 'asc' } })).map((row) => row.data as Record<string, unknown>);

  it('writes one encrypted archive: the notice, all of Work, the documents, the workbook, the personal data', async () => {
    const api = await lawyer();
    const { practice } = await withData(api);
    const folder = tempFolder('lexcraft-archive');
    const target = path.join(folder, 'Archivio [PROVA].zip');
    const { res, shell } = await exportTo(api, target, { password: PASSWORD, savePassword: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ written: true, name: 'Archivio [PROVA].zip', practices: 1, documents: 1, attiFiles: 1, keychain: true });
    // Only the archive is in the folder: no temporary file is left.
    expect(fs.readdirSync(folder)).toEqual(['Archivio [PROVA].zip']);
    // The keychain line, asked for, is the last.
    expect(shell.lines.at(-1)).toBe(keychainLine('Archivio [PROVA].zip', PASSWORD));

    const reader = await AesZipReader.open(target, PASSWORD, { strict: true });
    try {
      const names = reader.entries.map((entry) => entry.name);
      expect(names.slice(0, 4)).toEqual(['LEGGIMI.txt', 'lexcraft-work.json', 'scadenzario.xlsx', 'dati-personali.json']);
      expect(names).toContain(`documenti/${practice.code}/D-001-v1.pdf`);
      expect(names).toContain(`documenti/${practice.code}/atti/F-001-v1.pdf`);
      // The names of a zip are read without the password: nothing of a client or a document in them.
      expect(names.join('\n')).not.toContain('CANARIO');
      const read = async (name: string) => reader.read(reader.entry(name)!, 50_000_000);
      expect((await read(`documenti/${practice.code}/D-001-v1.pdf`)).equals(PDF)).toBe(true);
      expect((await read(`documenti/${practice.code}/atti/F-001-v1.pdf`)).equals(PDF2)).toBe(true);

      const notice = (await read('LEGGIMI.txt')).toString('utf8');
      expect(notice.startsWith('﻿LexCraft')).toBe(true);
      expect(notice).toContain(DOCUMENT);
      expect(notice).toContain(ATTO);

      const text = (await read('lexcraft-work.json')).toString('utf8');
      const work = JSON.parse(text);
      expect(work).toMatchObject({ format: 'lexcraft-work', version: 1 });
      expect(work.files).toEqual([
        { kind: 'document', id: work.tables.WorkDocumentVersion.rows[0].id, entry: `documenti/${practice.code}/D-001-v1.pdf`, sha256: sha(PDF), size: PDF.length },
        { kind: 'atto', id: work.tables.PraticaFile.rows[0].id, entry: `documenti/${practice.code}/atti/F-001-v1.pdf`, sha256: sha(PDF2), size: PDF2.length },
      ]);
      expect(work.tables.WorkPractice.rows).toEqual([expect.objectContaining({ code: practice.code, dossierId: practice.dossierId })]);
      expect(work.tables.WorkSubject.rows.map((row: { name: string }) => row.name)).toContain(CLIENT);
      expect(work.tables.WorkRegister.rows[0].userId).toBe(PROFILE);
      expect(work.tables.Dossier.rows.map((row: { id: string }) => row.id)).toEqual([practice.dossierId]);
      expect(work.tables.WorkDocumentVersion.rows[0]).not.toHaveProperty('wrappedKey');
      expect(work.tables.WorkDocumentVersion.rows[0].sha256).toBe(sha(PDF));
      expect(work.tables.PraticaFile.rows[0]).not.toHaveProperty('chiaveCifrata');
      expect(work.tables.WorkDocumentVersion.dates).toContain('createdAt');
      expect(work.tables.WorkChange.rows.length).toBeGreaterThan(0);
      // The profile's id is nowhere in the archive's Work.
      expect(text).not.toContain(api.user.id);

      const workbook = await readWorkbook(new Uint8Array(await read('scadenzario.xlsx')));
      expect(workbook.worksheets.map((sheet) => sheet.name)).toContain('Pratiche');
      const personal = JSON.parse((await read('dati-personali.json')).toString('utf8'));
      expect(personal).toMatchObject({ schemaVersion: 1, user: { id: api.user.id } });
    } finally {
      await reader.close();
    }

    const [recorded] = await events();
    expect(recorded).toMatchObject({ result: 'done', practices: 1, documents: 1, attiFiles: 1, workbook: true, keychain: true });
    expect(recorded.kilobytes).toBe(Math.ceil(fs.statSync(target).size / 1024));
    expect(JSON.stringify(recorded)).not.toContain('CANARIO');
  });

  it('refuses a weak password before the dialog, and keeps no password unless asked', async () => {
    const api = await lawyer();
    const shell = fakeShell();
    const weak = await api.post('/archive/export', { password: 'breve' });
    expect(weak.status).toBe(400);
    expect(weak.body.error).toBe('archive_password');
    expect(shell.lines).toEqual([]);
    expect((await api.post('/archive/export', { password: PASSWORD, path: '/tmp/x.zip' })).status).toBe(400);
    detachShellPicker();

    const target = path.join(tempFolder('lexcraft-archive'), 'a.zip');
    const { res, shell: second } = await exportTo(api, target);
    expect(res.status).toBe(200);
    expect(second.lines.filter((line) => line.startsWith('LEXCRAFT_ARCHIVE_PASSWORD'))).toEqual([]);
  });

  it('a cancel writes nothing; a document that no longer reads refuses the whole archive and leaves nothing', async () => {
    const api = await lawyer();
    await withData(api);
    const folder = tempFolder('lexcraft-archive');
    const cancelled = await exportTo(api, null);
    expect(cancelled.res.status).toBe(409);
    expect(cancelled.res.body.error).toBe('excel_cancelled');
    detachShellPicker();

    for (const name of fs.readdirSync(process.env.WORK_FILES_DIR as string)) fs.writeFileSync(path.join(process.env.WORK_FILES_DIR as string, name), 'rovinato');
    const broken = await exportTo(api, path.join(folder, 'b.zip'));
    expect(broken.res.status).toBe(409);
    expect(broken.res.body.error).toBe('archive_file_missing');
    expect(fs.readdirSync(folder)).toEqual([]);
    expect((await events()).map((event) => event.result)).toEqual(['excel_cancelled', 'archive_file_missing']);
  });

  it('proposes a phrase and checks a password, never stored', async () => {
    const api = await lawyer();
    const phrase = await api.get('/archive');
    expect(phrase.status).toBe(200);
    expect(phrase.body).toEqual({ phrase: expect.stringMatching(/^[a-z]+(?:-[a-z]+){4}$/), minCharacters: 16, minWords: 4 });
    expect(phrase.headers['cache-control']).toBe('no-store');
    expect((await api.post('/archive/password', { password: 'breve' })).body).toEqual({ ok: false, problem: expect.stringMatching(/corta/) });
    expect((await api.post('/archive/password', { password: PASSWORD })).body).toEqual({ ok: true, problem: null });
  });
});

afterAll(() => cleanFolders());
