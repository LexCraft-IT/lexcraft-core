import { constants } from 'node:fs';
import fs from 'node:fs/promises';

/**
 * Reading a file of the practice folder, which a person or an agent may have changed in any way: never through a link
 * (the last part of the path; the folders are checked by the callers), never a second name of a file elsewhere (a hard
 * link), never a FIFO or a device (whose read would wait for ever), and never more than a bound, read from the open
 * handle, so that a file grown after it was looked at is not read whole. Errors carry a code, never a path.
 */

export const MAX_FILE_BYTES = 1024 * 1024;

const fail = (code: string): Error => Object.assign(new Error(code), { code });

// O_NOFOLLOW and O_NONBLOCK do not exist on Windows: there the handle's own stat is compared with the path's below.
const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** `head`: read the first `maxBytes` and stop, instead of refusing a larger file. */
export type ReadOptions = { maxBytes?: number; expect?: { dev: number; ino: number }; head?: boolean };

/** The text of a regular file of at most `maxBytes` bytes; `ELINK`, `ENOTFILE`, `ETOOBIG` or `ECHANGED` otherwise. */
export async function readRegular(file: string, options: ReadOptions = {}): Promise<string> {
  const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, FLAGS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP' || (error as NodeJS.ErrnoException).code === 'EMLINK') throw fail('ELINK');
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw fail('ENOTFILE');
    if (stat.nlink > 1) throw fail('ELINK');
    if (process.platform === 'win32') {
      const there = await fs.lstat(file);
      if (there.isSymbolicLink() || there.ino !== stat.ino || there.dev !== stat.dev) throw fail('ELINK');
    }
    if (options.expect && (options.expect.dev !== stat.dev || options.expect.ino !== stat.ino)) throw fail('ECHANGED');
    if (stat.size > maxBytes && !options.head) throw fail('ETOOBIG');
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > maxBytes) {
        if (options.head) return buffer.subarray(0, maxBytes).toString('utf8');
        throw fail('ETOOBIG');
      }
    }
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    await handle.close();
  }
}
