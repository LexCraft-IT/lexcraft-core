/**
 * The desktop app's local server (G-612, spec §6): the same Express app on the encrypted local file, started by the
 * app's shell, serving the built web from the same origin.
 *
 * The contract with the shell:
 * - environment: LEXCRAFT_DATA_DIR (the data folder), LEXCRAFT_WEB_DIR (the built web), optionally LEXCRAFT_PORT
 *   (the preferred port, 47310 by default) and LEXCRAFT_SQL_DIR (the local SQL: `sql/` beside the bundle that
 *   `npm run build:local` makes, else prisma/local);
 * - environment, the practice folder (spec docs/superpowers/specs/2026-11-28-work-three-levels-design.md §8): LEXCRAFT_FOLDER_DIR,
 *   an absolute path the shell chose with its native dialog, like LEXCRAFT_DATA_DIR (no route ever takes a path, so the page
 *   never chooses one). Without it the folder is off. With it the server writes the practices there as plain files, at start-up
 *   and after each write to Work, and tells nothing on stdout. It refuses a folder that is the filesystem root, the data folder,
 *   inside it, or around it (the encrypted database never sits in a plain-text folder): it logs that on stderr, once, and runs
 *   without the folder. Optionally LEXCRAFT_FOLDER_NAMES=`codes`: the folders of the practices are named by code alone, so a path
 *   carries no name (default `titles`: a code and a short title);
 * - stdin, first line: `key=<64 hex> launch=<secret>`. The database key comes from the system's keychain; the launch
 *   secret is made by the shell for this launch. Neither is ever written to a file, a log or the environment;
 * - stdout, once it listens on 127.0.0.1: `LEXCRAFT_READY port=<n> ready_ms=<t>`;
 * - stdout, afterwards, when Work's alert job finds alerts that are new (spec §6.3, `src/work/noticeJob.ts`), one line each
 *   time: `LEXCRAFT_NOTIFY count=<n> text=<base64 of the UTF-8 text>`. `<n>` is how many alerts are new and the text is the
 *   system notification's body, Italian, counts only («2 scadenze oggi, 1 udienza domani»): it never names a client, a
 *   counterparty or an event, and the shell shows it as it is. The job checks at start, every 60 s and after each write
 *   to Work, tells nothing between 00:00 and 07:00 in Rome (a locked screen at night stays dark: what became due waits for
 *   the morning), and stops with the server. Any other line on stdout is for the shell to ignore;
 * - environment, optionally: LEXCRAFT_ONLINE_ORIGIN=https://<host>, the online server the sources go through (G-659). Only an
 *   https origin with no path counts, and not when NODE_TLS_REJECT_UNAUTHORIZED is 0; anything else is warned of on stderr and
 *   the sources answer 503 as without it.
 *   Never a default and never another variable;
 * - stdin, after the launch line, any number of times: `access=<token> expires=<unix seconds>` (the account's access
 *   token, base64url up to 512 characters, and when it ends) or `access=` (signed out: the token is forgotten at once).
 *   A token is used until 30 s before it expires. A line that is neither is ignored with a warning on stderr that never
 *   shows it. The token lives in memory only, goes to the online origin as a Bearer header on the source routes and
 *   nowhere else, and is never logged or written;
 * - stdout, when a source route that a lawyer's action calls needs a token it does not have (not the web's
 *   background call, `/fetch_alias_catalog`, which answers the 503 without asking; `/health` is answered locally):
 *   `LEXCRAFT_ACCESS_NEEDED reason=<missing|expired|refused>` (none held, the held one is past its time, the online
 *   server answered 401), at most one line per 5 s. The shell renews only when asked (G-678): unless the lawyer signed
 *   out (`access=`), the request waits up to 8 s (`ACCESS_WAIT_MS`) for the shell's next access line, a token or
 *   `access=`, and goes on with it; with no line in time it answers 503 `network_needed` (the renewal is stuck on the
 *   network); otherwise the web is answered 503 `online_sign_in`, never 401. The glosse ask with
 *   `reason=quiet` (renew with the refresh token held, never open a sign-in; a shell that does not know it ignores it),
 *   and ask nothing once signed out; their ask has its own 5 s window, so it never swallows a search's. `src/local/sources.ts` has the whole answer table;
 * - the sources on the computer (spec docs/superpowers/specs/2026-12-12-desktop-self-hosted-sources-design.md §1, §3,
 *   `src/local/scrapers.ts`):
 *   - stdout, right after READY and after each change: `LEXCRAFT_SOURCES_SETTINGS mode=<unset|local|online>
 *     glosse=<unset|on|off> counts=<unset|on|off>`, the lawyer's three choices (13 December 2026, «granulare»), kept in
 *     the local file: where the sources are read, whether the community's glosse are read online, whether anonymous
 *     counts of the norms looked up may be sent (off until he turns it on; nothing is sent yet). `unset` until he
 *     answered: the shell asks him at the first start (G-764) and offers them again in its menu;
 *   - stdin, his choices: `sources-mode=<local|online>`, `glosse-online=<on|off>`, `anonymous-counts=<on|off>`, at any
 *     time after the launch line (one that comes before READY is applied after it). Each is kept, then used, then
 *     announced; never changed here. The glosse are read online only with `on`; before the lawyer answered, as before
 *     the switch existed, except with `local` chosen for the sources (503 «sezione online»);
 *   - stdin, once the scrapers' process the shell started (`services/visualex/local_app.py`) says READY:
 *     `scrapers port=<n> secret=<s>`, its port on 127.0.0.1 and the launch secret the shell wrote to its stdin
 *     (32 to 128 of `[A-Za-z0-9_-]`); `scrapers=` when it stopped. Held in memory only, never logged; sent on every
 *     source request as `X-Lexcraft-Secret`. With `local` chosen and no process yet, the sources answer 503
 *     `sources_starting`; with `online` chosen and no online origin, 503 `online_unavailable`;
 * - stdout, when the lawyer presses «Collega» in the page (`POST /api/local/online/sign-in`, src/local/onlineStatus.ts):
 *   `LEXCRAFT_ACCESS_NEEDED reason=user`, at most one per 2 s, on its own window;
 * - stdout, when the page asks to open a page of LexCraft online in the system browser (`POST
 *   /api/local/online/open`, src/local/onlineStatus.ts; spec 2026-12-13-search-two-views §3.3):
 *   `LEXCRAFT_OPEN_WEB path=<the path>`, at most one per second. The path starts with one `/`, is printable ASCII with
 *   no space or backslash, at most 512 characters (`webPagePath`), so it stands in the line as it is; the
 *   shell checks it again, joins it to its own online origin and opens the browser. A shell that does not know the
 *   line ignores it;
 * - `LEXCRAFT_COMMUNITY_WRITE=1` in the environment: the shell's sign-in asks for `community:write` (G-850), so the app
 *   offers publishing in the community; without it no such route exists here;
 * - the access line may end with ` scopes=<a>,<b>` (the token's scopes, at most 8; without it, `sources:read` only),
 *   which `GET /api/local/online` reads to say whether the glosse can be read;
 * - stdout, when the lawyer confirms «Cancella i dati di questo computer» in the page (`POST /api/local/wipe`,
 *   src/local/wipe.ts, T201): `LEXCRAFT_WIPE folders=<0|1>`, at most one per 5 s. With `folders=1` and a practice folder,
 *   `wipe-manifest.json` in the data folder is written first: `{ version: 1, files, dirs, empty }`, paths relative to the
 *   folder's root, `/`-separated: the files the folder writer recorded, the `_lexcraft/` folders of its copies (whole), the
 *   folders the layout makes (only when empty). The folder's writer stops before. The shell reads it,
 *   stops this server and deletes the data folder, the keys and, with `folders=1`, only what the manifest lists;
 * - stdout, from the page's part in connecting an account (src/local/account.ts, T201), at most one each per 2 s:
 *   `LEXCRAFT_SIGN_OUT` (sign out of LexCraft online only; the local profile stays), `LEXCRAFT_SOURCES_CHOOSE` (open
 *   «Fonti e dati…»), `LEXCRAFT_SOURCES_CLEAR` (stop the scrapers and remove the local sources' data, the data folder's
 *   `sources/`; only while the sources are read online). The page's «Usa LexCraft online» is taken as `sources-mode=online`
 *   on stdin is, and announced back;
 * - `LEXCRAFT_APP_UPDATES=1` in the environment: this build of the app updates itself, so `/version` says
 *   `app.updates: true` and the page offers «Cerca aggiornamenti». On stdout, when the lawyer clicks it (`POST
 *   /api/local/updates/check`, src/local/updates.ts): `LEXCRAFT_UPDATES_CHECK`, at most one per 2 s, with no version and
 *   no address. The shell looks, answers in its own dialog and installs only on «Riavvia ora» there; one that does not
 *   know the line ignores it;
 * - stdout, when a route needs a file the lawyer must choose or save (spec §5.8; today the Excel export and import,
 *   `src/work/excel/pick.ts`), one line: `LEXCRAFT_PICK id=<uuid> mode=<save|open> name=<base64 of the UTF-8 suggested file
 *   name> ext=<xlsx|zip>`. With `mode=save` the shell opens its native «Save as» dialog; with `mode=open` its native «Open»
 *   dialog for an existing file (the import); either proposes `name` (a hint the «Open» dialog may ignore) and offers the
 *   extension `ext` names only (`zip`: the archive of «Esporta tutto», src/work/archive/),
 *   and answers with ONE line on stdin, after the launch line: `pick id=<uuid> path=<base64 of the UTF-8 absolute path>` or
 *   `pick id=<uuid> cancel`. Base64 is the standard alphabet with padding; `<uuid>` is the one in the request, lowercase. Only
 *   one request is pending at a time, whichever its mode; an unanswered one ends after five minutes and a late answer is
 *   ignored; a path that is not absolute, has a `..` segment or does not end in the extension asked is refused (for `open`
 *   of a workbook, a macro or binary workbook, `.xlsm`, `.xlsb`, `.xls`, with its reason). The name never holds a client's
 *   name, and the page never sees the path. For an archive opened (`mode=open ext=zip`) the shell may add
 *   ` saved=<base64 of the UTF-8 password>` after the path: what its keychain keeps for an archive of that file name,
 *   used by «Importa tutto» only when the lawyer asks for the saved password, never logged;
 * - stdout, after «Esporta tutto» wrote an archive and the lawyer asked to keep its password (src/work/archive/export.ts):
 *   `LEXCRAFT_ARCHIVE_PASSWORD name=<base64 of the UTF-8 file name> secret=<base64 of the UTF-8 password>`. The shell keeps
 *   it in the system's keychain as an item of its own (service «LexCraft — archivi esportati», account the file name),
 *   which the wipe does not remove; nothing else ever holds it, and nothing logs the line;
 * - the shell then calls `POST /__lexcraft/session` with `Authorization: Bearer <launch secret>` and sets the cookies
 *   it receives in the window (src/local/guards.ts);
 * - once that exchange has been answered, Work's one-time steps start, when this build has one this file has not run
 *   (`src/work/upgrade/startup.ts`). Every request that reaches the app waits for them, up to 20 seconds and then
 *   503 `work_upgrading` with `Retry-After`; the page's files, the online status and the sources' routes do not wait;
 *   the alert job starts after them, and not at all if one failed. Never before READY, which the shell waits 30
 *   seconds for before it kills the process, and never before the exchange, which it gives 10 and which uses the
 *   database. On stderr, one line per step (`work upgrade <step>: <counts>`), or `work upgrade failed: <kind of
 *   error>`: counts and kinds, never a name;
 * - the AI applications' channel (spec docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md, src/local/mcp.ts):
 *   - stdout, when the lawyer asks in the page to connect an application:
 *     `LEXCRAFT_MCP_CONNECT request=<id> client=<claude-desktop|claude-code|other> access=<full|read>`; the shell asks
 *     him in its own dialog;
 *   - stdin, his answer: `mcp-grant=<id> client=<client> access=<full|read> hash=<64 hex>` (the SHA-256 of the token
 *     the shell made; the token itself never comes here) or `mcp-deny=<id>`;
 *   - stdout, once granted: `LEXCRAFT_MCP_GRANTED request=<id> connection=<uuid> address=<base64url>`, the address being
 *     the socket's path (macOS, Linux) or the pipe's name (Windows) the MCP process connects to; the shell then writes
 *     the application's configuration, and when it cannot, `mcp-revoke=<connection>` on stdin;
 *   - stdout, when a grant is not kept (it answers no request pending: expired after 10 minutes, replaced by a newer one
 *     for the same application, answered already, another client or access than asked; or the file is not ready):
 *     `LEXCRAFT_MCP_REFUSED request=<id>`, and the shell forgets the token it made;
 *   - stdout, when a connection is revoked (in the page, or by the shell's `mcp-revoke=`):
 *     `LEXCRAFT_MCP_REVOKED connection=<uuid> client=<client>`, for the shell to take the entry out of the application's
 *     configuration;
 *   - a file an application asks to put into a practice (G-726, `src/local/mcpFiles.ts`), on stdout:
 *     `LEXCRAFT_MCP_FILE request=<id> client=<client> action=<import|version> size=<bytes> practice=<code>
 *     title=<base64url> document=<base64url> path=<base64url>` (the practice's name; the document a version goes over,
 *     empty for an import; the file's real path, links followed: UTF-8, either of the first two may be empty). The shell
 *     asks the lawyer in its own dialog, with the whole path, the name, the size and the practice, and answers on stdin
 *     `mcp-file=<id> answer=<yes|no>`. A yes is taken once and within five minutes; nothing of the file is read before;
 *   - stdout, `LEXCRAFT_MCP_FILE_REFUSED request=<id> client=<client> practice=<code>
 *     reason=<missing|blocked|empty|too_large|failed|expired>`: there is nothing to ask, and the shell tells the lawyer why
 *     in a dialog. For the first four it answers `mcp-file=<id> answer=no` once he has closed it (the application must
 *     not learn from the time taken that the file was not there); `failed` (he said yes and the file could not go in) and
 *     `expired` (he said yes too late) wait for no answer;
 *   - the calculators (spec docs/superpowers/specs/2026-12-21-app-calculators-design.md, src/local/calculators/): the build
 *     lays mcp-legal-it's `legal-it/catalog.json` beside this server's folder, and without it there are none. On stdout,
 *     when the lawyer asks for it in the page, `LEXCRAFT_CALCULATORS_OPEN`: the shell shows `<data folder>/calcolatori`,
 *     and nothing else, in the file manager;
 *   - the socket or pipe is open while a connection is live, from the end of Work's one-time steps, and never served
 *     on the window's port;
 * - when stdin closes, however the shell ended, the server closes the database and exits. Every line after the launch
 *   line (the access lines, the scrapers' and the sources-mode lines, the pick answers and the `mcp-` lines above) is read by the one reader of stdin
 *   (`readStdin`), which does not change that contract. Any other line on stdin is ignored with a warning that never shows it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { AccessHolder, onlineFromEnv } from './access';
import { LAUNCH_SECRET } from './guards';
import { ScrapersHolder, SourcesSettings, isSettingLine } from './scrapers';

const started = process.hrtime.bigint();
const elapsedMs = (): number => Number((process.hrtime.bigint() - started) / 1_000_000n);
const PORT_TRIES = 5;

/**
 * Why a folder the shell gave cannot hold the practice folder, or null when it can: it must be absolute, and neither the
 * filesystem root nor the data folder, nor inside it, nor around it (the encrypted database never sits in a plain-text
 * folder, and a plain-text folder never holds the database). The words carry no path.
 */
export function folderRootProblem(folderDir: string, dataDir: string): string | null {
  if (!path.isAbsolute(folderDir)) return 'LEXCRAFT_FOLDER_DIR is not absolute: the practice folder is off';
  // Through links, and in one case where the filesystem ignores it (Windows, macOS's default volumes): a folder given in
  // other letters, or through a link, is the same folder.
  const real = (folder: string): string => {
    const resolved = path.resolve(folder);
    let probe = resolved;
    const rest: string[] = [];
    for (;;) {
      try {
        const found = path.join(fs.realpathSync.native(probe), ...rest.reverse());
        return process.platform === 'win32' || process.platform === 'darwin' ? found.toLowerCase() : found;
      } catch {
        const up = path.dirname(probe);
        if (up === probe) return resolved;
        rest.push(path.basename(probe));
        probe = up;
      }
    }
  };
  const root = real(folderDir);
  const data = real(dataDir);
  const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);
  if (root === path.parse(root).root) return 'LEXCRAFT_FOLDER_DIR is the filesystem root: the practice folder is off';
  if (within(root, data) || within(data, root)) return 'LEXCRAFT_FOLDER_DIR is the data folder or holds it: the practice folder is off';
  return null;
}

function fail(message: string): never {
  process.stderr.write(`[lexcraft] ${message}\n`);
  process.exit(1);
}

/** The stdin line's two secrets, or null when it is not exactly `key=<64 hex> launch=<secret>`. */
export function parseLaunchLine(line: string): { keyHex: string; launchSecret: string } | null {
  const match = /^key=([0-9a-f]{64}) launch=(\S+)$/.exec(line.trim());
  if (!match || !LAUNCH_SECRET.test(match[2])) return null;
  return { keyHex: match[1], launchSecret: match[2] };
}

/**
 * The server's own secrets, derived from the database key (HKDF-SHA256, one label each): stable across launches,
 * never written anywhere, and protected by the keychain as the key is. Knowing one tells nothing of the key.
 */
export function derivedSecrets(keyHex: string): { jwtSecret: string; filesKey: string; workFilesKey: string } {
  const key = Buffer.from(keyHex, 'hex');
  const derive = (label: string, length: number) => Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), label, length));
  return {
    jwtSecret: derive('lexcraft-local jwt', 48).toString('base64url'),
    filesKey: derive('lexcraft-local pratica-files', 32).toString('base64'),
    // A practice's documents (spec 2026-12-07-work-documents-design §4): a store and a key of their own.
    workFilesKey: derive('lexcraft-local work-files', 32).toString('base64'),
  };
}

/**
 * Reads stdin line by line for the whole life of the process, with one reader: the first line is the launch line, the
 * ones after it are the account's access lines (`access`) and the answers of the pick channel (`pick`, given to
 * `others`). A reader of its own per phase, or per kind of line, could swallow a line that arrives with another one.
 */
function readStdin(access: AccessHolder, others: (line: string) => boolean): Promise<string> {
  return new Promise((resolve) => {
    const lines = readline.createInterface({ input: process.stdin });
    const timer = setTimeout(() => fail('no launch line on stdin within 10 s'), 10_000);
    const closed = () => fail('stdin closed before the launch line');
    lines.once('close', closed);
    let launched = false;
    lines.on('line', (line) => {
      if (!launched) {
        launched = true;
        clearTimeout(timer);
        lines.off('close', closed);
        resolve(line);
        return;
      }
      if (line.trim() === '') return;
      // Nothing of the line in the message: it may hold a token.
      if (!access.apply(line) && !others(line)) process.stderr.write('[lexcraft] ignoring a stdin line the server does not know\n');
    });
  });
}

/**
 * A fixed port, so the page's origin (and its local storage) stays the same across launches; a few fallbacks, then a
 * port the system assigns. On Windows, Hyper-V and WinNAT reserve whole ranges of ports, which answer EACCES: the next
 * few ports may sit in the same range, and an app that does not start is worse than one whose page starts afresh.
 */
function listen(server: http.Server, first: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (port: number, left: number) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        const unavailable = error.code === 'EADDRINUSE' || error.code === 'EACCES';
        if (unavailable && left > 1) attempt(port + 1, left - 1);
        else if (unavailable && port !== 0) {
          process.stderr.write(`[lexcraft] ports ${first}-${port} unavailable (${error.code}): a port the system assigns, this time\n`);
          attempt(0, 1);
        } else reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve((server.address() as AddressInfo).port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    attempt(first, PORT_TRIES);
  });
}

async function main(): Promise<void> {
  // First of all: the configuration reads no `.env` in local mode (src/config.ts), and no source is reached.
  process.env.LEXCRAFT_MODE = 'local';
  const dataDir = path.resolve(process.env.LEXCRAFT_DATA_DIR || fail('LEXCRAFT_DATA_DIR is not set'));
  const webDir = path.resolve(process.env.LEXCRAFT_WEB_DIR || fail('LEXCRAFT_WEB_DIR is not set'));
  const bundled = path.join(__dirname, 'sql');
  const sqlDir = path.resolve(process.env.LEXCRAFT_SQL_DIR || (fs.existsSync(path.join(bundled, 'init.sql')) ? bundled : path.join(__dirname, '../../prisma/local')));
  const preferredPort = Number(process.env.LEXCRAFT_PORT || 47310);
  if (!Number.isInteger(preferredPort) || preferredPort < 1024 || preferredPort > 65535 - PORT_TRIES) fail('LEXCRAFT_PORT is not a usable port');

  // The online origin of the sources, if the shell names a usable one; the account's access arrives on stdin later.
  const { origin: onlineOrigin, warning: onlineWarning } = onlineFromEnv(process.env);
  if (onlineWarning) process.stderr.write(`[lexcraft] ${onlineWarning}\n`);
  const access = new AccessHolder({ write: (line) => process.stdout.write(line) });
  // The scrapers' process may be ready before this server is: its line is taken from the start, as the access lines.
  const scrapers = new ScrapersHolder();
  // The lawyer's choice may come before the file is open: kept, and applied once it is.
  const earlyModes: string[] = [];
  let onShellLine: (line: string) => boolean = (line) => {
    if (!isSettingLine(line)) return false;
    earlyModes.push(line);
    return true;
  };
  const launch = parseLaunchLine(await readStdin(access, (line) => scrapers.apply(line) || onShellLine(line)));
  if (!launch) fail('the launch line is not `key=<64 hex> launch=<secret>`');
  // stdin stays open (the reader above keeps reading it): its end is the shell's end, from now on, start-up included.
  let stop: ((why: string) => void) | null = null;
  const shellGone = () => {
    if (stop) return stop('stdin closed');
    process.stderr.write('[lexcraft] stopping (stdin closed during start-up)\n');
    process.exit(0);
  };
  process.stdin.once('end', shellGone);
  process.stdin.once('close', shellGone);
  process.stdin.resume();

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The process's folder is the data folder, which only this user can write, whatever folder the shell started it in.
  process.chdir(dataDir);
  const file = path.join(dataDir, 'lexcraft.db');
  const newFile = !fs.existsSync(file);
  const filesDir = path.join(dataDir, 'pratica-files');
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  const workFilesDir = path.join(dataDir, 'work-files');
  fs.mkdirSync(workFilesDir, { recursive: true, mode: 0o700 });

  // One process per data folder, and the file at this build's schema, before anything else opens it.
  const { holdInstanceLock, setLocalKey } = await import('./database');
  const { migrateLocal } = await import('./migrate');
  holdInstanceLock(file);
  migrateLocal({ file, keyHex: launch.keyHex, sqlDir, backupsDir: path.join(dataDir, 'backups') });

  // The port first: the app's configuration reads its own origin when it loads.
  const server = http.createServer();
  const port = await listen(server, preferredPort);
  const origin = `http://127.0.0.1:${port}`;
  const { jwtSecret, filesKey, workFilesKey } = derivedSecrets(launch.keyHex);
  Object.assign(process.env, {
    LEXCRAFT_MODE: 'local',
    NODE_ENV: 'production',
    DATABASE_URL: `file:${file}`,
    LEXCRAFT_DB_FILE: file,
    JWT_SECRET: jwtSecret,
    ALLOWED_ORIGINS: origin,
    SESSION_COOKIE_SECURE: 'false',
    // The window's session lasts as long as the launch: each launch ends the earlier ones (src/local/profile.ts), and
    // locally there is no sign-in to make a new one, so it must not expire while the app is open.
    SESSION_IDLE_DAYS: '3650',
    SESSION_MAX_DAYS: '3650',
    REDIS_ENABLED: 'false',
    MERLT_ENABLED: 'false',
    NORMA_WATCH_ENABLED: 'false',
    PRATICA_FILES_DIR: filesDir,
    PRATICA_FILES_KEY: filesKey,
    WORK_FILES_DIR: workFilesDir,
    WORK_FILES_KEY: workFilesKey,
  });
  setLocalKey(launch.keyHex);

  const { buildLocalServer } = await import('./server');
  const { prisma } = await import('../lib/prisma');
  // The lawyer's choices (the contract above): the sources' mode, the glosse online, the anonymous counts, kept in the
  // file's own table.
  const sourcesMode = new SourcesSettings({
    read: async (key) => (await prisma.$queryRaw<Array<{ value: string }>>`SELECT "value" FROM "_lexcraft_meta" WHERE "key" = ${key}`)[0]?.value ?? null,
    save: async (key, value) => void (await prisma.$executeRaw`INSERT OR REPLACE INTO "_lexcraft_meta" ("key", "value") VALUES (${key}, ${value})`),
    write: (line) => process.stdout.write(line),
  });
  await sourcesMode.load();
  // Publishing in the community (G-850): the yes is the account's, on the web's page; the no is kept here too.
  const { CommunityPermission, WITHDRAWN_KEY } = await import('./communityPermission');
  const { withdrawOnline } = await import('./communityWrites');
  // Only for a shell that asks for the permission when it signs in, and says so (`LEXCRAFT_COMMUNITY_WRITE=1`): with an
  // older one the page would send the lawyer to a consent page without the box.
  const community = onlineOrigin && process.env.LEXCRAFT_COMMUNITY_WRITE === '1'
    ? new CommunityPermission({
      access,
      withdrawOnline: (token) => withdrawOnline(onlineOrigin, token),
      kept: (await prisma.$queryRaw<Array<{ value: string }>>`SELECT "value" FROM "_lexcraft_meta" WHERE "key" = ${WITHDRAWN_KEY}`)[0]?.value ?? null,
      save: async (value) => void (await prisma.$executeRaw`INSERT OR REPLACE INTO "_lexcraft_meta" ("key", "value") VALUES (${WITHDRAWN_KEY}, ${value})`),
    })
    : null;
  // The calculators of mcp-legal-it (G-837, G-838): what the shell bundled beside this server, the lawyer's choice, the
  // folder of the files four of them write.
  const { CALCULATORS_KEY, Calculators, readBundled } = await import('./calculators/choice');
  const { CalculatorFiles } = await import('./calculators/files');
  const { calculatorsForMcp } = await import('./calculators/routes');
  const calculatorFiles = new CalculatorFiles(dataDir);
  // A file finished while the lawyer deleted this computer's data (T201) made the folder again: none outlives the data.
  if (newFile) calculatorFiles.clean(true);
  calculatorFiles.start();
  const bundledCalculators = readBundled(path.join(__dirname, '../legal-it/catalog.json'));
  const calculators = bundledCalculators && new Calculators({
    bundled: bundledCalculators,
    read: async () => (await prisma.$queryRaw<Array<{ value: string }>>`SELECT "value" FROM "_lexcraft_meta" WHERE "key" = ${CALCULATORS_KEY}`)[0]?.value ?? null,
    save: async (value) => void (await prisma.$executeRaw`INSERT OR REPLACE INTO "_lexcraft_meta" ("key", "value") VALUES (${CALCULATORS_KEY}, ${value})`),
  });
  const { ensureLocalProfile } = await import('./profile');
  const profile = await ensureLocalProfile();
  const { localDocumentSweep, localDraftRecovery, localFolderJob, localNoticeJob, localUpgradeGate } = await import('./work');
  // Work's one-time steps: the answer to the shell's exchange starts them (the contract above), never this start-up.
  const gate = localUpgradeGate()(profile.id);
  let stopping = false;
  // The AI applications' channel (the contract above): its socket or pipe opens once the steps are done.
  const { localMcpFileTarget, localMcpStore } = await import('./work');
  const { McpChannel, listenMcp, mcpListener, parseMcpLine, socketPath } = await import('./mcp');
  const { McpFileRequests } = await import('./mcpFiles');
  const { whenReady } = await import('./guards');
  const { generateAccessToken } = await import('../utils/jwt');
  const { LOCAL_PROFILE } = await import('./profile');
  const { default: app } = await import('../app');
  const mcpStore = localMcpStore();
  const socket = process.platform === 'win32' ? null : socketPath(dataDir);
  if (process.platform !== 'win32' && !socket) process.stderr.write('[lexcraft] the data folder\'s path is too long for a socket: no AI application can connect\n');
  // A file of the computer, asked by an AI application and allowed by the lawyer in the shell's dialog (G-726).
  const mcpFiles = new McpFileRequests({
    rules: {
      platform: process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux',
      home: os.homedir(),
      appFolders: [dataDir, webDir, __dirname, path.dirname(process.execPath)],
      maxBytes: 100 * 1024 * 1024,
    },
    target: localMcpFileTarget(profile.id),
    write: (line) => process.stdout.write(line),
    record: (event) => mcpStore.record(event),
    live: () => mcpStore.listLive(),
  });
  // The sources' reads an AI application asks (T214): the window's routes, with the same switch and the same account.
  const { localSources } = await import('./sources');
  const channelSources = localSources('local', onlineOrigin ? { origin: onlineOrigin, access } : null, { scrapers, mode: () => sourcesMode.mode(), glosse: () => sourcesMode.glosse() });
  // The core's own reads (T216): a dossier's norm or decision written in words, an entry's text, the Massimario. Through
  // the same switch and account, on a listener of its own that only this process can use (`coreReads.ts`).
  const { coreSources } = await import('./sources');
  const { listenCoreReads } = await import('./coreReads');
  const { useLocalReads } = await import('../norms/resolveReference');
  const coreReads = await listenCoreReads(coreSources(onlineOrigin ? { origin: onlineOrigin, access } : null, { scrapers, mode: () => sourcesMode.mode(), glosse: () => sourcesMode.glosse() }));
  useLocalReads(coreReads);
  const mcpServer = http.createServer(mcpListener({
    store: mcpStore,
    files: mcpFiles,
    api: whenReady(gate.pass, app),
    sources: channelSources,
    ...(calculators ? { calculators: (writes: boolean) => calculatorsForMcp(calculators, calculatorFiles, writes) } : {}),
    glosses: async () => {
      const { isSwitchOn } = await import('../assistant/switches');
      return (await isSwitchOn('assistant_glosses')) && (await isSwitchOn('assistant_passages'));
    },
    accessToken: () => generateAccessToken(profile.id, LOCAL_PROFILE.email, profile.tokenVersion),
  }));
  let mcpOpen = false;
  let mcpWanted = false;
  let mcpBusy: Promise<void> = Promise.resolve();
  const mcpAddress = async (): Promise<string> => (process.platform === 'win32' ? mcpStore.pipeName() : (socket as string));
  // Open while a connection is live, closed when the last is revoked; one change at a time.
  // Not before the file is ready: the steps hold the one connection, and a file whose step failed serves no AI.
  let workReady = false;
  const syncMcp = (live: number) => {
    if (!workReady) return;
    mcpWanted = live > 0;
    mcpBusy = mcpBusy.then(async () => {
      if (mcpWanted && !mcpOpen && !stopping) {
        await listenMcp(mcpServer, await mcpAddress());
        mcpOpen = true;
      } else if (!mcpWanted && mcpOpen) {
        const closed = new Promise<void>((resolve) => mcpServer.close(() => resolve()));
        // At once: a connection kept alive would otherwise hold the close, and the next grant would wait behind it.
        mcpServer.closeAllConnections();
        await closed;
        mcpOpen = false;
      }
    }).catch((error: unknown) => {
      process.stderr.write(`[lexcraft] the AI applications' channel: ${error instanceof Error && 'code' in error ? String((error as NodeJS.ErrnoException).code) : 'error'}\n`);
    });
  };
  const channel = socket || process.platform === 'win32'
    ? new McpChannel({ store: mcpStore, write: (line) => process.stdout.write(line), address: mcpAddress, onLiveCount: syncMcp, ready: () => gate.pass().then(() => gate.passed) })
    : null;
  const mcpLine = (line: string): boolean => {
    if (mcpFiles.handleLine(line)) return true;
    const parsed = channel ? parseMcpLine(line) : null;
    if (!parsed || !channel) return false;
    void channel.apply(parsed);
    return true;
  };
  // Work's alert job and the practice folder: the shell shows what the first writes (the contract above). After READY,
  // so neither delays the window, and after the steps (at once, when there is none to run). Not at all when a step
  // failed: Work answers 503 until the next launch, and both would read a file this build expects otherwise.
  // The practice folder (spec §8): on only when the shell gave one. A reason to refuse is told once, with no path.
  let folderOptions: { root: string; names: 'titles' | 'codes' } | null = null;
  const folderDir = process.env.LEXCRAFT_FOLDER_DIR;
  if (folderDir) {
    const root = path.resolve(folderDir);
    const problem = folderRootProblem(folderDir, dataDir);
    if (problem) process.stderr.write(`[lexcraft] ${problem}\n`);
    else folderOptions = { root, names: process.env.LEXCRAFT_FOLDER_NAMES === 'codes' ? 'codes' : 'titles' };
  }
  // «Cancella anche le cartelle delle pratiche» (T201): the files the folder writer recorded, listed for the shell in the
  // data folder before the line; without the box, or without a folder, no list (and none left from before).
  const { WIPE_MANIFEST_FILE } = await import('./wipe');
  const { localFolderWipeManifest } = await import('./work');
  const prepareWipe = async (folders: boolean): Promise<void> => {
    const file = path.join(dataDir, WIPE_MANIFEST_FILE);
    if (!folders || !folderOptions) return void fs.rmSync(file, { force: true });
    await gate.pass();
    if (!(await gate.passed)) throw new Error('work not ready');
    // The folder's writer stops first: a file it wrote after the list would not be in it.
    folderJob?.stop();
    folderJob = null;
    const manifest = await localFolderWipeManifest()();
    fs.writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  };
  server.on('request', buildLocalServer({ port, webDir, launchSecret: launch.launchSecret, profileId: profile.id, online: onlineOrigin ? { origin: onlineOrigin, access } : null, local: { scrapers, mode: () => sourcesMode.mode(), glosse: () => sourcesMode.glosse() }, ready: gate.pass, mcp: channel, community, calculators: { calculators, files: calculatorFiles }, shellLine: (line) => process.stdout.write(line), prepareWipe, account: {
    online: Boolean(onlineOrigin),
    choices: () => ({ sources: sourcesMode.mode(), glosse: sourcesMode.glosse() }),
    // The lawyer's click in the page, taken as the shell's own line is.
    setMode: (mode) => {
      sourcesMode.apply(`sources-mode=${mode}`);
      return sourcesMode.settled();
    },
    sourcesDir: path.join(dataDir, 'sources'),
  } }));
  // The pick channel (the contract above): the routes ask the shell through stdout, its answers arrive on stdin.
  const shellPicker = (await import('./work')).localShellPicker()((line) => process.stdout.write(line));
  onShellLine = (line) => {
    if (line.trimStart().startsWith('mcp-')) return mcpLine(line);
    return sourcesMode.apply(line) || shellPicker.handleLine(line);
  };
  process.stdout.write(`LEXCRAFT_READY port=${port} ready_ms=${elapsedMs()}\n`);
  sourcesMode.announce();
  for (const line of earlyModes.splice(0)) sourcesMode.apply(line);
  let noticeJob: { stop: () => void } | null = null;
  let folderJob: { stop: () => void } | null = null;
  void gate.passed.then((ready) => {
    workReady = ready;
    if (!ready || stopping) return;
    noticeJob = localNoticeJob()({ userId: profile.id, write: (line) => process.stdout.write(line) });
    if (folderOptions) folderJob = localFolderJob()({ userId: profile.id, ...folderOptions });
    if (channel) void mcpStore.countLive().then(syncMcp, () => undefined);
    // The editor's drafts become versions first (no session survives a launch; editor spec §2.1), then the documents' orphans
    // are swept, once: a failure of either is reported by kind and never stops the app nor the other.
    void localDraftRecovery()()
      .catch((error: unknown) => process.stderr.write(`[lexcraft] work documents draft recovery failed: ${error instanceof Error ? error.name : typeof error}\n`))
      .then(() => localDocumentSweep()())
      .catch((error: unknown) => process.stderr.write(`[lexcraft] work documents sweep failed: ${error instanceof Error ? error.name : typeof error}\n`));
  });

  stop = (why: string) => {
    if (stopping) return;
    stopping = true;
    noticeJob?.stop();
    folderJob?.stop();
    shellPicker.close();
    mcpFiles.close();
    calculatorFiles.stop();
    if (mcpOpen) mcpServer.close();
    mcpServer.closeAllConnections();
    useLocalReads(null);
    void coreReads.close();
    process.stderr.write(`[lexcraft] stopping (${why})\n`);
    setTimeout(() => process.exit(0), 3000).unref();
    setInterval(() => server.closeIdleConnections(), 100).unref();
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  };
  // The shell is the only owner: when it goes, however it went, stdin ends and the server goes with it (above).
  if (process.stdin.readableEnded) stop('stdin closed');
  process.on('SIGTERM', () => stop?.('SIGTERM'));
  process.on('SIGINT', () => stop?.('SIGINT'));
}

if (require.main === module) {
  main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
}
