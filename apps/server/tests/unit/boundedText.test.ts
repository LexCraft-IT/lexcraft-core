import { crc32, deflateRawSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLessonText } from '../../src/lingo/courseFormat';
import { DOCX_MIME, ODT_MIME, PDF_READING_MS, extractText, textToDocx } from '../../src/pratica/docText';
import { DEADLINE_MS, readFileText } from '../../src/pratica/textThread';

/**
 * A text or a file a user sends is read in a time that follows its length, and away from the thread that answers
 * everyone. The texts read from ordinary files are pinned character by character: notes are anchored on them.
 */

/** A ZIP of one deflated entry. */
function zip(name: string, text: string): Buffer {
  const body = Buffer.from(text);
  const data = deflateRawSync(body);
  const file = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(body), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(file.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(crc32(body), 16);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt32LE(body.length, 24);
  entry.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(entry.length + file.length, 12);
  end.writeUInt32LE(30 + file.length + data.length, 16);
  return Buffer.concat([local, file, data, entry, file, end]);
}
const docx = (body: string) => zip('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
const odt = (body: string) => zip('content.xml', `<office:document><office:styles>no</office:styles><office:body>${body}</office:body></office:document>`);

describe('the text of ordinary files, character by character', () => {
  it('Word: runs, tabs, breaks, entities, a «>» inside an attribute', () => {
    const text = extractText(docx(
      '<w:p w:rsidR="1"><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs><w:pStyle w:val="a>b"/></w:pPr><w:r><w:t xml:space="preserve">Perch&#233; a &lt; b </w:t><w:tab/><w:t>&amp; c</w:t></w:r></w:p>'
      + '<w:p/><w:p><w:r><w:t>riga</w:t><w:br w:type="page"/><w:t>due  </w:t></w:r></w:p>'), DOCX_MIME);
    expect(text).toBe('Perché a < b \t& c\n\nriga\ndue');
  });
  it('OpenDocument: paragraphs, headings, spaces, spans, a «>» inside an attribute', () => {
    const text = extractText(odt(
      '<text:h text:outline-level="1">Titolo</text:h><text:p text:style-name="P>1">a<text:s text:c="3"/>b<text:tab/>c<text:line-break/><text:span>d</text:span><text:s/></text:p><text:p/><text:p>fine</text:p>'), ODT_MIME);
    // As it has always been read: a «>» in an attribute ends the tag there.
    expect(text).toBe('Titolo\n1">a   b\tc\nd\n\nfine');
  });
  it('OpenDocument: a tag goes once, and a «<» that opens none stays', () => {
    // Dropping the tags is one reading: what is left when they go is not read again as a tag.
    expect(extractText(odt('<text:p>a<<b>c>d < e<!-- <i>x</i> --></text:p>'), ODT_MIME)).toBe('a<c>d < e<!-- x -->');
  });
  it('plain text: blanks before a line break go, the others stay', () => {
    expect(extractText(Buffer.from('a \t \r\n  b  c\n\n\n\nd\t'), 'text/plain')).toBe('a\n  b  c\n\nd');
  });
});

describe('the time follows the length', () => {
  // Generous for a loaded runner; before, each of these took minutes or never ended.
  const LIMIT_MS = 5_000;
  const N = 2_000_000;
  it.each([
    ['blanks', () => extractText(Buffer.from(`a${' '.repeat(N)}b`), 'text/plain')],
    ['open tags, OpenDocument', () => extractText(odt('<'.repeat(N)), ODT_MIME)],
    ['paragraphs never closed, OpenDocument', () => extractText(odt('<text:p '.repeat(N / 8)), ODT_MIME)],
    ['paragraphs never closed, Word', () => extractText(docx('<w:p '.repeat(N / 5)), DOCX_MIME)],
    ['runs never closed, Word', () => extractText(docx('<w:t '.repeat(N / 5)), DOCX_MIME)],
    ['a lesson of brackets', () => checkLessonText('['.repeat(N))],
    ['a lesson of links never closed', () => checkLessonText('[]('.repeat(N / 3))],
  ])('%s', (_name, read) => {
    const from = performance.now();
    read();
    expect(performance.now() - from).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('a few bytes that stand for many spaces are refused past a ceiling', () => {
    expect(extractText(odt('<text:s text:c="1000"/>'.repeat(9_000)), ODT_MIME)).toBe('');
    expect(extractText(odt('<text:s text:c="1000"/>'.repeat(10_001)), ODT_MIME)).toBeNull();
  });
});

describe('the lesson\'s links', () => {
  it.each([
    ['[a](#c1) e [b](#c2)', { ok: true, markers: ['c1', 'c2'] }],
    ['[a[b](#c1)', { ok: true, markers: ['c1'] }],
    ['[a]\n(#c1)', { ok: true, markers: [] }],
    ['[x] [a](#c1)!', { ok: true, markers: ['c1'] }],
    ['![a](#c1)', { ok: false }],
    ['[a](#c1)![b](#c2)', { ok: false }],
    ['[a](http://x)', { ok: false }],
    ['[ ](#c1)', { ok: false }],
    ['[a](#c1', { ok: false }],
    ['[a][b]', { ok: false }],
  ])('%j', (text, expected) => expect(checkLessonText(text)).toMatchObject(expected));
});

describe('the thread that reads an uploaded file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'file-text-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const worker = (name: string, code: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, code);
    return file;
  };
  const answers = 'const { parentPort } = require("node:worker_threads"); parentPort.postMessage({ text: Object.keys(process.env).join(","), motivo: null })';

  type Options = Parameters<typeof readFileText>[3];
  let people = 0;
  /** Each call by another person, unless one is named. */
  const read = (content: Buffer, mime: string, options?: Options, person = `person-${(people += 1)}`) => readFileText(person, async () => content, mime, options);

  it('leaves a long PDF the time to give the pages it read', () => {
    expect(DEADLINE_MS).toBeGreaterThanOrEqual(PDF_READING_MS + 20_000);
  });
  it('one person has at most three files in hand, and the others are still served', async () => {
    const file = worker('slow.cjs', `setTimeout(() => { ${answers} }, 60)`);
    const hers = Array.from({ length: 5 }, () => read(Buffer.from('x'), 'text/plain', { worker: file }, 'one'));
    const his = read(Buffer.from('x'), 'text/plain', { worker: file }, 'another');
    expect((await Promise.allSettled(hers)).map((one) => one.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'rejected']);
    expect((await his).motivo).toBeNull();
    expect((await read(Buffer.from('x'), 'text/plain', { worker: file }, 'one')).motivo).toBeNull();
  }, 20_000);
  it('a file that cannot be loaded gives its place back', async () => {
    const file = worker('fine.cjs', answers);
    for (let i = 0; i < 6; i += 1) await expect(readFileText('two', () => Promise.reject(new Error('gone')), 'text/plain', { worker: file })).rejects.toThrow('gone');
    expect((await read(Buffer.from('x'), 'text/plain', { worker: file }, 'two')).motivo).toBeNull();
  });
  it('without its compiled worker reads on the spot, and says why a file has no text', async () => {
    expect(await read(textToDocx('Primo\nSecondo'), DOCX_MIME)).toEqual({ text: 'Primo\nSecondo', motivo: null });
    expect(await read(Buffer.from('no'), DOCX_MIME)).toEqual({ text: null, motivo: 'Il file non si legge: è danneggiato o non è un documento valido.' });
  });
  it('is stopped when it takes too long or crashes, and holds none of the server\'s settings', async () => {
    const heavy = { text: null, motivo: 'Il testo non si estrae: il file è troppo pesante o complesso.' };
    expect(await read(Buffer.from('x'), 'text/plain', { worker: worker('spins.cjs', 'for (;;) {}'), deadlineMs: 200 })).toEqual(heavy);
    expect(await read(Buffer.from('x'), 'text/plain', { worker: worker('crashes.cjs', 'throw new Error("Rossi")') })).toEqual(heavy);
    expect(await read(Buffer.from('x'), 'text/plain', { worker: worker('answers.cjs', answers) })).toEqual({ text: '', motivo: null });
  });
  // Real buffers, which the thread's own limit does not count. Before the tests that say what the memory is: the least
  // they say would stay. Linux, as in production: elsewhere the process's memory does not follow what it holds.
  it.skipIf(process.platform !== 'linux')('measures the memory that is really taken', async () => {
    const MB = 1024 * 1024;
    const grows = `const held = []; const timer = setInterval(() => { held.push(Buffer.alloc(${20 * MB}, 1)); if (held.length === 100) { clearInterval(timer); ${answers} } }, 30)`;
    const light = read(Buffer.from('x'), 'text/plain', { worker: worker('light.cjs', `setTimeout(() => { ${answers} }, 2500)`), maxGrowth: 300 * MB });
    expect((await read(Buffer.from('x'), 'text/plain', { worker: worker('grows.cjs', grows), maxGrowth: 300 * MB })).text).toBeNull();
    expect((await light).motivo).toBeNull();
  });
  describe('the memory of the whole process', () => {
    const heavy = { text: null, motivo: 'Il testo non si estrae: il file è troppo pesante o complesso.' };
    const MB = 1024 * 1024;
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const x = Buffer.from('x');
    const after = (ms: number) => ({ worker: worker(`after-${ms}.cjs`, `setTimeout(() => { ${answers} }, ${ms})`) });
    const holds = () => ({ worker: worker('holds.cjs', `const held = Buffer.alloc(${100 * MB}, 1); setInterval(() => held.length, 1000)`) });
    // The process's memory as the test says, in MB: what the system gives back, and when, differs from one to another.
    let used = 10;
    beforeEach(async () => {
      await pause(200); // the thread of the test before is gone, and its measure with it
      used = 10;
      vi.spyOn(process.memoryUsage, 'rss').mockImplementation(() => used * MB);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it('stops the heaviest reading, and what it leaves behind is not held against the other', async () => {
      const light = read(x, 'text/plain', after(1200));
      const heaviest = read(x, 'text/plain', holds());
      await pause(500);
      used = 2000;
      expect(await heaviest).toEqual(heavy);
      used = 500;
      await pause(200);
      used = 1400;
      expect((await light).motivo).toBeNull();
      expect(console.warn).toHaveBeenCalledTimes(1);
    });
    it('stops every reading when it cannot tell which', async () => {
      const threads = Worker.prototype as unknown as { getHeapStatistics?: unknown };
      const own = threads.getHeapStatistics;
      threads.getHeapStatistics = undefined;
      try {
        const both = [read(x, 'text/plain', after(5000)), read(x, 'text/plain', holds())];
        await pause(100);
        used = 2000;
        expect(await Promise.all(both)).toEqual([heavy, heavy]);
      } finally {
        threads.getHeapStatistics = own;
      }
    });
    it('counts what earlier files left behind, past what is tolerated', async () => {
      await read(x, 'text/plain', after(1));
      await pause(200);
      used = 1000;
      const next = read(x, 'text/plain', holds());
      await pause(300);
      used = 1800; // 800 MB more than at its start: allowed alone, not over what was left
      expect(await next).toEqual(heavy);
    });
    it('still reads large files when the server itself has grown', async () => {
      await read(x, 'text/plain', after(1));
      await pause(200);
      used = 3000;
      const large = read(x, 'text/plain', after(400));
      await pause(100);
      used = 3700; // about what two real files of 22 and 27 MB take, one beside the other
      expect((await large).motivo).toBeNull();
    });
  });

  it('tells the caller to try again when too many are waiting, then goes on', async () => {
    const file = worker('later.cjs', `setTimeout(() => { ${answers} }, 30)`);
    const all = await Promise.allSettled(Array.from({ length: 25 }, () => read(Buffer.from('x'), 'text/plain', { worker: file })));
    expect(all.filter((one) => one.status === 'fulfilled')).toHaveLength(22);
    expect(all.filter((one) => one.status === 'rejected').map((one) => (one as PromiseRejectedResult).reason.statusCode)).toEqual([503, 503, 503]);
    expect((await read(Buffer.from('x'), 'text/plain', { worker: file })).motivo).toBeNull();
  }, 20_000);
});
