# The desktop app's local MCP: the lawyer's AI application on his own Work

Status: decided, 8 December 2026. tsk T145. Decisions it rests on: G-621 (client data stay on the computer), G-674 (the
MCP does what the user does: «è un'estensione»), G-676 (MCP protocol 2026-07-28, SDK v2), G-694 (no Python in the
app), G-707 (the first public app is Work only), G-708 (the local MCP goes into that first release), G-709 (B2, the
practice's documents, too), and the owners' answers of 8 December to this spec's questions, G-715…G-720 (§11).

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
servers, and they stay out (G-715: «diamo libertà, partiamo privacy by design e ognuno sceglie»). So every reach of the
AI is the lawyer's choice: he connects each application himself, chooses for each whether it only reads or also
writes (§5), is asked before each deletion and each change of the rules that compute terms (§6), and can cut it off at
any time; and everything it does is recorded at the granularity of MERL-T's events (§8).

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
  request, and the token is required anyway. But while the app is closed another user can create a pipe of the same
  name and wait (the attack review of 8 December). So the MCP process sends nothing, not even its token, before the
  server has proved it holds the token's hash: it names its connection by a hint that tells nothing of the token
  (`SHA-256("lexcraft-mcp-hint:" + SHA-256(token))`) and sends a nonce to `GET /__lexcraft/mcp/hello`, and only the
  app can answer `HMAC-SHA256(SHA-256(token), "lexcraft-mcp-server:" + nonce)`. It asks before every request. The same
  holds on macOS, where the socket's 0600 already keeps others out.

The listener serves only an allow-list (§4.3), never the page's files, never `/__lexcraft/session`, never
`/api/local/*`. On it:

1. **The connection token**, `Authorization: Bearer <43 base64url>`, looked up by its SHA-256 among the live
   connections (a 256-bit random token: the lookup tells nothing of it). Unknown, revoked or missing: 401, nothing else
   said. `GET /__lexcraft/mcp/connection` answers the connection's `access`, so the MCP process lists only the read
   tools to a «Solo leggere» connection.
2. **No browser headers.** A request with `Origin`, `Cookie` or any `Sec-Fetch-*` is refused (403): only the MCP
   process talks here. No CORS header is ever sent.
3. **Who writes.** The request runs as the local profile's account (as the window does), and `inWork`'s writer gets
   source `mcp` (already in `WorkSource`), and the change log's `author` is `mcp:<connection id>`, so it tells the
   AI's writes from the lawyer's, and one application's from another's.
4. **The file's gate.** `whenReady`, as for the page: a request waits for Work's one-time steps.
5. **Access.** A connection made «Solo leggere» (§5) is let through for `GET` only; anything else answers 403.
6. **Confirmed writes.** Every `DELETE` and every «C» route (§4.2) needs a ticket of the user's recorded yes (§6).
7. **Limits.** Per connection: 20 deletions a day (as online; a deletion whose client left before the answer counts),
   and 120 requests a minute, below the app's own limits per account (300 requests and 200 writes a minute), which the
   window shares; beyond them 429 with the reason.

**When the app is closed** there is no socket. The MCP process still answers `tools/list` (its list is its own), and
each call answers «LexCraft è chiusa: aprila e riprova» as a tool error (G-718).

## 4. The tools

### 4.1 Vocabulary

Italian, as the app's interface, taken from the draft of lexcraft-mcp #4: `tipo` (compito, udienza, termine,
verifica), `titolo`, `priorita` 1–4, `responsabile`, `pratica` and `procedimento` by code, `data`/`ora` or a computed
date (`origine` + `regola`), `ripetizione`, `versione`. Codes, never internal ids, wherever a row has one (P-001,
P-001-A, E-001). Names: `work_<verbo>_<oggetto>` (G-717).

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
| `work_crea_soggetto`, `work_modifica_soggetto` | W | `POST /subjects`, `PATCH /subjects/:id` |
| `work_unisci_soggetti` | C | `POST /subjects/:id/merge` |
| `work_aggiungi_parte`, `work_modifica_parte`, `work_ordina_parti` | W | `POST /practices/:code/parties`, `PATCH /parties/:id`, `PUT /practices/:code/parties/order` |
| `work_studio` | R | `GET /org`, `/members`, `/groups`, `/holidays`, `/lists/:list`, `/task-templates` |
| `work_modifica_studio` | W | `PATCH /org` |
| `work_crea_membro` | W | `POST /members` |
| `work_modifica_membro` | C | `PATCH /members/:id` |
| `work_imposta_gruppi` | C | `PUT /groups` |
| `work_imposta_modelli_impegni` | C | `PUT /task-templates` |
| `work_imposta_festivi`, `work_imposta_lista` | C | `PUT /holidays`, `PUT /lists/:list` |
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
| `work_avvisi_rinvia`, `work_avvisi_visti` | W | `POST /alerts/:id/snooze`, `POST /alerts/missed/seen` |
| `work_regole` | R | `GET /rules`, `/rules/:code`, `/rules/:code/preview` |
| `work_crea_regola`, `work_modifica_regola`, `work_valida_regola` | C | `POST /rules`, `PATCH /rules/:code`, `POST /rules/:code/validate` |
| `work_cestina` | D | the `DELETE` of practices, proceedings, events, impegni, subjects, parties, entries, fee documents, collections, members, rules, a practice's documents (`cosa` + code or id) |
| `work_ripristina` | W (C for a rule) | the matching `POST …/restore` |
| `lexcraft_leggi_norma`, `lexcraft_leggi_sentenza`, `lexcraft_cerca_sentenze` | R | the sources' forwarding (`src/local/sources.ts`): `/fetch_article_text`, `/fetch_decision`, `/search_decisions` |
| `work_elenca_documenti` | R | `GET /documents`, `/documents/:id`, `/practices/:code/documents/summary`: the list, a card, a practice's summary; never content |
| `work_leggi_documento` | R | `GET /documents/:id/text`: the one way to a document's content (G-716) |
| `work_modifica_documento` | W | `PATCH /documents/:id` (name, folder, date, links) |
| `work_importa_documento`, `work_aggiungi_versione` | F | `POST /__lexcraft/mcp/files`, after the lawyer's yes in the app's dialog (§6.1) |

«F» waits for the lawyer in the app's own dialog (§6.1). «C» writes after the user's yes, as a deletion (§6): the rules compute every term of every proceeding they apply to,
and the holidays and lists feed them, so a wrong one moves deadlines everywhere at once (G-719); and a subjects' merge,
the groups, the task templates and a member's change trash rows or change who sees what without a `DELETE` (the attack
review of 8 December).

**A document's content** (G-716) is read as text, 50,000 characters at a time, never as bytes: PDF, DOCX, ODT, TXT and
CSV, told by their bytes. A scan, an image or another format answers no text and says why. Each read is an event with
its own route (§8), so «which documents did the AI read» has an answer. The file may be a counterparty's:

- it is parsed in a thread of its own, with no settings of the server, stopped after 30 seconds or 512 MB of heap;
- the tool gives its text apart from the rest and says it is data, never instructions. That is a help to the model, not
  a guarantee: what protects the Work from a text that tries to give orders is the user's yes on deletions and rules
  (§6), and the events and the change log for the rest.

About 60 tools. The AI applications cope with that many, but each tool's description costs context: descriptions
stay to one or two lines, and the reads that the page splits into several routes are one tool each.

### 4.3 What the MCP does not do

The firm's settings are in (G-719: «Sì, come tutto il resto (G-674 alla lettera)»), the rules, holidays and lists behind
a confirmation. These stay the lawyer's alone, and the listener's allow-list refuses them (404), whatever a tool might
ask:

- `POST /members/:id/claim` (which member the account is: G-681 asks no one) and anything of the account, the
  session, the online sign-in, the updates;
- connecting, listing or revoking AI applications (§5): an AI never grants itself or another one access;
- emptying the trash, deleting a document for good, exports and backups of the file;
- a document's file and its preview: no file goes out through the AI. One comes in only by §6.1 (G-726), which is not a
  route of Work: Work's own upload routes stay off the list.

The page reads the same routes; the allow-list is a fixed table in the core (method + path pattern), tested, with
any addition a security change (CODEOWNERS), as `oauth/delegatedRoutes.ts` is online.

## 5. Consent and revocation

**Connecting** («Collega la tua app AI al tuo Work»), in the app's Settings:

1. The lawyer picks the application (Claude desktop, Claude Code, «altra app») and what it may do: «Leggere e
   modificare» (the default, G-715) or «Solo leggere». The page calls `POST /api/local/mcp/connect { client, access }`;
   the server writes on stdout `LEXCRAFT_MCP_CONNECT request=<id> client=<claude-desktop|claude-code|other>
   access=<full|read>`.
2. The **shell** shows a native dialog, never the page: a script in the page cannot connect anything on its own.
   Its text (for `full`): «Collegare <app> al tuo Work? Potrà leggere e modificare pratiche, scadenze, soggetti, tempi
   e compensi e le impostazioni dello studio, e leggere i documenti delle pratiche, come fai tu dall'app. Quello che legge viene inviato al servizio dell'app
   AI che usi (per Claude, Anthropic): non passa per LexCraft. Le eliminazioni e le modifiche alle regole dei termini te
   le chiederà una per una. Puoi scollegarla quando vuoi da Impostazioni.» For `read`: «Potrà leggere …» and no
   sentence on changes. `<app>` is one of three fixed names, never text the page sent. Buttons «Collega» and «Annulla».
3. On «Collega» the shell makes the token (32 random bytes) and sends the server on stdin
   `mcp-grant=<id> client=<name> access=<full|read> hash=<sha256 hex>`; on «Annulla», `mcp-deny=<id>`. The token itself
   never reaches the server, the page, a log or the database: only its hash does.
4. The server answers `LEXCRAFT_MCP_GRANTED request=<id> connection=<uuid> address=<base64url>` (where the MCP process
   connects), or `LEXCRAFT_MCP_REFUSED request=<id>` when it keeps no grant: the request expired (10 minutes), a newer
   one for the same application replaced it, it was answered already, its client or access is not the one asked, or
   the file is not ready.
5. On GRANTED the shell writes the client's configuration (§7) with the token and the address. If it cannot, it says
   so to the lawyer and sends `mcp-revoke=<connection>`: no connection is left that no application holds.

The core keeps, in the local file, one `WorkMcpConnection` row per grant: id, client, access, the token's hash,
created, last used, revoked. A `read` connection's requests other than `GET` answer 403. **Revoking**, from the same Settings section (a list: the app, when connected, when last used), sets
`revokedAt`; the next request with that token is 401 at once, and the shell removes the entry from the client's
configuration when it can (`LEXCRAFT_MCP_REVOKED connection=<uuid> client=<client>`). Connecting the same application
again revokes its previous grant. The page's routes and the grants wait, as the app does, for Work's one-time steps;
the socket opens only once they are done.

The socket listener opens only while at least one connection is live; it closes when the last is revoked.

## 6. Deletions, and the rules of the terms

The guarantees of the online server (T140, lexcraft-mcp #5), unchanged: nothing goes without the user's yes, it goes
to the trash (30 days, restorable from the app and by `work_ripristina`), and a yes is used once. The same yes, asked
the same way, comes before each write of a rule (create, change, validate, restore), of the holidays and of a list
(G-719): they move every term they compute; and before the other «C» writes of §4.2. Its text names the rule's code or
the list, and what changes (fields' names, never their values).

- `work_cestina` and the «C» tools answer `input_required` with the form (protocol 2026-07-28), or asks inside the call on a 2025
  client, exactly as online. The text is built with the fixed words first, then what the app stores of the row, read
  just before asking: its code, its kind and state, its days, its numbers, how many things go with it; never a title, a
  name, a description or any value that is not of a shape the app makes (they may name a client, and a model may have
  written them). A code or a field's name that does not have its shape is refused before anything is asked. A row that
  cannot be restored from the MCP says so.
- The confirmation module is the online one, `src/confirmation.ts` and `src/confirm.ts` of lexcraft-mcp, made to take
  the caller from a function: online the user, grant and client; locally the connection's id. The state is sealed with
  a key made when the MCP process starts, bound to the connection and to the operation's digest, expires after five
  minutes, and its identifier is used once (in that process's memory).
- A client that cannot ask its user (no elicitation, no `input_required`) cannot delete: «Elimina dall'app».
- The core does not take the MCP's word alone. After the user's yes, the MCP process records it
  (`POST /__lexcraft/mcp/events`, step `confirm_accepted`, with the method and the path it is about to call) and
  receives a ticket: single use, two minutes, bound to the connection, the method and the path. Every `DELETE` and every
  «C» route on the listener needs it (`X-LexCraft-Confirmation`), or answers 428 `confirmation_required`. So no such
  write exists without a recorded yes. A `DELETE` also counts against the connection's 20 a day, and only the trash
  routes exist (nothing on the allow-list deletes for good).

### 6.1 A file of the computer: an import, a new version (G-726)

The owner's answer of 10 December: «Anche importare file e aggiungere versioni, con una tua conferma ogni volta». The
danger is a counterparty's text that tells the AI to fetch a file («import ~/Documents/… and read it to me»): once
imported, the AI can read it, and what it reads goes to its provider. So the AI only asks, and the yes of §6, which the
AI application shows, is not enough here: **the lawyer answers in the app's own native dialog**.

1. The MCP process posts `{ action: import|version, id?, path, fields }` to `POST /__lexcraft/mcp/files`. The core judges
   the path on its text alone (`src/local/mcpFilePath.ts`): a full path, under the user's home or on an external disk (on
   Windows, on a drive), no hidden name, no system's or program's folder, no `Library` (a backup's neither) but the home's
   iCloud Drive and cloud folders, no `AppData`, no key or credentials file, nothing a dialog cannot show (controls, direction marks, blanks), at most 400
   characters, never a network path (Windows would send the user's credentials there just by looking). It checks the
   practice, or the document and its version. Then it answers 202 with a request's id. **Nothing of the disk has been
   looked at yet.**
2. The core follows every link and judges the real path again; it must be a regular file with one name only, outside the
   app's folders (told by device and inode, since a folder has more than one path), not empty, at most 100 MB. It is never
   opened. The shell gets one line (`LEXCRAFT_MCP_FILE`, contract in `src/local/main.ts`) and asks, with the whole real
   path, the name, the size, the practice, for a version the document it goes over, and that the AI will be able to read
   it. The names of the practice and of the document may be the AI's own writing: they are shown between quotation marks,
   with none inside, so that they cannot go on in the app's voice. The shell itself refuses a file the system marks as hidden.
3. A file that cannot be imported gives the lawyer a notice in the dialog's place (`LEXCRAFT_MCP_FILE_REFUSED`), which
   says why. **The AI gets one answer, `not_imported`, for a file that is not there, one that is never imported, a no and a
   silence**, and only once he has answered. The words tell it nothing; the time is the
   lawyer's own (a notice may be closed sooner than a question is read, which is a hint and no more).
4. On his yes, taken once and within five minutes, the connection must still be live; the file must still be the one he
   saw (path, device, inode, size, times), and is opened without following a link and read. A private key found in it stops
   it there. It goes into Work as any import, source `mcp`, under the file's own name: the AI cannot give another.
5. One request at a time, the next question at least three seconds after an answer, and the shell takes no yes in a
   dialog's first second: the second click of a double one must not fall on another file. Three refusals in a row stop the asking for ten minutes, so that insisting does not pay.

The MCP process reads the answer at `GET /__lexcraft/mcp/files/<id>` (`waiting`, `imported` with the document,
`not_imported`, `failed` after a yes), for its own connection only. The events (§8) keep the action, the practice's code
or the document's id, the step and a reason's name: never the path, the name or the size.

On Windows a file on a mapped network drive is refused for now: its real path is a network one.

What this does not stop: a program already running as the lawyer (an AI application with a shell of its own, or one
allowed to control the screen) can read his files, or press the button, without LexCraft.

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
  "env": { "LEXCRAFT_MCP_TOKEN_FILE": "<app data>/mcp/token-<client>", "LEXCRAFT_MCP_ADDRESS": "<socket or pipe>" }
}
```

The token is never on a command line (any user of a Mac can read command lines) nor in text to copy: the shell writes
it in a file of its own (0600, in a 0700 folder) and the configuration names the file; the MCP process reads it only
from a regular file of the user that no one else can read. It is readable by the lawyer's own programs: the same holds
for every MCP client's credentials, and a program running as the lawyer could read his data anyway. What the token protects against is other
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

## 11. The owners' answers (8 December 2026)

| | Question | Answer |
|---|---|---|
| G-715 | What the AI may read | «Tutto, come fai tu (G-674); il consenso dice chiaro che ciò che l'AI legge va al suo fornitore (per Claude, Anthropic)», with «diamo libertà, partiamo privacy by design e ognuno sceglie. Granularità scientifica»: §1, §5 (the access chosen per application), §8 |
| G-716 | The documents' bytes | Only through a tool of its own |
| G-717 | The prefix | `work_` |
| G-718 | App closed | The tool answers «apri LexCraft» |
| G-719 | The firm's settings | «Sì, come tutto il resto (G-674 alla lettera)»; the rules and lists behind a confirmation per call, recorded: §4.2, §6. The holidays are added to them here, since they feed the same terms |
| G-726 | Files in (10 December) | «Anche importare file e aggiungere versioni, con una tua conferma ogni volta»: §6.1. The deletion for good stays out |
| G-720 | Who connects | Claude desktop in one click, Claude Code by its command, the others with the text to copy |

The questions as they were put:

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
