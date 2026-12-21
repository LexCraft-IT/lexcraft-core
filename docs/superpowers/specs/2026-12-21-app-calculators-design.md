# The lawyer's calculators, from mcp-legal-it, on the app's MCP (T214)

Status: proposed, waiting for the owners. Guglielmo, 21 December 2026, relayed by Alfred (T158), on the question «mcp-legal-it
inside the app?»: «1. b, ma nel senso che aggiungerei i calcolatori e li renderei attivabili e gestibili dall'app.
2. nessun rilancio». Alfred's brief: a page of the app where the lawyer sees the calculators by group, with one line
each, and turns them on and off by group or one by one, with sensible defaults; only those on appear on `lexcraft-app`;
everything local; no Brocardi, no duplicate of our sources; mcp-legal-it 2.15 or later.

Nothing of this goes to the web (decision 2). The four sources the web lacks (Gazzetta Ufficiale, CeRDEF, the bills,
the transposition of directives) come into the core as our own sources, in another session: not here.

## 1. What there is to relay

mcp-legal-it (LexCraft-IT/mcp-legal-it, Bartolo's; Apache-2.0; Python, FastMCP) has 228 tools at the commit the core
pins (889fdc09, 2.17.1, one patch behind v2.17.2): 54 reach the network, 174 are local. The 54 are left out whatever
the lawyer chooses: 49 read norms, decisions and measures, which LexCraft reads itself; the other 5 are trademarks and
VAT numbers, outside this job. Brocardi is only in the network tools, so it is out with them.

**No local tool reaches the network at run time.** The values that change every year (legal interest, ISTAT's FOI
index, BCE rates for late payment, TEGM, IRPEF brackets, forensic parameters, contributo unificato, the biological
damage table…) are JSON files shipped with mcp-legal-it, each with a `_vintage`. mcp-legal-it's own scripts refresh
them for its releases, and its ledger marks a table past its date in the answer's `_meta`.

The groups, as the page shows them. ★ marks yearly data:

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
| Privacy (GDPR) | `privacy_gdpr` | 12 | informative, registro dei trattamenti, DPIA, data breach, sanzione |
| Investimenti | `investimenti` | 5 | BOT, BTP, buoni postali ★ |
| Utilità | `varie` | 12 | codice fiscale, IBAN, giorni fra due date, scorporo IVA |
| Modelli di atti | `modelli_atti`, `procure_quotazioni` | 5 | the catalogue of 100 kinds of act; the procura and the quotation in Word |

Left out besides the network ones:
- `varie`'s three tools that administer mcp-legal-it's own server (`verbale_mensile`, `backlog_riconciliazione`,
  `stato_server`);
- **in the first version, the four tools that write a file** (`esporta_atto_docx`, `genera_procura_liti_docx`,
  `genera_quotazione_docx`, `genera_report_fornitori`). They write into the system's temporary folder (`/tmp` or
  `/var/folders`), outside the app's encrypted store, and a procura carries the client's name: a plain copy left there is
  what the app is built not to do. They come back when mcp-legal-it lets the app name the folder (question B4), and the
  file then enters a practice's Documents only through the lawyer's yes, as any file an AI hands the app (G-726).

The tools under the tag `previgente` (the rules before a reform, e.g. art. 183 c.p.c. as it was) are shown, marked
«regime previgente».

## 2. What the lawyer sees

In the app, Impostazioni → **«La tua IA»**, the page that already holds «App AI collegate», a second section,
**«Calcolatori per la tua IA»**:

- one line on top: «La tua IA può usare questi calcolatori. Tutto resta sul computer: i dati che l'IA ci mette non
  escono.»;
- the groups of §1, each with a switch, how many of its tools are on, and an arrow that opens it;
- inside a group, each tool with its switch, its Italian name and one line from its own description (at most 90
  characters), and for ★ tools «dati aggiornati al …» (the table's `_vintage`), in warning tone when the table is past
  its date;
- at the bottom: how many tools are on in all, a «Valori predefiniti» button, and, past 40, the line «Alcune app AI
  (per esempio Cursor) usano solo i primi strumenti: accendi solo quelli che ti servono.» (VS Code takes 128 tools a
  request; Cursor fewer);
- «La scelta vale dalla prossima sessione della tua IA» under the switches. A session already open keeps the tools it
  was given (§4).

**Defaults** (question G1): on, «Interessi e rivalutazione», «Termini processuali», «Parcelle e compensi
dell'avvocato» (45 tools); everything else off. The lawyer who opens the page for the first time sees what is on and
why: these are the ones a litigator uses every week.

Words: «calcolatori», «la tua IA», never «MCP» or «tool» on the page.

## 3. Where the choice is kept

In the app's local file, encrypted like everything else: one key of `_lexcraft_meta` (as the sources' switch,
`src/local/scrapers.ts`), `mcp-calculators`, holding the tools that are on, by mcp-legal-it's name. No migration. Absent
key: the defaults. A tool mcp-legal-it no longer has is dropped when read; a new tool in a group that is on comes on
with its group only if the group was on as a whole (the page keeps «group on» apart from «these tools on»).

Routes of the local server, for the window only (behind its guards, never through the AI's channel: an AI must not
turn its own tools on):

- `GET /api/local/calculators`: the groups, the tools with their line, their vintage and whether each is on;
- `PUT /api/local/calculators`: the choice, `{ groups: string[], tools: string[] }`, each name checked against the list.

The list comes from mcp-legal-it itself (§4), read once at start-up and kept in memory: the page never shows a tool the
bundled version does not have.

## 4. How it runs

- **One process per AI session, started by the MCP process.** When an AI application starts `lexcraft-app`, the local
  entry (lexcraft-mcp, `src/local/`) asks the app through the channel which calculators are on
  (`GET /__lexcraft/mcp/calculators`, a read the channel allows). If any is on, it starts mcp-legal-it beside itself,
  over stdio, with the app's own Python, and lists those tools as its own:
  - prefix `lexcraft_` (`lexcraft_interessi_legali`);
  - mcp-legal-it's Italian description;
  - `readOnlyHint: true`, `openWorldHint: false`.

  A call is relayed as it is, and the answer comes back as data.
- **Without network.** The child process gets no proxy and `LEGAL_CACHE=off`. The relay holds an allow-list of the
  tools on, never a pattern, so a network tool can never be called through it even if the lawyer's list were edited by
  hand.
- **Why not one process for the app**, like the scrapers: mcp-legal-it speaks MCP, not HTTP routes. A shared process
  would need an MCP client in the core and a second channel. Per session it is a child of the MCP process, gone with
  it. The cost is mcp-legal-it's start-up (about a second) at each AI session; to be measured on the `.dmg`.
- **Choices made mid-session** reach the next session. The local entry announces no `listChanged` (it serves 2025
  clients too). A later step could send `notifications/tools/list_changed` to clients that take it.

## 5. Packaging, versions and updates

- **mcp-legal-it becomes lexcraft-app's fourth submodule** (`legal-it/`), at a release tag of LexCraft-IT/mcp-legal-it,
  `v2.17.2` or later. Never a `v3.0.0-beta`. `scripts/check-pins.mjs` refuses any other commit and anything below 2.15.
  The pin moves like the others, in an app release.
- **Its Python packages go into a folder of their own** (`resources/legal-it/site-packages`), with the same interpreter
  as the scrapers (CPython 3.12; mcp-legal-it asks for 3.12). Kept apart so that its dependencies (FastMCP, Pydantic,
  httpx…) never meet the core's `requirements-lock.txt`. One wheel per package and platform, every SHA-256 pinned in
  `scripts/python/legal-it-<triple>.txt`, as `fetch-python.mjs` already does.
- **The yearly tables** come with mcp-legal-it's releases. When Bartolo releases with new tables, the app takes the tag
  in its next release, and the automatic update brings them. The page shows each table's date, so a stale one is seen,
  never silent.
- **Size**: FastMCP and its dependencies, python-docx, openpyxl. To be measured; the scrapers' Python is ~256 MB on
  macOS today.
- **Licence**: Apache-2.0 inside the MPL-2.0 app. mcp-legal-it's `LICENSE` (and `NOTICE`, if any) ship with it and are
  listed in the app's «Informazioni», as for the readers already ported into the core (`LICENSE-mcp-legal-it`).

## 6. What changes where

| Repository | Change |
| --- | --- |
| lexcraft-app | the submodule, its Python into `resources/legal-it/`, `check-pins.mjs`, the launcher's path to the MCP process (`LEXCRAFT_LEGAL_IT` in the entry's environment) |
| lexcraft-core | `_lexcraft_meta` key, the two window routes, the channel's `GET /__lexcraft/mcp/calculators` |
| lexcraft-mcp | the local entry: the child process, the relay, the allow-list, the prefix |
| lexcraft-web | the section «Calcolatori per la tua IA» in «La tua IA» (only in the app) |

## 7. Tests

- lexcraft-mcp: a fake mcp-legal-it over stdio. Only the tools on are listed, with the prefix and the annotations.
  A tool off, a network tool or an unknown name is refused before any call. The child dies with the session.
- core: the routes (names checked, the window only, refused on the channel), the key's defaults, a dropped tool.
- lexcraft-app: `check-pins` with the fourth pin, the wheels' hashes; `mcp-flow.mjs` with one calculator on, called end
  to end, and no network for the child (a proxy that fails the test if reached).
- web: the section at 390 px and in dark theme, the counter, «Valori predefiniti».

## 8. Questions

For Guglielmo (through Alfred):
- **G1. The defaults.**
  - (a) Interessi e rivalutazione, Termini processuali, Parcelle e compensi dell'avvocato on (45 tools), the rest off.
  - (b) Everything off until the lawyer chooses.
  - (c) Everything on.
  - **Proposed: (a).**
- **G2. The four tools that write a file** (procura and quotation in Word, an act to Word, the suppliers' workbook).
  - (a) Out until the app can receive the file into a practice's Documents.
  - (b) In now, writing to the temporary folder.
  - **Proposed: (a).**

For Bartolo (through Alfred):
- **B1.** An include list by name (`LEGAL_TOOLS=a,b,c`, or FastMCP's `enable(components=…, only=True)` behind an
  environment variable). Today the profiles go by tag, and a tag can mix local and network tools (`fiscale`). The
  relay's allow-list holds either way; with B1 the child never even lists the rest.
- **B2.** The network modules imported only when a network tool is on. Today `server.py` imports them all, which needs
  httpx, bs4 and lxml shipped for nothing.
- **B3.** The tools' names and arguments stable across minors: the lawyer's saved choice names them.
- **B4.** The folder the four file-writing tools write to, named by an environment variable, so the app can point it to
  its own private folder.
- **B5.** `server.json` says 2.14.1, the package 2.17.1, the latest tag 2.17.2: which tag should the app take?
