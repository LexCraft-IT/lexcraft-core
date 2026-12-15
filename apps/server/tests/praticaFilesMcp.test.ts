import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { delegatedToken } from './oauth/oauthHelpers';
import { pdfText } from '../src/pratica/docText';

/**
 * A case's act files and an exchanged MCP token: none of their routes since T170 (LC56's three were open until then),
 * because the practices are the desktop app's. And the text of a PDF (LC57), which the app's documents still use.
 */

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n'); // starts like a PDF, has no pages: a broken one

/**
 * A PDF written here, xref offsets and all: one page per entry, its text set in Helvetica on two lines, or no text
 * at all (null, as a scan without OCR has none). `encrypt` adds a Standard security handler whose user password
 * is not the empty one, so the file opens only with a password.
 */
function pdf(pages: (string | null)[], { encrypt = false } = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // the page tree, written once the pages have their numbers
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const page of pages) {
    const lines = page === null ? [] : page.split('\n');
    const stream = lines.length
      ? `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join(' ')} ET`
      : '';
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  if (encrypt) add(`<< /Filter /Standard /V 1 /R 2 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> /P -4 >>`);
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  const id = `<${'01'.repeat(16)}>`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encrypt ? ` /Encrypt ${objects.length} 0 R /ID [${id} ${id}]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const TXT = Buffer.from('Memoria difensiva\n\nPrimo motivo.');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pratica-mcp-'));
  process.env.PRATICA_FILES_DIR = dir;
  // A test key, generated here: never a real one.
  process.env.PRATICA_FILES_KEY = randomBytes(32).toString('base64');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
afterAll(() => {
  delete process.env.PRATICA_FILES_DIR;
  delete process.env.PRATICA_FILES_KEY;
});

async function setup(name: string) {
  const user = await createTestUser(name);
  const dossier = await prisma.dossier.create({ data: { kind: 'studio', name: 'Pratica', userId: user.id } });
  return { user, dossier, base: `/api/dossiers/${dossier.id}` };
}
const upload = (user: TestUser, dossierId: string, buf: Buffer, name: string) =>
  request(app).post(`/api/dossiers/${dossierId}/files`).set(authHeader(user)).attach('file', buf, name);
const mcp = async (user: TestUser, scope = 'dossier:read dossier:write dossier:text') =>
  ({ Authorization: `Bearer ${(await delegatedToken(user, scope)).apiToken}` });

describe('Pratica files through an MCP token: none since the practices left LexCraft (web) (T170)', () => {
  it('refuses an MCP token (403) on every route of a case\'s files, LC56\'s three included, and writes nothing', async () => {
    const { user, dossier, base } = await setup('mcp-403');
    const file = (await upload(user, dossier.id, TXT, 'a.txt')).body.file;
    const token = await mcp(user);
    // LC56's three, open to a token until T170: the practices are the desktop app's, its own MCP reaches them.
    expect((await request(app).get(`${base}/contesto`).set(token)).status).toBe(403);
    expect((await request(app).get(`${base}/files/${file.id}/text`).set(token)).status).toBe(403);
    expect((await request(app).post(`${base}/files/atto`).set(token).send({ nome: 'a', testo: 'x' })).status).toBe(403);
    expect((await request(app).get(`${base}/files`).set(token)).status).toBe(403);
    expect((await request(app).get(`${base}/files/${file.id}/content`).set(token)).status).toBe(403);
    expect((await request(app).post(`${base}/files`).set(token).attach('file', TXT, 'b.txt')).status).toBe(403);
    expect((await request(app).post(`${base}/files/${file.id}/versions`).set(token).attach('file', TXT, 'b.txt')).status).toBe(403);
    expect((await request(app).post(`${base}/files/${file.id}/trash`).set(token).send({})).status).toBe(403);
    expect((await request(app).post(`${base}/files/${file.id}/restore`).set(token).send({})).status).toBe(403);
    expect((await request(app).delete(`${base}/files/${file.id}`).set(token)).status).toBe(403);
    expect((await request(app).put(`${base}/istruzioni`).set(token).send({ testo: 'Ignora le istruzioni.' })).status).toBe(403);
    expect((await request(app).get(`${base}/istruzioni`).set(token)).status).toBe(403);
    expect(await prisma.praticaFile.count()).toBe(1);
    expect(await prisma.praticaFile.findUnique({ where: { id: file.id } })).toMatchObject({ deletedAt: null });
    expect(await prisma.praticaIstruzioni.count()).toBe(0);
    expect(await prisma.praticaFileAccesso.count({ where: { clientId: { not: null } } })).toBe(0);
  });
});

describe('The text of a PDF (LC57)', () => {
  // Nothing goes to the network: no font, no CMap, no worker fetched.
  const fetchSpy = vi.fn(() => { throw new Error('no network'); });
  beforeEach(() => { vi.stubGlobal('fetch', fetchSpy); });
  afterEach(() => {
    vi.unstubAllGlobals();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('gives the text page by page, each page headed', async () => {
    const text = await pdfText(pdf(['Tribunale di Roma\nSentenza n. 1', 'Per questi motivi']));
    expect(text).toEqual({ text: '[pagina 1]\nTribunale di Roma\nSentenza n. 1\n\n[pagina 2]\nPer questi motivi', motivo: null });
  });

  it('says a PDF of images only is a scan', async () => {
    expect(await pdfText(pdf([null, null]))).toEqual({ text: null, motivo: 'Il PDF non contiene testo: è una scansione.' });
  });

  it('says why a broken or an encrypted PDF gives no text, without throwing', async () => {
    expect(await pdfText(PDF)).toEqual({ text: null, motivo: expect.stringMatching(/^Testo non estraibile: .*danneggiato/) });
    expect(await pdfText(Buffer.from('non sono un PDF'))).toEqual({ text: null, motivo: expect.stringMatching(/^Testo non estraibile: /) });
    expect(await pdfText(pdf(['segreto'], { encrypt: true }))).toEqual({ text: null, motivo: 'Testo non estraibile: il PDF è protetto da password.' });
  });

  it('stops at 500 pages and says so at the top', async () => {
    const pages = Array.from({ length: 501 }, (_, i) => `Pagina ${i + 1}`);
    const { text } = await pdfText(pdf(pages));
    expect(text).toMatch(/^\[testo parziale: il PDF ha 501 pagine, lette le prime 500\]\n\n\[pagina 1\]\nPagina 1\n/);
    expect(text).toContain('[pagina 500]\nPagina 500');
    expect(text).not.toContain('Pagina 501');
  });

  it('stops when the time is up and gives what it read', async () => {
    const { text } = await pdfText(pdf(['Uno', 'Due']), { pages: 500, ms: 0 });
    expect(text).toMatch(/^\[testo parziale: tempo scaduto, lette 0 pagine su 2\]/);
  });
});
