import fs from 'node:fs';
import path from 'node:path';

/**
 * Which file of the computer an AI application may ask the lawyer to import, and how it is read once he said yes
 * (G-726, spec docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §6.1).
 *
 * The path comes from a model, which may have been told it by a text it read. So:
 * - `askedPathProblem` looks at the text alone, before anything touches the disk: its answer is the same whether or
 *   not the file exists, so it may be told to the application. A network path is refused here, and never opened: on
 *   Windows looking at `\\host\share` already sends the user's credentials to that host;
 * - `inspectFile` follows the links and looks at what is there (never opening it); what it finds is for the lawyer's
 *   dialog only, never for the application;
 * - `readConfirmed` opens the file the lawyer saw, checks that it is that very one, and reads it.
 *
 * Where a file may be is a list of places (the user's home and the external disks; on Windows any drive but the
 * system's folders), less the ones that hold programs' data and credentials. The app's own folders are told by what
 * they are (device and inode), not only by name: the same folder has more than one name (`/System/Volumes/Data` on
 * macOS, letter case, a mapped drive).
 */

export type FilePlatform = 'darwin' | 'linux' | 'win32';

export interface FileRules {
  platform: FilePlatform;
  /** The user's home folder. */
  home: string;
  /** The app's own folders: its data, its program, its bundled server. Nothing in them is ever imported. */
  appFolders: readonly string[];
  maxBytes: number;
}

/** Why the lawyer's dialog says a file cannot be imported. Never told to the application. */
export const FILE_REFUSALS = ['missing', 'blocked', 'empty', 'too_large', 'failed', 'expired'] as const;
export type FileRefusal = (typeof FILE_REFUSALS)[number];

/** The file the lawyer is shown, and what tells it from any other. */
export interface InspectedFile {
  path: string;
  size: number;
  dev: bigint;
  ino: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

/** The longest path a dialog shows whole: past it the end, where the file's name is, may not be seen. */
export const MAX_PATH = 400;
/**
 * What a dialog does not show, shows as nothing or shows in another order (controls, direction, zero width, fillers, half
 * characters), and a run of spaces, which would push the rest of a name to what looks like a line of its own.
 */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|\s{4}/u;

const DEVICE_NAME = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
/** Folders that are the app's or hold credentials, wherever they are (a backup holds a copy of a home, or of a system). */
const REFUSED_NAMES = new Set(['_lexcraft', 'it.lexcraft.app', 'keychains', 'appdata', 'system32', '$recycle.bin', 'system volume information']);
const WINDOWS_SYSTEM = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'recovery', 'perflogs', 'windows.old']);
/** The two places in a Mac's Library where the user's own documents are: iCloud Drive and the other cloud folders. */
const CLOUD_IN_LIBRARY = new Set(['mobile documents', 'cloudstorage']);
const KEY_FILE = /(?:\.(?:pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx?|keychain(?:-db)?|gpg|pgp|asc|ovpn|wallet|opvault|1pux|agilekeychain)|^id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].*)?|^(?:credentials|client_secret[^/\\]*)(?:\.(?:json|csv|ini|txt))?|^wallet\.dat)$/i;
/** Of a private key, in the first bytes of a file: looked for once the lawyer has said yes. */
const KEY_TEXT = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY|PuTTY-User-Key-File-|openssh-key-v1/;
const KEY_HEAD_BYTES = 64 * 1024;

/** On macOS the same disk is also under this name, and `realpath` leaves it there. */
const DATA_VOLUME = '/System/Volumes/Data/';
const withoutDataVolume = (file: string): string => (file.startsWith(DATA_VOLUME) ? file.slice(DATA_VOLUME.length - 1) : file);

/** The names of a full path, or null when it is not one (relative, on the network, with `.` or `..`, with a stream). */
function namesOf(file: string, platform: FilePlatform): string[] | null {
  let rest: string;
  if (platform === 'win32') {
    const drive = /^[A-Za-z]:\\/.exec(file);
    if (!drive) return null;
    rest = file.slice(drive[0].length);
    if (/[<>:"|?*/]/.test(rest)) return null;
  } else {
    if (!file.startsWith('/')) return null;
    rest = file.slice(1);
  }
  const names = rest.split(platform === 'win32' ? '\\' : '/');
  for (const name of names) {
    if (name === '' || name === '.' || name === '..') return null;
    if (platform === 'win32' && (DEVICE_NAME.test(name) || /[. ]$/.test(name))) return null;
  }
  return names;
}

/** Whether a file of this full path may be asked for: by its place and its names, nothing of the disk. */
function allowedPlace(file: string, homes: readonly string[], platform: FilePlatform): boolean {
  const names = namesOf(file, platform);
  if (!names) return false;
  const low = names.map((name) => name.normalize('NFC').toLowerCase());
  if (low.some((name) => name.startsWith('.') || name.endsWith('.app') || REFUSED_NAMES.has(name))) return false;
  if (KEY_FILE.test(low[low.length - 1])) return false;
  if (platform === 'win32') return names.length > 1 && !WINDOWS_SYSTEM.has(low[0]);

  // A `Library` anywhere is a home's, this one's or a copy's: only the cloud folders of this home's are let through.
  const library = low.indexOf('library');
  for (const home of homes) {
    const folder = home.normalize('NFC').toLowerCase().replace(/\/+$/, '').slice(1).split('/');
    if (low.length <= folder.length || !folder.every((name, at) => name === low[at])) continue;
    const inside = low.slice(folder.length);
    if (library < 0) return true;
    return platform === 'darwin' && library === folder.length && inside.length > 2 && CLOUD_IN_LIBRARY.has(inside[1]) && !inside.slice(1).includes('library');
  }
  if (library >= 0) return false;
  if (platform === 'darwin') return (low[0] === 'volumes' && low.length > 2) || (low[0] === 'users' && low[1] === 'shared' && low.length > 2);
  return (low[0] === 'media' || low[0] === 'mnt') && low.length > 2;
}

/**
 * The path an application asks for, made the platform's own, or null: not a full path, not one a dialog can show, or in
 * a place nothing is imported from. Decided on the text alone, so saying no tells nothing about the disk.
 */
export function askedPath(raw: unknown, rules: FileRules): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PATH || UNSHOWABLE.test(raw)) return null;
  const file = rules.platform === 'win32' ? raw.replace(/\//g, '\\') : raw;
  return allowedPlace(file, [rules.home], rules.platform) ? file : null;
}

const same = (a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }): boolean => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;

/** Whether `file` is inside one of the app's folders, told by what each folder above it is. */
async function inAppFolder(file: string, rules: FileRules): Promise<boolean> {
  const own = [];
  for (const folder of rules.appFolders) {
    const stat = await fs.promises.stat(folder, { bigint: true }).catch(() => null);
    if (stat) own.push(stat);
  }
  for (let at = path.dirname(file); ; at = path.dirname(at)) {
    const here = await fs.promises.stat(at, { bigint: true });
    if (own.some((folder) => same(folder, here))) return true;
    if (path.dirname(at) === at) return false;
  }
}

/**
 * What is at a path `askedPath` let through, with every link followed: never opened, not a byte read. The place is
 * judged again on the real path, so a link in the Documents leads nowhere the list does not.
 */
export async function inspectFile(asked: string, rules: FileRules): Promise<InspectedFile | FileRefusal> {
  try {
    // The system's own resolution: it gives a name in its real letters, and a short Windows name in full.
    const real = withoutDataVolume(await fs.promises.realpath(asked));
    const home = withoutDataVolume(await fs.promises.realpath(rules.home).catch(() => rules.home));
    if (real.length > MAX_PATH || UNSHOWABLE.test(real)) return 'blocked';
    if (!allowedPlace(real, [home], rules.platform)) return 'blocked';
    const stat = await fs.promises.lstat(real, { bigint: true });
    // A file with a second name may be one of those refused, under a name that is not.
    if (!stat.isFile() || stat.nlink > 1n) return 'blocked';
    if (await inAppFolder(real, rules)) return 'blocked';
    if (stat.size === 0n) return 'empty';
    if (stat.size > BigInt(rules.maxBytes)) return 'too_large';
    return { path: real, size: Number(stat.size), dev: stat.dev, ino: stat.ino, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs };
  } catch {
    return 'missing';
  }
}

/**
 * The bytes of the file the lawyer said yes to, or a refusal when it is no longer that one (replaced, changed, its
 * folder now a link) or holds a private key. Called after his yes, never before.
 */
export async function readConfirmed(file: InspectedFile, rules: FileRules): Promise<Buffer | FileRefusal> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const again = await inspectFile(file.path, rules);
    if (typeof again === 'string' || again.path !== file.path) return 'failed';
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    handle = await fs.promises.open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat({ bigint: true });
    const unchanged = stat.isFile() && stat.dev === file.dev && stat.ino === file.ino && stat.size === BigInt(file.size) && stat.mtimeNs === file.mtimeNs && stat.ctimeNs === file.ctimeNs;
    if (!unchanged) return 'failed';
    const bytes = Buffer.alloc(file.size);
    for (let at = 0; at < bytes.length; ) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (bytesRead === 0) return 'failed';
      at += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) return 'failed';
    if (KEY_TEXT.test(bytes.subarray(0, KEY_HEAD_BYTES).toString('latin1'))) return 'blocked';
    return bytes;
  } catch {
    return 'failed';
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
