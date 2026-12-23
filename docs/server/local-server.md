# The desktop app's local server: guards, sources, tests, bundle

## The local server and its guards

The desktop app's local server (spec §6) starts from `src/local/main.ts`, never
from `src/index.ts` (which refuses `LEXCRAFT_MODE=local`, so the online
background jobs never start there). Its contract with the app's shell is in
that file's header: the database key and a launch secret on stdin, a READY line
on stdout, the alert job's `LEXCRAFT_NOTIFY` lines and the file dialog's `LEXCRAFT_PICK` request (answered on stdin
by one `pick` line), the end when stdin closes. Its port listens on 127.0.0.1 only, and
every request passes `src/local/guards.ts`: the exact Host (421), no foreign
Origin or `Sec-Fetch-Site` (403), the window's per-launch cookie, which only
the shell obtains (`POST /__lexcraft/session` with the launch secret as a
Bearer header, never in a URL).

### The online sections and the sources

Locally there is no CORS, the online sections
and the sign-in routes answer before the session (`src/local/online.ts`), and
the sources go where the lawyer chose (G-764, `src/local/scrapers.ts`, spec
2026-12-12-desktop-self-hosted-sources): on the computer, to the scrapers' process the shell starts
(`services/visualex/local_app.py`; `scrapers port=<n> secret=<s>` on stdin, the secret sent as
`X-Lexcraft-Secret`, the same `BODY_FIELDS`), or online. Before the choice, and online,
they say the text needs the network (`src/local/sources.ts`), unless the
shell names an online origin (G-659): with `LEXCRAFT_ONLINE_ORIGIN=https://<host>` (https
only, else a warning and the 503) the source routes, exactly `SOURCE_ROUTES`, are forwarded
there with the account's access token, which the shell writes on stdin as `access=<token>
expires=<unix s>` (`access=` signs out) and the server keeps in memory only
(`src/local/access.ts`, usable until 30 s before it expires).

### What is forwarded, and what comes back

Only `Authorization`,
content-type and accept go up (not accept-language), and of a source's body only the fields its route reads
(`BODY_FIELDS`, rebuilt, nested ones too; a body that is not a JSON object is a 400), and no query string (G-678 §6
#7), only content-type, content-disposition,
content-length, cache-control and retry-after come back, redirects are never followed (502),
the upstream address is built from the origin, the `SOURCE_ROUTES` entry the path begins with and
a rest whose segments are all `[A-Za-z0-9._~-]` (never `.` or `..`: so no `%2f`, `%5c`, `%2e` the
ingress would decode, no backslash), with the query (the glosse's only) rebuilt by `URLSearchParams`; anything else is
refused (400); `/health` and `/health/detailed` are answered here (`{ status: 'ok', local: true }`), and a good alias
catalogue is kept 24 h in memory; forwarded bodies carry
`nosniff` and `default-src 'none'; sandbox` set here, no forwarding when `NODE_TLS_REJECT_UNAUTHORIZED=0`,
30 s to the headers.

### When the token is missing or refused

The web is never answered 401: no usable token or an upstream 401 is 503
`online_sign_in` (the web's background call, `/fetch_alias_catalog`, never asks the shell
for a token without one) and one `LEXCRAFT_ACCESS_NEEDED reason=missing|expired|refused` line on
stdout (at most one per 5 s); unless the lawyer signed out, the request first waits up to 8 s for the shell's next
access line, since the shell renews only when asked (G-678), and the glosse ask with `reason=quiet`; a network failure is 503 `network_needed`. Nothing logs a
query, a body or the token. The whole contract is the header of `src/local/main.ts`. Any
change there runs `tests/local/guards.test.ts`, `tests/local/entry.test.ts`,
`tests/local/entryOnline.test.ts` and `tests/local/sourcesForward.test.ts`.

## The calculators for the lawyer's AI

`src/local/calculators/` (spec `2026-12-21-app-calculators-design.md`, G-837, G-838, G-872): which of mcp-legal-it's local tools
the lawyer's AI may use. `catalog.ts` is the allow-list, with the page's words, and a change there is a security change;
`choice.ts` keeps the choice in `_lexcraft_meta` (none kept: all on; one that cannot be read: none), over the bundle's
`legal-it/catalog.json`, without which there are no calculators and the web shows no page. The page alone changes it
(`/api/local/calculators`, the window's port); the AI applications' channel reads it and records which ran, by name.
`files.ts` holds the folder of the files four of them write in clear: the user's alone, emptied after seven days, all of it when
the local file is new.

## «Cerca aggiornamenti»

`src/local/updates.ts`: in a build of the app that updates itself (`LEXCRAFT_APP_UPDATES=1` from the shell, `app.updates`
in `/version`), `POST /api/local/updates/check` writes `LEXCRAFT_UPDATES_CHECK` on stdout, at most one per 2 s, with nothing
of the request in it. The shell looks, answers in its own dialog and installs only on «Riavvia ora» there. The route is on
the window's port only, never on the AI applications' channel.

## Tests on the encrypted local file

`npm run test:local` runs `tests/local/`, `tests/work/` and the Work test files of
`tests/local/work-files.txt` on the encrypted local file
(`LEXCRAFT_TEST_DB=local`: no Postgres; `tests/localRun.ts`), as the CI job
«local» does (on which systems: `scripts/ci/local_mode_systems.sh`). A Work test that cannot run locally in M1
(a connected application, the Forum, Learn, signing in, the sources) is listed
by name in `tests/local/skips.txt` under its reason, and a whole file in
`work-files.txt` as «not run» with its reason; `tests/local/workFiles.test.ts`
fails on an entry that no longer names a test. Raw SQL a test writes itself
uses `src/lib/sqlDialect.ts` too.

## The bundle

`npm run build:local` bundles the local server into `dist-local/` (esbuild:
`main.cjs` with both generated clients, `sql/`, and the encrypted driver's
native addon for this platform); `npm run local:flow` drives that bundle as the
app's shell would (36 checks, the export's and the import's pick exchanges among them). The CI job «local» runs both after the tests.
