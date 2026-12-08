# The desktop app's local MCP: the lawyer's AI application on his own Work

Status: draft, for the owners. tsk T145. Decisions it rests on: G-621 (client data stay on the computer), G-674 (the
MCP does what the user does: «è un'estensione»), G-676 (MCP protocol 2026-07-28, SDK v2), G-694 (no Python in the
app), G-707 (the first public app is Work only), G-708 (the local MCP goes into that first release), G-709 (B2, the
practice's documents, too). The questions still open for the owners are in §11, each with a recommendation; the text
below assumes the recommendation.

Related: `2026-11-26-desktop-local-mode-design.md` (the local server, its port and guards, §6),
`2026-12-03-desktop-sources-token-design.md` (the shell's stdin and stdout contract), the online MCP's
`2026-12-05-mcp-2026-07-28-design.md` (core PR #825: the deletion confirmation over two calls, §4.4), lexcraft-mcp
PR #4 (the draft «impegni» tools, whose vocabulary is taken here), `2026-12-07-work-documents-design.md` (B2,
core PR #841).

## 1. What it is

The lawyer connects his own AI application (Claude desktop, Claude Code, and any other MCP client that launches a
local server) to the Work held in the desktop app. Through it the AI reads and writes what the lawyer reads and
writes in Work: practices, proceedings and events; the impegni (tasks, hearings, terms, checks); subjects, parties
and members; time, expenses, fee documents, collections and the totals; the practice's documents once B2 lands; and
it reads norms and decisions through the app's existing online channel.

Nothing of it runs on LexCraft's servers. The online MCP server never sees Work,
and the local MCP never reaches LexCraft online except through the sources' forwarding the app already has (G-659), which
carries public texts only.

**What it is not.** It does not keep the data on the computer once the lawyer's AI application has read them: that
application sends what a tool returns to its own model provider (Anthropic, for Claude). That is the lawyer's choice,
as it is when he pastes a document into a chat; the consent (§5) says it in plain words. G-621 is about LexCraft's
servers, and they stay out. §11, Q1.

## 2. Where it lives

Three places were weighed.

| | Where the tools run | For | Against |
|---|---|---|---|
| **A (chosen)** | A stdio MCP server in **lexcraft-mcp** (a `local` entry, one bundled file), run by the Node the app already ships; it calls the local server's `/api/work` routes over a private socket | One home for all MCP code: the SDK v2 work of T140, the confirmation module (§6) and the vocabulary of #4 are already there; the core keeps every rule of Work (versions, refusals, the change log) because the tools go through the same routes as the page; no new runtime | One more hop (tool → route → service), as online; a third component pinned by the app |
| B | Inside the core's local server, on a new path | Direct calls to the services | Duplicates the MCP machinery in the core; the core grows an MCP dependency; the confirmation module would be copied |
| C | In the Rust shell | — | A second MCP implementation, in another language, with none of T140's work |

**Weight.** No Python (G-694) and no new runtime: the app already ships Node for the local server
(`src-tauri/binaries/node`). The MCP adds one bundled JavaScript file (the SDK's server, zod, the tools), estimated at
1–2 MB before compression; the first PR measures it and writes the figure here.

## 3. Transport and access control

```
AI application ──stdio──▶ lexcraft-mcp-local (Node, launched by the AI application)
                                │  HTTP over a Unix socket (macOS) / named pipe (Windows)
                                │  Authorization: Bearer <connection token>
                                ▼
                     the app's local server: MCP listener ──▶ /api/work/* (same app, same guards inside)
```

**The AI application gets stdio only.** It launches the MCP process itself, so there is no listening port for MCP
at all: nothing on the computer and no web page can call it. No client gets HTTP in this release. A client that can
only speak HTTP to a local server is not supported; adding one later needs its own review (§10).

**Between the MCP process and the local server: a private socket, not the window's TCP port.** The local server
opens a second listener, for the MCP only:

- macOS: a Unix socket `<dataDir>/mcp.sock`, the data folder being 0700 and the socket 0600: other users of the
  computer cannot open it, and a browser cannot reach a Unix socket at all (no DNS rebinding, no CSRF);
- Windows: a named pipe `\\.\pipe\lexcraft-mcp-<32 random hex, kept in the database>`. Node gives a pipe the default
  security descriptor (full control to the user, SYSTEM and administrators, read to Everyone): a reader cannot send a
  request, and the token is required anyway. The attack review checks it (§10).

The listener serves only an allow-list (§4.3), never the page's files, never `/__lexcraft/session`, never
`/api/local/*`. On it:

1. **The connection token**, `Authorization: Bearer <43 base64url>`, compared in constant time against the SHA-256
   kept for each live connection (§5). Unknown, revoked or missing: 401, nothing else said.
2. **No browser headers.** A request with `Origin`, `Cookie` or any `Sec-Fetch-*` is refused (403): only the MCP
   process talks here. No CORS header is ever sent.
3. **Who writes.** The request runs as the local profile's account (as the window does), and `inWork`'s writer gets
   source `mcp` (already in `WorkSource`), and the change log's `author` is `mcp:<connection id>`, so it tells the
   AI's writes from the lawyer's, and one application's from another's.
4. **The file's gate.** `whenReady`, as for the page: a request waits for Work's one-time steps.
5. **Limits.** Per connection: 20 deletions a day (as online; a deletion whose client left before the answer counts),
   and 120 requests a minute, below the app's own limits per account (300 requests and 200 writes a minute), which the
   window shares; beyond them 429 with the reason.

**When the app is closed** there is no socket. The MCP process still answers `tools/list` (its list is its own), and
each call answers «LexCraft è chiusa: aprila e riprova» as a tool error. §11, Q4 asks whether it should open the app
instead.

## 4. The tools

### 4.1 Vocabulary

Italian, as the app's interface, taken from the draft of lexcraft-mcp #4: `tipo` (compito, udienza, termine,
verifica), `titolo`, `priorita` 1–4, `responsabile`, `pratica` and `procedimento` by code, `data`/`ora` or a computed
date (`origine` + `regola`), `ripetizione`, `versione`. Codes, never internal ids, wherever a row has one (P-001,
P-001-A, E-001). Names: `work_<verbo>_<oggetto>` (§11, Q3).

Every write names the `versione` it read, as the page does; a `version_conflict` comes back as «la scheda è cambiata:
rileggila». Refusals come back with the core's Italian `detail` and its stable `error`.

### 4.2 The list, mapped onto `apps/server/src/work/router.ts`

All under `/api/work`. «R» reads (`readOnlyHint`), «W» writes, «D» goes to the trash after the user's yes (§6).

| Tool | | Routes |
|---|---|---|
| `work_panoramica` | R | `GET /status`, `/registers`, `/classes`, `/org` |
| `work_elenca_pratiche` | R | `GET /practices` (filters as the page's) |
| `work_leggi_pratica` | R | `GET /views/practice/:code`, `/practices/:code/parties`, `/practices/:code/accounts` |
| `work_crea_pratica`, `work_modifica_pratica` | W | `POST /practices`, `PATCH /practices/:code` |
| `work_leggi_procedimento` | R | `GET /proceedings/:code` |
| `work_crea_procedimento`, `work_modifica_procedimento` | W | `POST /proceedings`, `PATCH /proceedings/:code` |
| `work_agenda` | R | `GET /views/week`, `/views/month`, `/views/acts`, `/views/alarms`, `/views/person/:memberId`, `/views/area/:area` (`vista`) |
| `work_leggi_evento` | R | `GET /events/:code`, `/events/:code/task-proposals` |
| `work_crea_evento`, `work_modifica_evento` | W | `POST /events`, `PATCH /events/:code` |
| `work_esito_evento` | W | `POST /events/:code/done`, `/held`, `/postpone`, `/recheck`, `/payment` (`esito`) |
| `work_elenca_impegni` | R | `GET /impegni`, `/impegni/:taskId`, `/tasks/assignees` |
| `work_crea_impegno`, `work_modifica_impegno`, `work_completa_impegno` | W | `POST /impegni`, `PATCH /impegni/:taskId`, `POST /impegni/:taskId/complete` |
| `work_impegni_da_evento` | W | `POST /events/:code/tasks` |
| `work_assegna_impegno` | W | `POST /tasks/:taskId/assignee` |
| `work_elenca_soggetti` | R | `GET /subjects`, `/subjects/:id`, `/subjects/duplicates` |
| `work_crea_soggetto`, `work_modifica_soggetto`, `work_unisci_soggetti` | W | `POST /subjects`, `PATCH /subjects/:id`, `POST /subjects/:id/merge` |
| `work_aggiungi_parte`, `work_modifica_parte`, `work_ordina_parti` | W | `POST /practices/:code/parties`, `PATCH /parties/:id`, `PUT /practices/:code/parties/order` |
| `work_studio` | R | `GET /org`, `/members`, `/groups` |
| `work_elenca_voci` | R | `GET /entries`, `/views/hours` |
| `work_registra_voce`, `work_modifica_voce` | W | `POST /entries`, `PATCH /entries/:id` |
| `work_elenca_documenti_compenso` | R | `GET /fee-documents`, `/fee-documents/:id` |
| `work_crea_documento_compenso`, `work_modifica_documento_compenso` | W | `POST /fee-documents`, `PATCH /fee-documents/:id`, `POST …/take` |
| `work_emetti_documento_compenso`, `work_riapri_documento_compenso` | W | `POST …/issue`, `POST …/reopen` |
| `work_elenca_incassi` | R | `GET /collections` |
| `work_registra_incasso`, `work_modifica_incasso` | W | `POST /collections`, `PATCH /collections/:id` |
| `work_conti` | R | `GET /views/to-bill`, `/views/fees` |
| `work_diario`, `work_scrivi_diario` | R, W | `GET /diary`, `POST /diary` |
| `work_avvisi` | R | `GET /alerts`, `/alerts/missed` |
| `work_regole` | R | `GET /rules`, `/rules/:code`, `/rules/:code/preview` |
| `work_cestina` | D | the `DELETE` of practices, proceedings, events, impegni, subjects, parties, entries, fee documents, collections (`cosa` + code or id) |
| `work_ripristina` | W | the matching `POST …/restore` |
| `lexcraft_leggi_norma`, `lexcraft_leggi_sentenza`, `lexcraft_cerca_sentenze` | R | the sources' forwarding (`src/local/sources.ts`): `/fetch_article_text`, `/fetch_decision`, `/search_decisions` |
| B2, when it lands | R, W, D | the documents' routes of core #841: list, read the metadata, attach, move, trash; the bytes only on an explicit `work_leggi_documento` (§11, Q2) |

About 45 tools. The AI applications cope with that many, but each tool's description costs context: descriptions
stay to one or two lines, and the reads that the page splits into several routes are one tool each.

### 4.3 What the MCP does not do

These are the lawyer's alone, and the listener's allow-list refuses them (404), whatever a tool might ask:

- the settings of the firm and of the app: members' and groups' writes, the organisation's name, holidays, lists,
  task templates, rules' writes and validation, the alerts' snooze (§11, Q5 asks whether some of these should be in);
- `POST /members/:id/claim` and anything of the account, the session, the online sign-in, the updates;
- connecting, listing or revoking AI applications (§5): an AI never grants itself or another one access;
- emptying the trash, exports and backups of the file.

The page reads the same routes; the allow-list is a fixed table in the core (method + path pattern), tested, with
any addition a security change (CODEOWNERS), as `oauth/delegatedRoutes.ts` is online.

## 5. Consent and revocation

**Connecting** («Collega la tua app AI al tuo Work»), in the app's Settings:

1. The lawyer picks the application (Claude desktop, Claude Code, «altra app»). The page calls
   `POST /api/local/mcp/connect { client }`; the server writes on stdout
   `LEXCRAFT_MCP_CONNECT request=<id> client=<claude-desktop|claude-code|other>`.
2. The **shell** shows a native dialog, never the page: a script in the page cannot connect anything on its own.
   Its text: «Collegare <app> al tuo Work? Potrà leggere e modificare pratiche, scadenze, soggetti, tempi e compensi,
   come fai tu dall'app. Quello che legge viene inviato al servizio dell'app AI che usi (per Claude, Anthropic): non
   passa per LexCraft. Le eliminazioni te le chiederà una per una. Puoi scollegarla quando vuoi da Impostazioni.»
   Buttons «Collega» and «Annulla».
3. On «Collega» the shell makes the token (32 random bytes), writes the client's configuration (§7), and sends the
   server on stdin `mcp-grant=<id> client=<name> hash=<sha256 hex>`. The token itself never reaches the server, the
   page, a log or the database: only its hash does. A configuration that could not be written is reported and no
   grant is sent; «Annulla» sends `mcp-deny=<id>`.
4. The server answers `LEXCRAFT_MCP_GRANTED request=<id> connection=<uuid> address=<base64url>` (where the MCP process
   connects), or `LEXCRAFT_MCP_REFUSED request=<id>` when it keeps no grant: the request expired (10 minutes), a newer
   one for the same application replaced it, it was answered already, or the file is not ready. On a refusal the shell
   takes the token it wrote out of the configuration.

The core keeps, in the local file, one `WorkMcpConnection` row per grant: id, client, the token's hash, created, last
used, revoked. **Revoking**, from the same Settings section (a list: the app, when connected, when last used), sets
`revokedAt`; the next request with that token is 401 at once, and the shell removes the entry from the client's
configuration when it can (`LEXCRAFT_MCP_REVOKED connection=<uuid> client=<client>`). Connecting the same application
again revokes its previous grant. The page's routes and the grants wait, as the app does, for Work's one-time steps;
the socket opens only once they are done.

The socket listener opens only while at least one connection is live; it closes when the last is revoked.

## 6. Deletions

The guarantees of the online server (T140, lexcraft-mcp #5), unchanged: nothing goes without the user's yes, it goes
to the trash (30 days, restorable from the app and by `work_ripristina`), and a yes is used once.

- `work_cestina` answers `input_required` with the form (protocol 2026-07-28), or asks inside the call on a 2025
  client, exactly as online. The text is built from stored data only, with the fixed words first: the kind, the code,
  the date, how many things go with it; never a title, a name or a description (they may name a client, and a model
  may have written them).
- The confirmation module is the online one, `src/confirmation.ts` and `src/confirm.ts` of lexcraft-mcp, made to take
  the caller from a function: online the user, grant and client; locally the connection's id. The state is sealed with
  a key made when the MCP process starts, bound to the connection and to the operation's digest, expires after five
  minutes, and its identifier is used once (in that process's memory).
- A client that cannot ask its user (no elicitation, no `input_required`) cannot delete: «Elimina dall'app».
- The core does not take the MCP's word alone: a `DELETE` on the MCP listener counts against the connection's 20 a
  day, and only the trash routes exist (nothing on the allow-list deletes for good).

## 7. Configuring the AI application

The shell, after the dialog of §5, writes the entry, and only that entry, into the client's configuration:

- **Claude desktop:** `~/Library/Application Support/Claude/claude_desktop_config.json` (Windows:
  `%APPDATA%\Claude\claude_desktop_config.json`). It reads the file, keeps a copy beside it
  (`.lexcraft-backup`), adds or replaces `mcpServers.lexcraft`, writes atomically. A file it cannot parse is not
  touched: the lawyer is told and given the text to paste.
- **Claude Code:** it runs `claude mcp add --scope user lexcraft …` when `claude` is on the PATH, else shows the line
  to copy. It never edits `~/.claude.json` by hand.
- **Other applications:** the JSON to paste, shown once.

The entry:

```json
"lexcraft": {
  "command": "<app>/Contents/MacOS/node",
  "args": ["<app>/Contents/Resources/mcp/lexcraft-mcp-local.mjs"],
  "env": { "LEXCRAFT_MCP_TOKEN": "<token>", "LEXCRAFT_MCP_SOCKET": "<socket or pipe>" }
}
```

The token is in that file in the clear, readable by the lawyer's own programs: the same holds for every MCP client's
credentials, and a program running as the lawyer could read his data anyway. What the token protects against is other
users of the computer and any web page; and it lets the lawyer cut one application off.

At each launch the shell checks that a connected client's entry still points at this app (the app may have moved) and
offers to fix it.

## 8. What is recorded (the granularity rule of 7 December)

A local table `WorkMcpEvent`, typed and versioned (`v: 1`), one row per tool call and per confirmation step: when, the
connection, the tool, the kind (read, write, delete), the outcome (`ok`, the refusal's `error` name, `confirm_asked`,
`confirm_accepted`, `confirm_declined`, `confirm_expired`, `app_closed`, `rate_limited`), the duration, the entity
kinds and counts touched, and the code or id the path names when it has the shape of one the app makes (P-001, E-007, a row's uuid: not
client text; anything else in a path is dropped). Never an
argument's value, a title, a name, a description, an amount or a query. The change log (`WorkChange`, source `mcp`)
keeps, as for the lawyer's own writes, what changed.

The core writes the per-request rows (it sees the route, the outcome and the `X-LexCraft-Tool` header the MCP process
sends); the MCP process posts the confirmation steps to one allow-listed route. Nothing of it leaves the computer:
sharing these events is the owners' separate decision (as G-706 for PseudoCraft).

## 9. Tests

- **Core:** the listener refuses a missing, wrong or revoked token, any browser header, any path off the allow-list
  (the whole table walked, the settings' and account's routes among the refused); a write through it is logged with
  source `mcp`; the daily deletion limit; the stdin `mcp-grant` line's parsing (bad hash, unknown client, replayed
  request id); `WorkMcpEvent` rows carry no value (a test writes a client's name and checks it appears in no event).
- **lexcraft-mcp:** each tool against a stub of the core's routes, as the online tools are, plus one run against a
  real local server on a test file (`npm run test:local` of the core); the confirmation's existing tests, run with the
  local caller; the app-closed answer; the protocol 2026-07-28 leg and the 2025 leg over stdio.
- **lexcraft-app:** the configuration writer on fixtures (missing file, broken JSON, other servers kept, an existing
  `lexcraft` entry replaced), the backup; `npm test`'s invariants: the page still has no capability.
- **Live:** Claude desktop and Claude Code on an owner's Mac, from the .dmg: connect, read a practice, create an
  impegno, trash it with the dialog, decline once, revoke, see the 401.

## 10. Attack review

One independent review, before the app's release, on the three PRs that open the surface (core listener, app consent,
local MCP), against these questions:

1. Can any web page, through any browser, reach the socket or make the app grant a connection? (The page's
   `connect` call, a forged stdout line, the dialog's text with an attacker's app name.)
2. Can another user of the computer open the socket or the pipe (Windows' default descriptor), or read the token?
3. Can the MCP process reach anything off the allow-list: path traversal, encoded slashes, method override, `/api`
   prefixes, the sources' forwarding used to send Work data online?
4. Can a model trick the confirmation: a stored title posing as the dialog, a state replayed across connections or
   restarts, a digest computed on other targets than those deleted?
5. Does anything of a client reach a log, `WorkMcpEvent`, stderr, or the online server?
6. The configuration writer: symlinks, a file another program is writing, the backup's permissions.

Findings are fixed, never dismissed; the report goes to the owners.

## 11. Questions for the owners

- **Q1. What the AI may read.** Recommended: everything the lawyer reads (G-674), with the consent text of §5 saying
  that what the AI reads goes to its provider. Alternative: hide some fields (tax codes, addresses, notes) from the
  MCP, or wait for PseudoCraft to pseudonymise names before they leave.
- **Q2. The documents' bytes (B2).** Recommended: the metadata as any other row; a document's content only through a
  tool of its own, which names the file in its description so the AI asks before it reads. Alternative: no content
  in the first release.
- **Q3. The names' prefix.** Recommended `work_` (the section's name; distinct from the online server's `omnilex_`,
  so a lawyer with both connected never confuses which one writes on his computer). Alternative: `omnilex_`, as in #4.
- **Q4. App closed.** Recommended: the tool says to open LexCraft. Alternative: the MCP process opens it, hidden, by
  itself (the lawyer may not expect the app to start when he talks to Claude).
- **Q5. The firm's settings** (members, groups, rules, holidays, lists, templates). Recommended: not in the first
  release, as §4.3; the AI reads them. The reason: they change every practice at once (a rule computes the terms of
  every proceeding it applies to; a member left out of a group hides practices), and an AI's mistake there is wide
  and quiet. Alternative: everything, per G-674 read literally.
- **Q6. Who connects.** Recommended: Claude desktop in one click, Claude Code by running its own command, the others by
  copying the JSON. Alternative: only Claude desktop and Claude Code in the first release.
