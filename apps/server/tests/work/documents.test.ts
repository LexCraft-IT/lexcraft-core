import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanFileName, cleanFolder, imageSize, previewOf, typeOf, MAX_PREVIEW_PIXELS } from '../../src/work/documents/files';
import { MissingFile, readVersionFile, removeVersionFile, writeVersionFile } from '../../src/work/documents/store';
import { app, authHeader, changesOf, handEvent, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';

/**
 * A practice's documents (spec docs/superpowers/specs/2026-12-07-work-documents-design.md, B2, PR 2): the store, what a
 * file is, and the routes of import, list, card, change, trash and download. Invented names only.
 */

// --- Files as the tests make them ---------------------------------------------------------------------------------

const png = (width: number, height: number): Buffer => {
  const out = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'latin1');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
};
const jpeg = (width: number, height: number): Buffer => {
  // SOI, an APP0 segment of 16 bytes, then a baseline start-of-frame.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0', 'latin1'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.alloc(19);
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]).copy(sof, 0);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
};
const gif = (width: number, height: number): Buffer => {
  const out = Buffer.alloc(13);
  out.write('GIF89a', 0, 'latin1');
  out.writeUInt16LE(width, 6);
  out.writeUInt16LE(height, 8);
  return out;
};
const webpX = (width: number, height: number): Buffer => {
  const out = Buffer.alloc(30);
  out.write('RIFF', 0, 'latin1');
  out.write('WEBP', 8, 'latin1');
  out.write('VP8X', 12, 'latin1');
  out.writeUIntLE(width - 1, 24, 3);
  out.writeUIntLE(height - 1, 27, 3);
  return out;
};
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');
const HTML = Buffer.from('<!doctype html><script>alert(document.cookie)</script>', 'utf8');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', 'utf8');

describe('what a file is (spec §2.3, §8.2)', () => {
  it('is a type from its extension, a label for the chips; a signed envelope by the extension before it', () => {
    expect(['atto.pdf', 'memoria.DOCX', 'conto.xlsx', 'foto.jpeg', 'mail.eml', 'prove.zip', 'senza', 'strano.xyz', 'atto.pdf.p7m', '.p7m'].map(typeOf))
      .toEqual(['pdf', 'word', 'sheet', 'image', 'email', 'archive', 'other', 'other', 'pdf', 'other']);
  });

  it('is a preview from its first bytes, never from its name, and an image only within 40 megapixels', () => {
    expect(previewOf(PDF)).toEqual({ preview: 'pdf', pixels: null });
    expect(previewOf(png(800, 600))).toEqual({ preview: 'image', pixels: 480_000 });
    expect(previewOf(jpeg(4000, 3000))).toEqual({ preview: 'image', pixels: 12_000_000 });
    expect(previewOf(gif(10, 20))).toEqual({ preview: 'image', pixels: 200 });
    expect(previewOf(webpX(1000, 1000))).toEqual({ preview: 'image', pixels: 1_000_000 });
    // Too large to decode safely: known, and not offered.
    expect(previewOf(png(10_000, 5_000))).toEqual({ preview: null, pixels: 50_000_000 });
    expect(previewOf(png(MAX_PREVIEW_PIXELS, 1)).preview).toBe('image');
    // Nothing else is previewed: a page, an SVG, a header cut short, zero pixels.
    for (const buf of [HTML, SVG, Buffer.from([0x89, 0x50, 0x4e, 0x47]), png(0, 10), Buffer.from('ciao')]) expect(previewOf(buf).preview).toBeNull();
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toBeNull();
  });

  it('cleans a name of separators and control characters, and a folder to at most four names of 1-60 characters', () => {
    expect(cleanFileName('  ../../etc/passwd  ')).toBe('.. .. etc passwd');
    expect(cleanFileName('atto\u0000\n\\di\tcitazione.pdf')).toBe('atto di citazione.pdf');
    expect(cleanFileName('Café.pdf')).toBe('Café.pdf');
    for (const empty of ['', '   ', '/', '..', '\u0000']) expect(cleanFileName(empty)).toBeNull();
    expect([...(cleanFileName('é'.repeat(300)) as string)]).toHaveLength(255);
    expect(cleanFolder('  Atti di causa / Memorie ')).toBe('Atti di causa/Memorie');
    expect(cleanFolder('')).toBe('');
    for (const bad of ['a/b/c/d/e', 'a//b', '../Prove', 'Prove/..', 'a\\b', 'Prove\u0000', 'x'.repeat(61), '/Prove']) expect({ bad, folder: cleanFolder(bad) }).toEqual({ bad, folder: null });
    expect(cleanFolder('x'.repeat(60))).toBe('x'.repeat(60));
    // At most 200 characters in all, as the table's CHECK.
    expect(cleanFolder(['a', 'b', 'c'].map((c) => c.repeat(60)).join('/') + '/' + 'd'.repeat(17))).toHaveLength(200);
    expect(cleanFolder(['a', 'b', 'c', 'd'].map((c) => c.repeat(60)).join('/'))).toBeNull();
    // What is not shown, or changes what is shown, goes: a name cannot hide its real extension.
    expect(cleanFileName('fattura\u202efdp.exe')).toBe('fatturafdp.exe');
    expect(cleanFileName('a\u200b\u2066b\ufeff.pdf')).toBe('ab.pdf');
    expect(cleanFileName('\u202e')).toBeNull();
    expect(cleanFolder('Pro\u200bve/\u202eSub')).toBe('Prove/Sub');
  });
});

describe('the store (spec §4)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'work-files-'));
  const store = { dir, key: randomBytes(32) };
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('gives back the file byte for byte; on the disk it is neither the file nor named after it', async () => {
    const id = randomUUID();
    const plain = Buffer.from('Contratto di locazione di Canarino Rossi');
    const wrapped = await writeVersionFile(store, id, plain);
    expect(readdirSync(dir)).toEqual([id]);
    const onDisk = readFileSync(path.join(dir, id));
    expect(onDisk.includes(plain)).toBe(false);
    expect(onDisk.toString('latin1')).not.toMatch(/Canarino/);
    expect(await readVersionFile(store, id, wrapped)).toEqual(plain);
  });

  it('does not open under another id, with another key, or once altered; and a missing file says so', async () => {
    const id = randomUUID();
    const wrapped = await writeVersionFile(store, id, Buffer.from('atto'));
    const other = randomUUID();
    writeFileSync(path.join(dir, other), readFileSync(path.join(dir, id)));
    await expect(readVersionFile(store, other, wrapped)).rejects.toBeInstanceOf(MissingFile);
    await expect(readVersionFile({ dir, key: randomBytes(32) }, id, wrapped)).rejects.toBeInstanceOf(MissingFile);
    const altered = readFileSync(path.join(dir, id));
    altered[altered.length - 1] ^= 1;
    writeFileSync(path.join(dir, id), altered);
    await expect(readVersionFile(store, id, wrapped)).rejects.toBeInstanceOf(MissingFile);
    await removeVersionFile(store, id);
    await removeVersionFile(store, id);
    await expect(readVersionFile(store, id, wrapped)).rejects.toBeInstanceOf(MissingFile);
    // Nothing but a version's id becomes a path.
    await expect(writeVersionFile(store, '../escape', Buffer.from('x'))).rejects.toThrow(/unsafe id/);
  });
});

// --- The routes -----------------------------------------------------------------------------------------------------

describe.skipIf(!onLocalFile)('a practice\'s documents, through the routes', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-routes-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  /** A multipart import, after the lawyer's gate is passed. */
  const upload = async (api: Lawyer, fields: Record<string, string>, file?: { content: Buffer; name: string }) => {
    await api.get('/status');
    let req = request(app).post('/api/work/documents').set(authHeader(api.user));
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    if (file) req = req.attach('file', file.content, file.name);
    return req;
  };
  const content = (api: Lawyer, id: string, query = '') => request(app).get(`/api/work/documents/${id}/content${query}`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
    const parts: Buffer[] = [];
    res.on('data', (chunk: Buffer) => parts.push(chunk));
    res.on('end', () => done(null, Buffer.concat(parts)));
  });

  it('imports a file into «Da smistare», lists it, reads it back byte for byte, always as a download', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const res = await upload(api, { practice: practice.code }, { content: PDF, name: 'Atto di citazione.pdf' });
    expect(res.status).toBe(201);
    const document = res.body;
    expect(document).toMatchObject({
      practice: { code: practice.code }, proceeding: null, event: null, name: 'Atto di citazione.pdf', folder: '', type: 'pdf',
      currentVersion: 1, size: PDF.length, hasFile: true, preview: 'pdf', version: 1,
      versions: [{ number: 1, fileName: 'Atto di citazione.pdf', size: PDF.length, note: null, addedBy: expect.objectContaining({ id: expect.any(String) }) }],
    });
    expect(document.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.keys(document).sort()).toEqual(['actType', 'copies', 'copyOf', 'createdAt', 'currentVersion', 'date', 'event', 'folder', 'hasFile', 'id', 'madeBy', 'name', 'practice', 'preview', 'proceeding', 'size', 'type', 'updatedAt', 'version', 'versions']);
    // No fingerprint and no key leave the server.
    expect(JSON.stringify(document)).not.toMatch(/sha256|wrappedKey/);
    // One file in the store, named by nothing of the document.
    expect(readdirSync(dir)).toHaveLength(1);
    expect(readdirSync(dir)[0]).toMatch(/^[0-9a-f-]{36}$/);
    const listed = (await api.get(`/documents?practice=${practice.code}`)).body;
    expect(listed).toEqual({ documents: [expect.objectContaining({ id: document.id })], nextCursor: null });
    expect(listed.documents[0]).not.toHaveProperty('versions');
    const got = await content(api, document.id);
    expect(got.status).toBe(200);
    expect(Buffer.compare(got.body as Buffer, PDF)).toBe(0);
    expect(got.headers['content-type']).toBe('application/octet-stream');
    expect(got.headers['content-disposition']).toMatch(/^attachment; filename="Atto di citazione\.pdf"/);
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(got.headers['cache-control']).toBe('no-store');
  });

  it('never answers a page, a script or an image as something the window draws', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    for (const [bytes, name] of [[HTML, 'pagina.html'], [SVG, 'disegno.svg'], [HTML, 'finto.pdf'], [png(10, 10), 'immagine.png']] as const) {
      const document = (await upload(api, { practice: practice.code }, { content: bytes, name })).body;
      const got = await content(api, document.id);
      expect({ name, type: got.headers['content-type'], disposition: got.headers['content-disposition'].split(';')[0] }).toEqual({ name, type: 'application/octet-stream', disposition: 'attachment' });
      // What it is, for the preview, is its bytes: a page named .pdf has none.
      expect({ name, preview: document.preview }).toEqual({ name, preview: name === 'immagine.png' ? 'image' : null });
    }
  });

  it('takes a folder, a name, a date and a link to a proceeding or an event, and refuses what cannot be', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const other = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10');
    const document = (await upload(api, { practice: practice.code, folder: 'Atti di causa / Memorie', name: 'Prima memoria.docx', date: '2027-02-01', event: event.code }, { content: Buffer.from('memoria'), name: 'bozza-3.docx' })).body;
    expect(document).toMatchObject({ folder: 'Atti di causa/Memorie', name: 'Prima memoria.docx', date: '2027-02-01', event: { code: event.code }, proceeding: { code: proceeding.code }, type: 'word', preview: null });
    expect(document.versions[0].fileName).toBe('bozza-3.docx');
    // No refusal leaves a file in the store, even one refused after the file was written.
    const stored = readdirSync(dir).length;
    const refused: Array<[Record<string, string>, number]> = [
      [{ practice: practice.code, folder: 'a/b/c/d/e' }, 400],
      [{ practice: practice.code, folder: '../fuori' }, 400],
      [{ practice: practice.code, proceeding: other.proceeding.code }, 400],
      [{ practice: practice.code, event: 'E-9999' }, 400],
      [{ practice: practice.code, proceeding: other.proceeding.code, event: event.code }, 400],
      [{ practice: practice.code, date: '2027-02-30' }, 400],
      [{ practice: practice.code, name: '///' }, 400],
      [{ practice: practice.code, name: `${'n'.repeat(300)}.pdf` }, 400],
      [{ practice: practice.code, folder: ['a', 'b', 'c', 'd'].map((c) => c.repeat(60)).join('/') }, 400],
      [{ practice: practice.code, owner: 'Canarino Rossi' }, 400],
      [{ practice: 'P-999' }, 404],
      [{}, 400],
    ];
    for (const [fields, status] of refused) {
      const res = await upload(api, fields, { content: Buffer.from('x'), name: 'Canarino Rossi.pdf' });
      expect({ fields, status: res.status }).toEqual({ fields, status });
      expect(JSON.stringify(res.body)).not.toMatch(/Canarino/);
    }
    // No file, an empty file, two files: nothing written either.
    expect((await upload(api, { practice: practice.code })).body.error).toBe('document_empty');
    expect((await upload(api, { practice: practice.code }, { content: Buffer.alloc(0), name: 'vuoto.pdf' })).status).toBe(400);
    await api.get('/status');
    const two = await request(app).post('/api/work/documents').set(authHeader(api.user)).field('practice', practice.code).attach('file', Buffer.from('a'), 'a.pdf').attach('file', Buffer.from('b'), 'b.pdf');
    expect(two.status).toBe(400);
    // Declared too large: refused before it is read.
    const large = await request(app).post('/api/work/documents').set(authHeader(api.user)).set('Content-Type', 'multipart/form-data; boundary=x').set('Content-Length', String(200 * 1024 * 1024)).send('');
    expect(large.status).toBe(413);
    expect(readdirSync(dir)).toHaveLength(stored);
  });

  it('is renamed, moved, linked and unlinked by a PATCH with the version read, and the log names it by its practice', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10');
    const document = (await upload(api, { practice: practice.code }, { content: PDF, name: 'scansione.pdf' })).body;
    const moved = await api.patch(`/documents/${document.id}`, { version: 1, name: 'Verbale di udienza.pdf', folder: 'Atti di causa', event: event.code });
    expect(moved.body).toMatchObject({ name: 'Verbale di udienza.pdf', folder: 'Atti di causa', event: { code: event.code }, proceeding: { code: proceeding.code }, version: 2 });
    expect((await api.patch(`/documents/${document.id}`, { version: 1, folder: 'Prove' })).body.error).toBe('version_conflict');
    // A proceeding alone, while the event stays, must be the event's.
    const second = await api.post('/proceedings', { practice: practice.code, type: 'Appello', court: 'Corte di appello di Roma' });
    expect((await api.patch(`/documents/${document.id}`, { version: 2, proceeding: second.body.code })).status).toBe(400);
    const unlinked = await api.patch(`/documents/${document.id}`, { version: 2, event: null, proceeding: null, folder: '' });
    expect(unlinked.body).toMatchObject({ event: null, proceeding: null, folder: '', version: 3 });
    // A PATCH that changes nothing is no write.
    expect((await api.patch(`/documents/${document.id}`, { version: 3, folder: '' })).body.version).toBe(3);
    for (const body of [{ version: 3, folder: 'a/b/c/d/e' }, { version: 3, name: '' }, { version: 3, practice: 'P-002' }, { version: 3, date: 'ieri' }]) {
      expect({ body, status: (await api.patch(`/documents/${document.id}`, body)).status }).toEqual({ body, status: 400 });
    }
    const log = await changesOf('document', practice.code);
    expect(log).toContainEqual(['name', null, '(modificato)']);
    expect(log).toContainEqual(['folder', null, '(modificato)']);
    expect(log).toContainEqual(['folder', null, '']);
    expect(log).toContainEqual(['event', event.code, null]);
    expect(log.some(([field]) => /id$/i.test(field))).toBe(false);
    // The log says that a name or a folder changed, never what it says: a document deleted for good leaves nothing of it.
    expect(JSON.stringify(log)).not.toMatch(/scansione|Verbale|Atti di causa/);
  });

  it('goes to the trash and back; in the trash, or with its practice there, it is neither listed nor read', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const document = (await upload(api, { practice: practice.code }, { content: PDF, name: 'atto.pdf' })).body;
    expect((await api.del(`/documents/${document.id}?version=1`)).body).toEqual({ id: document.id, version: 2 });
    expect((await api.get(`/documents/${document.id}`)).status).toBe(404);
    expect((await content(api, document.id)).status).toBe(404);
    expect((await api.get('/documents')).body.documents).toEqual([]);
    expect((await api.get('/documents?trashed=true')).body.documents.map((row: { id: string }) => row.id)).toEqual([document.id]);
    // Its file stays in the store while it is in the trash.
    const version = await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: document.id } });
    expect(readdirSync(dir)).toContain(version.id);
    expect((await api.post(`/documents/${document.id}/restore`, { version: 1 })).body.error).toBe('version_conflict');
    expect((await api.post(`/documents/${document.id}/restore`, { version: 2 })).body).toMatchObject({ id: document.id, version: 3 });
    // The practice in the trash takes it out of every list and read, and brings it back.
    const card = (await api.get(`/practices/${practice.code}`)).body;
    expect((await api.del(`/practices/${practice.code}?version=${card.version}`)).status).toBe(200);
    expect((await api.get('/documents')).body.documents).toEqual([]);
    expect((await api.get(`/documents/${document.id}`)).status).toBe(404);
    expect((await api.patch(`/documents/${document.id}`, { version: 3, folder: 'Prove' })).status).toBe(404);
    expect((await api.post(`/practices/${practice.code}/restore`, { version: card.version + 1 })).status).toBe(200);
    expect((await api.get(`/documents/${document.id}`)).body.id).toBe(document.id);
  });

  it('lists page by page, the newest date first, filtered by practice, proceeding, event, folder and type', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const other = await made(api);
    const event = await handEvent(api, proceeding.code, '2027-03-10');
    const docs = [];
    for (const [name, folder, date, extra] of [
      ['a.pdf', 'Atti di causa', '2027-01-03', {}], ['b.docx', 'Atti di causa/Memorie', '2027-01-02', { event: event.code }], ['c.jpg', 'Prove', '2027-01-01', { proceeding: proceeding.code }], ['d.pdf', '', '2027-01-04', {}],
    ] as const) docs.push((await upload(api, { practice: practice.code, folder, date, ...extra }, { content: Buffer.from(name), name })).body);
    // A date of its own: with today's, the order below would change once the calendar passes the other files' dates.
    await upload(api, { practice: other.practice.code, date: '2026-12-10' }, { content: PDF, name: 'altro.pdf' });
    const ids = async (query: string) => ((await api.get(`/documents${query}`)).body.documents as Array<{ name: string }>).map((row) => row.name);
    expect(await ids(`?practice=${practice.code}`)).toEqual(['d.pdf', 'a.pdf', 'b.docx', 'c.jpg']);
    expect(await ids(`?practice=${practice.code}&folder=${encodeURIComponent('Atti di causa')}`)).toEqual(['a.pdf', 'b.docx']);
    expect(await ids(`?practice=${practice.code}&folder=${encodeURIComponent('Atti di causa/Memorie')}`)).toEqual(['b.docx']);
    expect(await ids(`?practice=${practice.code}&folder=`)).toEqual(['d.pdf']);
    // «Da smistare» across the practices: the empty folder needs no practice (another folder does, below).
    expect(await ids('?folder=')).toEqual(['d.pdf', 'altro.pdf']);
    // A folder is exactly itself and its subfolders: case counts, and `_` and `%` are characters.
    for (const [name, folder] of [['p1.pdf', 'prove/Sub'], ['p2.pdf', 'A_B/c'], ['p3.pdf', 'AxB/c'], ['p4.pdf', 'Prove/Sub']] as const) await upload(api, { practice: practice.code, folder, date: '2026-12-01' }, { content: Buffer.from(name), name });
    expect(await ids(`?practice=${practice.code}&folder=Prove`)).toEqual(['c.jpg', 'p4.pdf']);
    expect(await ids(`?practice=${practice.code}&folder=A_B`)).toEqual(['p2.pdf']);
    expect(await ids(`?practice=${practice.code}&folder=${encodeURIComponent('A%')}`)).toEqual([]);
    expect(await ids(`?event=${event.code}`)).toEqual(['b.docx']);
    expect(await ids(`?proceeding=${proceeding.code}`)).toEqual(['b.docx', 'c.jpg']);
    expect(await ids('?type=pdf')).toEqual(['d.pdf', 'a.pdf', 'altro.pdf', 'p4.pdf', 'p3.pdf', 'p2.pdf', 'p1.pdf']);
    for (const bad of ['folder=Prove', `practice=${practice.code}&folder=a/b/c/d/e`, 'type=svg', 'cursor=non-un-id', 'scope=team']) expect({ bad, status: (await api.get(`/documents?${bad}`)).status }).toEqual({ bad, status: 400 });
    // «I miei»: the practices the session's member answers for; none yet, then this one.
    expect(await ids('?scope=mine')).toEqual([]);
    const self = (await api.get('/org')).body.self as string;
    const card = (await api.get(`/practices/${practice.code}`)).body;
    expect((await api.patch(`/practices/${practice.code}`, { version: card.version, responsibleMemberId: self })).status).toBe(200);
    expect(await ids('?scope=mine')).toHaveLength(8);
    // Paging: the cursor is the last row of the page.
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: api.user.id } });
    const row = await prisma.workPractice.findFirstOrThrow({ where: { registerId: register.id, code: practice.code } });
    const many = Array.from({ length: 150 }, (_, i) => ({ id: randomUUID(), registerId: register.id, practiceId: row.id, name: `doc-${i}.pdf`, date: '2026-01-01', createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i % 5)) }));
    for (let from = 0; from < many.length; from += 50) await prisma.workDocument.createMany({ data: many.slice(from, from + 50) });
    const first = (await api.get(`/documents?practice=${practice.code}`)).body;
    expect(first.documents).toHaveLength(100);
    const second = (await api.get(`/documents?practice=${practice.code}&cursor=${first.nextCursor}`)).body;
    expect(second.nextCursor).toBeNull();
    const all = [...first.documents, ...second.documents].map((document: { id: string }) => document.id);
    expect(new Set(all).size).toBe(158);
    // A document with no version yet (rows written by hand) is listed with no file.
    expect(second.documents.find((document: { name: string }) => document.name.startsWith('doc-'))).toMatchObject({ currentVersion: 0, hasFile: false, preview: null });
  });

  it('says when a file is not in the store: listed without it, and a download that sends nothing', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const document = (await upload(api, { practice: practice.code }, { content: PDF, name: 'atto.pdf' })).body;
    const version = await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: document.id } });
    unlinkSync(path.join(dir, version.id));
    expect((await api.get(`/documents/${document.id}`)).body.hasFile).toBe(false);
    const got = await content(api, document.id);
    expect({ status: got.status, error: JSON.parse((got.body as Buffer).toString()).error }).toEqual({ status: 503, error: 'document_store_unavailable' });
    expect((await content(api, document.id, '?number=7')).status).toBe(400);
    // Without the store the app does not take a file at all, and says so.
    const saved = process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_DIR;
    try {
      const res = await upload(api, { practice: practice.code }, { content: PDF, name: 'atto.pdf' });
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 503, error: 'document_store_unavailable' });
    } finally {
      process.env.WORK_FILES_DIR = saved;
    }
  });

  it('another account\'s document is not reachable, and its cursor is no page', async () => {
    const api = await lawyer();
    const other = await lawyer('un-altro');
    const { practice } = await made(api);
    await made(other);
    const document = (await upload(api, { practice: practice.code }, { content: PDF, name: 'atto.pdf' })).body;
    for (const res of [
      await other.get(`/documents/${document.id}`),
      await other.patch(`/documents/${document.id}`, { version: 1, folder: 'Prove' }),
      await other.del(`/documents/${document.id}?version=1`),
      await content(other, document.id),
    ]) expect(res.status).toBe(404);
    expect((await other.get('/documents')).body.documents).toEqual([]);
    expect((await other.get(`/documents?cursor=${document.id}`)).status).toBe(400);
    expect((await api.get('/documents/non-un-id')).status).toBe(404);
  });
});
