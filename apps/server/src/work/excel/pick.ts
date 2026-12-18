import crypto from 'node:crypto';
import { AppError } from '../../middleware/errorHandler';
import { assertOpenPath, assertWorkbookPath, assertZipPath, PATH_COPY, ZIP_PATH_COPY } from './file';
import { excelRefusal } from './refusals';

/**
 * The shell's pick channel (spec §5.8): the page never chooses a path. A route asks, the server writes ONE line on its
 * private channel to the shell (stdout), the shell opens its native dialog and answers with ONE line on the sidecar's stdin:
 * the path, or a cancel. The server then confines itself to that path (`file.ts`) and keeps it out of every request.
 *
 * The contract, line by line (the one place both are written; `src/local/main.ts` repeats it for the shell's author):
 *
 * - stdout, the request:
 *   `LEXCRAFT_PICK id=<uuid> mode=save name=<base64 of the UTF-8 suggested file name> ext=xlsx`
 *   `<uuid>` is lowercase; `mode` is `save` (a native «Save as» dialog) or `open` (a native «Open» dialog, for the import:
 *   the file must exist); `name` is the file name the dialog proposes (it never holds a client's name; for `open` the shell
 *   may preselect it or ignore it); `ext` is the extension the dialog asks for, offering that one only: `xlsx` for the
 *   workbook, `zip` for the archive of «Esporta tutto» and «Importa tutto» (`src/work/archive/`).
 * - stdin, the answer, exactly one line per request:
 *   `pick id=<uuid> path=<base64 of the UTF-8 absolute path>`  the lawyer chose a file;
 *   `pick id=<uuid> cancel`                                    the lawyer closed the dialog.
 *   For an archive opened (`mode=open ext=zip`, «Importa tutto»), the shell may add ` saved=<base64 of the UTF-8 password>`
 *   after the path: the password its keychain keeps for an archive of that file name. It is ignored on any other request,
 *   kept only for the request it answers (`requestPickWithSaved`), never logged.
 *   Base64 is the standard alphabet with padding. An answer for an id that is not pending (late, or invented) is ignored.
 *   An answer whose path is empty, not absolute, has a `..` segment or does not end in the extension asked (for `open`
 *   of a workbook, a macro or binary workbook, `.xlsm`, `.xlsb`, `.xls`, is refused with its own reason) is refused with a
 *   409 and the request ends: the shell's dialog should only offer that extension. A line that is not one of the two forms is not an answer
 *   and the request keeps waiting.
 *
 * Only one request is pending at a time (a second is refused with a 409 while the first waits), and a request that gets no
 * answer in five minutes ends with a 409 «Nessun file scelto.»; a late answer then finds nothing pending. Nothing here logs
 * a path, a name or an id, and no message repeats one.
 */

export const PICK_TIMEOUT_MS = 5 * 60_000;

export type PickRequest = {
  /** `save`: a native «Save as» dialog; `open`: a native «Open» dialog for an existing file. */
  mode: 'save' | 'open';
  /** The file name the dialog proposes (for `open`, a name the shell may preselect or ignore). Never holds a client's name. */
  name: string;
  ext: 'xlsx' | 'zip';
  /** What a cancel answers with, by the operation it belongs to. */
  cancelled: string;
};

/** What the shell answered: the path, and for an archive opened the password its keychain keeps for that name, if any. */
export type Picked = { path: string; saved: string | null };

export type ShellPicker = {
  /** Asks the shell for a path: resolves to a path `assertWorkbookPath` accepted, or rejects with a 409. */
  request: (request: PickRequest) => Promise<string>;
  /** The same, with the saved password the shell may send for an archive opened. */
  requestPicked: (request: PickRequest) => Promise<Picked>;
  /** A line read from the shell's stdin: true when it was a well-formed answer (whether or not a request was waiting for it). */
  handleLine: (line: string) => boolean;
  /** Whether a request is waiting for the shell. */
  pending: () => boolean;
  /** Ends the wait of the pending request, if any (the server is stopping). */
  close: () => void;
};

type Waiting = { id: string; request: PickRequest; settle: (outcome: Picked | { error: AppError }) => void; timer: ReturnType<typeof setTimeout> };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ANSWER = new RegExp(`^pick id=(${UUID}) (?:(cancel)|path=([A-Za-z0-9+/]*={0,2})(?: saved=([A-Za-z0-9+/]+={0,2}))?)$`);

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** The text a base64 string holds, or null if it is not canonical base64 of valid UTF-8. */
function decodeUtf8(encoded: string): string | null {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type ShellPickerOptions = {
  /** Where the request line goes: the shell's channel (stdout); a test passes its own. Receives the line with its newline. */
  write: (line: string) => void;
  timeoutMs?: number;
  newId?: () => string;
};

export function createShellPicker(options: ShellPickerOptions): ShellPicker {
  const { write, timeoutMs = PICK_TIMEOUT_MS, newId = () => crypto.randomUUID() } = options;
  let waiting: Waiting | null = null;

  const finish = (outcome: Picked | { error: AppError }) => {
    const current = waiting;
    if (!current) return;
    waiting = null;
    clearTimeout(current.timer);
    current.settle(outcome);
  };

  const requestPicked = (request: PickRequest): Promise<Picked> => {
    if (waiting) return Promise.reject(excelRefusal('excel_choice_pending', 'Una scelta di file è già in corso: completarla o annullarla.'));
    return new Promise<Picked>((resolve, reject) => {
      const id = newId();
      const timer = setTimeout(() => finish({ error: excelRefusal('excel_no_choice', 'Nessun file scelto.') }), timeoutMs);
      timer.unref?.();
      waiting = { id, request, timer, settle: (outcome) => ('path' in outcome ? resolve(outcome) : reject(outcome.error)) };
      try {
        write(`LEXCRAFT_PICK id=${id} mode=${request.mode} name=${b64(request.name)} ext=${request.ext}\n`);
      } catch {
        finish({ error: excelRefusal('excel_no_shell', 'La scelta del file non è disponibile.', 503) });
      }
    });
  };

  return {
    request: (request) => requestPicked(request).then((picked) => picked.path),
    requestPicked,

    handleLine(line) {
      const match = ANSWER.exec(line.replace(/\r$/, ''));
      if (!match) return false;
      const current = waiting;
      if (!current || current.id !== match[1]) return true;
      if (match[2] === 'cancel') {
        finish({ error: excelRefusal('excel_cancelled', current.request.cancelled) });
        return true;
      }
      const chosen = decodeUtf8(match[3]);
      try {
        const copy = current.request.ext === 'zip' ? ZIP_PATH_COPY : PATH_COPY;
        if (chosen === null) throw excelRefusal('excel_path', copy);
        const archiveOpened = current.request.ext === 'zip' && current.request.mode === 'open';
        const saved = archiveOpened && match[4] ? decodeUtf8(match[4]) : null;
        if (current.request.ext === 'zip') finish({ path: assertZipPath(chosen), saved: saved || null });
        else finish({ path: current.request.mode === 'open' ? assertOpenPath(chosen) : assertWorkbookPath(chosen), saved: null });
      } catch (error) {
        finish({ error: error instanceof AppError ? error : excelRefusal('excel_path', current.request.ext === 'zip' ? ZIP_PATH_COPY : PATH_COPY) });
      }
      return true;
    },

    pending: () => waiting !== null,

    close() {
      finish({ error: excelRefusal('excel_cancelled', waiting?.request.cancelled ?? 'Operazione annullata.') });
    },
  };
}

// --- The one picker of the running server -------------------------------------------------------------------------

let shell: ShellPicker | null = null;
let shellWrite: ((line: string) => void) | null = null;

/** Called by the local entry once the shell's channel exists: the routes ask this picker, and the entry feeds it the shell's lines. */
export function attachShellPicker(write: (line: string) => void, options: Pick<ShellPickerOptions, 'timeoutMs' | 'newId'> = {}): ShellPicker {
  shell?.close();
  shell = createShellPicker({ write, ...options });
  shellWrite = write;
  return shell;
}

export function detachShellPicker(): void {
  shell?.close();
  shell = null;
  shellWrite = null;
}

/** Writes one line on the shell's channel (a line of `archive/export.ts`); false when no shell is attached or the write failed. */
export function tellShell(line: string): boolean {
  if (!shellWrite) return false;
  try {
    shellWrite(line);
    return true;
  } catch {
    return false;
  }
}

/** Asks the shell for a path. Without a shell (the server was not started by the app) there is nobody to ask: 503. */
export function requestPick(request: PickRequest): Promise<string> {
  if (!shell) return Promise.reject(excelRefusal('excel_no_shell', "La scelta del file non è disponibile: serve l'app.", 503));
  return shell.request(request);
}

/** The same, with the password the shell's keychain keeps for an archive opened (`saved`), if it sent one. */
export function requestPickWithSaved(request: PickRequest): Promise<Picked> {
  if (!shell) return Promise.reject(excelRefusal('excel_no_shell', "La scelta del file non è disponibile: serve l'app.", 503));
  return shell.requestPicked(request);
}
