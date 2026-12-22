# The lawyer's calculators, from mcp-legal-it, on the app's MCP (T214)

Status: **decided, not built** (G-837 and G-838, 21 December 2026, §8). The questions for mcp-legal-it's maintainer (B1-B5)
are still open; only B4 bears on the first version (§4.1). Guglielmo, 21 December 2026, relayed by Alfred (T158), on the question «mcp-legal-it
inside the app?»: «1. b, ma nel senso che aggiungerei i calcolatori e li renderei attivabili e gestibili dall'app.
2. nessun rilancio». Alfred's brief: a page of the app where the lawyer sees the calculators by group, with one line
each, and turns them on and off by group or one by one, with sensible defaults; only those on appear on `lexcraft-app`;
everything local; no Brocardi, no duplicate of our sources; mcp-legal-it 2.15 or later.

Nothing of this goes to the web (decision 2). The four sources the web lacks (Gazzetta Ufficiale, CeRDEF, the bills,
the transposition of directives) come into the core as our own sources, in another session: not here.

## 1. What there is to relay

mcp-legal-it (LexCraft-IT/mcp-legal-it; Apache-2.0; Python, FastMCP) has 228 tools at the commit the core
pins (889fdc09, 2.17.1, two patches behind v2.17.3): 54 reach the network, 174 are local. The 54 are left out whatever
the lawyer chooses: 49 read norms, decisions and measures, which LexCraft reads itself; the other 5 are trademarks and
VAT numbers, outside this job. Brocardi is only in the network tools, so it is out with them.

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
| Privacy (GDPR) | `privacy_gdpr`, `analisi_fornitori` (one tool) | 13 | informative, registro dei trattamenti, DPIA, data breach, sanzione; the suppliers' workbook in Excel ✎ |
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

The list comes from mcp-legal-it itself (§4), read once at start-up and kept in memory: the page never shows a tool the
bundled version does not have.

## 4. How it runs

- **One process per AI session, started by the MCP process.** When an AI application starts `lexcraft-app`, the local
  entry (lexcraft-mcp, `src/local/`) asks the app through the channel which calculators are on
  (`GET /__lexcraft/mcp/calculators`, a read the channel allows). If any is on, it starts mcp-legal-it beside itself,
  over stdio, with the app's own Python, and lists those tools as its own:
  - prefix `lexcraft_` (`lexcraft_interessi_legali`);
  - mcp-legal-it's Italian description;
  - `readOnlyHint: true`, `openWorldHint: false`; for the four ✎ tools `readOnlyHint: false`, `destructiveHint: false`.

  A call is relayed as it is, and the answer comes back as data.
- **Without network.** The child process gets no proxy and `LEGAL_CACHE=off`. The relay holds an allow-list of the
  tools on, never a pattern, so a network tool can never be called through it even if the lawyer's list were edited by
  hand.
- **Why not one process for the app**, like the scrapers: mcp-legal-it speaks MCP, not HTTP routes. A shared process
  would need an MCP client in the core and a second channel. Per session it is a child of the MCP process, gone with
  it. The cost is mcp-legal-it's start-up (about a second) at each AI session; to be measured on the `.dmg`.
- **Choices made mid-session** reach the next session. The local entry announces no `listChanged` (it serves 2025
  clients too). A later step could send `notifications/tools/list_changed` to clients that take it.

### 4.1 The files four tools write (G-838)

- **Where.** A folder of the app's own, `calcolatori/` inside the app's data folder (Tauri's `app_local_data_dir`), never the
  system's `/tmp`. The app creates it readable by the user alone (0700 on macOS; on Windows the user profile's own
  permissions) and starts the child with umask 077, so each file is 0600. A folder found with wider permissions, or
  a link in its place, is refused and the tool answers with an error.
- **How the child writes there.** Three of the four take Python's temporary folder, so the child's `TMPDIR` (`TEMP` and
  `TMP` on Windows) set to that folder is enough. `esporta_atto_docx` has `/tmp/mcp-legal-it` written in its code, up to
  v2.17.3: it needs one line changed in mcp-legal-it (B4), and the app takes the tag that has it. If that tag is late,
  this one tool waits off the list and the other three ship: it never writes to `/tmp`.
- **What the lawyer is told.** Beside the four tools and in each answer: «Il file non è cifrato: è in una cartella sul
  tuo computer, che LexCraft svuota dopo 7 giorni. Salvalo dove ti serve.» The answer gives the path. On the page, «Apri la
  cartella» and «Cancella i file adesso».
- **Cleaning.** At the app's start and once a day while it is open, files older than 7 days are deleted, in that folder
  only, following no link. Deleting the local data removes the folder with the rest. «Esporta tutto» leaves it out:
  they are working copies.
- **Not now.** Receiving the file into a practice's encrypted Documents, with the lawyer's yes (G-726), comes later and
  then makes the clear copy unnecessary.

## 5. Packaging, versions and updates

- **mcp-legal-it becomes lexcraft-app's fourth submodule** (`legal-it/`), at a release tag of LexCraft-IT/mcp-legal-it,
  `v2.17.3` or later (the server is in `plugin/server/` since then). Never a `v3.0.0-beta`. `scripts/check-pins.mjs` refuses any other commit and anything below 2.15.
  The pin moves like the others, in an app release.
- **Its Python packages go into a folder of their own** (`resources/legal-it/site-packages`), with the same interpreter
  as the scrapers (CPython 3.12; mcp-legal-it asks for 3.12). Kept apart so that its dependencies (FastMCP, Pydantic,
  httpx…) never meet the core's `requirements-lock.txt`. One wheel per package and platform, every SHA-256 pinned in
  `scripts/python/legal-it-<triple>.txt`, as `fetch-python.mjs` already does.
- **The yearly tables** come with mcp-legal-it's releases. When a release brings new tables, the app takes the tag
  in its next release, and the automatic update brings them. The page shows each table's date, so a stale one is seen,
  never silent.
- **Size**: FastMCP and its dependencies, python-docx, openpyxl. To be measured; the scrapers' Python is ~256 MB on
  macOS today.
- **Licence**: Apache-2.0 inside the MPL-2.0 app. mcp-legal-it's `LICENSE` (and `NOTICE`, if any) ship with it and are
  listed in the app's «Informazioni», as for the readers already ported into the core (`LICENSE-mcp-legal-it`).

## 6. What changes where

| Repository | Change |
| --- | --- |
| lexcraft-app | the submodule, its Python into `resources/legal-it/`, `check-pins.mjs`, the launcher's path to the MCP process (`LEXCRAFT_LEGAL_IT` in the entry's environment), the private folder and its cleaning, «Apri la cartella» |
| lexcraft-core | `_lexcraft_meta` key, the two window routes, the channel's `GET /__lexcraft/mcp/calculators` |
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

For mcp-legal-it's maintainer (through Alfred), open:
- **B1.** An include list by name (`LEGAL_TOOLS=a,b,c`, or FastMCP's `enable(components=…, only=True)` behind an
  environment variable). Today the profiles go by tag, and a tag can mix local and network tools (`fiscale`). The
  relay's allow-list holds either way; with B1 the child never even lists the rest.
- **B2.** The network modules imported only when a network tool is on. Today `server.py` imports them all, which needs
  httpx, bs4 and lxml shipped for nothing.
- **B3.** The tools' names and arguments stable across minors: the lawyer's saved choice names them.
- **B4.** `esporta_atto_docx` writes to a fixed `/tmp/mcp-legal-it`: could it use Python's temporary folder as the other
  three do, or a folder named by an environment variable that all four read? **Needed for that tool to ship** (§4.1).
- **B5.** `server.json` says 2.14.1 at the commit read, the latest 2.x tag is v2.17.3: which tag should the app take?
