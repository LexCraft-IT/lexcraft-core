import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, authHeader, changesOf, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';

/**
 * A practice's documents, part 2 (spec docs/superpowers/specs/2026-12-07-work-documents-design.md §2.2, §3, §4, §6,
 * G-699): versions, the summary, the deletion for good, the orphans' sweep. Invented names only.
 */

const PDF = Buffer.from('%PDF-1.7\n%%EOF\n', 'latin1');

describe.skipIf(!onLocalFile)('versions, the summary, the deletion for good and the orphans', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-versions-'));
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
  const content = (api: Lawyer, id: string, query = '') => request(app).get(`/api/work/documents/${id}/content${query}`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
    const parts: Buffer[] = [];
    res.on('data', (chunk: Buffer) => parts.push(chunk));
    res.on('end', () => done(null, Buffer.concat(parts)));
  });

  it('puts a new file over a document, numbered after the highest it had; each version is read back', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const first = (await multipart(api, '/documents', { practice: practice.code }, { content: Buffer.from('prima'), name: 'memoria.docx' })).body;
    const second = await multipart(api, `/documents/${first.id}/versions`, { version: '1', note: '  Correzioni del collega  ' }, { content: Buffer.from('seconda stesura'), name: 'memoria-v2.docx' });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ name: 'memoria.docx', currentVersion: 2, size: 15, version: 2 });
    expect(second.body.versions.map((v: { number: number; fileName: string; note: string | null }) => [v.number, v.fileName, v.note])).toEqual([[2, 'memoria-v2.docx', 'Correzioni del collega'], [1, 'memoria.docx', null]]);
    // The document takes the new file's name when asked.
    const third = (await multipart(api, `/documents/${first.id}/versions`, { version: '2', rename: 'true' }, { content: PDF, name: 'memoria definitiva.pdf' })).body;
    expect(third).toMatchObject({ name: 'memoria definitiva.pdf', currentVersion: 3, type: 'pdf', preview: 'pdf', version: 3 });
    expect((await content(api, first.id)).body).toEqual(PDF);
    expect((await content(api, first.id, '?number=1')).body).toEqual(Buffer.from('prima'));
    expect((await content(api, first.id, '?number=2')).body).toEqual(Buffer.from('seconda stesura'));
    // A stale version, no file, an unknown field: refused, and nothing is left in the store.
    const stored = readdirSync(dir).length;
    expect((await multipart(api, `/documents/${first.id}/versions`, { version: '2' }, { content: PDF, name: 'x.pdf' })).body.error).toBe('version_conflict');
    expect((await multipart(api, `/documents/${first.id}/versions`, { version: '3' })).body.error).toBe('document_empty');
    expect((await multipart(api, `/documents/${first.id}/versions`, { version: '3', practice: 'P-002' }, { content: PDF, name: 'x.pdf' })).status).toBe(400);
    expect((await multipart(api, `/documents/${first.id}/versions`, { version: '3', note: 'n'.repeat(301) }, { content: PDF, name: 'x.pdf' })).status).toBe(400);
    expect(readdirSync(dir)).toHaveLength(stored);
    expect((await changesOf('document', practice.code)).filter(([field]) => field === 'fileVersion')).toEqual([['fileVersion', null, '1'], ['fileVersion', '1', '2'], ['fileVersion', '2', '3']]);
  });

  it('sums a practice\'s documents: their count, every version\'s bytes, by type and by folder; the trash does not count', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const other = await made(api);
    const a = (await multipart(api, '/documents', { practice: practice.code, folder: 'Atti di causa' }, { content: Buffer.alloc(100, 1), name: 'a.pdf' })).body;
    await multipart(api, `/documents/${a.id}/versions`, { version: '1' }, { content: Buffer.alloc(50, 2), name: 'a2.pdf' });
    await multipart(api, '/documents', { practice: practice.code, folder: 'Atti di causa/Memorie' }, { content: Buffer.alloc(30, 3), name: 'b.docx' });
    await multipart(api, '/documents', { practice: practice.code }, { content: Buffer.alloc(7, 4), name: 'c.jpg' });
    // Its type is its current file's, whatever its name says: a Word file over a PDF's name.
    const f = (await multipart(api, '/documents', { practice: practice.code, folder: 'Prove' }, { content: Buffer.alloc(3, 7), name: 'f.pdf' })).body;
    const fNow = (await multipart(api, `/documents/${f.id}/versions`, { version: '1' }, { content: Buffer.alloc(2, 8), name: 'f.docx' })).body;
    expect(fNow).toMatchObject({ name: 'f.pdf', type: 'word' });
    const gone = (await multipart(api, '/documents', { practice: practice.code }, { content: Buffer.alloc(1000, 5), name: 'd.pdf' })).body;
    await multipart(api, '/documents', { practice: other.practice.code }, { content: Buffer.alloc(9, 6), name: 'e.pdf' });
    expect((await api.del(`/documents/${gone.id}?version=1`)).status).toBe(200);
    const summary = (await api.get(`/practices/${practice.code}/documents/summary`)).body;
    expect(summary).toEqual({
      practice: { code: practice.code },
      count: 4,
      bytes: 192,
      byType: [{ type: 'pdf', count: 1, bytes: 150 }, { type: 'word', count: 2, bytes: 35 }, { type: 'image', count: 1, bytes: 7 }],
      folders: [{ folder: '', count: 1 }, { folder: 'Atti di causa', count: 1 }, { folder: 'Atti di causa/Memorie', count: 1 }, { folder: 'Prove', count: 1 }],
    });
    expect((await api.get('/practices/P-999/documents/summary')).status).toBe(404);
  });

  it('deletes a document for good only from the trash: its rows and its files go, and the log keeps nothing of its name', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const document = (await multipart(api, '/documents', { practice: practice.code }, { content: PDF, name: 'Canarino Rossi, procura.pdf' })).body;
    await multipart(api, `/documents/${document.id}/versions`, { version: '1' }, { content: Buffer.from('v2'), name: 'Canarino Rossi, procura firmata.pdf' });
    const ids = (await prisma.workDocumentVersion.findMany({ where: { documentId: document.id } })).map((row) => row.id);
    expect(readdirSync(dir)).toEqual(expect.arrayContaining(ids));
    const live = await api.del(`/documents/${document.id}/permanent?version=2`);
    expect({ status: live.status, error: live.body.error }).toEqual({ status: 409, error: 'document_live' });
    expect((await api.del(`/documents/${document.id}?version=2`)).status).toBe(200);
    expect((await api.del(`/documents/${document.id}/permanent?version=2`)).body.error).toBe('version_conflict');
    const res = await api.del(`/documents/${document.id}/permanent?version=3`);
    expect(res.status).toBe(204);
    expect(await prisma.workDocument.count({ where: { id: document.id } })).toBe(0);
    expect(await prisma.workDocumentVersion.count({ where: { documentId: document.id } })).toBe(0);
    for (const id of ids) expect(readdirSync(dir)).not.toContain(id);
    expect((await api.del(`/documents/${document.id}/permanent?version=3`)).status).toBe(404);
    const log = await changesOf('document', practice.code);
    expect(log).toContainEqual(['deletedForGood', null, 'true']);
    expect(JSON.stringify(log)).not.toMatch(/Canarino/);
    // Another account cannot delete one, and is told nothing of it.
    const mine = (await multipart(api, '/documents', { practice: practice.code }, { content: PDF, name: 'atto.pdf' })).body;
    await api.del(`/documents/${mine.id}?version=1`);
    const other = await lawyer('un-altro');
    expect((await other.del(`/documents/${mine.id}/permanent?version=2`)).status).toBe(404);
  });

  it('sweeps the store at launch: a file no version names, or a write cut short, older than a day; nothing younger, nothing named', async () => {
    const { sweepOrphanDocuments } = await import('../../src/work/documents/sweep');
    const api = await lawyer();
    const { practice } = await made(api);
    const kept = (await multipart(api, '/documents', { practice: practice.code }, { content: PDF, name: 'atto.pdf' })).body;
    const keptId = (await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: kept.id } })).id;
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const orphan = randomUUID();
    const young = randomUUID();
    const cut = `${randomUUID()}.tmp`;
    for (const name of [orphan, young, cut, 'leggimi.txt']) writeFileSync(path.join(dir, name), 'x');
    for (const name of [orphan, cut, keptId, 'leggimi.txt']) utimesSync(path.join(dir, name), old, old);
    const lines: string[] = [];
    expect(await sweepOrphanDocuments((line) => lines.push(line))).toBe(2);
    const left = readdirSync(dir);
    expect(left).toEqual(expect.arrayContaining([keptId, young, 'leggimi.txt']));
    expect(left).not.toContain(orphan);
    expect(left).not.toContain(cut);
    expect(lines).toEqual(['work documents: 2 orphan file(s) removed from the store']);
    expect((await content(api, kept.id)).body).toEqual(PDF);
  });
});
