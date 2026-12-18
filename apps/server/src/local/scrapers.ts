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
/** A switch the lawyer turns on or off (G-764, 13 December 2026: «la possibilità granulare»). */
export type Switch = 'on' | 'off';

/**
 * The lawyer's three choices (Guglielmo, 13 December 2026: «diamo la possibilità granulare di attivare o meno le
 * glosse, così come fare lo scraping locale o meno. Chiediamo anche dati anonimi di tracciamento»), each asked at the
 * first start and changed in the settings, each null until answered:
 * - `mode`: where the sources are read;
 * - `glosse`: whether the community's discussions on an article are read online (their request names the article);
 * - `counts`: whether the app may send anonymous counts of the norms looked up (only the norm and the day, never who:
 *   spec 2026-12-12-desktop-self-hosted-sources §8). Off until the lawyer turns it on; nothing is sent yet.
 */
export interface SourcesChoices {
  mode: SourcesMode | null;
  glosse: Switch | null;
  counts: Switch | null;
}
type Choice = keyof SourcesChoices;

/** The keys of `_lexcraft_meta` that keep the choices. */
export const SETTING_KEYS: Record<Choice, string> = { mode: 'sources_mode', glosse: 'glosse_online', counts: 'anonymous_counts' };
/** The shell's stdin line for each choice. */
const LINE_NAMES: Record<Choice, string> = { mode: 'sources-mode', glosse: 'glosse-online', counts: 'anonymous-counts' };
const VALUES: Record<Choice, readonly string[]> = { mode: SOURCES_MODES, glosse: ['on', 'off'], counts: ['on', 'off'] };

/** The key of `_lexcraft_meta` that keeps the mode (kept for the callers that name it). */
export const SOURCES_MODE_KEY = SETTING_KEYS.mode;

export type SettingLine = { [K in Choice]: { name: K; value: NonNullable<SourcesChoices[K]> } }[Choice];

/** `sources-mode=<local|online>`, `glosse-online=<on|off>` or `anonymous-counts=<on|off>`; null for anything else. */
export function parseSettingLine(line: string): SettingLine | null {
  const match = /^([a-z-]+)=([a-z]+)$/.exec(line.trim());
  if (!match) return null;
  const name = (Object.keys(LINE_NAMES) as Choice[]).find((key) => LINE_NAMES[key] === match[1]);
  if (!name || !VALUES[name].includes(match[2])) return null;
  return { name, value: match[2] } as SettingLine;
}

/** Whether a stdin line is meant as one of the three settings (well formed or not). */
export function isSettingLine(line: string): boolean {
  const text = line.trimStart();
  return Object.values(LINE_NAMES).some((name) => text.startsWith(`${name}=`));
}

/** `sources-mode=<local|online>` from the shell. */
export function parseModeLine(line: string): SourcesMode | null {
  const parsed = parseSettingLine(line);
  return parsed?.name === 'mode' ? parsed.value : null;
}

export function modeOf(value: string | null | undefined): SourcesMode | null {
  return SOURCES_MODES.includes(value as SourcesMode) ? (value as SourcesMode) : null;
}

function valueOf<K extends Choice>(name: K, value: string | null | undefined): SourcesChoices[K] {
  return (VALUES[name].includes(value as string) ? value : null) as SourcesChoices[K];
}

export interface SourcesSettingsOptions {
  /** The kept value of a key of `_lexcraft_meta`, or null. */
  read: (key: string) => Promise<string | null>;
  save: (key: string, value: string) => Promise<void>;
  /** Writes a line to the shell (stdout, newline included). */
  write: (line: string) => void;
}

/**
 * The lawyer's choices, read from the file at start and told to the shell (`LEXCRAFT_SOURCES_SETTINGS mode=<unset|
 * local|online> glosse=<unset|on|off> counts=<unset|on|off>`) after READY and after each change. They change only by
 * the shell's lines and the lawyer's own click in the page («Usa LexCraft online», `account.ts`, taken as the same line):
 * never by themselves, so the lawyer always knows where the words go (spec §1).
 */
export class SourcesSettings {
  private choices: SourcesChoices = { mode: null, glosse: null, counts: null };
  private busy: Promise<void> = Promise.resolve();

  constructor(private readonly options: SourcesSettingsOptions) {}

  current(): SourcesChoices {
    return { ...this.choices };
  }

  mode(): SourcesMode | null {
    return this.choices.mode;
  }

  glosse(): Switch | null {
    return this.choices.glosse;
  }

  counts(): Switch | null {
    return this.choices.counts;
  }

  async load(): Promise<void> {
    for (const name of Object.keys(SETTING_KEYS) as Choice[]) {
      (this.choices as Record<Choice, string | null>)[name] = valueOf(name, await this.options.read(SETTING_KEYS[name]));
    }
  }

  announce(): void {
    const { mode, glosse, counts } = this.choices;
    this.options.write(`LEXCRAFT_SOURCES_SETTINGS mode=${mode ?? 'unset'} glosse=${glosse ?? 'unset'} counts=${counts ?? 'unset'}\n`);
  }

  /** Takes a setting line; false when the line is not one. A choice is kept before it is used. */
  apply(line: string): boolean {
    if (!isSettingLine(line)) return false;
    const parsed = parseSettingLine(line);
    if (!parsed) {
      process.stderr.write('[lexcraft] ignoring a setting line that is not `sources-mode=`, `glosse-online=` or `anonymous-counts=` with a known value\n');
      return true;
    }
    this.busy = this.busy.then(async () => {
      try {
        await this.options.save(SETTING_KEYS[parsed.name], parsed.value);
        (this.choices as Record<Choice, string | null>)[parsed.name] = parsed.value;
      } catch (error) {
        process.stderr.write(`[lexcraft] a sources' setting could not be kept: ${error instanceof Error ? error.name : typeof error}\n`);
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
