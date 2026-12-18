import { createCipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createDeflateRaw, createInflateRaw, crc32 } from 'node:zlib';

/**
 * A zip archive encrypted with a password, in WinZip's AES format (spec `2026-12-17-desktop-export-all-design.md`,
 * «Encryption»): the archive «Esporta tutto» writes and «Importa tutto» reads, which 7-Zip, Keka, WinRAR and The
 * Unarchiver open as well. Written over `node:crypto` and `node:zlib` because no library of the server encrypts a zip
 * (fflate does not). The format, as WinZip documents it (https://www.winzip.com/en/support/aes-encryption/):
 *
 * - every entry is encrypted on its own: compression method 99, an extra field 0x9901 that names the AES strength and
 *   the real method (stored or deflated), and as the entry's data `salt | password verifier (2) | ciphertext | MAC (10)`;
 * - the keys come from PBKDF2-HMAC-SHA1 over the password (UTF-8) and the entry's random salt, 1,000 rounds: the AES
 *   key, then the MAC key, then the two bytes of the verifier;
 * - the cipher is AES in counter mode with a **little-endian** counter that starts at 1 (Node's `aes-*-ctr` counts
 *   big-endian, so the counter blocks are made here and encrypted with ECB);
 * - the MAC is HMAC-SHA1 over the ciphertext, its first 10 bytes;
 * - AE-2 (what this writer makes) stores 0 as the CRC, since the MAC already checks the data; AE-1 stores the CRC too.
 *   The reader takes both, and AES-128, -192 and -256.
 *
 * The names of the entries are not encrypted (no zip encrypts them): whoever has the file reads them. The caller names
 * the entries with codes and numbers, never with a client's name.
 *
 * Neither side ever holds a whole entry or the whole archive in memory: the writer streams each entry into a new file,
 * created exclusively (never through a link already there), and then writes its sizes back into its header; the caller
 * writes it under a temporary name and renames it when complete, so a failed export leaves no half archive. The reader
 * streams an entry out of the file at its offset. An entry
 * larger than 4 GB is refused; an archive past 4 GB, or with more than 65,535 entries, gets the Zip64 records.
 */

/** The file is not a zip this reader can read: no central directory, a part outside the file, a method it does not know. */
export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

/** The password does not open the entry (its verifier differs). */
export class ZipPasswordError extends Error {
  constructor() {
    super('wrong password');
    this.name = 'ZipPasswordError';
  }
}

/** The entry's data was changed or cut: its MAC, its CRC or its size do not match. Nothing read from it may be kept. */
export class ZipIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipIntegrityError';
  }
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_ZIP64_END = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_AES = 0x9901;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const METHOD_AES = 99;
/** Bit 0: encrypted; bit 11: the name is UTF-8. */
const FLAGS = 0x0001 | 0x0800;
/** 5.1, the version that knows AES; the host byte 0 (MS-DOS), as 7-Zip writes it. */
const VERSION_AES = 51;
const VERSION_ZIP64 = 45;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const PBKDF2_ROUNDS = 1000;
const MAC_BYTES = 10;
const VERIFIER_BYTES = 2;
/** The AES strengths of the extra field: 1, 2, 3 for 128, 192, 256 bits. */
const STRENGTHS: Record<number, { keyBytes: number; saltBytes: number }> = {
  1: { keyBytes: 16, saltBytes: 8 },
  2: { keyBytes: 24, saltBytes: 12 },
  3: { keyBytes: 32, saltBytes: 16 },
};
const WRITE_STRENGTH = 3;
/** An entry's data may not pass 4 GB less the encryption's own bytes: the archive has no Zip64 sizes. */
export const MAX_ENTRY_BYTES = MAX32 - 1024;
const READ_SLICE = 64 * 1024;
/** What a central directory may hold before the reader refuses it: far above any archive LexCraft writes. */
const MAX_CENTRAL_BYTES = 64 * 1024 * 1024;

interface Keys {
  aes: Buffer;
  mac: Buffer;
  verifier: Buffer;
}

function deriveKeys(password: string, salt: Buffer, keyBytes: number): Keys {
  const all = pbkdf2Sync(Buffer.from(password.normalize('NFC'), 'utf8'), salt, PBKDF2_ROUNDS, keyBytes * 2 + VERIFIER_BYTES, 'sha1');
  return { aes: all.subarray(0, keyBytes), mac: all.subarray(keyBytes, keyBytes * 2), verifier: all.subarray(keyBytes * 2) };
}

/**
 * AES in counter mode as WinZip uses it: the counter is the whole 16-byte block read as a little-endian number, from 1.
 * XOR is its own inverse, so one class encrypts and decrypts. The keystream left over from one chunk serves the next.
 */
class LittleEndianCtr {
  private readonly ecb;
  private readonly counter = Buffer.alloc(16);
  private stream = Buffer.alloc(0);
  private used = 0;

  constructor(key: Buffer) {
    this.ecb = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
    this.ecb.setAutoPadding(false);
  }

  private increment(): void {
    for (let i = 0; i < 16; i++) {
      this.counter[i] = (this.counter[i] + 1) & 0xff;
      if (this.counter[i] !== 0) return;
    }
  }

  private refill(bytes: number): void {
    const blocks = Math.max(1, Math.ceil(bytes / 16));
    const plain = Buffer.allocUnsafe(blocks * 16);
    for (let b = 0; b < blocks; b++) {
      this.increment();
      this.counter.copy(plain, b * 16);
    }
    this.stream = this.ecb.update(plain);
    this.used = 0;
  }

  process(data: Uint8Array): Buffer {
    const out = Buffer.allocUnsafe(data.length);
    let done = 0;
    while (done < data.length) {
      if (this.used === this.stream.length) this.refill(Math.min(data.length - done, READ_SLICE));
      const n = Math.min(data.length - done, this.stream.length - this.used);
      for (let i = 0; i < n; i++) out[done + i] = data[done + i] ^ this.stream[this.used + i];
      done += n;
      this.used += n;
    }
    return out;
  }
}

/** A day and a time as MS-DOS writes them, in local time (as every zip tool reads them); 1980 is the floor. */
function dosDateTime(when: Date): { time: number; date: number } {
  // The format holds the years 1980 to 2107.
  if (when.getFullYear() > 2107) when = new Date(2107, 11, 31, 23, 59, 58);
  const year = Math.max(1980, when.getFullYear());
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  };
}

/** A name the writer accepts: relative, `/` between parts, no empty, `.` or `..` part, nothing a file system would refuse. */
export function isSafeEntryName(name: string): boolean {
  if (name.length === 0 || Buffer.byteLength(name, 'utf8') > 1024) return false;
  if (/[\\\0:*?"<>|]/.test(name) || /[\u0000-\u001f]/.test(name)) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

interface WrittenEntry {
  name: Buffer;
  method: number;
  time: number;
  date: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export interface AddOptions {
  /** Deflate the entry (the default). Off for what is already compressed: a PDF, a .docx, a picture. */
  compress?: boolean;
  /** The entry's date in the archive; now when not given. */
  modified?: Date;
}

export interface WriterOptions {
  /** Where the salts come from; only a test passes another, to compare bytes with a stored archive. */
  random?: (bytes: number) => Buffer;
  /** Write the Zip64 records and offsets however small the archive: only a test, which cannot write 4 GB, passes it. */
  forceZip64?: boolean;
}

/** The content of an entry: bytes, a text (written as UTF-8), or a stream of bytes. */
export type EntrySource = Uint8Array | string | AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

function toIterable(source: EntrySource): AsyncIterable<Uint8Array> | Iterable<Uint8Array> {
  if (typeof source === 'string') return [Buffer.from(source, 'utf8')];
  if (source instanceof Uint8Array) return [source];
  return source;
}

/**
 * Writes an encrypted archive into a new file at `path` (mode 600; refused if anything is there). One entry at a time:
 * `add` resolves when the entry is wholly in the file. `abort()` removes the file; a writer that throws should be aborted.
 */
export class AesZipWriter {
  private position = 0;
  private readonly entries: WrittenEntry[] = [];
  private readonly names = new Set<string>();
  private closed = false;
  private busy = false;
  /** An entry failed half-way: its header is in the file, so nothing but `abort()` may follow. */
  private failed = false;

  private constructor(
    private readonly file: FileHandle,
    private readonly path: string,
    private readonly password: string,
    private readonly random: (bytes: number) => Buffer,
    private readonly forceZip64: boolean,
  ) {}

  static async create(path: string, password: string, options: WriterOptions = {}): Promise<AesZipWriter> {
    if (password.length === 0) throw new Error('an archive needs a password');
    const file = await open(path, 'wx', 0o600);
    return new AesZipWriter(file, path, password, options.random ?? randomBytes, options.forceZip64 === true);
  }

  private async write(data: Uint8Array): Promise<void> {
    let done = 0;
    while (done < data.length) {
      const { bytesWritten } = await this.file.write(data, done, data.length - done, this.position);
      done += bytesWritten;
      this.position += bytesWritten;
    }
  }

  async add(name: string, source: EntrySource, options: AddOptions = {}): Promise<void> {
    if (this.closed) throw new Error('the archive is closed');
    if (this.failed) throw new Error('an entry failed: the archive can only be aborted');
    if (this.busy) throw new Error('one entry at a time');
    if (!isSafeEntryName(name)) throw new Error('an entry name must be relative, with no empty, . or .. part');
    if (this.names.has(name)) throw new Error('an entry name must be unique');
    this.busy = true;
    try {
      this.names.add(name);
      await this.addEntry(name, source, options);
    } catch (error) {
      this.failed = true;
      throw error;
    } finally {
      this.busy = false;
    }
  }

  private async addEntry(name: string, source: EntrySource, options: AddOptions): Promise<void> {
    const method = options.compress === false ? METHOD_STORED : METHOD_DEFLATED;
    const { time, date } = dosDateTime(options.modified ?? new Date());
    const nameBytes = Buffer.from(name, 'utf8');
    const extra = aesExtra(method);
    const offset = this.position;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(SIG_LOCAL, 0);
    header.writeUInt16LE(VERSION_AES, 4);
    header.writeUInt16LE(FLAGS, 6);
    header.writeUInt16LE(METHOD_AES, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(0, 14); // AE-2: no CRC
    // 18 and 22, the sizes, are written back once the entry is in the file.
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(extra.length, 28);
    await this.write(header);
    await this.write(nameBytes);
    await this.write(extra);

    const { saltBytes, keyBytes } = STRENGTHS[WRITE_STRENGTH];
    const salt = this.random(saltBytes);
    const keys = deriveKeys(this.password, salt, keyBytes);
    const ctr = new LittleEndianCtr(keys.aes);
    const mac = createHmac('sha1', keys.mac);
    await this.write(salt);
    await this.write(keys.verifier);

    let size = 0;
    let cipherBytes = 0;
    const sink = async (chunks: AsyncIterable<Uint8Array>): Promise<void> => {
      for await (const chunk of chunks) {
        cipherBytes += chunk.length;
        if (cipherBytes > MAX_ENTRY_BYTES) throw new Error('an entry may not pass 4 GB');
        const encrypted = ctr.process(chunk);
        mac.update(encrypted);
        await this.write(encrypted);
      }
    };
    const counted = async function* (input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): AsyncIterable<Uint8Array> {
      for await (const chunk of input) {
        size += chunk.length;
        if (size > MAX_ENTRY_BYTES) throw new Error('an entry may not pass 4 GB');
        yield chunk;
      }
    };
    if (method === METHOD_DEFLATED) {
      await pipeline(Readable.from(counted(toIterable(source))), createDeflateRaw({ level: 6 }), sink);
    } else {
      await sink(counted(toIterable(source)));
    }
    await this.write(mac.digest().subarray(0, MAC_BYTES));

    const compressedSize = saltBytes + VERIFIER_BYTES + cipherBytes + MAC_BYTES;
    const sizes = Buffer.alloc(8);
    sizes.writeUInt32LE(compressedSize, 0);
    sizes.writeUInt32LE(size, 4);
    await this.file.write(sizes, 0, 8, offset + 18);
    this.entries.push({ name: nameBytes, method, time, date, compressedSize, size, offset });
  }

  /** Writes the central directory and closes the file. */
  async close(): Promise<void> {
    if (this.closed) throw new Error('the archive is closed');
    if (this.failed) throw new Error('an entry failed: the archive can only be aborted');
    if (this.busy) throw new Error('an entry is being written');
    this.closed = true;
    const start = this.position;
    for (const entry of this.entries) await this.write(centralHeader(entry, this.forceZip64));
    const centralSize = this.position - start;
    const needs64 = this.forceZip64 || this.entries.length > MAX16 - 1 || start > MAX32 - 1 || centralSize > MAX32 - 1 || this.position > MAX32 - 1;
    if (needs64) {
      const zip64End = this.position;
      const record = Buffer.alloc(56);
      record.writeUInt32LE(SIG_ZIP64_END, 0);
      record.writeBigUInt64LE(44n, 4); // the record's size after these 12 bytes
      record.writeUInt16LE(VERSION_ZIP64, 12);
      record.writeUInt16LE(VERSION_ZIP64, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(this.entries.length), 24);
      record.writeBigUInt64LE(BigInt(this.entries.length), 32);
      record.writeBigUInt64LE(BigInt(centralSize), 40);
      record.writeBigUInt64LE(BigInt(start), 48);
      await this.write(record);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
      locator.writeUInt32LE(0, 4);
      locator.writeBigUInt64LE(BigInt(zip64End), 8);
      locator.writeUInt32LE(1, 16);
      await this.write(locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIG_END, 0);
    end.writeUInt16LE(Math.min(this.entries.length, MAX16), 8);
    end.writeUInt16LE(Math.min(this.entries.length, MAX16), 10);
    end.writeUInt32LE(needs64 ? MAX32 : centralSize, 12);
    end.writeUInt32LE(needs64 ? MAX32 : start, 16);
    await this.write(end);
    await this.file.sync();
    await this.file.close();
  }

  /** Stops writing and removes the file. Safe to call more than once, and after a failure. */
  async abort(): Promise<void> {
    this.closed = true;
    await this.file.close().catch(() => undefined);
    await rm(this.path, { force: true });
  }
}

function aesExtra(method: number): Buffer {
  const extra = Buffer.alloc(11);
  extra.writeUInt16LE(EXTRA_AES, 0);
  extra.writeUInt16LE(7, 2);
  extra.writeUInt16LE(2, 4); // AE-2
  extra.write('AE', 6, 'latin1');
  extra.writeUInt8(WRITE_STRENGTH, 8);
  extra.writeUInt16LE(method, 9);
  return extra;
}

function centralHeader(entry: WrittenEntry, forceZip64: boolean): Buffer {
  const far = forceZip64 || entry.offset > MAX32 - 1;
  const zip64 = far ? Buffer.alloc(12) : Buffer.alloc(0);
  if (far) {
    zip64.writeUInt16LE(EXTRA_ZIP64, 0);
    zip64.writeUInt16LE(8, 2);
    zip64.writeBigUInt64LE(BigInt(entry.offset), 4);
  }
  const extra = Buffer.concat([aesExtra(entry.method), zip64]);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(SIG_CENTRAL, 0);
  header.writeUInt16LE(VERSION_AES, 4);
  header.writeUInt16LE(VERSION_AES, 6);
  header.writeUInt16LE(FLAGS, 8);
  header.writeUInt16LE(METHOD_AES, 10);
  header.writeUInt16LE(entry.time, 12);
  header.writeUInt16LE(entry.date, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(entry.compressedSize, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  // 32 comment, 34 disk, 36 internal and 38 external attributes: 0.
  header.writeUInt32LE(far ? MAX32 : entry.offset, 42);
  return Buffer.concat([header, entry.name, extra]);
}

/** An entry as the central directory describes it. */
export interface ZipEntry {
  name: string;
  /** The bytes of the entry once read. */
  size: number;
  compressedSize: number;
  /** The method of the data once decrypted: 0 stored, 8 deflated. */
  method: number;
  /** null for an entry stored in clear. */
  aes: { version: 1 | 2; strength: number } | null;
  crc: number;
  offset: number;
}

export interface ReaderOptions {
  /**
   * What «Importa tutto» asks: every entry encrypted, every name safe (`isSafeEntryName`) and given once. Without it a
   * person who can write the file but has not the password could put an entry in clear (no MAC protects it) in place of
   * one encrypted, or before it under the same name.
   */
  strict?: boolean;
}

/**
 * Reads an archive at `path`: its central directory at `open`, then each entry on request, streamed from its offset. An
 * entry encrypted with ZIP's old cipher, or with a method other than stored or deflated, is refused when read.
 */
export class AesZipReader {
  private constructor(
    private readonly file: FileHandle,
    private readonly fileSize: number,
    readonly entries: ZipEntry[],
    private readonly password: string,
  ) {}

  static async open(path: string, password: string, options: ReaderOptions = {}): Promise<AesZipReader> {
    const file = await open(path, 'r');
    try {
      const { size } = await file.stat();
      const entries = await readCentralDirectory(file, size);
      if (options.strict) {
        const names = new Set<string>();
        for (const entry of entries) {
          if (!entry.aes) throw new ZipFormatError('an entry in clear');
          if (!isSafeEntryName(entry.name)) throw new ZipFormatError('an unsafe entry name');
          if (names.has(entry.name)) throw new ZipFormatError('an entry name given twice');
          names.add(entry.name);
        }
      }
      return new AesZipReader(file, size, entries, password);
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.file.close();
  }

  entry(name: string): ZipEntry | undefined {
    return this.entries.find((entry) => entry.name === name);
  }

  /** Whether the password opens the archive: the first encrypted entry's verifier. One chance in 65,536 of a false yes, which the MAC then catches. */
  async checkPassword(): Promise<boolean> {
    const first = this.entries.find((entry) => entry.aes);
    if (!first) return true;
    try {
      await this.keysOf(first);
      return true;
    } catch (error) {
      if (error instanceof ZipPasswordError) return false;
      throw error;
    }
  }

  private async readAt(length: number, position: number): Promise<Buffer> {
    if (position < 0 || position + length > this.fileSize) throw new ZipFormatError('a part lies outside the file');
    const buffer = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await this.file.read(buffer, done, length - done, position + done);
      if (bytesRead === 0) throw new ZipFormatError('the file ends early');
      done += bytesRead;
    }
    return buffer;
  }

  private async dataStart(entry: ZipEntry): Promise<number> {
    const header = await this.readAt(30, entry.offset);
    if (header.readUInt32LE(0) !== SIG_LOCAL) throw new ZipFormatError('no local header');
    return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  }

  private async keysOf(entry: ZipEntry): Promise<{ keys: Keys; start: number; length: number }> {
    if (!entry.aes) throw new Error('not encrypted');
    const strength = STRENGTHS[entry.aes.strength];
    const start = await this.dataStart(entry);
    const length = entry.compressedSize - strength.saltBytes - VERIFIER_BYTES - MAC_BYTES;
    if (length < 0) throw new ZipFormatError('an encrypted entry too short');
    const head = await this.readAt(strength.saltBytes + VERIFIER_BYTES, start);
    const keys = deriveKeys(this.password, head.subarray(0, strength.saltBytes), strength.keyBytes);
    if (!timingSafeEqual(keys.verifier, head.subarray(strength.saltBytes))) throw new ZipPasswordError();
    return { keys, start: start + strength.saltBytes + VERIFIER_BYTES, length };
  }

  /**
   * The entry's bytes, in chunks. The MAC (and, for AE-1 and clear entries, the CRC and the size) is checked at the end:
   * the last step throws `ZipIntegrityError` if it fails, so the caller writes what it gets somewhere it can throw away.
   * The bytes that come out never pass the size the directory declares.
   */
  async *stream(entry: ZipEntry): AsyncGenerator<Buffer> {
    if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATED) throw new ZipFormatError('a compression method this reader does not know');
    let ctr: LittleEndianCtr | null = null;
    let mac: ReturnType<typeof createHmac> | null = null;
    let start: number;
    let length: number;
    let expectedMac: Buffer | null = null;
    if (entry.aes) {
      const opened = await this.keysOf(entry);
      ctr = new LittleEndianCtr(opened.keys.aes);
      mac = createHmac('sha1', opened.keys.mac);
      start = opened.start;
      length = opened.length;
      expectedMac = await this.readAt(MAC_BYTES, start + length);
    } else {
      start = await this.dataStart(entry);
      length = entry.compressedSize;
    }

    const file = this;
    async function* decrypted(): AsyncGenerator<Buffer> {
      for (let done = 0; done < length; ) {
        const slice = await file.readAt(Math.min(READ_SLICE, length - done), start + done);
        done += slice.length;
        if (mac && ctr) {
          mac.update(slice);
          yield ctr.process(slice);
        } else yield slice;
      }
    }

    let produced = 0;
    let crc = 0;
    const take = (chunk: Buffer): Buffer => {
      produced += chunk.length;
      if (produced > entry.size) throw new ZipIntegrityError('the entry is longer than declared');
      crc = crc32(chunk, crc);
      return chunk;
    };
    if (entry.method === METHOD_DEFLATED) {
      const inflate = createInflateRaw();
      const source = Readable.from(decrypted());
      source.on('error', (error) => inflate.destroy(error));
      source.pipe(inflate);
      try {
        for await (const chunk of inflate) yield take(chunk as Buffer);
      } catch (error) {
        if (error instanceof ZipIntegrityError || error instanceof ZipFormatError || error instanceof ZipPasswordError) throw error;
        throw new ZipIntegrityError('the entry does not inflate');
      } finally {
        source.destroy();
        inflate.destroy();
      }
    } else {
      for await (const chunk of decrypted()) yield take(chunk);
    }

    if (produced !== entry.size) throw new ZipIntegrityError('the entry is shorter than declared');
    if (mac && expectedMac && !timingSafeEqual(mac.digest().subarray(0, MAC_BYTES), expectedMac)) throw new ZipIntegrityError('the MAC does not match');
    const checksCrc = !entry.aes || entry.aes.version === 1;
    if (checksCrc && crc >>> 0 !== entry.crc >>> 0) throw new ZipIntegrityError('the CRC does not match');
  }

  /** The whole entry, checked, refused above `maxBytes`. For the small entries: the JSON, the notice. */
  async read(entry: ZipEntry, maxBytes: number): Promise<Buffer> {
    if (entry.size > maxBytes) throw new ZipFormatError('an entry larger than allowed');
    const chunks: Buffer[] = [];
    for await (const chunk of this.stream(entry)) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
}

async function readCentralDirectory(file: FileHandle, fileSize: number): Promise<ZipEntry[]> {
  const read = async (length: number, position: number): Promise<Buffer> => {
    if (position < 0 || length < 0 || position + length > fileSize) throw new ZipFormatError('a part lies outside the file');
    const buffer = Buffer.alloc(length);
    for (let done = 0; done < length; ) {
      const { bytesRead } = await file.read(buffer, done, length - done, position + done);
      if (bytesRead === 0) throw new ZipFormatError('the file ends early');
      done += bytesRead;
    }
    return buffer;
  };
  if (fileSize < 22) throw new ZipFormatError('not a zip');
  const tailLength = Math.min(fileSize, 22 + MAX16);
  const tail = await read(tailLength, fileSize - tailLength);
  let endAt = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_END && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      endAt = i;
      break;
    }
  }
  if (endAt < 0) throw new ZipFormatError('not a zip');
  const end = tail.subarray(endAt);
  if (end.readUInt16LE(4) !== 0 || end.readUInt16LE(6) !== 0) throw new ZipFormatError('an archive split across disks');
  let count = end.readUInt16LE(10);
  let centralSize = end.readUInt32LE(12);
  let centralStart = end.readUInt32LE(16);
  if (count === MAX16 || centralSize === MAX32 || centralStart === MAX32) {
    const locatorAt = fileSize - tailLength + endAt - 20;
    const locator = await read(20, locatorAt);
    if (locator.readUInt32LE(0) !== SIG_ZIP64_LOCATOR) throw new ZipFormatError('no Zip64 locator');
    const record = await read(56, Number(locator.readBigUInt64LE(8)));
    if (record.readUInt32LE(0) !== SIG_ZIP64_END) throw new ZipFormatError('no Zip64 end record');
    count = Number(record.readBigUInt64LE(32));
    centralSize = Number(record.readBigUInt64LE(40));
    centralStart = Number(record.readBigUInt64LE(48));
  }
  if (centralSize > MAX_CENTRAL_BYTES) throw new ZipFormatError('a central directory too large');
  const central = await read(centralSize, centralStart);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > central.length || central.readUInt32LE(at) !== SIG_CENTRAL) throw new ZipFormatError('a broken central directory');
    const flags = central.readUInt16LE(at + 8);
    let method = central.readUInt16LE(at + 10);
    const crc = central.readUInt32LE(at + 16);
    let compressedSize = central.readUInt32LE(at + 20);
    let size = central.readUInt32LE(at + 24);
    const nameLength = central.readUInt16LE(at + 28);
    const extraLength = central.readUInt16LE(at + 30);
    const commentLength = central.readUInt16LE(at + 32);
    let offset = central.readUInt32LE(at + 42);
    const nameEnd = at + 46 + nameLength;
    const extraEnd = nameEnd + extraLength;
    if (extraEnd + commentLength > central.length) throw new ZipFormatError('a broken central directory');
    const nameBytes = central.subarray(at + 46, nameEnd);
    const name = flags & 0x0800 ? nameBytes.toString('utf8') : nameBytes.toString('latin1');
    let aes: ZipEntry['aes'] = null;
    for (let x = nameEnd; x + 4 <= extraEnd; ) {
      const id = central.readUInt16LE(x);
      const length = central.readUInt16LE(x + 2);
      const data = central.subarray(x + 4, Math.min(x + 4 + length, extraEnd));
      if (id === EXTRA_ZIP64) {
        let y = 0;
        const next = (): number => {
          if (y + 8 > data.length) throw new ZipFormatError('a broken Zip64 field');
          const value = Number(data.readBigUInt64LE(y));
          y += 8;
          return value;
        };
        if (size === MAX32) size = next();
        if (compressedSize === MAX32) compressedSize = next();
        if (offset === MAX32) offset = next();
      } else if (id === EXTRA_AES && data.length >= 7) {
        const version = data.readUInt16LE(0);
        const strength = data.readUInt8(4);
        if ((version !== 1 && version !== 2) || data.toString('latin1', 2, 4) !== 'AE' || !STRENGTHS[strength]) throw new ZipFormatError('an AES field this reader does not know');
        aes = { version: version as 1 | 2, strength };
        if (method === METHOD_AES) method = data.readUInt16LE(5);
      }
      x += 4 + length;
    }
    if (flags & 0x0001 && !aes) throw new ZipFormatError("an entry encrypted with ZIP's old cipher");
    if (!(flags & 0x0001) && aes) throw new ZipFormatError('an AES field on an entry not encrypted');
    if (method === METHOD_AES) throw new ZipFormatError('an AES entry without its field');
    entries.push({ name, size, compressedSize, method, aes, crc, offset });
    at = extraEnd + commentLength;
  }
  return entries;
}
