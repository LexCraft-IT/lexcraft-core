# The lawyer's calculators, from mcp-legal-it, on the app's MCP (T214)

Status: **decided, being built** (G-837 and G-838, 21 December 2026, §8), over **mcp-legal-it 3.0.0**, stable since 22
December 2026, which answered the questions for its maintainer (§8). How the calculators are listed to the AI is under
decision (§4.2). Guglielmo, 21 December 2026, relayed by Alfred (T158), on the question «mcp-legal-it
inside the app?»: «1. b, ma nel senso che aggiungerei i calcolatori e li renderei attivabili e gestibili dall'app.
2. nessun rilancio». Alfred's brief: a page of the app where the lawyer sees the calculators by group, with one line
each, and turns them on and off by group or one by one, with sensible defaults; only those on appear on `lexcraft-app`;
everything local; no Brocardi, no duplicate of our sources; mcp-legal-it 2.15 or later.

Nothing of this goes to the web (decision 2). The four sources the web lacks (Gazzetta Ufficiale, CeRDEF, the bills,
the transposition of directives) come into the core as our own sources, in another session: not here.

## 1. What there is to relay

mcp-legal-it (LexCraft-IT/mcp-legal-it; MPL-2.0 since 3.0.0, its 2.x contributions Apache-2.0; Python, FastMCP) has 235
tools at v3.0.0: 61 reach the network, 174 are local, the same 174 as in 2.17. The 61 are left out whatever the lawyer
chooses: they read norms, decisions and measures, which LexCraft reads itself, or trademarks and VAT numbers, outside
this job. Brocardi is only in the network tools, so it is out with them.

**No local tool reaches the network at run time.** The values that change every year (legal interest, ISTAT's FOI
index, BCE rates for late payment, TEGM, IRPEF brackets, forensic parameters, contributo unificato, the biological
damage table…) are JSON files shipped with mcp-legal-it, each with a `_vintage`. mcp-legal-it's own scripts refresh
them for its releases, and its ledger marks a table past its date in the answer's `_meta`.

The groups, as the page shows them: 171 tools in 15 groups. ★ marks yearly data, ✎ a tool that writes a file:

| Group | mcp-legal-it module | Tools | Examples |
| --- | --- | --- | --- |
| Interessi e rivalutazione | `tassi_interessi`, `rivalutazioni_istat` | 22 | interessi legali ★, di mora ★, art. 1284 c. 4 ★, usura ★, rivalutazione ISTAT ★, adeguamento del canone ★ |
| Termini processuali | `scadenze_termini` | 11 | art. 155 c.p.c., 171-ter, impugnazioni, esecuzioni, memorie |
| Parcelle e compensi dell'avvocato | `fatturazione_avvocati` | 12 | parcella civile e penale ★ (DM 55/2014), stragiudiziale, preventivo, fattura con CPA e ritenuta |
| Compensi di altri professionisti | `parcelle_professionisti` | 11 | CTU, mediazione, curatore, delegato alle vendite |
| Atti giudiziari e PCT | `atti_giudiziari`, `procedura_civile` | 26 | contributo unificato ★, pignoramento dello stipendio, hash per il PCT, competenza, gratuito patrocinio ★; drafts of the procura, the relata, the precetto… |
| Danni | `risarcimento_danni` | 7 | danno biologico micro e macro ★, parentale (tabelle Milano/Roma), INAIL ★ |
| Successioni e immobili | `proprieta_successioni` | 12 | quote di legittima, imposte di successione, usufrutto ★, IMU, registro |
| Fisco | `dichiarazione_redditi` | 16 | IRPEF ★, forfettario ★, ravvedimento ★, detrazioni, codici tributo |
| Lavoro | `diritto_lavoro` | 6 | tutele crescenti, preavviso, NASpI ★, offerta conciliativa |
| Penale | `diritto_penale` | 5 | aumenti e riduzioni, fine pena, prescrizione, art. 444 |
| Società e crisi d'impresa | `diritto_societario`, `crisi_impresa` | 8 | quorum, organo di controllo, test della crisi, OCC |
| Privacy (GDPR) | `privacy_gdpr`, `analisi_fornitori` (one tool; its other two reach the network) | 13 | informative, registro dei trattamenti, DPIA, data breach, sanzione; the suppliers' workbook in Excel ✎ |
| Investimenti | `investimenti` | 5 | BOT, BTP, buoni postali ★ |
| Utilità | `varie` | 12 | codice fiscale, IBAN, giorni fra due date, scorporo IVA |
| Modelli di atti | `modelli_atti`, `procure_quotazioni` | 5 | the catalogue of 100 kinds of act; an act ✎, the procura ✎ and the quotation ✎ in Word |

Left out besides the network ones: `varie`'s three tools that administer mcp-legal-it's own server (`verbale_mensile`,
`backlog_riconciliazione`, `stato_server`).

**The four tools that write a file are in from the first version** (G-838: «Dentro subito»): `esporta_atto_docx`,
`genera_procura_liti_docx`, `genera_quotazione_docx`, `genera_report_fornitori`. The file is outside the app's encrypted
store and in clear, and a procura carries the client's name: §4.1 says where it goes, what the lawyer is told and when
it is removed.

The tools under the tag `previgente` (the rules before a reform, e.g. art. 183 c.p.c. as it was) are shown, marked
«regime previgente».

## 2. What the lawyer sees

In the app, Impostazioni → **«La tua IA»**, the page that already holds «App AI collegate», a second section,
**«Calcolatori per la tua IA»**:

- one line on top: «La tua IA può usare questi calcolatori. I conti si fanno sul computer, senza internet; quello che
  scrivi alla tua IA lo riceve anche chi la fornisce.» (the calculation is local, the conversation with the AI is not:
  the page must not promise more than that);
- a row of **profiles** (below);
- the groups of §1, each with a switch, how many of its tools are on, and an arrow that opens it;
- inside a group, each tool with its switch, its Italian name and one line from its own description (at most 90
  characters), for ✎ tools «crea un file non cifrato», and for ★ tools «dati aggiornati al …» (the table's
  `_vintage`), in warning tone when the table is past its date;
- at the bottom: how many tools are on in all, an «Accendi tutti» button, and, past 40, the line «Alcune app AI
  (per esempio Cursor) usano solo i primi strumenti: accendi solo quelli che ti servono.» (VS Code takes 128 tools a
  request; Cursor fewer);
- «La scelta vale dalla prossima sessione della tua IA» under the switches. A session already open keeps the tools it
  was given (§4).

**Everything is on at first** (G-837: «Tutti»): the 171 tools. The lawyer narrows them in two ways, «sia per profili
(civile, penale etc...) che per singoli tool»: by profile, or by group and by single tool.

**Profiles.** A profile is a named set of groups. The lawyer picks one or more, and the groups on become their union
plus «Utilità» and «Modelli di atti», which every profile has. «Tutti», the first of the row, is what is on at the
start. A profile is a way to set the switches, not a lock: after it, any group or tool can be turned on or off, and the
row then says «Scelta tua».

| Profile | Groups on, besides the two common ones |
| --- | --- |
| Tutti | all |
| Civile | Interessi e rivalutazione, Termini processuali, Parcelle e compensi dell'avvocato, Compensi di altri professionisti, Atti giudiziari e PCT, Danni, Successioni e immobili |
| Penale | Penale, Parcelle e compensi dell'avvocato |
| Lavoro | Lavoro, Interessi e rivalutazione, Termini processuali, Parcelle e compensi dell'avvocato, Atti giudiziari e PCT, Danni |
| Tributario | Fisco, Successioni e immobili, Interessi e rivalutazione, Parcelle e compensi dell'avvocato |
| Società e crisi | Società e crisi d'impresa, Compensi di altri professionisti, Interessi e rivalutazione, Investimenti |
| Privacy | Privacy (GDPR) |

There is no «Amministrativo»: mcp-legal-it has no calculator of its own for it. The table is one constant in the core,
beside the list of the groups; the build may correct it without a new decision.

**What «all on» costs.** Every tool's definition goes to the AI at each session, and some clients take only a part of a
long list (VS Code 128 a request, Cursor fewer). So the MCP lists LexCraft's own tools first, then the calculators in
the order of §1, and a client that cuts the list drops calculators, never the dossiers. The build measures the size of
the 171 definitions and tries one real client of each kind before the release.

Words: «calcolatori», «la tua IA», never «MCP» or «tool» on the page.

## 3. Where the choice is kept

In the app's local file, encrypted like everything else: one key of `_lexcraft_meta` (as the sources' switch,
`src/local/scrapers.ts`), `mcp-calculators`, holding the tools that are on, by mcp-legal-it's name. No migration. Absent
key: everything on (G-837). A tool mcp-legal-it no longer has is dropped when read; a new tool in a group that is on comes on
with its group only if the group was on as a whole (the page keeps «group on» apart from «these tools on»).

Routes of the local server, for the window only (behind its guards, never through the AI's channel: an AI must not
turn its own tools on):

- `GET /api/local/calculators`: the groups, the tools with their line, their vintage and whether each is on;
- `PUT /api/local/calculators`: the choice, `{ profiles: string[], groups: string[], tools: string[] }`, each name
  checked against its list. The tools decide what is on; the profiles are kept only to show the row as it was left.

The names, the lines and the groups are a constant of the core (`src/local/calculators/catalog.ts`), which is also the
allow-list. What the bundled version has, and until when its tables hold, is `legal-it/catalog.json`, which the app's
build writes by asking mcp-legal-it itself: the server reads it at start-up, starts no Python for it, and never shows a
tool the bundled version lacks. A kept choice that cannot be read turns nothing on.

## 4. How it runs

- **One process per AI session, started by the MCP process.** When an AI application starts `lexcraft-app`, the local
  entry (lexcraft-mcp, `src/local/`) asks the app through the channel which calculators are on
  (`GET /__lexcraft/mcp/calculators`, a read the channel allows). If any is on, it starts mcp-legal-it beside itself,
  over stdio, with the app's own Python, and lists those tools as its own:
  - prefix `lexcraft_` (`lexcraft_interessi_legali`);
  - mcp-legal-it's Italian description;
  - `readOnlyHint: true`, `openWorldHint: false`; for the four ✎ tools `readOnlyHint: false`, `destructiveHint: false`.

  A call is relayed as it is, and the answer comes back as data.
- **Without network.** The child process gets no proxy, `LEGAL_CACHE=off` and `LEGAL_TOOLS` with the names on (B1), so
  mcp-legal-it itself neither lists nor runs any other. The relay holds an allow-list of the
  tools on, never a pattern, so a network tool can never be called through it even if the lawyer's list were edited by
  hand.
- **Why not one process for the app**, like the scrapers: mcp-legal-it speaks MCP, not HTTP routes. A shared process
  would need an MCP client in the core and a second channel. Per session it is a child of the MCP process, gone with
  it. The cost, measured on 22 December 2026 on Apple Silicon: 0.7-1.8 s to start, 105-124 MB of memory, at each AI session.
- **Choices made mid-session** reach the next session. The local entry announces no `listChanged` (it serves 2025
  clients too). A later step could send `notifications/tools/list_changed` to clients that take it.

### 4.1 The files four tools write (G-838)

- **Where.** A folder of the app's own, `calcolatori/` inside the app's data folder (Tauri's `app_local_data_dir`), never the
  system's `/tmp`. The local server creates it readable by the user alone (0700 on macOS; on Windows the user profile's own
  permissions) and starts the child with umask 077, so each file is 0600. A folder found with wider permissions, or
  a link in its place, is refused and the tool answers with an error.
- **How the child writes there.** `MCP_OUTPUT_DIR` (3.0.0, B4) names the folder for all four, `/tmp` no more. The core
  makes it and gives its path to the MCP process with the tools on; without a safe folder, or on a «Solo leggere»
  connection, the four are not offered.
- **What the lawyer is told.** Beside the four tools and in each answer: «Il file non è cifrato: è in una cartella sul
  tuo computer, che LexCraft svuota dopo 7 giorni. Salvalo dove ti serve.» The answer gives the path. On the page, «Apri la
  cartella» and «Cancella i file adesso».
- **Cleaning.** At the app's start and once a day while it is open, files older than 7 days are deleted, in that folder
  only, following no link. Deleting the local data removes the folder with the rest. «Esporta tutto» leaves it out:
  they are working copies.
- **Not now.** Receiving the file into a practice's encrypted Documents, with the lawyer's yes (G-726), comes later and
  then makes the clear copy unnecessary.

### 4.2 One by one, or behind two tools (open)

Measured on 22 December 2026 with the 171 on (G-837): their definitions are 364 KB. Fifteen requests a lawyer would make,
one a group, with one model (Claude Sonnet) and one run each; tokens in the context before the first answer, over the same
request with no calculators:

| How they are listed | Tokens at the start | Right calculator used |
| --- | --- | --- |
| One by one, all loaded (most clients) | 146,500 | 13 of 15 |
| One by one, in a client that loads tools on demand (Claude Code) | 4,500 | 12 of 15 |
| Behind two tools: `cerca_calcolatore` (words → the few that fit, with their arguments), `usa_calcolatore` (name and arguments) | 850 | 12 of 15 |

A calculator used was always the right one; in the rest the model answered without any. One run each cannot tell 13 from 12.
Behind two tools the Python starts at the first calculation, not at each session; the cost is one more step a calculation,
and the AI application asks its permission for the one tool, not for the single calculation, so the four that write a
file need a tool of their own.

## 5. Packaging, versions and updates

- **mcp-legal-it is lexcraft-app's fourth submodule** (`legal-it/`), at a stable release tag from `v3.0.0` on, never a
  beta: `scripts/check-pins.mjs` refuses any other commit. The pin moves like the others, in an app release. The core's own
  pin (`vendor/mcp-legal-it`) moves with it, after a test: whoever imports it goes from `src.*` to `mcp_legal_it.*`.
- **Its Python packages go into a folder of their own** (`resources/legal-it/site-packages`), with the same interpreter
  as the scrapers (CPython 3.12), so that its dependencies (FastMCP, Pydantic, httpx…) never meet the core's
  `requirements-lock.txt`. One wheel per package and platform, every SHA-256 pinned in
  `scripts/python/legal-it-<triple>.txt`, at the versions of mcp-legal-it's own lock. Not shipped twice: the ten the
  scrapers' Python has at the same version (lxml, cryptography…; a test fails the day they part). Not shipped: the four that
  only its network tools import (fpdf2, fontTools, Pillow, pypdf).
- **The yearly tables** come with mcp-legal-it's releases. When a release brings new tables, the app takes the tag
  in its next release, and the automatic update brings them. The page shows each table's date, so a stale one is seen,
  never silent.
- **Size**, on macOS: 72 MB on disk, 23 MB compressed (144 MB with everything).
- **Licence**: MPL-2.0, as the app. mcp-legal-it's `LICENSE`, `NOTICE` and `LICENSES/` ship with it and are
  listed in the app's «Informazioni», as for the readers already ported into the core (`LICENSE-mcp-legal-it`).

## 6. What changes where

| Repository | Change |
| --- | --- |
| lexcraft-app | the submodule, its Python into `resources/legal-it/`, `check-pins.mjs`, «Apri la cartella» (`LEXCRAFT_CALCULATORS_OPEN`). The MCP process finds `python/` and `legal-it/` beside its own folder: no new variable, so the connections already made keep working |
| lexcraft-core | `_lexcraft_meta` key, the window's routes, the channel's `GET /__lexcraft/mcp/calculators`, the private folder and its cleaning |
| lexcraft-mcp | the local entry: the child process and its private folder, the relay, the allow-list, the prefix, LexCraft's tools first |
| lexcraft-web | the section «Calcolatori per la tua IA» in «La tua IA» (only in the app) |

## 7. Tests

- lexcraft-mcp: a fake mcp-legal-it over stdio. Only the tools on are listed, with the prefix and the annotations.
  A tool off, a network tool or an unknown name is refused before any call. The child dies with the session.
- core: the routes (names checked, the window only, refused on the channel), no key means everything on, each profile's groups, a dropped tool.
- lexcraft-app: `check-pins` with the fourth pin, the wheels' hashes; `mcp-flow.mjs` with one calculator on, called end
  to end, and no network for the child (a proxy that fails the test if reached). The private folder: its permissions, a
  link refused, nothing written to `/tmp`, files past 7 days removed and newer ones kept.
- web: the section at 390 px and in dark theme, the counter, the profiles, «Scelta tua» after a change, «Accendi tutti», the notice on the four tools.

## 8. Decisions and open questions

The owner's answers (21 December 2026, from the dashboard):

| G | Question | Answer, word for word |
| --- | --- | --- |
| G-837 | Which calculators are on at first | «Tutti», with the note «Selezionabili sia per profili (civile, penale etc...) che per singoli tool» |
| G-838 | The four that write a file in clear | «Dentro subito» |

The folder, the notice, the 7 days and the make-up of the profiles are this spec's, not the owner's words.

mcp-legal-it's maintainer answered on 22 December 2026, with 3.0.0:
- **B1**, done: `LEGAL_TOOLS=a,b,c`; an unknown name is ignored and said on stderr, and with none left the server does not
  start (so with nothing on, nothing is started).
- **B2**, in 3.1: the network modules are still imported at start-up, so httpx, bs4 and lxml ship.
- **B3**, done: names, arguments, types and defaults do not change before 4.0, held by a test there.
- **B4**, done: `MCP_OUTPUT_DIR`, for the four that write a file; nothing is cleaned in a folder of ours.
- **B5**: the tag is `v3.0.0`.
