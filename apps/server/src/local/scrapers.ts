/**
 * The sources on the lawyer's computer (spec docs/superpowers/specs/2026-12-12-desktop-self-hosted-sources-design.md
 * §1, §3): the scrapers' process the shell starts beside this server (`services/visualex/local_app.py`), and the
 * lawyer's choice of where the sources are read, kept in the local file. The contract with the shell is in
 * `src/local/main.ts`'s header; the forwarding that uses both is `src/local/sources.ts`.
 */

/** The header that carries the scrapers' launch secret on every request (`local_app.py` refuses any other). */
export const SCRAPERS_SECRET_HEADER = 'x-lexcraft-secret';

export type ScrapersLine = { kind: 'set'; port: number; secret: string } | { kind: 'clear' };

/**
 * One stdin line after the launch line: `scrapers port=<n> secret=<32 to 128 of [A-Za-z0-9_-]>` (the process is ready
 * on 127.0.0.1:<n>), or `scrapers=` (it stopped). Anything else is null. The port is never below 1024.
 */
export function parseScrapersLine(line: string): ScrapersLine | null {
  const text = line.trim();
  if (text === 'scrapers=') return { kind: 'clear' };
  const match = /^scrapers port=(\d{4,5}) secret=([A-Za-z0-9_-]{32,128})$/.exec(text);
  if (!match) return null;
  const port = Number(match[1]);
  if (port < 1024 || port > 65535) return null;
  return { kind: 'set', port, secret: match[2] };
}

/** Where the scrapers' process listens and its secret: in memory only, never logged or written. */
export class ScrapersHolder {
  private held: { port: number; secret: string } | null = null;

  current(): { port: number; secret: string } | null {
    return this.held;
  }

  /** Takes a `scrapers` line; false when the line is not one (it is then someone else's). */
  apply(line: string): boolean {
    if (!line.trimStart().startsWith('scrapers')) return false;
    const parsed = parseScrapersLine(line);
    if (!parsed) {
      // Nothing of the line: it may hold the secret.
      process.stderr.write('[lexcraft] ignoring a scrapers line that is not `scrapers port=<n> secret=<s>` or `scrapers=`\n');
      return true;
    }
    this.held = parsed.kind === 'set' ? { port: parsed.port, secret: parsed.secret } : null;
    return true;
  }
}

/**
 * Where the sources are read (G-764): `local`, on this computer through the scrapers' process; `online`, through
 * LexCraft's online server with the account (G-659). Null until the lawyer chose, which the shell asks at the first
 * start: until then the sources answer as before this choice existed (`sources.ts`).
 */
export type SourcesMode = 'local' | 'online';
export const SOURCES_MODES: readonly SourcesMode[] = ['local', 'online'];
/** The key of `_lexcraft_meta` that keeps the choice. */
export const SOURCES_MODE_KEY = 'sources_mode';

/** `sources-mode=<local|online>` from the shell: the lawyer's choice, at the first start or from the menu. */
export function parseModeLine(line: string): SourcesMode | null {
  const match = /^sources-mode=(local|online)$/.exec(line.trim());
  return match ? (match[1] as SourcesMode) : null;
}

export function modeOf(value: string | null | undefined): SourcesMode | null {
  return SOURCES_MODES.includes(value as SourcesMode) ? (value as SourcesMode) : null;
}

export interface SourcesModeOptions {
  /** The kept choice (`_lexcraft_meta`), or null. */
  read: () => Promise<string | null>;
  save: (mode: SourcesMode) => Promise<void>;
  /** Writes a line to the shell (stdout, newline included). */
  write: (line: string) => void;
}

/**
 * The lawyer's choice, read from the file at start and told to the shell (`LEXCRAFT_SOURCES_MODE mode=<unset|local|
 * online>`) after READY and after each change. It changes only by the shell's line: never by itself, so the lawyer
 * always knows where the words go (spec §1).
 */
export class SourcesModeSetting {
  private mode: SourcesMode | null = null;
  private busy: Promise<void> = Promise.resolve();

  constructor(private readonly options: SourcesModeOptions) {}

  current(): SourcesMode | null {
    return this.mode;
  }

  async load(): Promise<void> {
    this.mode = modeOf(await this.options.read());
  }

  announce(): void {
    this.options.write(`LEXCRAFT_SOURCES_MODE mode=${this.mode ?? 'unset'}\n`);
  }

  /** Takes a `sources-mode=` line; false when the line is not one. The choice is kept before it is used. */
  apply(line: string): boolean {
    if (!line.trimStart().startsWith('sources-mode=')) return false;
    const mode = parseModeLine(line);
    if (!mode) {
      process.stderr.write('[lexcraft] ignoring a sources-mode line that is not `sources-mode=<local|online>`\n');
      return true;
    }
    this.busy = this.busy.then(async () => {
      try {
        await this.options.save(mode);
        this.mode = mode;
      } catch (error) {
        process.stderr.write(`[lexcraft] the sources' mode could not be kept: ${error instanceof Error ? error.name : typeof error}\n`);
      }
      this.announce();
    });
    return true;
  }

  /** Resolves once every line taken so far is kept (tests). */
  settled(): Promise<void> {
    return this.busy;
  }
}
