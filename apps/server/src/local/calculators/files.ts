import fs from 'node:fs';
import path from 'node:path';

/**
 * The files four calculators write (spec 2026-12-21-app-calculators-design §4.1, G-838): Word and Excel in clear, in one
 * folder inside the app's data folder, the user's alone, emptied of what is older than seven days.
 */
export const CALCULATOR_FILES_DIR = 'calcolatori';
export const KEEP_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export class CalculatorFiles {
  readonly dir: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.dir = path.join(dataDir, CALCULATOR_FILES_DIR);
  }

  /**
   * The folder, made if it is not there: null when what stands in its place is not a folder of this user's that no one
   * else can read (a link, a file, wider permissions). It is then left as it is, and the four tools are not offered.
   */
  ready(): string | null {
    try {
      fs.mkdirSync(this.dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null;
    }
    return this.safe() ? this.dir : null;
  }

  /** A real folder of this user's: never a link, nor another's. */
  private own(): fs.Stats | null {
    const stat = fs.lstatSync(this.dir, { throwIfNoEntry: false });
    // Windows has neither owner nor bits here: there the user's profile keeps others out.
    return stat?.isDirectory() && (process.platform === 'win32' || stat.uid === process.getuid?.()) ? stat : null;
  }

  private safe(): boolean {
    const stat = this.own();
    return stat !== null && (process.platform === 'win32' || (stat.mode & 0o077) === 0);
  }

  /** The files there now. One with wider permissions takes no new file, and is still emptied: they are in clear. */
  private files(): string[] {
    if (!this.own()) return [];
    // `isFile` is false for a link: it is neither followed nor counted.
    return fs.readdirSync(this.dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
  }

  /** How many a calculator wrote: not the system's `.DS_Store`, nor Word's `~$` beside an open file. */
  count(): number {
    return this.files().filter((name) => !name.startsWith('.') && !name.startsWith('~$')).length;
  }

  /** Deletes the files older than `KEEP_DAYS`, or all of them; how many could not be (open in Word, on Windows). */
  clean(all = false): number {
    let left = 0;
    for (const name of this.files()) {
      const file = path.join(this.dir, name);
      try {
        if (all || this.now() - fs.lstatSync(file).mtimeMs > KEEP_DAYS * DAY_MS) fs.unlinkSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !name.startsWith('.') && !name.startsWith('~$')) left += 1;
      }
    }
    return left;
  }

  /** At the app's start and once a day while it is open. */
  start(): void {
    const sweep = () => {
      try {
        const left = this.clean();
        if (left) process.stderr.write(`[lexcraft] calculators: ${left} old files not deleted\n`);
      } catch (error) {
        process.stderr.write(`[lexcraft] calculators: files not cleaned: ${error instanceof Error ? error.name : typeof error}\n`);
      }
    };
    sweep();
    this.timer = setInterval(sweep, DAY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
