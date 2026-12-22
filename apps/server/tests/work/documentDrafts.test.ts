import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limitOf } from '../../src/work/documents/limit';
import { editorOf } from '../../src/work/documents/files';
import { app, authHeader, changesOf, lawyer, made, onLocalFile, prisma, request, type Lawyer } from './support';

/**
 * The document editor's drafts, versions, annotated copies and kind of act (editor spec
 * docs/superpowers/specs/2026-12-14-work-document-editor-design.md §2, §4, §5, §7, §12 «Drafts», «Originals», «The limit»).
 * Invented names and text only: the canary is in every name, folder, note and text, and no log, event or refusal may hold it.
 */

const CANARY = 'CANARIO';
const PDF = Buffer.from(`%PDF-1.7\n1 0 obj << /Note (${CANARY} in chiaro) >> endobj\n%%EOF\n`, 'latin1');
/** Named `.docx`, whatever its bytes: the editor is picked by the extension too (spec §4), and clear text shows on a disk. */
const WORD = Buffer.from(`${CANARY} testo in chiaro del primo atto`);
const SESSION_A = randomUUID();
const SESSION_B = randomUUID();

describe('which editor opens a version, and the limit of the decree', () => {
  it('opens Word and PDF, and nothing else: a signed envelope and a time-stamped file are never edited', () => {
    expect(editorOf('atto.docx', null)).toBe('wordcraft');
    expect(editorOf('atto.DOC', null)).toBe('wordcraft');
    expect(editorOf('atto.odt', null)).toBe('wordcraft');
    expect(editorOf('atto.rtf', null)).toBe('wordcraft');
    expect(editorOf('senza-estensione', 'docx')).toBe('wordcraft');
    // A PDF by its first bytes, as the preview, whatever the name says.
    expect(editorOf('atto.pdf', 'pdf')).toBe('pdfcraft');
    expect(editorOf('atto.txt', 'pdf')).toBe('pdfcraft');
    expect(editorOf('atto.pdf', null)).toBeNull();
    for (const name of ['atto.docx.p7m', 'atto.pdf.p7m', 'atto.tsd', 'atto.m7m', 'atto.txt', 'foto.jpg', 'archivio.zip', 'tabella.xlsx']) expect(editorOf(name, null)).toBeNull();
    expect(editorOf('atto.pdf.p7m', 'pdf')).toBeNull();
  });

  it('gives each kind its number, and whether it applies from the proceeding\'s value; nothing else', () => {
    expect(limitOf(null, { valueCents: 1, valueIndeterminable: false })).toBeNull();
    expect(limitOf('sentenza', null)).toBeNull();
    expect(limitOf('atto-introduttivo', { valueCents: 100, valueIndeterminable: false })).toEqual({ actType: 'atto-introduttivo', characters: 80000, applies: 'yes' });
    expect(limitOf('memoria', { valueCents: 100, valueIndeterminable: false })).toEqual({ actType: 'memoria', characters: 50000, applies: 'yes' });
    expect(limitOf('note-127-ter', { valueCents: 100, valueIndeterminable: false })).toEqual({ actType: 'note-127-ter', characters: 10000, applies: 'yes' });
    // «cause di valore inferiore a euro 500.000»: 49,999,999 cents applies, 50,000,000 does not.
    expect(limitOf('memoria', { valueCents: 49_999_999, valueIndeterminable: false })?.applies).toBe('yes');
    expect(limitOf('memoria', { valueCents: 50_000_000, valueIndeterminable: false })?.applies).toBe('no');
    expect(limitOf('memoria', { valueCents: 0, valueIndeterminable: false })?.applies).toBe('yes');
    // No proceeding, no value, an indeterminable one (even with a number): the count is shown, the limit a reference.
    expect(limitOf('memoria', null)?.applies).toBe('unknown');
    expect(limitOf('memoria', { valueCents: null, valueIndeterminable: false })?.applies).toBe('unknown');
    expect(limitOf('memoria', { valueCents: 100, valueIndeterminable: true })?.applies).toBe('unknown');
  });
});

describe.skipIf(!onLocalFile)("the editor's drafts, versions and annotated copies", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-drafts-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  const multipart = async (api: Lawyer, method: 'post' | 'put', url: string, fields: Record<string, string>, file?: { content: Buffer; name: string }) => {
    await api.get('/status');
    let req = request(app)[method](`/api/work${url}`).set(authHeader(api.user));
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    if (file) req = req.attach('file', file.content, file.name);
    return req;
  };
  const upload = (api: Lawyer, practice: string, content: Buffer, name: string, extra: Record<string, string> = {}) =>
    multipart(api, 'post', '/documents', { practice, ...extra }, { content, name }).then((res) => {
      expect(res.status).toBe(201);
      return res.body;
    });
  /** The session's count of its writes, as the page keeps it: every save, commit and discard is later than the last. */
  let turn = 0;
  const next = () => (turn += 1);
  const save = (api: Lawyer, id: string, content: Buffer, session = SESSION_A, base = 1, name = `${CANARY}.docx`, extra: Record<string, string> = {}) =>
    multipart(api, 'put', `/documents/${id}/draft`, { session, seq: String(next()), base: String(base), ...extra }, { content, name });
  const download = (api: Lawyer, url: string) =>
    request(app).get(`/api/work${url}`).set(authHeader(api.user)).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
  const draftRow = (id: string) => prisma.workDocumentDraft.findUnique({ where: { documentId: id } });
  const expire = (id: string) => prisma.workDocumentDraft.update({ where: { documentId: id }, data: { heldUntil: new Date(Date.now() - 1000) } });
  const hash = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
  const events = async (api: Lawyer) => (await prisma.workActivity.findMany({ where: { register: { userId: api.user.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((row) => ({ type: row.type, ...(row.data as object) }));

  // --- Drafts ---------------------------------------------------------------------------------------------------------

  it('reads a draft back as the bytes sent, never in clear on the disk, the old file gone at every save', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, `${CANARY} atto.docx`);
    const first = await save(api, doc.id, Buffer.from(`${CANARY} bozza uno`));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ draft: { size: Buffer.from(`${CANARY} bozza uno`).length }, document: { id: doc.id, currentVersion: 1, version: 1 } });
    const one = await draftRow(doc.id);
    expect(one).toMatchObject({ baseNumber: 1, session: SESSION_A });
    expect(readdirSync(dir)).toContain(one!.id);
    // On the disk, the version's file and the draft's are ciphertext.
    for (const name of readdirSync(dir)) expect(readFileSync(path.join(dir, name)).includes(CANARY)).toBe(false);
    const editing = (await api.get(`/documents/${doc.id}/editing`)).body;
    expect(editing).toMatchObject({ from: 'draft', number: 1, editor: 'wordcraft', copy: null, limit: null });
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from(`${CANARY} bozza uno`));
    // A second save: a new id, the old file removed after the row moved; the base stays.
    const stored = readdirSync(dir).length;
    expect((await save(api, doc.id, Buffer.from(`${CANARY} bozza due`), SESSION_A, 1)).status).toBe(200);
    const two = await draftRow(doc.id);
    expect(two!.id).not.toBe(one!.id);
    expect(two).toMatchObject({ baseNumber: 1, version: 2 });
    expect(readdirSync(dir)).not.toContain(one!.id);
    expect(readdirSync(dir)).toContain(two!.id);
    expect(readdirSync(dir)).toHaveLength(stored);
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from(`${CANARY} bozza due`));
    // The version underneath is untouched.
    expect((await download(api, `/documents/${doc.id}/content`)).body).toEqual(WORD);
    expect(await prisma.workDocumentDraft.count()).toBe(1);
  });

  it('opens the current version when there is no draft, and says what the editor and the readOnly are', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await api.get(`/documents/${doc.id}/editing`)).body).toMatchObject({ from: 'version', number: 1, readOnly: false, heldBy: null, editor: 'wordcraft', copy: null, limit: null });
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(WORD);
    // A signed envelope and anything else: no editor, read-only, the content as a download.
    const signed = await upload(api, practice.code, Buffer.from('busta'), 'atto.pdf.p7m');
    expect((await api.get(`/documents/${signed.id}/editing`)).body).toMatchObject({ editor: null, readOnly: true, from: 'version' });
    const photo = await upload(api, practice.code, Buffer.from('foto'), 'foto.jpg');
    expect((await api.get(`/documents/${photo.id}/editing`)).body).toMatchObject({ editor: null, readOnly: true });
    expect((await api.get(`/documents/${randomUUID()}/editing`)).status).toBe(404);
    expect((await api.get('/documents/non-un-uuid/editing')).status).toBe(404);
  });

  it('refuses a draft on what the editor does not open, and on an original PDF', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const stored = readdirSync(dir).length;
    for (const [content, name] of [[Buffer.from('busta'), 'atto.pdf.p7m'], [Buffer.from('x'), 'atto.tsd'], [Buffer.from('x'), 'atto.m7m'], [Buffer.from('x'), 'foto.jpg'], [Buffer.from('PK'), 'archivio.zip']] as const) {
      const doc = await upload(api, practice.code, content, name);
      const res = await save(api, doc.id, WORD);
      expect({ name, status: res.status, error: res.body.error }).toEqual({ name, status: 409, error: 'document_not_editable' });
    }
    const original = await upload(api, practice.code, PDF, `${CANARY}.pdf`);
    const refused = await save(api, original.id, PDF);
    expect([refused.status, refused.body.error, refused.body.copy]).toEqual([409, 'document_original', null]);
    expect(JSON.stringify(refused.body)).not.toContain(CANARY);
    expect(await prisma.workDocumentDraft.count()).toBe(0);
    // No file was written for any of them: only the six documents' own.
    expect(readdirSync(dir)).toHaveLength(stored + 6);
  });

  it('refuses a save that is not valid before anything is stored', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    const stored = readdirSync(dir).length;
    expect((await save(api, doc.id, WORD, SESSION_A, 2)).status).toBe(400);
    expect((await save(api, doc.id, WORD, SESSION_A, 0)).status).toBe(400);
    expect((await save(api, doc.id, WORD, 'non-un-uuid')).status).toBe(400);
    expect((await multipart(api, 'put', `/documents/${doc.id}/draft`, { session: SESSION_A, seq: '1', base: '1', estraneo: 'x' }, { content: WORD, name: 'a.docx' })).status).toBe(400);
    expect((await multipart(api, 'put', `/documents/${doc.id}/draft`, { session: SESSION_A, seq: '1', base: '1' })).body.error).toBe('document_empty');
    expect((await multipart(api, 'put', `/documents/${doc.id}/draft`, { session: SESSION_A, seq: '1', base: '1' }, { content: Buffer.alloc(0), name: 'vuoto.docx' })).status).toBe(400);
    // Declared too large: refused before it is read, and no event says so (a draft is no import).
    await api.get('/status');
    const large = await request(app).put(`/api/work/documents/${doc.id}/draft`).set(authHeader(api.user)).set('Content-Type', 'multipart/form-data; boundary=x').set('Content-Length', String(200 * 1024 * 1024)).send('');
    expect([large.status, large.body.error]).toEqual([413, 'document_too_large']);
    expect((await events(api)).filter((event) => event.type === 'document_version_added')).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(stored);
    expect(await prisma.workDocumentDraft.count()).toBe(0);
  });

  it('answers 404 for a draft of another register, on every route', async () => {
    const api = await lawyer();
    const other = await lawyer('un-altro');
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, doc.id, WORD)).status).toBe(200);
    expect((await save(other, doc.id, WORD)).status).toBe(404);
    expect((await other.get(`/documents/${doc.id}/editing`)).status).toBe(404);
    expect((await other.get(`/documents/${doc.id}/editing/content`)).status).toBe(404);
    expect((await other.post(`/documents/${doc.id}/draft/hold`, { session: SESSION_A })).status).toBe(404);
    expect((await other.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-close' })).status).toBe(404);
    expect((await other.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}`)).status).toBe(404);
    expect((await other.post(`/documents/${doc.id}/annotated-copy`, { number: 1 })).status).toBe(404);
    expect(await prisma.workDocumentDraft.count()).toBe(1);
  });

  it('holds a draft for one session at a time, and frees it when the hold expired', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    // No draft yet: nothing to hold.
    expect((await api.post(`/documents/${doc.id}/draft/hold`, { session: SESSION_A })).body).toEqual({ heldUntil: null });
    expect((await save(api, doc.id, Buffer.from('uno'), SESSION_A)).status).toBe(200);
    const held = await draftRow(doc.id);
    expect(held!.heldUntil.getTime() - Date.now()).toBeGreaterThan(110_000);
    expect(held!.heldUntil.getTime() - Date.now()).toBeLessThanOrEqual(120_000);
    // Another session opens it read-only, and cannot save, hold or commit; the hold's own session renews.
    expect((await api.get(`/documents/${doc.id}/editing`)).body).toMatchObject({ from: 'draft', readOnly: true, heldBy: 'other-session' });
    const refused = await save(api, doc.id, Buffer.from('due'), SESSION_B);
    expect([refused.status, refused.body.error]).toEqual([409, 'document_held']);
    expect((await api.post(`/documents/${doc.id}/draft/hold`, { session: SESSION_B })).body.error).toBe('document_held');
    expect((await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_B, seq: next(), version: 1, source: 'editor-close' })).body.error).toBe('document_held');
    expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_B}&seq=${next()}`)).body.error).toBe('document_held');
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('uno'));
    await prisma.workDocumentDraft.update({ where: { documentId: doc.id }, data: { heldUntil: new Date(Date.now() + 5000) } });
    const renewed = await api.post(`/documents/${doc.id}/draft/hold`, { session: SESSION_A });
    expect(renewed.status).toBe(200);
    expect(new Date(renewed.body.heldUntil).getTime() - Date.now()).toBeGreaterThan(110_000);
    // After it expired it is nobody's: editing opens it, and the first save by another session takes it.
    await expire(doc.id);
    const opened = (await api.get(`/documents/${doc.id}/editing`)).body;
    expect(opened).toMatchObject({ from: 'draft', readOnly: false, heldBy: null, draft: (await draftRow(doc.id))!.id });
    // It names the draft it opened: it goes on with that text, and no version is made of it.
    expect((await save(api, doc.id, Buffer.from('tre'), SESSION_B, 1, 'atto.docx', { draft: opened.draft })).status).toBe(200);
    expect(await prisma.workDocumentVersion.count({ where: { documentId: doc.id } })).toBe(1);
    expect(await draftRow(doc.id)).toMatchObject({ session: SESSION_B, baseNumber: 1 });
    // The session that came back after it was taken gets `document_held`, and keeps nothing of its own on the store.
    const stored = readdirSync(dir).length;
    const late = await save(api, doc.id, Buffer.from('quattro'), SESSION_A);
    expect([late.status, late.body.error]).toEqual([409, 'document_held']);
    expect(readdirSync(dir)).toHaveLength(stored);
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('tre'));
  });

  it('keeps a draft out of every log, event and refusal: nothing of its name, its text or its note', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, `${CANARY} atto.docx`, { folder: `${CANARY}/Atti` });
    const before = JSON.stringify(await changesOf('document', practice.code));
    const eventsBefore = (await events(api)).length;
    const saved = await save(api, doc.id, Buffer.from(`${CANARY} bozza`), SESSION_A, 1, `${CANARY} bozza.docx`);
    expect(saved.status).toBe(200);
    await api.post(`/documents/${doc.id}/draft/hold`, { session: SESSION_A });
    await api.get(`/documents/${doc.id}/editing`);
    // A draft's save is no change of the document: nothing logged, no event recorded.
    expect(JSON.stringify(await changesOf('document', practice.code))).toBe(before);
    expect(await prisma.workChange.count({ where: { entity: { contains: 'draft' } } })).toBe(0);
    const held = await save(api, doc.id, Buffer.from(`${CANARY} altra`), SESSION_B, 1, `${CANARY} altra.docx`);
    expect(JSON.stringify(held.body)).not.toContain(CANARY);
    const committed = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, note: `${CANARY} nota`, source: 'editor-manual' });
    expect(committed.status).toBe(201);
    const after = await events(api);
    // The commit is a new version, recorded as one: counts and closed names.
    expect(after.slice(eventsBefore).map((event) => event.type)).toEqual(['document_version_added']);
    expect(JSON.stringify(after)).not.toContain(CANARY);
    expect(JSON.stringify(await prisma.workChange.findMany())).not.toContain(CANARY);
    // The refusals of a missing draft, a stale version and an unknown session.
    const none = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 2, source: 'editor-close' });
    expect([none.status, none.body.error]).toEqual([409, 'document_draft_missing']);
    expect(JSON.stringify(none.body)).not.toContain(CANARY);
  });

  it('makes a version of the draft under its own id: the file re-sealed, the draft and its file gone, one transaction', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, `${CANARY} atto.docx`);
    const text = Buffer.from(`${CANARY} seconda stesura`);
    expect((await save(api, doc.id, text, SESSION_A, 1, `${CANARY} seconda.docx`)).status).toBe(200);
    const draft = (await draftRow(doc.id))!;
    // A stale document version, and a session that does not hold it: nothing is made.
    expect((await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 9, source: 'editor-close' })).body.error).toBe('version_conflict');
    expect(await prisma.workDocumentVersion.count({ where: { documentId: doc.id } })).toBe(1);
    const res = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, note: '  Dopo la riunione  ', source: 'editor-manual' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: doc.id, currentVersion: 2, version: 2, size: text.length, name: `${CANARY} atto.docx` });
    expect(res.body.versions[0]).toMatchObject({ number: 2, fileName: `${CANARY} seconda.docx`, note: 'Dopo la riunione', source: 'editor-manual', baseNumber: 1, signature: null });
    expect(res.body.versions[1]).toMatchObject({ number: 1, source: null, baseNumber: null });
    expect(await draftRow(doc.id)).toBeNull();
    const rows = await prisma.workDocumentVersion.findMany({ where: { documentId: doc.id }, orderBy: { number: 'asc' } });
    expect(rows[1].id).not.toBe(draft.id);
    expect(rows[1].sha256).toBe(hash(text));
    expect(readdirSync(dir)).toContain(rows[1].id);
    expect(readdirSync(dir)).not.toContain(draft.id);
    expect((await download(api, `/documents/${doc.id}/content`)).body).toEqual(text);
    expect((await download(api, `/documents/${doc.id}/content?number=1`)).body).toEqual(WORD);
    for (const name of readdirSync(dir)) expect(readFileSync(path.join(dir, name)).includes(CANARY)).toBe(false);
    // The editor opens the version now; a commit with no draft is refused.
    expect((await api.get(`/documents/${doc.id}/editing`)).body).toMatchObject({ from: 'version', number: 2 });
    const again = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 2, source: 'editor-close' });
    expect([again.status, again.body.error]).toEqual([409, 'document_draft_missing']);
    // Logged as a new version is: the number, never a name or a note.
    const log = await changesOf('document', practice.code);
    expect(log.filter(([field]) => field === 'fileVersion')).toEqual([['fileVersion', null, '1'], ['fileVersion', '1', '2']]);
    expect(await events(api).then((all) => all.filter((event) => event.type === 'document_version_added'))).toEqual([
      expect.objectContaining({ result: 'version_conflict' }),
      expect.objectContaining({ result: 'done', number: 2, note: true, renamed: false }),
      expect.objectContaining({ result: 'document_draft_missing' }),
    ]);
  });

  it('makes a version on top and says «Da v1» when the document moved while it was edited', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, doc.id, Buffer.from('mia modifica'), SESSION_A, 1)).status).toBe(200);
    // Meanwhile a version is uploaded by hand.
    const hand = await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '1' }, { content: Buffer.from('del collega'), name: 'atto.docx' });
    expect(hand.status).toBe(201);
    const closed = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 2, source: 'editor-close' });
    expect(closed.status).toBe(201);
    expect(closed.body.currentVersion).toBe(3);
    expect(closed.body.versions[0]).toMatchObject({ number: 3, note: 'Da v1', source: 'editor-close', baseNumber: 1 });
    expect(closed.body.versions[1]).toMatchObject({ number: 2 });
    expect((await download(api, `/documents/${doc.id}/content?number=2`)).body).toEqual(Buffer.from('del collega'));
    expect((await download(api, `/documents/${doc.id}/content`)).body).toEqual(Buffer.from('mia modifica'));
    // With a note of the lawyer's, it follows.
    expect((await save(api, doc.id, Buffer.from('ancora'), SESSION_A, 3)).status).toBe(200);
    await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '3' }, { content: Buffer.from('un altro'), name: 'atto.docx' });
    const noted = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 4, note: 'rivista', source: 'editor-manual' });
    expect(noted.body.versions[0].note).toBe('Da v3: rivista');
  });

  it('takes the new extension when the editor converted the file (.doc comes back as .docx), the label kept', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, Buffer.from('vecchio formato'), 'Atto di citazione.doc');
    expect((await api.get(`/documents/${doc.id}/editing`)).body.editor).toBe('wordcraft');
    expect((await save(api, doc.id, Buffer.from('nuovo formato'), SESSION_A, 1, 'Atto di citazione.docx')).status).toBe(200);
    const done = await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-close' });
    expect(done.body).toMatchObject({ name: 'Atto di citazione.docx', type: 'word', version: 2 });
    expect(done.body.versions[0].fileName).toBe('Atto di citazione.docx');
    // A document named by its lawyer is not renamed: the name is a label.
    const labelled = await upload(api, practice.code, Buffer.from('vecchio'), 'scansione.doc', { name: 'Procura speciale' });
    await save(api, labelled.id, Buffer.from('nuovo'), SESSION_A, 1, 'scansione.docx');
    expect((await api.post(`/documents/${labelled.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-close' })).body.name).toBe('Procura speciale');
  });

  it('discards a draft: it and its file go, nothing else changes', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}`)).status).toBe(204);
    expect((await save(api, doc.id, Buffer.from('bozza'), SESSION_A)).status).toBe(200);
    const draft = (await draftRow(doc.id))!;
    expect((await api.del(`/documents/${doc.id}/draft`)).status).toBe(400);
    expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}`)).status).toBe(204);
    expect(await draftRow(doc.id)).toBeNull();
    expect(readdirSync(dir)).not.toContain(draft.id);
    const now = (await api.get(`/documents/${doc.id}`)).body;
    expect(now).toMatchObject({ currentVersion: 1, version: 1, copies: [] });
    expect((await download(api, `/documents/${doc.id}/content`)).body).toEqual(WORD);
    expect(await events(api).then((all) => all.map((event) => event.type))).not.toContain('document_deleted');
  });

  it('keeps the draft of a document in the trash, refuses to open it, and removes it with the document for good', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, doc.id, Buffer.from('bozza'))).status).toBe(200);
    const draft = (await draftRow(doc.id))!;
    expect((await api.del(`/documents/${doc.id}?version=1`)).status).toBe(200);
    expect(await draftRow(doc.id)).toMatchObject({ id: draft.id });
    expect(readdirSync(dir)).toContain(draft.id);
    expect((await api.get(`/documents/${doc.id}/editing`)).status).toBe(404);
    expect((await save(api, doc.id, Buffer.from('altra'))).status).toBe(404);
    expect((await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 2, source: 'editor-close' })).status).toBe(404);
    const { recoverDrafts } = await import('../../src/work/documents/recoverDrafts');
    expect(await recoverDrafts(() => undefined)).toBe(0);
    expect(await draftRow(doc.id)).toMatchObject({ id: draft.id });
    // Restored, it opens again with its draft; the next launch makes its version.
    expect((await api.post(`/documents/${doc.id}/restore`, { version: 2 })).status).toBe(200);
    expect((await api.get(`/documents/${doc.id}/editing`)).body).toMatchObject({ from: 'draft' });
    // Deleted for good from the trash: the rows go, and the draft's file with the versions'.
    const versionIds = (await prisma.workDocumentVersion.findMany({ where: { documentId: doc.id } })).map((row) => row.id);
    expect((await api.del(`/documents/${doc.id}?version=3`)).status).toBe(200);
    expect((await api.del(`/documents/${doc.id}/permanent?version=4`)).status).toBe(204);
    expect(await prisma.workDocumentDraft.count()).toBe(0);
    for (const id of [draft.id, ...versionIds]) expect(readdirSync(dir)).not.toContain(id);
  });

  it('turns every draft of a live document into a version at launch, before the sweep, and the sweep leaves an old draft alone', async () => {
    const { recoverDrafts } = await import('../../src/work/documents/recoverDrafts');
    const { sweepOrphanDocuments } = await import('../../src/work/documents/sweep');
    const api = await lawyer();
    const { practice } = await made(api);
    const a = await upload(api, practice.code, WORD, `${CANARY} a.docx`);
    const b = await upload(api, practice.code, WORD, 'b.docx');
    const gone = await upload(api, practice.code, WORD, 'c.docx');
    const original = await upload(api, practice.code, PDF, 'originale.pdf');
    expect((await save(api, a.id, Buffer.from('bozza di a'), SESSION_A)).status).toBe(200);
    expect((await save(api, b.id, Buffer.from('bozza di b'), SESSION_B)).status).toBe(200);
    expect((await save(api, gone.id, Buffer.from('bozza di c'), SESSION_A)).status).toBe(200);
    expect((await api.del(`/documents/${gone.id}?version=1`)).status).toBe(200);
    // A draft of a document that has since become an original PDF is left for the lawyer to discard.
    await prisma.workDocumentDraft.create({
      data: { registerId: (await prisma.workDocument.findUniqueOrThrow({ where: { id: original.id } })).registerId, documentId: original.id, memberId: (await draftRow(a.id))!.memberId, baseNumber: 1, fileName: 'x.pdf', size: 1, sha256: hash(Buffer.from('x')), wrappedKey: Buffer.from([1]), session: SESSION_A, heldUntil: new Date() },
    });
    // Both are old, as after days of a closed app: the sweep never takes a named draft.
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const ids = [(await draftRow(a.id))!.id, (await draftRow(b.id))!.id, (await draftRow(gone.id))!.id];
    for (const id of ids) utimesSync(path.join(dir, id), old, old);
    expect(await sweepOrphanDocuments(() => undefined)).toBe(0);
    for (const id of ids) expect(readdirSync(dir)).toContain(id);
    const lines: string[] = [];
    expect(await recoverDrafts((line) => lines.push(line))).toBe(2);
    expect(lines).toEqual(['work documents: 2 draft(s) saved as versions', 'work documents: 1 draft(s) could not be saved as versions and were left']);
    for (const id of [a.id, b.id]) {
      const detail = (await api.get(`/documents/${id}`)).body;
      expect(detail).toMatchObject({ currentVersion: 2 });
      expect(detail.versions[0]).toMatchObject({ number: 2, source: 'editor-recovered', note: "Salvata alla riapertura dell'app", baseNumber: 1 });
      expect(await draftRow(id)).toBeNull();
    }
    expect((await download(api, `/documents/${a.id}/content`)).body).toEqual(Buffer.from('bozza di a'));
    // The trashed one stays a draft, the file of the original's draft was never there to read.
    expect(await draftRow(gone.id)).not.toBeNull();
    expect(await draftRow(original.id)).not.toBeNull();
    expect(readdirSync(dir)).not.toContain(ids[0]);
    expect(JSON.stringify(lines)).not.toContain(CANARY);
    expect(JSON.stringify(await changesOf('document', practice.code))).not.toContain(CANARY);
  });

  it('runs the recovery before the sweep at launch, behind the same gate', () => {
    const main = readFileSync(path.resolve(__dirname, '../../src/local/main.ts'), 'utf8');
    const recovery = main.indexOf('localDraftRecovery()()');
    const sweep = main.indexOf('localDocumentSweep()()');
    expect(recovery).toBeGreaterThan(0);
    expect(sweep).toBeGreaterThan(recovery);
    expect(main.lastIndexOf('gate.passed.then', recovery)).toBeGreaterThan(0);
    expect(main.indexOf('=> localDocumentSweep()()', recovery)).toBeGreaterThan(recovery);
  });

  it('lets the session that holds a draft open it again (the page reloaded), and no other', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, doc.id, Buffer.from('bozza'), SESSION_A)).status).toBe(200);
    expect((await api.get(`/documents/${doc.id}/editing?session=${SESSION_A}`)).body).toMatchObject({ from: 'draft', readOnly: false, heldBy: null });
    expect((await api.get(`/documents/${doc.id}/editing?session=${SESSION_B}`)).body).toMatchObject({ readOnly: true, heldBy: 'other-session' });
    expect((await api.get(`/documents/${doc.id}/editing?session=nessuna`)).status).toBe(400);
  });

  it('leaves to its editor a draft saved again while the launch was recovering', async () => {
    const { commitFromDraft } = await import('../../src/work/service/documentDrafts');
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, doc.id, Buffer.from('prima'), SESSION_A);
    const listed = (await draftRow(doc.id))!.id;
    await save(api, doc.id, Buffer.from('dopo'), SESSION_A);
    await expect(commitFromDraft(api.user.id, doc.id, { session: null, version: null, source: 'editor-recovered', note: null, draftId: listed })).rejects.toMatchObject({ code: 'version_conflict' });
    expect(await prisma.workDocumentVersion.count({ where: { documentId: doc.id } })).toBe(1);
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('dopo'));
  });

  it('keeps the file an export may be reading until it ends: a save, a commit and a discard go on meanwhile', async () => {
    const { releaseArchiveLock, takeArchiveLock } = await import('../../src/work/archive/lock');
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, doc.id, Buffer.from('uno'), SESSION_A);
    const gone: string[] = [(await draftRow(doc.id))!.id];
    takeArchiveLock();
    try {
      expect((await save(api, doc.id, Buffer.from('due'), SESSION_A)).status).toBe(200);
      gone.push((await draftRow(doc.id))!.id);
      expect((await api.post(`/documents/${doc.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-manual' })).status).toBe(201);
      expect((await save(api, doc.id, Buffer.from('tre'), SESSION_A, 2)).status).toBe(200);
      gone.push((await draftRow(doc.id))!.id);
      expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}`)).status).toBe(204);
      expect(readdirSync(dir)).toEqual(expect.arrayContaining(gone));
    } finally {
      releaseArchiveLock();
    }
    await expect.poll(() => readdirSync(dir).filter((name) => gone.includes(name))).toEqual([]);
  });

  it('keeps the draft as it was when a save cannot be written, and says so', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, doc.id, Buffer.from('salvata'), SESSION_A);
    const draft = (await draftRow(doc.id))!;
    // The store's folder is not writable, as a full or a detached disk.
    process.env.WORK_FILES_DIR = path.join(dir, draft.id, 'non-si-scrive');
    const refused = await save(api, doc.id, Buffer.from('persa?'), SESSION_A);
    process.env.WORK_FILES_DIR = dir;
    expect(refused.status).toBe(503);
    expect(await draftRow(doc.id)).toMatchObject({ id: draft.id, version: draft.version });
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('salvata'));
    expect((await save(api, doc.id, Buffer.from('riprovata'), SESSION_A)).status).toBe(200);
  });

  it('keeps as a version the text of another window, when a session that never saw it takes over', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, doc.id, Buffer.from('testo di A'), SESSION_A)).status).toBe(200);
    await expire(doc.id);
    // B opened version 1 before A saved: it names no draft, and its save puts none of A's text aside unseen.
    const saved = await save(api, doc.id, Buffer.from('testo di B'), SESSION_B);
    expect(saved.status).toBe(200);
    expect(saved.body.document.versions[0]).toMatchObject({ number: 2, source: 'editor-recovered', note: 'Bozza salvata prima di una modifica successiva' });
    expect((await download(api, `/documents/${doc.id}/content?number=2`)).body).toEqual(Buffer.from('testo di A'));
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('testo di B'));
    // Nor is another's draft thrown away without naming it.
    await expire(doc.id);
    expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}`)).body.error).toBe('document_held');
    expect((await api.del(`/documents/${doc.id}/draft?session=${SESSION_A}&seq=${next()}&draft=${(await draftRow(doc.id))!.id}`)).status).toBe(204);
  });

  it('refuses a save that arrives after a later one, after the commit or after the discard: no old text comes back', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    const session = randomUUID();
    const at = (seq: number, text: string, base = 1) => multipart(api, 'put', `/documents/${doc.id}/draft`, { session, seq: String(seq), base: String(base) }, { content: Buffer.from(text), name: 'atto.docx' });
    expect((await at(2, 'nuovo')).status).toBe(200);
    expect((await at(1, 'vecchio')).body.error).toBe('document_draft_superseded');
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('nuovo'));
    expect((await api.post(`/documents/${doc.id}/draft/commit`, { session, seq: 4, version: 1, source: 'editor-manual' })).status).toBe(201);
    expect((await at(3, 'vecchio')).body.error).toBe('document_draft_superseded');
    expect(await draftRow(doc.id)).toBeNull();
    // A discard with no draft yet, the first save still on its way.
    expect((await api.del(`/documents/${doc.id}/draft?session=${session}&seq=6`)).status).toBe(204);
    expect((await at(5, 'scartato', 2)).body.error).toBe('document_draft_superseded');
    expect(await draftRow(doc.id)).toBeNull();
    // Truly at once: whatever order they finish in, the discard wins over the save sent before it.
    const [, discarded] = await Promise.all([at(7, 'scartato', 2), api.del(`/documents/${doc.id}/draft?session=${session}&seq=8`)]);
    expect(discarded.status === 204 || discarded.body.error === 'document_draft_superseded').toBe(true);
    if (discarded.status === 204) expect(await draftRow(doc.id)).toBeNull();
  });

  it('makes a version of the draft before a file of another kind goes over the document, which stays on top untouched', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    for (const [name, content] of [['depositato.pdf', PDF], ['atto.docx.p7m', Buffer.from('busta')]] as const) {
      const doc = await upload(api, practice.code, WORD, 'atto.docx');
      expect((await save(api, doc.id, Buffer.from('scritto e non chiuso'))).status).toBe(200);
      const res = await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '1' }, { content, name });
      expect(res.status).toBe(201);
      expect(res.body.versions.map((version: { number: number; source: string | null }) => [version.number, version.source])).toEqual([[3, null], [2, 'editor-recovered'], [1, null]]);
      expect((await download(api, `/documents/${doc.id}/content?number=2`)).body).toEqual(Buffer.from('scritto e non chiuso'));
      expect((await download(api, `/documents/${doc.id}/content`)).body).toEqual(content);
      expect(await draftRow(doc.id)).toBeNull();
    }
    // A stale upload changes nothing, the draft included; one of the same kind leaves the draft where it is.
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, doc.id, Buffer.from('bozza'));
    expect((await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '9' }, { content: PDF, name: 'a.pdf' })).status).toBe(409);
    expect((await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '1' }, { content: WORD, name: 'b.docx' })).status).toBe(201);
    expect(await draftRow(doc.id)).not.toBeNull();
    expect((await api.get(`/documents/${doc.id}`)).body.currentVersion).toBe(2);
  });

  it('keeps the last save answered, too, when the editor saves while the other file is being uploaded', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const big = Buffer.concat([PDF, Buffer.alloc(40 * 1024 * 1024, 32)]);
    for (let round = 0; round < 3; round += 1) {
      const doc = await upload(api, practice.code, WORD, 'atto.docx');
      expect((await save(api, doc.id, Buffer.from('salvataggio 0'))).status).toBe(200);
      let done = false;
      let answered = 0;
      const typing = (async () => {
        for (let n = 1; !done; n += 1) {
          if ((await save(api, doc.id, Buffer.from(`salvataggio ${n}`))).status !== 200) return;
          answered = n;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      })();
      const uploaded = await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '1' }, { content: big, name: 'depositato.pdf' });
      done = true;
      await typing;
      const texts = await Promise.all((await api.get(`/documents/${doc.id}`)).body.versions.map(async (version: { number: number }) => ((await download(api, `/documents/${doc.id}/content?number=${version.number}`)).body as Buffer).subarray(0, 40).toString()));
      const draft = await draftRow(doc.id);
      if (uploaded.status === 201) {
        expect(draft).toBeNull();
        expect(texts).toContain(`salvataggio ${answered}`);
        expect(texts[0]).toContain('%PDF');
      } else {
        // Overtaken again and again: refused, and the draft goes on.
        expect(uploaded.status).toBe(409);
        expect((await api.get(`/documents/${doc.id}/editing`)).body.from).toBe('draft');
      }
    }
  });

  it('does not let a draft whose file is lost stop an upload, nor drop one the disk only refuses to read now', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const lost = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, lost.id, Buffer.from('bozza'));
    rmSync(path.join(dir, (await draftRow(lost.id))!.id));
    expect((await multipart(api, 'post', `/documents/${lost.id}/versions`, { version: '1' }, { content: PDF, name: 'a.pdf' })).status).toBe(201);
    expect(await draftRow(lost.id)).toBeNull();
    expect((await multipart(api, 'post', `/documents/${lost.id}/versions`, { version: '2' }, { content: Buffer.from('busta'), name: 'a.pdf.p7m' })).status).toBe(201);
    // A folder where the file was: a read error that is not «not there».
    const doc = await upload(api, practice.code, WORD, 'atto.docx');
    await save(api, doc.id, Buffer.from('testo di A'), SESSION_A);
    const { id } = (await draftRow(doc.id))!;
    const file = path.join(dir, id);
    const sealed = readFileSync(file);
    rmSync(file);
    mkdirSync(file);
    await expire(doc.id);
    expect((await save(api, doc.id, Buffer.from('testo di B'), SESSION_B)).status).toBe(503);
    expect((await multipart(api, 'post', `/documents/${doc.id}/versions`, { version: '1' }, { content: PDF, name: 'a.pdf' })).status).toBe(503);
    rmSync(file, { recursive: true });
    writeFileSync(file, sealed);
    expect((await draftRow(doc.id))!.id).toBe(id);
    expect((await download(api, `/documents/${doc.id}/editing/content`)).body).toEqual(Buffer.from('testo di A'));
  });

  it('refuses a draft of another kind than its document, which would lock it out of its editor', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const word = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await save(api, word.id, PDF, SESSION_A, 1, 'atto.docx')).body.error).toBe('document_not_editable');
    const original = await upload(api, practice.code, PDF, 'atto.pdf');
    const copy = (await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body;
    expect((await save(api, copy.id, Buffer.from('qualsiasi'), SESSION_A, 1, 'blob')).body.error).toBe('document_not_editable');
    expect(await draftRow(copy.id)).toBeNull();
  });

  it('frees a hold written before the clock went back, and gives a converted draft its new extension', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const doc = await upload(api, practice.code, Buffer.from('vecchio formato'), 'Atto.doc');
    expect((await save(api, doc.id, Buffer.from('convertito'), SESSION_A, 1, 'Atto.docx')).status).toBe(200);
    expect((await download(api, `/documents/${doc.id}/editing/content`)).headers['content-disposition']).toContain('Atto.docx');
    await prisma.workDocumentDraft.update({ where: { documentId: doc.id }, data: { heldUntil: new Date(Date.now() + 3 * 60 * 60 * 1000) } });
    expect((await api.get(`/documents/${doc.id}/editing`)).body).toMatchObject({ readOnly: false, heldBy: null });
  });

  // --- Originals ------------------------------------------------------------------------------------------------------

  it("makes a PDF's annotated copy: version 1 is the original's exact bytes, under its own id, once", async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const event = (await api.post('/events', { proceeding: proceeding.code, type: 'hearing', title: 'Prima udienza', date: '2027-03-10' })).body;
    const original = await upload(api, practice.code, PDF, `${CANARY}.pdf`, { folder: 'Atti di causa', proceeding: proceeding.code, event: event.code });
    const made1 = await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 });
    expect(made1.status).toBe(201);
    expect(made1.body).toMatchObject({
      name: `${CANARY} (annotato).pdf`, folder: 'Atti di causa', type: 'pdf', madeBy: 'annotations', currentVersion: 1, version: 1,
      practice: { code: practice.code }, proceeding: { code: proceeding.code }, event: { code: event.code }, copyOf: { id: original.id, number: 1, state: 'live' }, copies: [], actType: null,
    });
    expect(made1.body.versions).toHaveLength(1);
    expect(made1.body.versions[0]).toMatchObject({ number: 1, source: 'copy', baseNumber: 1, signature: null });
    const copyVersion = (await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: made1.body.id } }));
    const originalVersion = (await prisma.workDocumentVersion.findFirstOrThrow({ where: { documentId: original.id } }));
    expect(copyVersion.id).not.toBe(originalVersion.id);
    expect(copyVersion.sha256).toBe(originalVersion.sha256);
    expect(readdirSync(dir)).toEqual(expect.arrayContaining([copyVersion.id, originalVersion.id]));
    expect((await download(api, `/documents/${made1.body.id}/content`)).body).toEqual(PDF);
    expect((await download(api, `/documents/${original.id}/content`)).body).toEqual(PDF);
    // The original lists its copy; the copy opens with its own editor, and the original read-only beside it.
    expect((await api.get(`/documents/${original.id}`)).body.copies).toEqual([{ id: made1.body.id, number: 1, madeBy: 'annotations', trashed: false }]);
    expect((await api.get(`/documents/${original.id}/editing`)).body).toMatchObject({ editor: 'pdfcraft', readOnly: true, from: 'version', number: 1, copy: { id: made1.body.id, number: 1, trashed: false } });
    expect((await api.get(`/documents/${made1.body.id}/editing`)).body).toMatchObject({ editor: 'pdfcraft', readOnly: false, copy: null });
    // A second open finds the copy: the same document, 200.
    const second = await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 });
    expect([second.status, second.body.id]).toEqual([200, made1.body.id]);
    expect(await prisma.workDocument.count({ where: { copyOfId: original.id } })).toBe(1);
    // It is logged as a document is made, by its practice's code: the number, never a name.
    expect(JSON.stringify(await changesOf('document', practice.code))).not.toContain(CANARY);
    expect(await changesOf('document', practice.code)).toContainEqual(['madeBy', null, 'annotations']);
    // The list tells a copy from its original.
    const page = (await api.get(`/documents?practice=${practice.code}`)).body.documents;
    expect(page.find((d: { id: string }) => d.id === made1.body.id)).toMatchObject({ madeBy: 'annotations', copyOf: { id: original.id, number: 1, state: 'live' } });
    expect(page.find((d: { id: string }) => d.id === original.id)).toMatchObject({ madeBy: null, copyOf: null });
  });

  it('makes one copy of two requests at once, and refuses what is no PDF to annotate', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const original = await upload(api, practice.code, PDF, 'atto.pdf');
    const stored = readdirSync(dir).length;
    const [one, two] = await Promise.all([api.post(`/documents/${original.id}/annotated-copy`, { number: 1 }), api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })]);
    expect([one.status, two.status].sort()).toEqual([200, 201]);
    expect(one.body.id).toBe(two.body.id);
    expect(await prisma.workDocument.count({ where: { copyOfId: original.id } })).toBe(1);
    // No stray file: the copy's own, and no more.
    expect(readdirSync(dir)).toHaveLength(stored + 1);
    expect((await api.post(`/documents/${original.id}/annotated-copy`, { number: 2 })).status).toBe(400);
    expect((await api.post(`/documents/${original.id}/annotated-copy`, { number: 0 })).status).toBe(400);
    expect((await api.post(`/documents/${original.id}/annotated-copy`, { number: 1, estraneo: 1 })).status).toBe(400);
    expect((await api.post(`/documents/${original.id}/annotated-copy`, {})).status).toBe(400);
    const word = await upload(api, practice.code, WORD, 'atto.docx');
    expect((await api.post(`/documents/${word.id}/annotated-copy`, { number: 1 })).body.error).toBe('document_not_editable');
    // A copy is annotated where it is: it has no copy of its own.
    expect((await api.post(`/documents/${one.body.id}/annotated-copy`, { number: 1 })).body.error).toBe('document_not_editable');
    expect(await prisma.workDocument.count()).toBe(3);
  });

  it('makes a copy for each version of the original, the newer one beside the older', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const original = await upload(api, practice.code, PDF, 'atto.pdf');
    const first = (await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body;
    const newer = Buffer.from('%PDF-1.7\nnuova\n%%EOF\n', 'latin1');
    await multipart(api, 'post', `/documents/${original.id}/versions`, { version: '1' }, { content: newer, name: 'atto.pdf' });
    // The original's current version has no copy yet; the old copy still says which version it annotates.
    expect((await api.get(`/documents/${original.id}/editing`)).body).toMatchObject({ number: 2, copy: null });
    const second = await api.post(`/documents/${original.id}/annotated-copy`, { number: 2 });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.id);
    expect((await download(api, `/documents/${second.body.id}/content`)).body).toEqual(newer);
    expect((await api.get(`/documents/${original.id}`)).body.copies.map((copy: { number: number }) => copy.number).sort()).toEqual([1, 2]);
    expect((await api.get(`/documents/${original.id}/editing`)).body.copy).toMatchObject({ id: second.body.id, number: 2 });
  });

  it('refuses a draft on the original and names its copy; the copy is edited, and discarding it leaves version 1', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const original = await upload(api, practice.code, PDF, `${CANARY}.pdf`);
    const copy = (await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body;
    const refused = await save(api, original.id, PDF);
    expect([refused.status, refused.body.error, refused.body.copy]).toEqual([409, 'document_original', { id: copy.id, number: 1, trashed: false }]);
    expect(JSON.stringify(refused.body)).not.toContain(CANARY);
    expect((await api.post(`/documents/${original.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-close' })).body.error).toBe('document_draft_missing');
    // The copy's draft: PdfCraft's save goes there.
    const annotated = Buffer.from(`${PDF.toString('latin1')}% annotazione\n`, 'latin1');
    expect((await save(api, copy.id, annotated, SESSION_A, 1, 'annotato.pdf')).status).toBe(200);
    expect((await api.get(`/documents/${copy.id}/editing`)).body).toMatchObject({ from: 'draft', editor: 'pdfcraft' });
    expect((await api.del(`/documents/${copy.id}/draft?session=${SESSION_A}&seq=${next()}`)).status).toBe(204);
    const afterDiscard = (await api.get(`/documents/${copy.id}`)).body;
    expect(afterDiscard).toMatchObject({ currentVersion: 1 });
    expect((await download(api, `/documents/${copy.id}/content`)).body).toEqual(PDF);
    // Saved and closed: version 2 of the copy; the original is the same, hash for hash, and has one version.
    const originalBefore = (await prisma.workDocumentVersion.findMany({ where: { documentId: original.id } })).map((row) => [row.id, row.sha256, Buffer.from(row.wrappedKey).toString('hex')]);
    expect((await save(api, copy.id, annotated, SESSION_A, 1, 'annotato.pdf')).status).toBe(200);
    const closed = await api.post(`/documents/${copy.id}/draft/commit`, { session: SESSION_A, seq: next(), version: 1, source: 'editor-close' });
    expect(closed.status).toBe(201);
    expect(closed.body.versions[0]).toMatchObject({ number: 2, source: 'editor-close', baseNumber: 1, size: annotated.length });
    expect((await download(api, `/documents/${original.id}/content`)).body).toEqual(PDF);
    expect(hash((await download(api, `/documents/${original.id}/content`)).body)).toBe(hash(PDF));
    expect((await prisma.workDocumentVersion.findMany({ where: { documentId: original.id } })).map((row) => [row.id, row.sha256, Buffer.from(row.wrappedKey).toString('hex')])).toEqual(originalBefore);
    expect((await api.get(`/documents/${original.id}`)).body).toMatchObject({ currentVersion: 1, version: 1 });
    // A PDF the app made from Word is an original too: the editor does not write it.
    await prisma.workDocument.update({ where: { id: original.id }, data: { madeBy: 'pdf' } });
    expect((await save(api, original.id, PDF)).body.error).toBe('document_original');
  });

  it('says a copy is in the trash, will not make another beside it, and finds it again when restored', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const original = await upload(api, practice.code, PDF, 'atto.pdf');
    const copy = (await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body;
    expect((await api.del(`/documents/${copy.id}?version=1`)).status).toBe(200);
    expect((await api.get(`/documents/${original.id}/editing`)).body.copy).toEqual({ id: copy.id, number: 1, trashed: true });
    expect((await api.get(`/documents/${original.id}`)).body.copies).toEqual([{ id: copy.id, number: 1, madeBy: 'annotations', trashed: true }]);
    const refused = await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 });
    expect([refused.status, refused.body.error, refused.body.copy]).toEqual([409, 'document_copy_trashed', { id: copy.id, number: 1, trashed: true }]);
    expect(await prisma.workDocument.count({ where: { copyOfId: original.id } })).toBe(1);
    expect((await save(api, original.id, PDF)).body.copy).toEqual({ id: copy.id, number: 1, trashed: true });
    expect((await api.post(`/documents/${copy.id}/restore`, { version: 2 })).status).toBe(200);
    expect((await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body.id).toBe(copy.id);
  });

  it('keeps the copy when the original is trashed, and says «deleted» once the original is gone for good', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const original = await upload(api, practice.code, PDF, 'atto.pdf');
    const copy = (await api.post(`/documents/${original.id}/annotated-copy`, { number: 1 })).body;
    expect((await api.del(`/documents/${original.id}?version=1`)).status).toBe(200);
    const trashedOriginal = (await api.get(`/documents/${copy.id}`)).body;
    expect(trashedOriginal).toMatchObject({ copyOf: { id: original.id, number: 1, state: 'trashed' } });
    expect((await api.del(`/documents/${original.id}/permanent?version=${(await prisma.workDocument.findUniqueOrThrow({ where: { id: original.id } })).version}`)).status).toBe(204);
    expect((await api.get(`/documents/${copy.id}`)).body).toMatchObject({ copyOf: { id: original.id, number: 1, state: 'deleted' } });
    // The copy is a document of its own: edited as such.
    expect((await save(api, copy.id, PDF, SESSION_A, 1, 'a.pdf')).status).toBe(200);
  });

  // --- The kind of act ------------------------------------------------------------------------------------------------

  it('chooses the kind of act on the document, and the editing answers the limit from the proceeding\'s value', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api, {}, { valueCents: 10_000_000 });
    const doc = await upload(api, practice.code, WORD, 'atto.docx', { proceeding: proceeding.code });
    // None chosen: nothing shown.
    expect((await api.get(`/documents/${doc.id}`)).body.actType).toBeNull();
    expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toBeNull();
    let version = doc.version as number;
    const kinds: Array<[string, number]> = [['atto-introduttivo', 80000], ['memoria', 50000], ['note-127-ter', 10000]];
    for (const [actType, characters] of kinds) {
      const patched = await api.patch(`/documents/${doc.id}`, { actType, version });
      expect(patched.status).toBe(200);
      expect(patched.body.actType).toBe(actType);
      version = patched.body.version;
      expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toEqual({ actType, characters, applies: 'yes' });
    }
    // The value of the proceeding gives `applies`; nothing is blocked: a save still goes through.
    const patchValue = async (change: Record<string, unknown>) => {
      const current = (await api.get(`/proceedings/${proceeding.code}`)).body;
      const res = await api.patch(`/proceedings/${proceeding.code}`, { ...change, version: current.version });
      expect(res.status).toBe(200);
    };
    await patchValue({ valueCents: 50_000_000 });
    expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toMatchObject({ applies: 'no' });
    await patchValue({ valueCents: 49_999_999 });
    expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toMatchObject({ applies: 'yes' });
    await patchValue({ valueIndeterminable: true });
    expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toMatchObject({ applies: 'unknown' });
    await patchValue({ valueCents: null, valueIndeterminable: false });
    expect((await api.get(`/documents/${doc.id}/editing`)).body.limit).toMatchObject({ applies: 'unknown' });
    expect((await save(api, doc.id, Buffer.alloc(200_000, 97))).status).toBe(200);
    // No proceeding: unknown. Then none again.
    const free = await upload(api, practice.code, WORD, 'libero.docx');
    const typed = await api.patch(`/documents/${free.id}`, { actType: 'memoria', version: free.version });
    expect((await api.get(`/documents/${free.id}/editing`)).body.limit).toEqual({ actType: 'memoria', characters: 50000, applies: 'unknown' });
    expect((await api.patch(`/documents/${free.id}`, { actType: null, version: typed.body.version })).body.actType).toBeNull();
    expect((await api.get(`/documents/${free.id}/editing`)).body.limit).toBeNull();
    // A kind that is none of the three is refused, and nothing is guessed from the name.
    expect((await api.patch(`/documents/${free.id}`, { actType: 'sentenza', version: 3 })).status).toBe(400);
    const named = await upload(api, practice.code, WORD, 'Note scritte ex art. 127-ter.docx');
    expect((await api.get(`/documents/${named.id}/editing`)).body.limit).toBeNull();
    // The change log says the kind, and the event the field.
    expect((await changesOf('document', practice.code)).filter(([field]) => field === 'actType').slice(0, 2)).toEqual([['actType', null, 'atto-introduttivo'], ['actType', 'atto-introduttivo', 'memoria']]);
    expect(await events(api).then((all) => all.filter((event) => event.type === 'document_updated').slice(0, 1))).toEqual([expect.objectContaining({ result: 'done', fields: ['actType'] })]);
  });
});
