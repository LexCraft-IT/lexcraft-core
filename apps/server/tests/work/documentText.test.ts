import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { textToDocx } from '../../src/pratica/docText';
import { readDocumentText } from '../../src/work/documents/text';
import { parseDocumentText } from '../../src/work/documents/textParse';
import { TEXT_PART, textPart } from '../../src/work/service/documents';
import { app, authHeader, lawyer, made, onLocalFile, request } from './support';

/**
 * A document's text for the lawyer's AI application (G-716, spec 2026-12-08-desktop-local-mcp-design §4): what is
 * read, the thread that reads it, and the route. Invented text.
 */

/** A one-page PDF with a line of text, or with none (a scan has no text either). */
function pdf(line: string | null): Buffer {
  const stream = line === null ? '' : `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

describe('the text of a file, read from its bytes', () => {
  it('a PDF page by page, a Word file, a plain text file', async () => {
    expect((await parseDocumentText(pdf('Atto di citazione'), false)).text).toBe('[pagina 1]\nAtto di citazione');
    expect(await parseDocumentText(textToDocx('Primo\nSecondo'), false)).toEqual({ text: 'Primo\nSecondo', reason: null });
    expect(await parseDocumentText(Buffer.from('perché\r\nsì'), true)).toEqual({ text: 'perché\nsì', reason: null });
  });

  it('says why there is none, and never trusts the name alone', async () => {
    for (const [file, plainText, why] of [
      [pdf(null), false, /scansione/],
      [Buffer.from('%PDF-1.7 rotto'), false, /danneggiato/],
      [PNG, false, /immagine/],
      // A picture named `.txt`, and bytes that are not text.
      [PNG, true, /immagine/],
      [Buffer.from([0x41, 0x00, 0x42]), true, /UTF-8/],
      [Buffer.from([0xe8, 0x20, 0x41]), true, /UTF-8/],
      [Buffer.from('<script>1</script>'), false, /non si estrae: solo PDF/],
      [Buffer.from('  \n'), true, /non contiene testo/],
    ] as const) {
      const result = await parseDocumentText(file, plainText);
      expect(result.text).toBeNull();
      expect(result.reason).toMatch(why);
    }
  });

  it('a part never ends inside a character, and the parts are the whole text', () => {
    const text = `${'a'.repeat(TEXT_PART - 1)}😀${'b'.repeat(10)}`;
    expect(textPart(text, 1)).toBe('a'.repeat(TEXT_PART - 1));
    expect(textPart(text, 1) + textPart(text, 2)).toBe(text);
  });
});

describe('the thread that reads it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'document-text-'));
  const worker = path.join(dir, 'document-text.cjs');
  beforeAll(async () => {
    // As scripts/build-local.mjs bundles it: pdf.js inside a bundle finds its own worker only because it is handed it.
    await build({ entryPoints: [path.join(__dirname, '../../src/work/documents/textWorker.ts')], bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile: worker, logLevel: 'silent' });
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a PDF and a Word file from its bundle', async () => {
    expect((await readDocumentText(pdf('Comparsa di risposta'), false, { worker })).text).toBe('[pagina 1]\nComparsa di risposta');
    expect((await readDocumentText(textToDocx('Memoria'), false, { worker })).text).toBe('Memoria');
  });

  it('is stopped when it takes too long, when it crashes and when it takes too much memory; the next file is read', async () => {
    const make = (name: string, code: string) => {
      const file = path.join(dir, name);
      writeFileSync(file, code);
      return file;
    };
    const spins = make('spins.cjs', 'for (;;) {}');
    const crashes = make('crashes.cjs', 'throw new Error("Rossi")');
    const eats = make('eats.cjs', 'const all = []; for (;;) all.push(new Array(1e5).fill(1.5));');
    for (const bad of [spins, crashes, eats]) {
      expect(await readDocumentText(Buffer.from('x'), false, { worker: bad, deadlineMs: bad === spins ? 200 : 20_000 })).toEqual({ text: null, reason: 'Il testo non si estrae: il file è troppo pesante o complesso.' });
    }
    expect((await readDocumentText(textToDocx('Dopo'), false, { worker })).text).toBe('Dopo');
  }, 40_000);

  it('holds none of the server\'s settings', async () => {
    const tells = path.join(dir, 'tells.cjs');
    writeFileSync(tells, 'require("node:worker_threads").parentPort.postMessage({ text: Object.keys(process.env).join(","), reason: null })');
    process.env.LEXCRAFT_TEST_SECRET = 'x';
    expect((await readDocumentText(Buffer.from('x'), false, { worker: tells })).text).toBe('');
    delete process.env.LEXCRAFT_TEST_SECRET;
  });
});

describe.skipIf(!onLocalFile)('GET /documents/:id/text', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'work-files-text-'));
    process.env.WORK_FILES_DIR = dir;
    process.env.WORK_FILES_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    delete process.env.WORK_FILES_DIR;
    delete process.env.WORK_FILES_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers a part at a time, of the current version or of one named; a document in the trash is not read', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const long = `${'a'.repeat(TEXT_PART)}fine`;
    const imported = await request(app).post('/api/work/documents').set(authHeader(api.user)).field('practice', practice.code).attach('file', Buffer.from('prima versione'), 'nota.txt');
    expect(imported.status).toBe(201);
    const id = imported.body.id as string;
    const second = await request(app).post(`/api/work/documents/${id}/versions`).set(authHeader(api.user)).field('version', String(imported.body.version)).attach('file', Buffer.from(long), 'nota.txt');
    expect(second.status).toBe(201);
    const read = (query = '') => api.get(`/documents/${id}/text${query}`);

    const first = await read();
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toEqual({ id, name: 'nota.txt', number: 2, part: 1, parts: 2, text: 'a'.repeat(TEXT_PART), reason: null });
    expect((await read('?part=2')).body.text).toBe('fine');
    expect((await read('?number=1')).body).toMatchObject({ number: 1, parts: 1, text: 'prima versione' });
    for (const bad of ['?part=3', '?part=0', '?number=9', '?number=x']) expect((await read(bad)).status, bad).toBe(400);

    const other = await lawyer('un-altro');
    expect((await other.get(`/documents/${id}/text`)).status).toBe(404);
    expect((await request(app).delete(`/api/work/documents/${id}?version=${second.body.version}`).set(authHeader(api.user))).status).toBe(200);
    expect((await read()).status).toBe(404);
  });
});
