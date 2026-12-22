import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * The encrypted store of a practice's documents (spec 2026-12-07-work-documents-design §4), in the desktop app's
 * data folder (`work-files/`), beside the dossier's act files and never mixed with them. Pure: files and keys, no
 * database. A file's name never reaches the disk.
 *
 * - One file per version, named by the version's id: iv (12) | tag (16) | ciphertext, AES-256-GCM.
 * - Each file has its own random 256-bit key; the version's id is the additional authenticated data, so a file moved
 *   under another id does not open. The file's key is returned wrapped with the store's key (iv | tag | 32 bytes), for
 *   the row; the store's key is derived from the database's (`src/local/main.ts`) and is never written anywhere.
 * - Written to a temporary name, flushed to the disk, then renamed, and the rename flushed too: a file is there whole, or
 *   not at all, after a power cut as well. The row that names it is committed after (`synchronous=FULL`), so a row never
 *   outlives its file, and the file it replaces (an editor's draft) may go.
 */

const ALG = 'aes-256-gcm';
const IV = 12;
const TAG = 16;
/** A version's id is a uuid: nothing else ever becomes part of a path. */
const SAFE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type WorkStore = { dir: string; key: Buffer };

/** The store's settings, or null when they are not set (online, or a server started without them). */
export function workStore(): WorkStore | null {
  const dir = process.env.WORK_FILES_DIR;
  const raw = process.env.WORK_FILES_KEY;
  if (!dir || !raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) return null;
  return { dir: path.resolve(dir), key };
}

function fileOf(dir: string, id: string): string {
  if (!SAFE_ID.test(id)) throw new Error('unsafe id in a store path');
  return path.join(dir, id);
}

function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV);
  const cipher = createCipheriv(ALG, key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** Throws when the tag does not verify: nothing unauthenticated ever comes out. */
function unseal(key: Buffer, sealed: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv(ALG, key, sealed.subarray(0, IV));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(sealed.subarray(IV, IV + TAG));
  return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]);
}

/** Writes a new file and waits for its bytes to be on the disk, not in the system's cache. */
async function writeFlushed(file: string, data: Buffer): Promise<void> {
  const handle = await open(file, 'w', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The folder's own entry (the rename) on the disk. Windows opens no folder, and journals its renames by itself. */
async function flushFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Encrypts and writes a version's file; answers its wrapped key, for the row. */
export async function writeVersionFile(store: WorkStore, id: string, plain: Buffer): Promise<Buffer> {
  const target = fileOf(store.dir, id);
  const fileKey = randomBytes(32);
  await mkdir(store.dir, { recursive: true, mode: 0o700 });
  try {
    await writeFlushed(`${target}.tmp`, seal(fileKey, plain, id));
    await rename(`${target}.tmp`, target);
    await flushFolder(store.dir);
  } catch (error) {
    // A write cut short (a full disk) leaves nothing behind, not even its ciphertext.
    await unlink(`${target}.tmp`).catch(() => undefined);
    throw error;
  }
  return seal(store.key, fileKey, id);
}

/** Thrown when a version's file is not in the store, or does not open: the route says so, and sends nothing. */
export class MissingFile extends Error {
  /** `gone`: not there, or not what its row sealed, for good. False: the disk refused to read it now, and may not later. */
  constructor(readonly gone = true) {
    super('missing or unreadable document file');
    this.name = 'MissingFile';
  }
}

/** A version's file, decrypted whole and its tags verified before a byte goes out. */
export async function readVersionFile(store: WorkStore, id: string, wrappedKey: Uint8Array): Promise<Buffer> {
  let sealed: Buffer;
  try {
    sealed = await readFile(fileOf(store.dir, id));
  } catch (error) {
    throw new MissingFile((error as NodeJS.ErrnoException).code === 'ENOENT');
  }
  try {
    return unseal(unseal(store.key, Buffer.from(wrappedKey), id), sealed, id);
  } catch {
    throw new MissingFile();
  }
}

/** Whether a version's file is in the store (it is not read). */
export async function hasVersionFile(store: WorkStore, id: string): Promise<boolean> {
  return stat(fileOf(store.dir, id)).then(() => true, () => false);
}

/** Removes a version's file; one already gone is not an error. */
export async function removeVersionFile(store: Pick<WorkStore, 'dir'>, id: string): Promise<void> {
  await unlink(fileOf(store.dir, id)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

/** The ids of the files in the store, and how old each is, for the orphans' sweep. Temporary files are included. */
export async function storedFiles(store: Pick<WorkStore, 'dir'>): Promise<Array<{ name: string; ageMs: number }>> {
  const names = await readdir(store.dir).catch(() => [] as string[]);
  const now = Date.now();
  const out: Array<{ name: string; ageMs: number }> = [];
  for (const name of names) {
    // The entry itself, never what a link points to: a link is not a file of the store.
    const info = await lstat(path.join(store.dir, name)).catch(() => null);
    if (info?.isFile()) out.push({ name, ageMs: now - info.mtimeMs });
  }
  return out;
}
