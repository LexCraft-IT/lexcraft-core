import crypto from 'node:crypto';
import { askedPath, inspectFile, readConfirmed, type FileRefusal, type FileRules, type InspectedFile } from './mcpFilePath';
import type { McpClient, McpConnectionRow, McpEventInput } from './mcp';

/**
 * A file of the computer an AI application asks to put into a practice (G-726, spec
 * docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §6.1): a new document, or a new version of one.
 *
 * The application may have been told to ask by a text it read (a counterparty's document), so it only asks. The lawyer
 * answers in the app's own native dialog, which the shell opens: never in the chat, where the application writes. One
 * yes is for one file, once, within `FILE_REQUEST_MS`.
 *
 * What the application may learn of the disk is nothing: it is answered before the disk is looked at, and afterwards
 * «not imported» is one answer, the same for a file that is not there, one that is never imported, a no and a silence.
 * For a file that cannot be imported the shell shows the lawyer a notice in the dialog's place, so that the time it
 * takes does not tell either. Why is said to him, and kept (by name, never with the path) in the event.
 */

export type FileAction = 'import' | 'version';
export const FILE_REQUEST_MS = 5 * 60 * 1000;
/** How long an answer can still be read, and how many refusals in a row stop the asking, for how long. */
export const FILE_KEPT_MS = 15 * 60 * 1000;
export const REFUSALS_IN_A_ROW = 3;
export const FILE_PAUSE_MS = 10 * 60 * 1000;
/** Between an answer and the next question: the second click of a double one must not fall on another file. */
export const FILE_GAP_MS = 3_000;

/** Where the file goes, as the dialog says it: read from Work before anything is asked. */
export interface FileDestination {
  practice: string;
  practiceTitle: string;
  /** For a new version: the document it goes over. */
  document: string | null;
}

/** What Work does of it (`src/work/mcp.ts`). Both throw Work's own refusals (`AppError`, `ZodError`). */
export interface FileTarget {
  /** Checks the fields and finds the destination. */
  destination(action: FileAction, id: string | null, fields: unknown): Promise<FileDestination>;
  /** Writes the file into Work, as this connection. */
  save(connectionId: string, action: FileAction, id: string | null, fields: unknown, file: { name: string; bytes: Buffer }): Promise<unknown>;
}

export interface FileRequestsOptions {
  rules: FileRules;
  target: FileTarget;
  /** Writes a line to the shell. */
  write: (line: string) => void;
  record: (event: McpEventInput) => Promise<void>;
  live: () => Promise<McpConnectionRow[]>;
  now?: () => number;
  gapMs?: number;
}

export interface FileAsk {
  connectionId: string;
  client: McpClient;
  tool: string | null;
  action: FileAction;
  /** The document, for a version. */
  id: string | null;
  path: unknown;
  fields: unknown;
}

export type FileAnswer =
  | { state: 'waiting' }
  | { state: 'imported'; document: unknown }
  | { state: 'not_imported' }
  /** The lawyer said yes, and Work refused it or the file was no longer the one he saw. */
  | { state: 'failed'; error: string; detail: string };

/** A refusal before the dialog, with nothing of the disk in it. */
export class FileAskRefused extends Error {
  constructor(public status: number, public code: string, public detail: string) {
    super(code);
  }
}

type Entry = {
  ask: FileAsk;
  destination: FileDestination;
  /** Set once the lawyer is shown the file; a yes without it is nothing. */
  file: InspectedFile | null;
  refusal: FileRefusal | null;
  settled: boolean;
  confirmed: boolean;
  /** The shell has answered: until then the dialog may still be open, and a late yes is told to the lawyer. */
  heard: boolean;
  answer: FileAnswer;
  until: number;
  timer: ReturnType<typeof setTimeout>;
};

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');
/**
 * A name of Work for the dialog, which shows it between «»: on one line, nothing hidden, short, and with no quotation
 * marks, or it could close them and go on in the app's own voice. An application may have written it.
 */
function label(text: string): string {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, ' ')
    .replace(/[\p{Pi}\p{Pf}"\u201a\u201e\u300a-\u300f\uff02]/gu, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const letters = [...clean];
  return letters.length > 100 ? `${letters.slice(0, 99).join('')}…` : clean;
}
const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;
const ERROR_NAME = /^[a-z][a-z_]{0,39}$/;

export class McpFileRequests {
  private readonly entries = new Map<string, Entry>();
  /** Between an ask's first check and its place in `entries`. */
  private asking = false;
  private refusals = 0;
  private pausedUntil = 0;
  private answeredAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;

  constructor(private readonly options: FileRequestsOptions) {
    this.now = options.now ?? Date.now;
  }

  private event(entry: Entry | FileAsk, kind: 'write' | 'confirm', outcome: McpEventInput['outcome'], extra: Partial<McpEventInput> = {}): Promise<void> {
    const ask = 'ask' in entry ? entry.ask : entry;
    const target = 'ask' in entry ? (ask.id ?? entry.destination.practice) : null;
    return this.options.record({
      at: new Date(this.now()), connectionId: ask.connectionId, tool: ask.tool, kind, outcome,
      method: 'POST', route: ask.action === 'import' ? '/documents' : '/documents/:id/versions', target, ...extra,
    }).catch(() => undefined);
  }

  /** Asks the lawyer: the request's id, to read its answer by. Throws what can be said before the disk is looked at. */
  async ask(ask: FileAsk): Promise<string> {
    const now = this.now();
    for (const [id, entry] of this.entries) if (entry.settled && entry.heard && entry.until + FILE_KEPT_MS < now) this.entries.delete(id);
    if (now < this.pausedUntil) throw new FileAskRefused(429, 'file_paused', 'Le ultime richieste di importare un file non sono state accolte: per qualche minuto non se ne possono fare altre. L’avvocato può importarlo dall’app.');
    if (this.asking || [...this.entries.values()].some((entry) => !entry.settled)) {
      throw new FileAskRefused(409, 'file_waiting', 'Un’altra richiesta aspetta la risposta dell’avvocato in LexCraft: un file alla volta.');
    }
    const path = askedPath(ask.path, this.options.rules);
    if (path === null) {
      throw new FileAskRefused(400, 'file_not_allowed', 'Percorso non ammesso: serve quello completo di un file dei documenti dell’utente, mai di una cartella nascosta, di sistema o di un programma, né di una chiave.');
    }
    this.asking = true;
    let id: string;
    let entry: Entry;
    try {
      const destination = await this.options.target.destination(ask.action, ask.id, ask.fields);
      id = crypto.randomBytes(16).toString('base64url');
      const until = this.now() + FILE_REQUEST_MS;
      const timer = setTimeout(() => this.expire(id), FILE_REQUEST_MS);
      timer.unref();
      entry = { ask: { ...ask, path: null }, destination, file: null, refusal: null, settled: false, confirmed: false, heard: false, answer: { state: 'waiting' }, until, timer };
      this.entries.set(id, entry);
    } finally {
      this.asking = false;
    }
    await this.event(entry, 'confirm', 'confirm_asked');
    // The application is answered now; the disk is looked at after, and what is there is the lawyer's to see.
    void this.show(id, entry, path);
    return id;
  }

  private async show(id: string, entry: Entry, path: string): Promise<void> {
    const wait = this.answeredAt + (this.options.gapMs ?? FILE_GAP_MS) - this.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait).unref());
    if (entry.settled) return;
    const found = await inspectFile(path, this.options.rules);
    if (entry.settled) return;
    if (typeof found === 'string') {
      entry.refusal = found;
      return this.notice(id, entry, found);
    }
    entry.file = found;
    const { practice, practiceTitle, document } = entry.destination;
    this.options.write(
      `LEXCRAFT_MCP_FILE request=${id} client=${entry.ask.client} action=${entry.ask.action} size=${found.size} practice=${practice}`
      + ` title=${b64(label(practiceTitle))} document=${b64(label(document ?? ''))} path=${b64(found.path)}\n`,
    );
  }

  private notice(id: string, entry: Entry, reason: FileRefusal): void {
    this.options.write(`LEXCRAFT_MCP_FILE_REFUSED request=${id} client=${entry.ask.client} practice=${entry.destination.practice} reason=${reason}\n`);
  }

  private settle(entry: Entry, answer: FileAnswer): void {
    entry.settled = true;
    entry.answer = answer;
    clearTimeout(entry.timer);
  }

  private notImported(entry: Entry, step: 'confirm_declined' | 'confirm_expired' | 'confirm_refused'): void {
    this.settle(entry, { state: 'not_imported' });
    this.refusals += 1;
    if (this.refusals >= REFUSALS_IN_A_ROW) {
      this.refusals = 0;
      this.pausedUntil = this.now() + FILE_PAUSE_MS;
    }
    void this.event(entry, 'confirm', step, entry.refusal ? { error: `file_${entry.refusal}` } : {});
  }

  private expire(id: string): void {
    const entry = this.entries.get(id);
    if (entry && !entry.settled && !entry.confirmed) this.notImported(entry, 'confirm_expired');
  }

  /**
   * The shell's line, `mcp-file=<request> answer=<yes|no>`: whether it was one. A yes is taken once, for the file that
   * was shown, in time; one that comes late is told to the lawyer, who would otherwise think the file went in.
   */
  handleLine(line: string): boolean {
    const match = /^mcp-file=(\S+) answer=(yes|no)$/.exec(line.trim());
    if (!match || !REQUEST_ID.test(match[1])) return false;
    const [, id, said] = match;
    const entry = this.entries.get(id);
    if (!entry) return true;
    entry.heard = true;
    this.answeredAt = this.now();
    if (!entry.settled && !entry.confirmed && this.now() >= entry.until) this.expire(id);
    if (entry.settled || entry.confirmed) {
      if (said === 'yes' && entry.settled && entry.file && !entry.confirmed) this.notice(id, entry, 'expired');
      return true;
    }
    if (said === 'no' || !entry.file) {
      this.notImported(entry, entry.refusal ? 'confirm_refused' : 'confirm_declined');
      return true;
    }
    entry.confirmed = true;
    clearTimeout(entry.timer);
    this.refusals = 0;
    void this.save(id, entry, entry.file);
    return true;
  }

  private async save(id: string, entry: Entry, file: InspectedFile): Promise<void> {
    const started = this.now();
    const { ask } = entry;
    const failed = async (error: string, detail: string) => {
      this.settle(entry, { state: 'failed', error, detail });
      this.notice(id, entry, 'failed');
      await this.event(entry, 'write', 'refused', { error, durationMs: this.now() - started });
    };
    try {
      await this.event(entry, 'confirm', 'confirm_accepted');
      // The connection may have been revoked while the dialog was open.
      if (!(await this.options.live()).some((row) => row.id === ask.connectionId && row.access === 'full')) return await failed('connection_revoked', 'Collegamento non più valido.');
      const bytes = await readConfirmed(file, this.options.rules);
      if (typeof bytes === 'string') return await failed('file_changed', 'L’avvocato ha confermato, ma il file non si è potuto importare: può farlo dall’app.');
      const name = file.path.split(this.options.rules.platform === 'win32' ? '\\' : '/').pop() as string;
      const document = await this.options.target.save(ask.connectionId, ask.action, ask.id, ask.fields, { name, bytes });
      this.settle(entry, { state: 'imported', document });
      await this.event(entry, 'write', 'ok', { status: 201, durationMs: this.now() - started });
    } catch (error) {
      const { code, statusCode, message } = error as { code?: unknown; statusCode?: unknown; message?: unknown };
      const ours = typeof statusCode === 'number' && typeof message === 'string';
      await failed(typeof code === 'string' && ERROR_NAME.test(code) ? code : 'import_failed', ours ? (message as string) : 'L’avvocato ha confermato, ma il file non si è potuto importare: può farlo dall’app.');
    }
  }

  /** The answer of a request this connection made, or null: another's is not said to exist. */
  read(id: string, connectionId: string): FileAnswer | null {
    const entry = REQUEST_ID.test(id) ? this.entries.get(id) : undefined;
    return entry && entry.ask.connectionId === connectionId ? entry.answer : null;
  }

  close(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
  }
}
