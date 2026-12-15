# Two MCP servers: LexCraft (web) and LexCraft (app)

Status: 13 December 2026, tsk T170. §2, §3 (web side) and §5 are built: lexcraft-mcp #22, this pull request, and
lexcraft-web's and lexcraft-app's. The app's practice tools come next. §4 waits for the owners (§6).

Asked on 13 December, in the owner's words: «allora per l'mcp dobbiamo separare bene lexcraft app e lexcraft web.
Poi pare che l'mcp si chiami ancora visualex.» And then: «perchè l'mcp dell'app è locale, mentre quello web attinge ad
un abbonamento».

Rests on: G-674 (the app's MCP does what the user does in the app), G-775 and G-776 (web and app, one function each;
Learn only on the web), the separation's web pull requests #151 and #153 (the table `app/src/config/surfaces.ts`),
`2026-12-08-desktop-local-mcp-design.md` (local), `2026-12-05-mcp-2026-07-28-design.md` (online),
`2026-12-12-mcp-parity.md` (T161), and the owners' decisions D-004 (price by subscription postponed) and D-102 (the AI is
the user's own).

## 1. What exists today

| | Online entry (`src/index.ts`) | Local entry (`src/local/main.ts`) |
|---|---|---|
| Transport | Streamable HTTP, `https://app.lexcraft.it/mcp`, OAuth of the core | stdio, started by the AI application, talks to the desktop app's local server (`apps/server/src/local/mcp.ts`) |
| `serverInfo.name` | `visualex` (`src/build.ts`) | `lexcraft-work` (`src/local/server.ts`) |
| Protected resource | `resource_name: 'VisuaLex'` (`src/server.ts`) | — |
| Name in the client's configuration | `visualex` (web, `aiClients.ts` `SERVER_NAME`) | `lexcraft` (app, `src-tauri/src/mcp.rs`, `mcpServers.lexcraft`) |
| Tools | `omnilex_*` (dossiers, practice files, entry text, gloss, Massimario volumes) and `lingolex_*` (cards, courses, traces) | `work_*` (65) |

User-visible «VisuaLex» left in the online tools: descriptions and errors in `tools/cards.ts`, `tools/glosses.ts`,
`tools/pratica.ts`, `server.ts`. The header `x-visualex-client` is the web's CSRF signal to the core
(`middleware/csrfGuard.ts`) and the local server's: no AI application sees it, so it stays (renaming it would move the
web, the core and the app together for no user-visible gain).

The web already keeps one kind of dossier per surface (#153): practices (work dossiers) only in the app, study dossiers
only on the web. The online server still accepts work dossiers, and the online MCP still creates and reads them: this
is the gap the owner names.

## 2. Names

- Servers: `lexcraft-web`, title «LexCraft (web)»; `lexcraft-app`, title «LexCraft (app)». The same name in
  `serverInfo`, in `resource_name`, in the configuration written by «Collega un'app AI» (web) and by the app's consent
  (`mcpServers.lexcraft-app`; the app removes its old `mcpServers.lexcraft` entry when it writes the new one).
- Tools: `lexcraft_` replaces `omnilex_` and `lingolex_` (both are old product names; the section is «Learn»).
  `work_` stays: it is the app's section, not a brand. A tool that exists on both servers has the same name on both.
- No aliases for the old names: there are no users yet (Guglielmo, 22 October and 12 December). The page «Collega
  un'app AI» says to connect again; the app writes `lexcraft-app` at the next connection and takes out its own old entry in
  Claude desktop's file (Claude Code's old `lexcraft` is left: nothing tells the app it is its own).
- Every «VisuaLex» an AI application can read (descriptions, instructions, errors) becomes «LexCraft».

## 3. Tool by tool

| Today | Web | App | New name |
|---|---|---|---|
| `omnilex_elenca_dossier`, `omnilex_leggi_dossier` | study dossiers only | practices only | `lexcraft_elenca_dossier`, `lexcraft_leggi_dossier` |
| `omnilex_crea_dossier` | `studio` only (`lavoro` refused, «le pratiche stanno nell'app») | `lavoro` only | `lexcraft_crea_dossier` |
| `omnilex_aggiungi_norme_dossier`, `…_sentenze_…`, `…_nota_…` | on study dossiers | on practices | `lexcraft_aggiungi_*_dossier` |
| `omnilex_elimina_voci_dossier`, `omnilex_elimina_dossier` | study dossiers, with the user's yes | practices, with the app's dialog | `lexcraft_elimina_*` |
| `omnilex_leggi_pratica`, `omnilex_leggi_file_pratica`, `omnilex_deposita_atto` | **out** | yes | `lexcraft_leggi_pratica`, `lexcraft_leggi_file_pratica`, `lexcraft_deposita_atto` |
| `omnilex_leggi_testo_voce` | yes | yes | `lexcraft_leggi_testo_voce` |
| `omnilex_glossa_voce` | yes (glosses are the community's) | only with the app's «glosse online» switch on | `lexcraft_glossa_voce` |
| `omnilex_leggi_volumi_massimario` | yes | yes (public source) | `lexcraft_leggi_volumi_massimario` |
| `omnilex_stato_account` | yes (quota, and the subscription of §4) | **out** (nothing to count locally) | `lexcraft_stato_account` |
| `lingolex_*` cards, courses, traces | yes | **out** (Learn only on the web, G-776) | `lexcraft_schema_card`, `lexcraft_salva_card`, `lexcraft_le_mie_card`, `lexcraft_leggi_card`, `lexcraft_elimina_card`, `lexcraft_crea_percorso`, `lexcraft_aggiungi_modulo`, `lexcraft_aggiungi_esame`, `lexcraft_percorsi`, `lexcraft_tracce`, `lexcraft_leggi_traccia`, `lexcraft_correggi_traccia` |
| `work_*` (65) | — | yes, unchanged | `work_*` |
| (not built) source readers of the local spec §4.2 | — | yes, T161 Q1 | `lexcraft_leggi_norma`, `lexcraft_leggi_sentenza`, `lexcraft_cerca_sentenze` |

The app's dossier tools reach the local server through the private channel: its allow-list (`MCP_ROUTES`) gains the
dossier routes, practices only (a pull request of its own, after this one).

The online core holds the rule whatever client calls it (`middleware/delegated.ts`): a delegated `POST /dossiers`
whose kind is not `studio` is refused (403 `practice_in_app`), a delegated call on a practice is the route's own 404,
and the list a delegated caller reads holds study dossiers only. LC56's three delegated routes (a practice's
instructions and files, a file's text, an act deposited) leave the delegated table. The consent page's words follow:
«i tuoi dossier di studio», no instructions and no acts.

`conventions/contract/` lists no tool names today: nothing to change there. lexcraft-mcp's `scripts/e2e.mjs` and the
parity exercise of T161 run again on both servers after the change.

## 4. The subscription (owner, 13 December)

What exists: nothing. No plan, price, trial or payment in the schema or the routes; «Crediti» in the user menu is the
credits page (attributions), not money. What the online MCP checks today: the OAuth grant at sign-in and a token
exchange per call, with daily quotas per account (`middleware/delegated.ts`, `omnilex_stato_account`).

Proposed shape, built only after §6:
- LexCraft (app) is part of the app: no account check beyond the app's own consent.
- LexCraft (web) needs an active subscription on the account. Checked at the OAuth consent (the page says what is
  missing and where to subscribe, and refuses the grant) and at every token exchange (a lapsed subscription answers a
  tool error in Italian: «Il tuo abbonamento a LexCraft web non è attivo: …»), so a lapse is felt at the next call.
- The page «Collega un'app AI» on the web shows the subscription's state above the instructions.
- Until the owners answer, every account counts as subscribed: the check is a single function returning yes.

## 5. «Collega un'app AI»

Two tabs, «LexCraft (web)» and «LexCraft (app)». On the web the web tab is open, with its address and clients; in the
app the app tab is open, with the app's consent (`LocalAiAppsSection`). The other tab says in one line where that
server lives. The anchor `#visualex` becomes `#lexcraft-web`. Screens light, dark and narrow in the pull request.

## 6. Questions for the owners

- **S1.** The web MCP behind a subscription: what does it cost, is there a trial period, and what stays free (for
  example reading study dossiers, or the first N calls a day)? [Until answered: everyone subscribed, nothing charged]
- **S2.** Is the subscription the web's alone, or does it also unlock something in the app (online glosses, sources
  from our server)? [The web MCP only]
- **S3.** Rename `lingolex_*` to `lexcraft_*` too, or keep `lingolex_` for Learn's tools? [rename]
