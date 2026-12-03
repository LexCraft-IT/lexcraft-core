import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

/** The longest line read from the shell after the launch line: a path in base64 is far shorter. */
export const MAX_SHELL_LINE = 64 * 1024;

/**
 * Reads the lines the shell writes on the sidecar's stdin after the launch line (the answers to the pick channel,
 * `src/work/excel/pick.ts`). A plain `data` listener: it neither closes the stream nor consumes its end, so the entry's
 * contract stays as it was, «stdin end = stop» (`src/local/main.ts` listens for `end` and `close` itself).
 *
 * - Lines end at `\n`; a `\r` before it is dropped. Text is UTF-8, a character split across two chunks is kept whole.
 * - A line longer than `MAX_SHELL_LINE` is dropped to its end, never held: a runaway writer cannot grow the process.
 * - A last line without its `\n` when the stream ends is not a line: nothing answers on half a line.
 * - `onLine` is called in order; one that throws does not stop the reader.
 */
export function readShellLines(input: Readable, onLine: (line: string) => void, maxLine: number = MAX_SHELL_LINE): void {
  const decoder = new StringDecoder('utf8');
  let held = '';
  let skipping = false;
  input.on('data', (chunk: Buffer | string) => {
    held += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    for (let end = held.indexOf('\n'); end !== -1; end = held.indexOf('\n')) {
      const line = held.slice(0, end).replace(/\r$/, '');
      held = held.slice(end + 1);
      if (skipping) {
        skipping = false;
        continue;
      }
      if (line.length > maxLine) continue;
      try {
        onLine(line);
      } catch {
        // A handler's own failure is its own to report; the next line still comes.
      }
    }
    if (held.length > maxLine) {
      held = '';
      skipping = true;
    }
  });
}
