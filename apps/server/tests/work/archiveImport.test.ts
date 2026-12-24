import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AesZipReader, AesZipWriter } from '../../src/work/archive/aesZip';
import { adaptWork, CURRENT, upgrade, WorkFormatError } from '../../src/work/archive/format';
import { NULLABLE_JSON, revive } from '../../src/work/archive/revive';
import { EXPORTED, EXPORTED_MODELS, PROFILE } from '../../src/work/archive/tables';
import { ACTIVITY } from '../../src/work/activity';
import { detachShellPicker } from '../../src/work/excel/pick';
import { addParty, addSubject, app, authHeader, computedEvent, handEvent, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';
import { cleanFolders, fakeShell, tempFolder, wait } from './support.excel';

/**
 * «Importa tutto» (spec 2026-12-17-desktop-export-all-design.md): the format and its adapters (pure), then, on the
 * encrypted local file, an archive exported, Work emptied and the stores' keys changed (another computer), and the archive
 * brought back under another profile. [PROVA] data only.
 */

const PASSWORD = 'prova-abaco-lievito-mondo-sedia';
const CLIENT = 'CANARIO-CLIENTE-Rossi [PROVA]';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Title ([PROVA] documento) >> endobj\n%%EOF\n');
const PDF2 = Buffer.from('%PDF-1.4\n1 0 obj << /Title ([PROVA] atto) >> endobj\n%%EOF\n');

/** What the editor last saved of the annotated copy, not yet a version. */
const DRAFT = Buffer.concat([PDF, Buffer.from('% annotazione [PROVA]\n')]);

const emptyTables = () => Object.fromEntries(EXPORTED_MODELS.map((model) => [model, { dates: [], bytes: [], rows: [] }]));
const minimal = (extra: Record<string, unknown> = {}) => ({ format: 'lexcraft-work', version: CURRENT, exportedAt: '2026-12-18T10:00:00.000Z', appVersion: null, migration: null, files: [], tables: emptyTables(), ...extra });

describe('the format of lexcraft-work.json', () => {
  it('takes the current version and refuses what is not an archive', () => {
    expect(adaptWork(minimal(), null).version).toBe(CURRENT);
    for (const bad of [null, 'testo', { format: 'altro' }, minimal({ version: 0 }), minimal({ tables: {} }), minimal({ extra: 1 })]) {
      expect(() => adaptWork(bad, null)).toThrow(WorkFormatError);
    }
  });

  it('refuses an archive of a later version, or of a later schema, with words', () => {
    expect(() => adaptWork(minimal({ version: CURRENT + 1 }), null)).toThrow(/più recente/);
    expect(() => adaptWork(minimal({ migration: '20991231000000_futuro' }), '20261217123426_work_firm_template_path')).toThrow(/più recente/);
    expect(adaptWork(minimal({ migration: '20261201000000_prima' }), '20261217123426_work_firm_template_path').migration).toBe('20261201000000_prima');
  });

  it('brings an older version up through its adapters, one at a time', () => {
    // With made-up versions, as the real adapters will be: version 1 called the index `documents`, version 2 `index`,
    // version 3 `files`; a reader of version 3 brings a version 1 up in two steps.
    const adapters = {
      1: ({ documents, ...rest }: Record<string, unknown>) => ({ ...rest, version: 2, index: documents }),
      2: ({ index, ...rest }: Record<string, unknown>) => ({ ...rest, version: 3, files: index }),
    };
    const old = { format: 'lexcraft-work', version: 1, migration: null, documents: ['x'] };
    expect(upgrade(old, null, adapters, 3)).toEqual({ format: 'lexcraft-work', version: 3, migration: null, files: ['x'] });
    // Without an adapter, an older version is not read; an adapter that forgets the version is a bug, said loudly.
    expect(() => upgrade(old, null, { 2: adapters[2] }, 3)).toThrow(WorkFormatError);
    expect(() => upgrade(old, null, { 1: (archive: Record<string, unknown>) => archive, 2: adapters[2] }, 3)).toThrow(/did not write version 2/);
  });

  it('reads an archive of version 1, made before the document editor: no draft, and everything else as it was', () => {
    const { WorkDocumentDraft: _none, ...before } = emptyTables() as Record<string, { dates: string[]; bytes: string[]; rows: unknown[] }>;
    before.WorkDocumentVersion.rows = [{ id: 'v1' }];
    const file = { kind: 'document', id: 'v1', entry: 'documenti/P-001/D-001-v1.pdf', sha256: '0'.repeat(64), size: 1 };
    const read = adaptWork(minimal({ version: 1, tables: before, files: [file] }), null);
    expect(read.version).toBe(CURRENT);
    expect(read.tables.WorkDocumentDraft.rows).toEqual([]);
    expect(read.tables.WorkDocumentVersion.rows).toEqual([{ id: 'v1' }]);
    expect(read.files).toEqual([file]);
    // The current version without the table, or a version 1 with none at all, is not an archive.
    expect(() => adaptWork(minimal({ tables: before, files: [file] }), null)).toThrow(WorkFormatError);
    expect(() => adaptWork(minimal({ version: 1, tables: undefined }), null)).toThrow(WorkFormatError);
  });

  it('wants a draft’s file as it wants a version’s, each in its own table', () => {
    const tables = emptyTables() as Record<string, { dates: string[]; bytes: string[]; rows: unknown[] }>;
    tables.WorkDocumentDraft.rows = [{ id: 'd1' }];
    expect(() => adaptWork(minimal({ tables }), null)).toThrow(WorkFormatError);
    const file = { kind: 'draft', id: 'd1', entry: 'documenti/P-001/D-001-bozza.docx', sha256: '0'.repeat(64), size: 1 };
    expect(adaptWork(minimal({ tables, files: [file] }), null).files).toHaveLength(1);
    expect(() => adaptWork(minimal({ tables, files: [{ ...file, kind: 'document' }] }), null)).toThrow(WorkFormatError);
  });

  it('refuses an index of files that does not match the rows', () => {
    const tables = emptyTables() as Record<string, { dates: string[]; bytes: string[]; rows: unknown[] }>;
    tables.WorkDocumentVersion.rows = [{ id: 'v1' }];
    expect(() => adaptWork(minimal({ tables }), null)).toThrow(WorkFormatError);
    const file = { kind: 'document', id: 'v1', entry: 'documenti/P-001/D-001-v1.pdf', sha256: '0'.repeat(64), size: 1 };
    expect(adaptWork(minimal({ tables, files: [file] }), null).files).toHaveLength(1);
    expect(() => adaptWork(minimal({ tables, files: [file, file] }), null)).toThrow(WorkFormatError);
  });

  it('revives a row: instants, bytes, the profile, a null JSON', () => {
    const row = revive('WorkLetterhead', { id: 'l', logo: 'AQID', createdAt: '2026-12-18T10:00:00.000Z', userish: PROFILE, logoType: null }, ['createdAt'], ['logo'], 'nuovo');
    expect(row).toEqual({ id: 'l', logo: Buffer.from([1, 2, 3]), createdAt: new Date('2026-12-18T10:00:00.000Z'), userish: 'nuovo', logoType: null });
    expect(String(revive('DossierItem', { content: null }, [], [], 'x').content)).toMatch(/DbNull/);
    expect(revive('TrashEntry', { payload: { items: [{ proposedBy: PROFILE }] } }, [], [], 'nuovo')).toEqual({ payload: { items: [{ proposedBy: 'nuovo' }] } });
  });

  it('knows every nullable JSON column of the archive', () => {
    const schema = fs.readFileSync(path.join(__dirname, '../../prisma/local/schema.prisma'), 'utf8');
    const found: Record<string, string[]> = {};
    for (const match of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      if (!(match[1] in EXPORTED)) continue;
      for (const field of match[2].matchAll(/^\s+(\w+)\s+Json\?/gm)) (found[match[1]] ??= []).push(field[1]);
    }
    expect(found).toEqual(NULLABLE_JSON);
  });

  it('records counts and closed values only', () => {
    const data = { step: 'apply', result: 'done', formatVersion: 1, rows: 3, practices: 1, documents: 1, attiFiles: 0, badFiles: 0, ms: 1 };
    expect(ACTIVITY.archive_imported.schema.safeParse(data).success).toBe(true);
    expect(ACTIVITY.archive_imported.schema.safeParse({ ...data, name: 'x' }).success).toBe(false);
  });
});

// --- On the encrypted local file -----------------------------------------------------------------------------------------

/** Another computer: the stores in new folders, with new keys. */
function newStores(): string {
  const root = tempFolder('lexcraft-archive-stores');
  process.env.WORK_FILES_DIR = path.join(root, 'work-files');
  process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  process.env.PRATICA_FILES_DIR = path.join(root, 'pratica-files');
  process.env.PRATICA_FILES_KEY = randomBytes(32).toString('base64');
  return root;
}

/** Work emptied as a new installation has it: every row the archive holds, gone. */
async function emptyWork(): Promise<void> {
  const db = prisma as unknown as Record<string, { deleteMany: (args?: unknown) => Promise<unknown> }>;
  for (const model of [...EXPORTED_MODELS].reverse()) await db[model.charAt(0).toLowerCase() + model.slice(1)].deleteMany({});
}

async function pickWith(api: Lawyer, route: string, body: Record<string, unknown>, target: string, saved?: string) {
  const shell = fakeShell();
  const answered = api.post(route, body).then((res) => res);
  await wait(() => shell.lines.length === 1, 'the pick line');
  shell.choose(target, saved);
  const res = await answered;
  detachShellPicker();
  return res;
}

/** The archive with its JSON changed by `change`, written again with the same password. */
async function rewrite(source: string, change: (work: Record<string, any>) => void): Promise<string> {
  const target = path.join(tempFolder('lexcraft-archive'), 'cambiato.zip');
  const reader = await AesZipReader.open(source, PASSWORD, { strict: true });
  const writer = await AesZipWriter.create(target, PASSWORD);
  for (const entry of reader.entries) {
    let data = await reader.read(entry, 100_000_000);
    if (entry.name === 'lexcraft-work.json') {
      const work = JSON.parse(data.toString('utf8'));
      change(work);
      data = Buffer.from(JSON.stringify(work));
    }
    await writer.add(entry.name, data);
  }
  await writer.close();
  await reader.close();
  return target;
}

describe.skipIf(!onLocalFile)('«Importa tutto», on another computer', () => {
  let archive: string;
  let exported: { practice: string; dossierId: string };

  beforeEach(async () => {
    newStores();
    const api = await lawyer('primo');
    const { practice, proceeding } = await made(api);
    await addParty(api, practice.code, await addSubject(api, CLIENT), 'client');
    // An event computed from another: a row of WorkEvent that points to another of its table.
    const hearing = await handEvent(api, proceeding.code, '2027-03-10');
    await computedEvent(api, proceeding.code, hearing.code, 'MEM-171TER-1');
    await api.get('/status');
    expect((await request(app).post('/api/work/documents').set(authHeader(api.user)).field('practice', practice.code).attach('file', PDF, 'Atto [PROVA].pdf')).status).toBe(201);
    expect((await request(app).post(`/api/dossiers/${practice.dossierId}/files`).set(authHeader(api.user)).attach('file', PDF2, 'Comparsa [PROVA].pdf')).status).toBe(201);
    const [document] = (await api.get(`/documents?practice=${practice.code}`)).body.documents as Array<{ id: string; version: number }>;
    expect((await api.patch(`/documents/${document.id}`, { actType: 'memoria', version: document.version })).status).toBe(200);
    const copy = await api.post(`/documents/${document.id}/annotated-copy`, { number: 1 });
    expect(copy.status).toBe(201);
    expect((await request(app).put(`/api/work/documents/${copy.body.id}/draft`).set(authHeader(api.user)).field('session', randomUUID()).field('seq', '1').field('base', '1').attach('file', DRAFT, 'Atto [PROVA] (annotato).pdf')).status).toBe(200);
    archive = path.join(tempFolder('lexcraft-archive'), 'tutto.zip');
    expect((await pickWith(api, '/archive/export', { password: PASSWORD }, archive)).status).toBe(200);
    exported = { practice: practice.code, dossierId: practice.dossierId };
    await emptyWork();
    newStores();
  });
  afterEach(() => detachShellPicker());

  it('previews, then brings back every row and file under this profile, with this computer’s keys', async () => {
    const api = await lawyer('secondo');
    const preview = await pickWith(api, '/archive/import/preview', { password: PASSWORD }, archive);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ formatVersion: CURRENT, badFiles: 0, canApply: true, counts: { practices: 1, subjects: 1, documents: 2, attiFiles: 1 } });
    expect(JSON.stringify(preview.body)).not.toContain('CANARIO');
    // The preview wrote nothing.
    expect(await prisma.workPractice.count()).toBe(0);

    // An orphan left by an apply cut short before its commit, under a version's id: written over, never in the way.
    const reader = await AesZipReader.open(archive, PASSWORD, { strict: true });
    const work = JSON.parse((await reader.read(reader.entry('lexcraft-work.json')!, 50_000_000)).toString('utf8'));
    const notice = (await reader.read(reader.entry('LEGGIMI.txt')!, 1_000_000)).toString('utf8');
    expect(notice).toMatch(/D-002-bozza\.pdf\r\n    Atto \[PROVA\] \(annotato\)\.pdf  \(bozza non ancora salvata come versione/);
    await reader.close();
    fs.mkdirSync(process.env.WORK_FILES_DIR as string, { recursive: true });
    fs.writeFileSync(path.join(process.env.WORK_FILES_DIR as string, work.files[0].id), 'orfano');

    const applied = await api.post(`/archive/import/${preview.body.previewId}/apply`, {});
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ imported: true, counts: { practices: 1 } });

    expect((await prisma.workPractice.findMany()).map((row) => row.code)).toEqual([exported.practice]);
    expect((await prisma.workRegister.findMany()).map((row) => row.userId)).toEqual([api.user.id]);
    expect((await prisma.dossier.findUnique({ where: { id: exported.dossierId } }))?.userId).toBe(api.user.id);
    expect((await prisma.workMember.findMany({ where: { userId: api.user.id } })).length).toBe(1);
    expect((await prisma.workSubject.findMany()).map((row) => row.name)).toContain(CLIENT);
    const events = await prisma.workEvent.findMany();
    expect(events).toHaveLength(2);
    expect(events.find((event) => event.originEventId !== null)?.originEventId).toBe(events.find((event) => event.originEventId === null)?.id);
    // Used up: the same preview is not applied twice.
    expect((await api.post(`/archive/import/${preview.body.previewId}/apply`, {})).body.error).toBe('archive_preview_gone');

    // The documents open with this computer's keys.
    const documents = (await api.get(`/documents?practice=${exported.practice}`)).body.documents as Array<{ id: string; madeBy: string | null; actType: string | null }>;
    const document = documents.find((one) => one.madeBy === null)!;
    expect(document.actType).toBe('memoria');
    const content = await request(app).get(`/api/work/documents/${document.id}/content`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(Buffer.from(content.body as Buffer).equals(PDF)).toBe(true);
    const [atto] = await prisma.praticaFile.findMany();
    const download = await request(app).get(`/api/dossiers/${exported.dossierId}/files/${atto.id}/content`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(Buffer.from(download.body as Buffer).equals(PDF2)).toBe(true);

    // The annotated copy still names its original, and its draft goes on where it stopped; the next launch makes it a version.
    const copy = documents.find((one) => one.madeBy === 'annotations')!;
    expect(copy).toMatchObject({ copyOf: { id: document.id, number: 1, state: 'live' } });
    expect((await api.get(`/documents/${copy.id}/editing`)).body).toMatchObject({ from: 'draft', number: 1, editor: 'pdfcraft' });
    const { recoverDrafts } = await import('../../src/work/documents/recoverDrafts');
    expect(await recoverDrafts(() => undefined)).toBe(1);
    const recovered = await request(app).get(`/api/work/documents/${copy.id}/content`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(Buffer.from(recovered.body as Buffer).equals(DRAFT)).toBe(true);

    // A code is never given twice: the next practice follows the archive's.
    const next = await api.post('/practices', {});
    expect(next.status).toBe(201);
    expect(next.body.code).not.toBe(exported.practice);
    // The catalogue's rules are there.
    expect(await prisma.workRule.count({ where: { origin: 'lexcraft' } })).toBeGreaterThan(0);
  });

  it('brings in an archive made before the drafts, and one with none', async () => {
    const noDraft = (work: Record<string, any>) => {
      work.files = work.files.filter((file: { kind: string }) => file.kind !== 'draft');
      work.tables.WorkDocumentDraft = { dates: [], bytes: [], rows: [] };
    };
    const before = await rewrite(archive, (work) => {
      noDraft(work);
      delete work.tables.WorkDocumentDraft;
      work.version = 1;
    });
    for (const [source, name] of [[before, 'secondo'], [await rewrite(archive, noDraft), 'terzo']] as const) {
      const api = await lawyer(name);
      const preview = await pickWith(api, '/archive/import/preview', { password: PASSWORD }, source);
      expect(preview.body).toMatchObject({ badFiles: 0, canApply: true });
      expect((await api.post(`/archive/import/${preview.body.previewId}/apply`, {})).status).toBe(200);
      expect(await prisma.workDocumentVersion.count()).toBe(2);
      expect(await prisma.workDocumentDraft.count()).toBe(0);
      await emptyWork();
      newStores();
    }
  });

  it('uses the password the shell’s keychain keeps, when asked, and only then', async () => {
    const api = await lawyer('secondo');
    const saved = await pickWith(api, '/archive/import/preview', { useSaved: true }, archive, PASSWORD);
    expect(saved.status).toBe(200);
    expect(saved.body.canApply).toBe(true);
    const none = await pickWith(api, '/archive/import/preview', { useSaved: true }, archive);
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('archive_no_saved_password');
    // A password typed wins over a saved one.
    const typed = await pickWith(api, '/archive/import/preview', { password: 'non-è-questa-la-password' }, archive, PASSWORD);
    expect(typed.body.error).toBe('archive_wrong_password');
    expect((await api.post('/archive/import/preview', { password: PASSWORD, useSaved: true })).status).toBe(400);
    expect((await api.post('/archive/import/preview', {})).status).toBe(400);
  });

  it('a preview is the profile’s that made it, and the file it read', async () => {
    const api = await lawyer('secondo');
    const preview = await pickWith(api, '/archive/import/preview', { password: PASSWORD }, archive);
    const other = await lawyer('terzo');
    expect((await other.post(`/archive/import/${preview.body.previewId}/apply`, {})).body.error).toBe('archive_preview_gone');
    fs.appendFileSync(archive, Buffer.from([0]));
    expect((await api.post(`/archive/import/${preview.body.previewId}/apply`, {})).body.error).toBe('archive_preview_gone');
    expect(await prisma.workPractice.count()).toBe(0);
  });

  it('refuses a Work that holds the lawyer’s settings, not only practices', async () => {
    const api = await lawyer('secondo');
    await api.get('/status');
    expect((await prisma.workHoliday.create({ data: { date: '2027-01-20', label: 'Patrono [PROVA]' } })).id).toBeTruthy();
    const refused = await api.post('/archive/import/preview', { password: PASSWORD });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('archive_not_empty');
  });

  it('only into an empty Work, and only with the right password', async () => {
    const api = await lawyer('secondo');
    const wrong = await pickWith(api, '/archive/import/preview', { password: 'non-è-questa-la-password' }, archive);
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('archive_wrong_password');
    await made(api);
    const full = await api.post('/archive/import/preview', { password: PASSWORD });
    expect(full.status).toBe(409);
    expect(full.body.error).toBe('archive_not_empty');
  });

  it('refuses a changed file, and a failed write leaves Work and the stores as they were', async () => {
    const api = await lawyer('secondo');
    const changed = await rewrite(archive, (work) => {
      work.files[0].sha256 = '0'.repeat(64);
    });
    const preview = await pickWith(api, '/archive/import/preview', { password: PASSWORD }, changed);
    expect(preview.body).toMatchObject({ badFiles: 1, canApply: false });

    // A practice pointing to a dossier the archive does not hold: the transaction fails at its commit.
    const broken = await rewrite(archive, (work) => {
      work.tables.WorkPractice.rows[0].dossierId = '00000000-0000-4000-8000-000000000000';
    });
    const second = await pickWith(api, '/archive/import/preview', { password: PASSWORD }, broken);
    expect(second.body.canApply).toBe(true);
    const failed = await api.post(`/archive/import/${second.body.previewId}/apply`, {});
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('archive_import_failed');
    expect(await prisma.workPractice.count()).toBe(0);
    expect(await prisma.workDocumentVersion.count()).toBe(0);
    const left = (dir: string | undefined) => (dir && fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, String(name))).isFile()) : []);
    expect(left(process.env.WORK_FILES_DIR)).toEqual([]);
    expect(left(process.env.PRATICA_FILES_DIR)).toEqual([]);
    // A failure does not use the preview up: the same apply is refused again for the same reason, not as gone.
    expect((await api.post(`/archive/import/${second.body.previewId}/apply`, {})).body.error).toBe('archive_import_failed');
  });
});

afterAll(() => {
  for (const key of ['WORK_FILES_DIR', 'WORK_FILES_KEY', 'PRATICA_FILES_DIR', 'PRATICA_FILES_KEY']) delete process.env[key];
  cleanFolders();
});
