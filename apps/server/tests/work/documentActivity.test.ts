import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { textToDocx } from '../../src/pratica/docText';
import { ACTIVITY } from '../../src/work/activity';
import { AppError } from '../../src/middleware/errorHandler';
import { resultOf } from '../../src/work/documents/refusals';
import { app, authHeader, handEvent, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';

/**
 * The typed events of a practice's documents (`src/work/documents/record.ts`): one for each action, however it ends, with
 * counts, closed names and yes or no. The names, the folders, the notes, the text and the ids are never in one.
 */

const PDF = Buffer.from('%PDF-1.7\n%%EOF\n', 'latin1');
/** In every name, folder, note and text of this file: no event may hold it. */
const CANARY = 'CANARIO';

describe('how an action ended', () => {
  it('is a closed name, never a message', () => {
    expect(resultOf(new AppError(409, CANARY, 'version_conflict'))).toBe('version_conflict');
    expect(resultOf(new AppError(404, CANARY))).toBe('not_found');
    expect(resultOf(new AppError(400, CANARY))).toBe('invalid');
    expect(resultOf(new AppError(409, CANARY, CANARY))).toBe('failed');
    expect(resultOf(new Error(CANARY))).toBe('failed');
    const trashed = { result: 'done', versions: 1, ageDays: 0, ms: 1 };
    expect(ACTIVITY.document_trashed.schema.safeParse(trashed).success).toBe(true);
    expect(ACTIVITY.document_trashed.schema.safeParse({ ...trashed, name: CANARY }).success).toBe(false);
    expect(ACTIVITY.document_trashed.schema.safeParse({ ...trashed, result: CANARY }).success).toBe(false);
  });
});

describe.skipIf(!onLocalFile)("the typed events of a practice's documents", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-activity-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  const multipart = async (api: Lawyer, url: string, fields: Record<string, string>, file?: { content: Buffer; name: string }) => {
    await api.get('/status');
    let req = request(app).post(`/api/work${url}`).set(authHeader(api.user));
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    if (file) req = req.attach('file', file.content, file.name);
    return req;
  };
  /** The user's events, oldest first, without how long each took. */
  const eventsOf = async (api: Lawyer) => {
    const rows = await prisma.workActivity.findMany({ where: { register: { userId: api.user.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return rows.map((row) => {
      const { ms, ...data } = row.data as Record<string, unknown>;
      expect(ms).toEqual(expect.any(Number));
      return { type: row.type, ...data };
    });
  };
  const last = async (api: Lawyer, type: string) => (await eventsOf(api)).filter((event) => event.type === type).at(-1);

  it("follows a document from its import to its deletion for good, with nothing of the client's", async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10', { title: CANARY });
    const word = textToDocx(`${CANARY} primo paragrafo`);
    const doc = (await multipart(api, '/documents', { practice: practice.code }, { content: word, name: `${CANARY}.docx` })).body;
    expect(await last(api, 'document_imported')).toEqual({ type: 'document_imported', result: 'done', fileType: 'word', preview: 'docx', bytes: word.length, named: false, folderDepth: 0, proceeding: false, event: false });

    expect((await api.get(`/documents/${doc.id}/preview`)).status).toBe(200);
    expect(await last(api, 'document_previewed')).toMatchObject({ result: 'done', bytes: word.length, current: true });
    const text = (await api.get(`/documents/${doc.id}/text`)).body;
    expect(await last(api, 'document_text_read')).toMatchObject({ result: 'done', part: 1, parts: 1, chars: text.text.length, hasText: true, current: true });

    expect((await api.patch(`/documents/${doc.id}`, { name: `${CANARY} due.docx`, folder: `${CANARY}/Atti`, event: event.code, version: 1 })).status).toBe(200);
    expect(await last(api, 'document_updated')).toMatchObject({ result: 'done', fields: ['name', 'folder', 'proceeding', 'event'], folderDepth: 2, sorted: true });

    expect((await multipart(api, `/documents/${doc.id}/versions`, { version: '2', note: CANARY, rename: 'true' }, { content: PDF, name: `${CANARY}.pdf` })).status).toBe(201);
    expect(await last(api, 'document_version_added')).toMatchObject({ result: 'done', preview: 'pdf', typeChanged: true, bytes: PDF.length, number: 2, note: true, renamed: true });

    expect((await api.get(`/documents/${doc.id}/content`)).status).toBe(200);
    expect(await last(api, 'document_opened')).toMatchObject({ result: 'done', fileType: 'pdf', preview: 'pdf', bytes: PDF.length, current: true });
    expect((await api.get(`/documents/${doc.id}/content?number=1`)).status).toBe(200);
    expect(await last(api, 'document_opened')).toMatchObject({ result: 'done', preview: 'docx', bytes: word.length, current: false });

    expect((await api.del(`/documents/${doc.id}?version=3`)).status).toBe(200);
    expect(await last(api, 'document_trashed')).toMatchObject({ result: 'done', versions: 2, ageDays: 0 });
    expect((await api.post(`/documents/${doc.id}/restore`, { version: 4 })).status).toBe(200);
    expect(await last(api, 'document_restored')).toMatchObject({ result: 'done', versions: 2, trashedDays: 0 });
    await api.del(`/documents/${doc.id}?version=5`);
    expect((await api.del(`/documents/${doc.id}/permanent?version=6`)).status).toBe(204);
    expect(await last(api, 'document_deleted')).toMatchObject({ result: 'done', versions: 2, bytes: word.length + PDF.length, trashedDays: 0 });

    const stored = JSON.stringify(await prisma.workActivity.findMany({ where: { register: { userId: api.user.id } }, select: { type: true, data: true } }));
    for (const secret of [CANARY, 'Atti', doc.id, practice.code, proceeding.code, event.code]) expect(stored).not.toContain(secret);
  });

  it('records a refusal by its name, and the refusal is answered as before', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = (await multipart(api, '/documents', { practice: practice.code }, { content: PDF, name: 'a.pdf' })).body;
    const files = readdirSync(dir).length;

    expect((await multipart(api, '/documents', { practice: practice.code }, { content: Buffer.alloc(0), name: 'vuoto.pdf' })).body.error).toBe('document_empty');
    expect(await last(api, 'document_imported')).toMatchObject({ result: 'document_empty', bytes: 0 });
    expect((await multipart(api, '/documents', { practice: 'P-999' }, { content: PDF, name: 'b.pdf' })).status).toBe(404);
    expect(await last(api, 'document_imported')).toMatchObject({ result: 'not_found', bytes: PDF.length });
    expect((await multipart(api, `/documents/${doc.id}/versions`, { version: '9' }, { content: PDF, name: 'c.pdf' })).body.error).toBe('version_conflict');
    expect(await last(api, 'document_version_added')).toMatchObject({ result: 'version_conflict', number: 0 });
    expect((await api.patch(`/documents/${doc.id}`, { folder: 'Atti', version: 9 })).status).toBe(409);
    expect(await last(api, 'document_updated')).toMatchObject({ result: 'version_conflict', fields: [] });
    expect((await api.get(`/documents/${doc.id}/preview`)).body.error).toBe('document_no_preview');
    expect(await last(api, 'document_previewed')).toMatchObject({ result: 'document_no_preview' });
    expect((await api.get(`/documents/${doc.id}/content?number=7`)).status).toBe(400);
    expect(await last(api, 'document_opened')).toMatchObject({ result: 'invalid', current: false });
    expect((await api.del(`/documents/${doc.id}/permanent?version=1`)).body.error).toBe('document_live');
    expect(await last(api, 'document_deleted')).toMatchObject({ result: 'document_live', versions: 0 });
    expect((await api.del(`/documents/${randomUUID()}?version=1`)).status).toBe(404);
    expect(await last(api, 'document_trashed')).toMatchObject({ result: 'not_found' });
    expect(readdirSync(dir)).toHaveLength(files);
  });

  it('records a file refused for its size before it is read', async () => {
    const { recordTooLarge } = await import('../../src/work/documents/record');
    const api = await lawyer();
    await api.get('/practices'); // the first Work request makes the main register
    await recordTooLarge(api.user.id, false, 5_000_000_000);
    expect(await last(api, 'document_imported')).toMatchObject({ result: 'document_too_large', bytes: 1_000_000_000 });
    await recordTooLarge(api.user.id, true, Number.NaN);
    expect(await last(api, 'document_version_added')).toMatchObject({ result: 'document_too_large', bytes: 0 });
  });

  it('does not record the lists, the card and the summary', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = (await multipart(api, '/documents', { practice: practice.code }, { content: PDF, name: 'a.pdf' })).body;
    await api.get(`/documents?practice=${practice.code}`);
    await api.get(`/documents/${doc.id}`);
    await api.get(`/practices/${practice.code}/documents/summary`);
    expect((await eventsOf(api)).map((event) => event.type)).toEqual(['document_imported']);
  });
});
