# Server runtime, errors, container, environment variables, the test suite

## Graceful shutdown

`src/index.ts` — graceful shutdown on SIGTERM/SIGINT: stop the background
jobs' timers (each job `index.ts` starts is stopped there: a new one too), `server.close()`, drop each
keep-alive socket as soon as it goes idle, `prisma.$disconnect()`, exit; a
forced exit after 10 s. The idle sweep is load-bearing: a socket that was
mid-request otherwise holds `close()` open for the whole keep-alive timeout
(~6 s, measured), past what a process manager may wait before its SIGKILL.

## Errors

`src/middleware/errorHandler.ts` — the only place a status is decided for an
unhandled throw. `AppError` carries its own, and an optional `code` answered as `error` beside the
Italian `detail` (a stable name the web can act on, e.g. `own_contribution`); a Zod `ZodError` becomes **400**
naming the offending fields; the JSON parser's own refusals (a malformed or too large body) keep
their 4xx with a fixed `detail`, logged by type only — their error carries the raw body; a transaction that
could not start or expired (Prisma's P2028, rolled back) is a **503** «riprova tra poco» with `error: "busy"`, logged; everything
else is a 500. Controllers therefore
call `schema.parse()` and let it throw, and must not catch it to hand-roll a status. The body is
`{ detail: string, errors?: [{ field, message }] }`: `detail` stays a plain
string because `services/api.ts` renders it straight to the user.
The older controllers' free-text fields have a maximum length (`utils/bodyLimits.ts`: `boundedText`,
`boundedTags`, `parseBody`; item 14 of the security inventory): a text or a list over it is a 400
`{ detail: "Campo «nota»: al massimo 50.000 caratteri.", error: "too_long" }`, every other failure
as above. An error nobody caught (`utils/processGuards.ts`): a rejection is logged and the server keeps
running; an exception is logged, then the graceful shutdown ends the process; neither logs its message.

### Rejections

`utils/processGuards.ts` only logs a rejection nobody handled, by kind and frames, so a fire-and-forget promise
(`void f()`) that rejects loses its work with no other sign: catch it where it is fired.

## Health

**`GET /api/health/detailed`** — a `SELECT 1`, for the frontend's health
banner. The Python `/health/detailed` is the one that probes the sources.

## Tests

Only through `npm test`: the setup refuses a database whose name lacks "test". Each run creates a
database of its own beside the one `DATABASE_URL` names (`<name>_run_<pid>_<random>`), applies the
migrations to it with `prisma migrate deploy` and drops it at the end (`tests/globalSetup.ts`,
vitest's `globalSetup`); `tests/setup.ts` points `DATABASE_URL` at it before anything reads the
variable. No Prisma command that drops data runs: Prisma 7 refuses its reset when an AI agent runs
it, a safeguard never worked around (G-542). The role in `DATABASE_URL` must be allowed to create
databases (the CI service's is; locally it may need `CREATEDB`). A run stopped with Ctrl-C or killed
skips the teardown and leaves its database behind: list them with
`SELECT datname FROM pg_database WHERE datname LIKE '%\_run\_%'` on the test server and drop the
ones no run is using. Nothing drops them automatically, since two runs on one server cannot tell an
orphan from a live one. Before every test
`tests/setup.ts` empties every table of `public` but `_prisma_migrations` and puts back the text
versions the migrations insert (`lingo_testi_versioni`, read once right after the migrations):
every test starts from empty tables plus the versions of each text to accept that a fresh
database has. The seeded `lingo_impostazioni` rows are not put back: a missing row reads as the
default, as it always has in the suite. The tables come from the catalog, so a new table is
emptied with no change to the setup; one statement deletes them, each table after those that
reference it (`tests/testDatabase.ts` `deletionOrder`; the two cycles among the keys, a dossier
and its Forum copy, a glossa and its accepted reply, are broken at a `SET NULL` key). A `TRUNCATE`
cost about 200 ms a test, the DELETEs a few. No table has a sequence or an identity column, so there is no counter to restart
(the migrations' triggers keep the scores of votes: they hold none). Two differences remain. A
`TRUNCATE` gave each test brand-new table files, so a read without `ORDER BY` usually came back
in insertion order (a sequential scan of rows never updated); after DELETEs Postgres may put a new row in space freed earlier, so a test that
compares a list in order must ask for one. And a schema change a test leaves behind (a `CHECK`
added for a moment, undone in a `finally`) would reach the next files: each file compares the
schema with the one the run started from (`SCHEMA_FINGERPRINT`) and refuses to run when it
differs. Under `npm run test:watch` the run's database is made once, at start: restart it after
adding a migration. The global setup builds a Prisma client in vitest's main process, whose environment the
test processes inherit, and takes out what it loads at once, as below. The suite's environment is `.env.test` and the setup's own
values, never a development `.env`: `dotenv` is mocked in the setup (so `src/config.ts` reads
nothing); Prisma 7 loads no `.env` of its own (G-612), so nothing else needs wrapping; and every
`OAUTH_*` / `MERLT_*` that `.env.test` does
not name is dropped, a shell export too — `tests/devEnvGuard.ts`. A development MCP secret makes the whole
OAuth suite answer `invalid_client`. nock is replaced by a fetch shim (vitest
alias) because nock 14 corrupted supertest's sockets, and the suite shares one
persistent server bound to `127.0.0.1` (a wildcard bind on macOS could share its
port with another local process).

## Container image

`apps/server/Dockerfile` (context: this folder) has two targets. `runtime` carries the
production dependencies and `dist/` (the generated Prisma client inside it), on Debian slim,
as user `node`, with an exec-form `CMD` so SIGTERM reaches the graceful shutdown. Prisma 7 has
no query engine binary; openssl stays for the CLI's schema engine in the `migrate` target.
`migrate` is a one-shot (`prisma migrate deploy`) from the build stage, which has the
`prisma/` folder (schema and migrations) the runtime does not. `prisma` is a production
dependency since G-555, so the blocking `npm audit` covers the CLI that writes to the
production database; the runtime takes it out again (`npm uninstall --no-save prisma`), since
from Prisma 7 it brings about 200 MB the server never loads (G-612). `.dockerignore` excludes every `.env*`: a secret never
enters an image. The admin seed runs compiled: `node dist/utils/seed.js`.

Under `infra/compose.app.yml` the server's `DATABASE_URL` and the secrets it shares with
MERL-T (`MERLT_INTERNAL_SECRET`, `MERLT_API_KEY`) come from `infra/.env`, not from
`apps/server/.env`, whose `DATABASE_URL` points at localhost for the development flow;
`apps/server/.env` keeps the server's own (the JWT secret, the admin seed). The MERL-T
dead-letter log (`MERLT_DEAD_LETTER_DIR`, default `./logs`; a file a day, deleted after
`MERLT_DEAD_LETTER_RETENTION_DAYS`, no personal data: `docs/merlt/claude-notes.md`) is a
volume and the root filesystem is read-only.

## Environment Variables

**Node backend** — see `apps/server/.env.example`. `REDIS_ENABLED` defaults to
`"true"` there to mirror production; set `"false"` for dev without Redis.
`NORMA_WATCH_ENABLED` / `NORMA_WATCH_INTERVAL_MS` / `LEGAL_API_URL` drive the
saved-norm watcher (`reader-data.md`); all three have defaults.
`SCRAPE_QUOTA_POINTS` / `SCRAPE_QUOTA_WINDOW_SECONDS` / `SCRAPE_IP_POINTS` (defaults
300, 60, 1200) size the quota behind `GET /api/auth/verify`; `SCRAPE_ANON_SHORT_POINTS` /
`SCRAPE_ANON_SHORT_WINDOW_SECONDS` / `SCRAPE_ANON_DAY_POINTS` (articles opened: 60, 600, 300; 0 short points turns
it off), `SCRAPE_ANON_OTHER_SHORT_POINTS` / `SCRAPE_ANON_OTHER_DAY_POINTS` (the other requests: 300, 1500) and
`SCRAPE_ANON_GLOBAL_POINTS` (3000) the norms read without a login (G-774).
`PRATICA_FILES_KEY` (32 bytes, base64; `openssl rand -base64 32`) and `PRATICA_FILES_DIR` drive a
case's act files (no default for either: without them the file routes answer 503).
`OAUTH_*` configure the authorization server (see `.env.example`);
`tests/setup.ts` lifts its per-address limits for the suite and sets a test
`OAUTH_MCP_CLIENT_SECRET`.
