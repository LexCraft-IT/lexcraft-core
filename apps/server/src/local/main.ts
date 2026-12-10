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
 *   background calls, `/health` and `/fetch_alias_catalog`, which answer the 503 without asking):
 *   `LEXCRAFT_ACCESS_NEEDED reason=<missing|expired|refused>` (none held, the held one is past its time, the online
 *   server answered 401), at most one line per 5 s. The web is then answered 503 `online_sign_in`, never 401.
 *   `src/local/sources.ts` has the whole answer table;
 * - stdout, when the lawyer presses «Collega» in the page (`POST /api/local/online/sign-in`, src/local/onlineStatus.ts):
 *   `LEXCRAFT_ACCESS_NEEDED reason=user`, at most one per 2 s, on its own window;
 * - the access line may end with ` scopes=<a>,<b>` (the token's scopes, at most 8; without it, `sources:read` only),
 *   which `GET /api/local/online` reads to say whether the glosse can be read;
 * - stdout, when a route needs a file the lawyer must choose (spec §5.8; today the Excel export, `src/work/excel/pick.ts`),
 *   one line: `LEXCRAFT_PICK id=<uuid> mode=save name=<base64 of the UTF-8 suggested file name> ext=xlsx`. The shell opens its
 *   native «Save as» dialog (proposing `name`, offering `.xlsx` only) and answers with ONE line on stdin, after the launch
 *   line: `pick id=<uuid> path=<base64 of the UTF-8 absolute path>` or `pick id=<uuid> cancel`. Base64 is the standard
 *   alphabet with padding; `<uuid>` is the one in the request, lowercase. Only one request is pending at a time; an
 *   unanswered one ends after five minutes and a late answer is ignored; a path that is not absolute, has a `..` segment
 *   or does not end in `.xlsx` is refused. The name never holds a client's name, and the page never sees the path;
 * - the shell then calls `POST /__lexcraft/session` with `Authorization: Bearer <launch secret>` and sets the cookies
 *   it receives in the window (src/local/guards.ts);
 * - once that exchange has been answered, Work's one-time steps start, when this build has one this file has not run
 *   (`src/work/upgrade/startup.ts`). Every request that reaches the app waits for them, up to 20 seconds and then
 *   503 `work_upgrading` with `Retry-After`; the page's files, the online status and the sources' routes do not wait;
 *   the alert job starts after them, and not at all if one failed. Never before READY, which the shell waits 30
 *   seconds for before it kills the process, and never before the exchange, which it gives 10 and which uses the
 *   database. On stderr, one line per step (`work upgrade <step>: <counts>`), or `work upgrade failed: <kind of
 *   error>`: counts and kinds, never a name;
 * - when stdin closes, however the shell ended, the server closes the database and exits. Every line after the launch
 *   line (the access lines and the pick answers above) is read by the one reader of stdin (`readStdin`), which does not
 *   change that contract. Any other line on stdin is ignored with a warning that never shows it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { AccessHolder, onlineFromEnv } from './access';
import { LAUNCH_SECRET } from './guards';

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
  let onShellLine: (line: string) => boolean = () => false;
  const launch = parseLaunchLine(await readStdin(access, (line) => onShellLine(line)));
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
  const { ensureLocalProfile } = await import('./profile');
  const profile = await ensureLocalProfile();
  const { localDocumentSweep, localFolderJob, localNoticeJob, localUpgradeGate } = await import('./work');
  // Work's one-time steps: the answer to the shell's exchange starts them (the contract above), never this start-up.
  const gate = localUpgradeGate()(profile.id);
  server.on('request', buildLocalServer({ port, webDir, launchSecret: launch.launchSecret, profileId: profile.id, online: onlineOrigin ? { origin: onlineOrigin, access } : null, ready: gate.pass }));
  // The pick channel (the contract above): the routes ask the shell through stdout, its answers arrive on stdin.
  const shellPicker = (await import('./work')).localShellPicker()((line) => process.stdout.write(line));
  onShellLine = (line) => shellPicker.handleLine(line);
  process.stdout.write(`LEXCRAFT_READY port=${port} ready_ms=${elapsedMs()}\n`);
  // Work's alert job and the practice folder: the shell shows what the first writes (the contract above). After READY,
  // so neither delays the window, and after the steps (at once, when there is none to run). Not at all when a step
  // failed: Work answers 503 until the next launch, and both would read a file this build expects otherwise.
  // The practice folder (spec §8): on only when the shell gave one. A reason to refuse is told once, with no path.
  let folderOptions: { root: string; names: 'titles' | 'codes' } | null = null;
  const folderDir = process.env.LEXCRAFT_FOLDER_DIR;
  if (folderDir) {
    const root = path.resolve(folderDir);
    const problem = folderRootProblem(folderDir, dataDir);
    if (problem) process.stderr.write(`[lexcraft] ${problem}
`);
    else folderOptions = { root, names: process.env.LEXCRAFT_FOLDER_NAMES === 'codes' ? 'codes' : 'titles' };
  }
  let stopping = false;
  let noticeJob: { stop: () => void } | null = null;
  let folderJob: { stop: () => void } | null = null;
  void gate.passed.then((ready) => {
    if (!ready || stopping) return;
    noticeJob = localNoticeJob()({ userId: profile.id, write: (line) => process.stdout.write(line) });
    if (folderOptions) folderJob = localFolderJob()({ userId: profile.id, ...folderOptions });
    // The documents' orphans, once, after the steps: a failure is reported by kind and never stops the app.
    void localDocumentSweep()().catch((error: unknown) => process.stderr.write(`[lexcraft] work documents sweep failed: ${error instanceof Error ? error.name : typeof error}\n`));
  });

  stop = (why: string) => {
    if (stopping) return;
    stopping = true;
    noticeJob?.stop();
    folderJob?.stop();
    shellPicker.close();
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
