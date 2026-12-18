import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../noDatabase';
import { AesZipReader, AesZipWriter, ZipFormatError, ZipIntegrityError, ZipPasswordError, isSafeEntryName } from '../../src/work/archive/aesZip';

/**
 * The encrypted zip of «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md, «Encryption»). Pure: runs in the
 * server job too. The archives in fixtures/aesZip/ are [PROVA] data, no client's: three written by pyzipper 0.4.0 (AES-256
 * deflated and stored, AES-128 stored, a zip in clear), read here; and `lexcraft-aes256.zip`, written by this writer with
 * fixed salts, which pyzipper read back (MAC checked) when it was made: the writer must still write it byte for byte.
 * To make them again: `fixtures/aesZip/README.md`.
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'aesZip');
const PASSWORD = 'prova-cavallo-batteria-graffetta';
const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const LEGGIMI = Buffer.from('Archivio di prova [PROVA]: nessun dato vero.\nàèéìòù €\n', 'utf8');
const RIGHE = Buffer.from('[PROVA] riga ripetuta\n'.repeat(400), 'utf8');
/** 10,000 bytes that do not compress (a SHA-256 chain from «prova»): past 4 KB, so the counter's second byte turns. */
const CASUALE = (() => {
  const parts: Buffer[] = [];
  let hash = Buffer.from('prova');
  for (let length = 0; length < 10_000; length += 32) parts.push((hash = createHash('sha256').update(hash).digest()));
  return Buffer.concat(parts).subarray(0, 10_000);
})();

/** Deterministic «random» bytes: a counter. Only for the stored archive. */
function counter(): (bytes: number) => Buffer {
  let next = 0;
  return (bytes) => Buffer.from(Array.from({ length: bytes }, () => next++ & 0xff));
}

async function writeGolden(file: string, forceZip64 = false): Promise<void> {
  const when = new Date(2026, 11, 18, 10, 0, 0);
  const writer = await AesZipWriter.create(file, PASSWORD, { random: counter(), forceZip64 });
  // Stored, not deflated: zlib's output differs between Node's versions (24 in CI, 26 here), so a deflated entry's bytes
  // could not be compared. Deflated entries are read back by the reader and by the three tools when recorded.
  await writer.add('LEGGIMI.txt', LEGGIMI, { compress: false, modified: when });
  await writer.add('documenti/P-001/D-001-v1.txt', RIGHE, { compress: false, modified: when });
  await writer.add('documenti/P-001/D-002-v1.bin', Buffer.from(Array.from({ length: 2048 }, (_, i) => i & 0xff)), { compress: false, modified: when });
  await writer.add('vuoto.txt', '', { compress: false, modified: when });
  await writer.add('documenti/P-001/D-003-v1.bin', CASUALE, { compress: false, modified: when });
  await writer.close();
}

async function readAll(file: string, password = PASSWORD, strict = false): Promise<Record<string, Buffer>> {
  const reader = await AesZipReader.open(file, password, { strict });
  try {
    const out: Record<string, Buffer> = {};
    for (const entry of reader.entries) out[entry.name] = await reader.read(entry, 10_000_000);
    return out;
  } finally {
    await reader.close();
  }
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'aeszip-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('reading archives other tools wrote', () => {
  it('reads AES-256 entries written by pyzipper, deflated and stored', async () => {
    const files = await readAll(path.join(FIXTURES, 'pyzipper-aes256.zip'));
    expect(Object.keys(files)).toEqual(['LEGGIMI.txt', 'documenti/P-001/D-001-v1.txt', 'vuoto.txt', 'documenti/P-001/D-002-v1.bin']);
    expect(files['LEGGIMI.txt'].equals(LEGGIMI)).toBe(true);
    expect(files['documenti/P-001/D-001-v1.txt'].equals(RIGHE)).toBe(true);
    expect(files['vuoto.txt'].length).toBe(0);
    expect(sha(files['documenti/P-001/D-002-v1.bin'])).toBe(sha(Buffer.from(Array.from({ length: 2048 }, (_, i) => i & 0xff))));
  });

  it('reads what 7-Zip 23.01 and bsdtar 3.5.3 (libarchive) wrote: AE-2 and AE-1 with data descriptors, past 4 KB', async () => {
    for (const [file, version] of [['sevenzip-aes256.zip', 2], ['bsdtar-aes256.zip', 1]] as const) {
      const reader = await AesZipReader.open(path.join(FIXTURES, file), PASSWORD, { strict: true });
      expect(reader.entries.map((entry) => entry.aes?.version)).toContain(version);
      await reader.close();
      const files = await readAll(path.join(FIXTURES, file), PASSWORD, true);
      expect(files['LEGGIMI.txt'].equals(LEGGIMI), file).toBe(true);
      expect(files['documenti/P-001/D-001-v1.txt'].equals(RIGHE), file).toBe(true);
      expect(sha(files['documenti/P-001/D-003-v1.bin']), file).toBe('9c858163a93c12c742dd01989eef2357737a86ba98c3db5646fe3b228a0fded7');
    }
  });

  it('reads AES-128 and a zip in clear', async () => {
    expect((await readAll(path.join(FIXTURES, 'pyzipper-aes128.zip')))['LEGGIMI.txt'].equals(LEGGIMI)).toBe(true);
    const clear = await readAll(path.join(FIXTURES, 'clear.zip'), '');
    expect(clear['documenti/P-001/D-001-v1.txt'].equals(RIGHE)).toBe(true);
  });

  it('tells a wrong password before reading anything', async () => {
    const reader = await AesZipReader.open(path.join(FIXTURES, 'pyzipper-aes256.zip'), 'non-è-questa');
    try {
      expect(await reader.checkPassword()).toBe(false);
      await expect(reader.read(reader.entries[0], 1_000)).rejects.toBeInstanceOf(ZipPasswordError);
    } finally {
      await reader.close();
    }
  });
});

describe('the writer', () => {
  it('still writes, byte for byte, the archives 7-Zip, pyzipper and bsdtar opened (one with the Zip64 records)', async () => {
    for (const [name, zip64] of [['lexcraft-aes256.zip', false], ['lexcraft-zip64.zip', true]] as const) {
      const file = path.join(dir, name);
      await writeGolden(file, zip64);
      // To record them again (then open them with the three tools before committing them: fixtures/aesZip/README.md).
      if (process.env.AESZIP_RECORD === '1') await writeFile(path.join(FIXTURES, name), await readFile(file));
      expect(sha(await readFile(file)), name).toBe(sha(await readFile(path.join(FIXTURES, name))));
      expect((await readAll(file, PASSWORD, true))['documenti/P-001/D-003-v1.bin'].equals(CASUALE)).toBe(true);
    }
  });

  it('can only be aborted once an entry has failed half-way', async () => {
    const file = path.join(dir, 'failed.zip');
    const writer = await AesZipWriter.create(file, PASSWORD);
    await writer.add('a.txt', 'a');
    async function* broken(): AsyncGenerator<Buffer> {
      yield Buffer.from('inizio');
      throw new Error('[PROVA] file illeggibile');
    }
    await expect(writer.add('b.txt', broken())).rejects.toThrow('illeggibile');
    await expect(writer.add('c.txt', 'c')).rejects.toThrow('aborted');
    await expect(writer.close()).rejects.toThrow('aborted');
    await writer.abort();
    await expect(stat(file)).rejects.toThrow();
  });

  it('writes a date past 2107 as the last the format holds', async () => {
    const file = path.join(dir, 'future.zip');
    const writer = await AesZipWriter.create(file, PASSWORD);
    await writer.add('a.txt', 'a', { modified: new Date(2110, 0, 1) });
    await writer.close();
    expect((await readAll(file))['a.txt'].toString()).toBe('a');
  });

  it('writes what its reader reads back, with the password checked and AE-2 entries', async () => {
    const file = path.join(dir, 'round.zip');
    const writer = await AesZipWriter.create(file, 'una frase lunga di prova');
    async function* parts(): AsyncGenerator<Buffer> {
      for (let i = 0; i < 40; i++) yield Buffer.alloc(100_003, i);
    }
    await writer.add('grande.bin', parts());
    await writer.add('documenti/P-002/D-001-v3.pdf', Buffer.alloc(70_000, 3), { compress: false });
    await writer.add('nome è accentato.txt', 'àèìòù');
    await writer.close();
    const reader = await AesZipReader.open(file, 'una frase lunga di prova');
    try {
      expect(await reader.checkPassword()).toBe(true);
      expect(reader.entries.map((entry) => [entry.name, entry.size, entry.method, entry.aes])).toEqual([
        ['grande.bin', 4_000_120, 8, { version: 2, strength: 3 }],
        ['documenti/P-002/D-001-v3.pdf', 70_000, 0, { version: 2, strength: 3 }],
        ['nome è accentato.txt', 10, 8, { version: 2, strength: 3 }],
      ]);
      let total = 0;
      for await (const chunk of reader.stream(reader.entries[0])) total += chunk.length;
      expect(total).toBe(4_000_120);
      expect((await reader.read(reader.entries[2], 100)).toString('utf8')).toBe('àèìòù');
    } finally {
      await reader.close();
    }
    // Nothing of the contents is in clear in the file; the names are, as in any zip.
    const raw = await readFile(file);
    expect(raw.includes(Buffer.from('àèìòù'))).toBe(false);
    expect(raw.includes(Buffer.from('documenti/P-002/D-001-v3.pdf'))).toBe(true);
  });

  it('writes the Zip64 records an archive past 4 GB needs, and reads them back', async () => {
    // pyzipper and bsdtar read this archive too (checked when the option was written).
    const file = path.join(dir, 'zip64.zip');
    const writer = await AesZipWriter.create(file, PASSWORD, { forceZip64: true });
    await writer.add('a.txt', 'primo [PROVA]');
    await writer.add('b/c.txt', RIGHE);
    await writer.close();
    const raw = await readFile(file);
    expect(raw.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);
    expect(raw.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07]))).toBe(true);
    const files = await readAll(file);
    expect(files['a.txt'].toString('utf8')).toBe('primo [PROVA]');
    expect(files['b/c.txt'].equals(RIGHE)).toBe(true);
  });

  it('creates a new file only, private, and removes it when aborted', async () => {
    const sub = await mkdtemp(path.join(dir, 'abort-'));
    const writer = await AesZipWriter.create(path.join(sub, 'a.zip'), 'x'.repeat(16));
    await writer.add('a.txt', 'a');
    expect(await readdir(sub)).toEqual(['a.zip']);
    if (process.platform !== 'win32') expect((await stat(path.join(sub, 'a.zip'))).mode & 0o077).toBe(0);
    await writer.abort();
    expect(await readdir(sub)).toEqual([]);
    await writeFile(path.join(sub, 'there.zip'), 'già qui');
    await expect(AesZipWriter.create(path.join(sub, 'there.zip'), 'x'.repeat(16))).rejects.toThrow();
    expect(await readFile(path.join(sub, 'there.zip'), 'utf8')).toBe('già qui');
  });

  it('refuses unsafe or repeated names, and an empty password', async () => {
    for (const name of ['', '/assoluto', '../fuori', 'a//b', 'a/./b', 'a\\b', 'C:x', 'a\u0000b', 'a/']) expect(isSafeEntryName(name)).toBe(false);
    expect(isSafeEntryName('documenti/P-001/atti/A-001-v1.pdf')).toBe(true);
    await expect(AesZipWriter.create(path.join(dir, 'empty.zip'), '')).rejects.toThrow();
    const writer = await AesZipWriter.create(path.join(dir, 'names.zip'), 'x'.repeat(16));
    await writer.add('a.txt', 'a');
    await expect(writer.add('a.txt', 'b')).rejects.toThrow('unique');
    await expect(writer.add('../a.txt', 'b')).rejects.toThrow('relative');
    await writer.abort();
  });
});

describe('what the reader refuses', () => {
  it('in strict mode (the import): an entry in clear, a name given twice, an unsafe name', async () => {
    await expect(AesZipReader.open(path.join(FIXTURES, 'clear.zip'), PASSWORD, { strict: true })).rejects.toThrow('in clear');
    const golden = await readFile(path.join(FIXTURES, 'lexcraft-aes256.zip'));
    const renamed = (from: string, to: string): Buffer => {
      expect(to.length).toBe(from.length);
      const copy = Buffer.from(golden);
      for (let at = copy.indexOf(from); at >= 0; at = copy.indexOf(from, at + 1)) copy.write(to, at, 'utf8');
      return copy;
    };
    const dup = path.join(dir, 'dup.zip');
    // One entry renamed onto another's name of the same length.
    await writeFile(dup, renamed('documenti/P-001/D-001-v1.txt', 'documenti/P-001/D-002-v1.bin'));
    await expect(AesZipReader.open(dup, PASSWORD, { strict: true })).rejects.toThrow('twice');
    const slip = path.join(dir, 'slip.zip');
    await writeFile(slip, renamed('vuoto.txt', '../uo.txt'));
    await expect(AesZipReader.open(slip, PASSWORD, { strict: true })).rejects.toThrow('unsafe');
    // Without strict, the same archives open: the caller decides.
    await (await AesZipReader.open(slip, PASSWORD)).close();
  });

  it('a changed byte of the ciphertext: the MAC', async () => {
    const file = path.join(dir, 'tampered.zip');
    const golden = await readFile(path.join(FIXTURES, 'lexcraft-aes256.zip'));
    const copy = Buffer.from(golden);
    // The first entry's data starts after its 30-byte header, its name and its 11-byte extra, then salt (16) and verifier (2).
    copy[30 + 'LEGGIMI.txt'.length + 11 + 18 + 3] ^= 0x01;
    await writeFile(file, copy);
    const reader = await AesZipReader.open(file, PASSWORD);
    try {
      await expect(reader.read(reader.entries[0], 1_000)).rejects.toBeInstanceOf(ZipIntegrityError);
      expect((await reader.read(reader.entries[1], 100_000)).equals(RIGHE)).toBe(true);
    } finally {
      await reader.close();
    }
  });

  it('an AE-1 entry checks its CRC too', async () => {
    // The golden archive's stored entry made AE-1: the vendor version set to 1 in both extra fields, the CRC set in the
    // central directory, first right, then wrong.
    const golden = await readFile(path.join(FIXTURES, 'lexcraft-aes256.zip'));
    const data = Buffer.from(Array.from({ length: 2048 }, (_, i) => i & 0xff));
    const asAe1 = (crc: number): Buffer => {
      const copy = Buffer.from(golden);
      const name = Buffer.from('documenti/P-001/D-002-v1.bin');
      for (let at = copy.indexOf(name); at >= 0; at = copy.indexOf(name, at + 1)) {
        const extra = at + name.length;
        if (copy.readUInt16LE(extra) === 0x9901) copy.writeUInt16LE(1, extra + 4);
        if (copy.readUInt32LE(at - 46) === 0x02014b50) copy.writeUInt32LE(crc, at - 46 + 16);
      }
      return copy;
    };
    const right = path.join(dir, 'ae1.zip');
    await writeFile(right, asAe1(crc32(data)));
    let reader = await AesZipReader.open(right, PASSWORD);
    expect(reader.entries[2].aes).toEqual({ version: 1, strength: 3 });
    expect((await reader.read(reader.entries[2], 10_000)).equals(data)).toBe(true);
    await reader.close();
    const wrong = path.join(dir, 'ae1-wrong.zip');
    await writeFile(wrong, asAe1((crc32(data) ^ 1) >>> 0));
    reader = await AesZipReader.open(wrong, PASSWORD);
    await expect(reader.read(reader.entries[2], 10_000)).rejects.toBeInstanceOf(ZipIntegrityError);
    await reader.close();
  });

  it("an entry encrypted with ZIP's old cipher, a file that is not a zip, an entry larger than asked", async () => {
    const clear = Buffer.from(await readFile(path.join(FIXTURES, 'clear.zip')));
    const central = clear.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    clear.writeUInt16LE(clear.readUInt16LE(central + 8) | 1, central + 8);
    const old = path.join(dir, 'zipcrypto.zip');
    await writeFile(old, clear);
    await expect(AesZipReader.open(old, PASSWORD)).rejects.toBeInstanceOf(ZipFormatError);
    const text = path.join(dir, 'testo.zip');
    await writeFile(text, 'non sono uno zip, ma un testo di prova abbastanza lungo');
    await expect(AesZipReader.open(text, PASSWORD)).rejects.toBeInstanceOf(ZipFormatError);
    const reader = await AesZipReader.open(path.join(FIXTURES, 'lexcraft-aes256.zip'), PASSWORD);
    await expect(reader.read(reader.entries[1], 100)).rejects.toBeInstanceOf(ZipFormatError);
    await reader.close();
  });

  it('an entry whose data inflates past its declared size', async () => {
    // The deflated entry's declared size made smaller in the central directory: the reader stops at the declared size.
    const copy = Buffer.from(await readFile(path.join(FIXTURES, 'lexcraft-aes256.zip')));
    const name = Buffer.from('documenti/P-001/D-001-v1.txt');
    for (let at = copy.indexOf(name); at >= 0; at = copy.indexOf(name, at + 1)) {
      if (copy.readUInt32LE(at - 46) === 0x02014b50) copy.writeUInt32LE(100, at - 46 + 24);
    }
    const file = path.join(dir, 'bomb.zip');
    await writeFile(file, copy);
    const reader = await AesZipReader.open(file, PASSWORD);
    await expect(reader.read(reader.entries[1], 1_000)).rejects.toBeInstanceOf(ZipIntegrityError);
    await reader.close();
  });
});
